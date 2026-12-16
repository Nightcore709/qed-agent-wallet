/**
 * ADR-6 decision 8 with amendment A1, on the product's code: one key for one purpose and one key reference for each half
 * (seven keys for three purposes), each private half as PKCS #8 inside a suite-2 envelope under the key-encryption key,
 * outside every keyring; signing through a custodian with the custody port's shape, so that the halves can live in two
 * places, and a custodian that signs the ML-DSA half without RFC 10073's context (as the port does today) is caught;
 * statements and fingerprints; what vouches for a key; the stamp's suite for the money mode's interface.
 */
import { createPublicKey, createSecretKey, randomBytes } from 'node:crypto'
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { compositeMessage, compositeVerify, COMPOSITE_LABEL, halfSign, newCompositeKey, newHalfKey, newSlhKey, parseEnvelope, PqError, signRecord, type HalfAlgorithm } from './pq.ts'
import {
  currentStatement, ensureSigningKeys, INSTALLATION_KEYS, keyRef, makeInstallation, purposeSigner, readInstallation, readStatements, SealedHalfCustodian,
  sealedKeyFiles, signingDir, stampSuite, stampSuiteFromStatement, statementBytes, statementFingerprint, vouched, type HalfCustody,
} from './signing-keys.ts'

const root = mkdtempSync(join(tmpdir(), 'qed-signing-keys-'))
afterAll(() => { rmSync(root, { recursive: true, force: true }) })
const kek = createSecretKey(randomBytes(32)), otherKek = createSecretKey(randomBytes(32))
const code = async (fn: () => unknown): Promise<string> => { try { await fn(); return 'accepted' } catch (e) { return e instanceof PqError ? e.code : (e as Error).message } }
const dir = join(root, 'signing')
const inst = makeInstallation(dir, 'paper', new Date('2026-12-10T00:00:00Z'))
const sealed = new SealedHalfCustodian(dir, kek)
const made = await ensureSigningKeys(dir, sealed, inst, { now: new Date('2026-12-10T00:00:00Z') })

/** A custodian elsewhere (a hardware module or a key service, as the custody router would route to): its own keys in memory. */
class Elsewhere implements HalfCustody {
  readonly keys = new Map<string, { alg: HalfAlgorithm; key: ReturnType<typeof newHalfKey> }>()
  readonly calls: string[] = []
  private readonly emptyContext: boolean
  constructor(o: { emptyContext?: boolean } = {}) { this.emptyContext = o.emptyContext ?? false }
  hold(ref: string, alg: HalfAlgorithm): void { this.keys.set(ref, { alg, key: newHalfKey(alg) }) }
  async publicKey(ref: string) {
    const k = this.keys.get(ref)!
    const der = createPublicKey(k.key).export({ type: 'spki', format: 'der' })
    return { keyRef: ref, algorithm: k.alg, publicKeyHex: der.subarray(der.length - (k.alg === 'ed25519' ? 32 : 1952)).toString('hex') }
  }
  async sign(req: { keyRef: string; messageHex: string; idempotencyKey: string; contextHex?: string }) {
    this.calls.push(req.keyRef)
    const k = this.keys.get(req.keyRef)!
    const ctx = this.emptyContext || !req.contextHex ? null : Buffer.from(req.contextHex, 'hex')
    return { signatureHex: halfSign(k.alg, k.key, Buffer.from(req.messageHex, 'hex'), ctx).toString('hex') }
  }
}
/** The custody router's behaviour in small: each reference to the custodian that holds it. */
const routed = (routes: Record<string, HalfCustody>): HalfCustody => ({
  publicKey: (ref) => routes[ref]!.publicKey(ref),
  sign: (req) => routes[req.keyRef]!.sign(req),
})

describe('the signing folder and the installation', () => {
  it('lies beside the key folder by default, or where QED_SIGNING_DIR or the data folder says', () => {
    expect(signingDir({ QED_KEY_DIR: '/data/keys' })).toBe('/data/signing')
    expect(signingDir({ QED_DATA_DIR: '/data' })).toBe('/data/signing')
    expect(signingDir({ QED_SIGNING_DIR: '/elsewhere/signing', QED_KEY_DIR: '/data/keys' })).toBe('/elsewhere/signing')
  })
  it('has mode 700, and every file in it 600', () => {
    expect(statSync(dir).mode & 0o777).toBe(0o700)
    for (const f of readdirSync(dir)) expect(statSync(join(dir, f)).mode & 0o777, f).toBe(0o600)
  })
  it('the installation is made once, for one mode for life', () => {
    expect(readInstallation(dir)?.id).toBe(inst.id)
    expect(makeInstallation(dir, 'paper').id).toBe(inst.id)
    expect(() => makeInstallation(dir, 'live')).toThrow(/one installation, one mode, for life/)
  })
})

describe('one key for one purpose, one reference for each half (A1)', () => {
  it('seven keys for three purposes, each half under its own reference and in its own file; one statement per key', () => {
    expect(INSTALLATION_KEYS.map((k) => k.keyRef)).toEqual(['signer/stamp/ml-dsa-65', 'signer/stamp/ed25519', 'signer/checkpoint/ml-dsa-65', 'signer/checkpoint/ed25519', 'signer/checkpoint-daily/ml-dsa-65', 'signer/checkpoint-daily/ed25519', 'signer/checkpoint-daily/slh-dsa-sha2-192s'])
    expect(sealedKeyFiles(dir)).toHaveLength(7)
    expect(made.map((s) => [s.purpose, s.algorithm])).toEqual([['qed/stamp/v1', 'id-MLDSA65-Ed25519-SHA512'], ['qed/checkpoint/v1', 'id-MLDSA65-Ed25519-SHA512'], ['qed/checkpoint-daily/v1', 'id-MLDSA65-Ed25519-SHA512'], ['qed/checkpoint-daily/v1', 'SLH-DSA-SHA2-192s']])
  })
  it('a second start makes nothing new', async () => { expect(await ensureSigningKeys(dir, sealed, inst)).toEqual([]) })
  it('each file is a format-2, suite-2 envelope bound to its purpose and its reference; no keyring holds it', () => {
    for (const f of sealedKeyFiles(dir)) { const e = parseEnvelope(readFileSync(f)); expect(e.suite).toBe(2); expect(e.purpose).toMatch(/^qed\/signing-key\//); expect(e.keyId).toMatch(/^signer\//) }
    expect(readdirSync(dir).some((f) => f.endsWith('.keyring.json'))).toBe(false)
  })
  it('a purpose signs and verifies; the keys open under their key-encryption key only', async () => {
    const s = await purposeSigner(dir, 'qed/checkpoint-daily/v1', sealed)
    const sigs = await s.sign(Buffer.from('a daily checkpoint'))
    expect(sigs.slh).not.toBeNull()
    expect(compositeVerify(s.composite.publicKey, Buffer.from('a daily checkpoint'), sigs.composite, 'qed/checkpoint-daily/v1')).toBe(true)
    expect(await code(() => purposeSigner(dir, 'qed/stamp/v1', new SealedHalfCustodian(dir, otherKek)))).toBe('pq_authentication')
  }, 30_000)
  it('the sealed custodian signs for its key\'s purpose only: the stamp\'s halves refuse a checkpoint\'s M\', the SLH key another context', async () => {
    const mp = compositeMessage(Buffer.from('x'), Buffer.from('qed/checkpoint/v1'))
    expect(await code(() => sealed.sign({ keyRef: 'signer/stamp/ml-dsa-65', messageHex: mp.toString('hex'), idempotencyKey: 'test-0001', contextHex: COMPOSITE_LABEL.toString('hex') }))).toBe('pq_purpose')
    expect(await code(() => sealed.sign({ keyRef: 'signer/stamp/ed25519', messageHex: Buffer.from('not an M prime').toString('hex'), idempotencyKey: 'test-0002' }))).toBe('pq_purpose')
    expect(await code(() => sealed.sign({ keyRef: 'signer/checkpoint-daily/slh-dsa-sha2-192s', messageHex: '00', idempotencyKey: 'test-0003', contextHex: Buffer.from('qed/release/v1').toString('hex') }))).toBe('pq_purpose')
    expect(await code(() => sealed.sign({ keyRef: 'signer/other/ed25519', messageHex: '00', idempotencyKey: 'test-0004' }))).toBe('pq_key')
  })
  it('a half file put in place of another half\'s is refused (the reference is in the key derivation)', async () => {
    const swap = join(root, 'swap'), sw = new SealedHalfCustodian(swap, kek)
    makeInstallation(swap, 'paper'); await ensureSigningKeys(swap, sw, inst)
    copyFileSync(join(swap, 'signer.checkpoint.ed25519.qedkey'), join(swap, 'signer.stamp.ed25519.qedkey'))
    expect(await code(() => sw.publicKey('signer/stamp/ed25519'))).toBe('pq_purpose')
  }, 30_000)
})

describe('the halves in two places (the custody router; ADR-6 gate list row 3)', () => {
  it('the Ed25519 half elsewhere and the ML-DSA half in the sealed folder sign one composite that verifies; each place is asked for its half only', async () => {
    const d = join(root, 'two-places'), s2 = new SealedHalfCustodian(d, kek), far = new Elsewhere()
    const i2 = makeInstallation(d, 'paper')
    for (const r of ['stamp', 'checkpoint', 'checkpoint-daily'] as const) { s2.ensure(keyRef(r, 'ml-dsa-65')); far.hold(keyRef(r, 'ed25519'), 'ed25519') }
    const custody = routed(Object.fromEntries(INSTALLATION_KEYS.map((k) => [k.keyRef, k.algorithm === 'ed25519' ? far : s2])))
    await ensureSigningKeys(d, s2, i2, { custody })
    const signer = await purposeSigner(d, 'qed/stamp/v1', s2, custody)
    const sig = (await signer.sign(Buffer.from('a stamp'))).composite
    expect(compositeVerify(signer.composite.publicKey, Buffer.from('a stamp'), sig, 'qed/stamp/v1')).toBe(true)
    expect(far.calls).toEqual(['signer/stamp/ed25519'])
    expect(readdirSync(d).filter((f) => f.endsWith('.qedkey')).sort()).toEqual(['signer.checkpoint-daily.ml-dsa-65.qedkey', 'signer.checkpoint-daily.slh-dsa-sha2-192s.qedkey', 'signer.checkpoint.ml-dsa-65.qedkey', 'signer.stamp.ml-dsa-65.qedkey'])
  }, 30_000)
  it('a custodian that signs the ML-DSA half with an EMPTY context (the custody port as built) is caught: nothing is returned', async () => {
    const d = join(root, 'empty-context'), s3 = new SealedHalfCustodian(d, kek), far = new Elsewhere({ emptyContext: true })
    const i3 = makeInstallation(d, 'paper')
    for (const r of ['stamp', 'checkpoint', 'checkpoint-daily'] as const) { far.hold(keyRef(r, 'ml-dsa-65'), 'ml-dsa-65'); s3.ensure(keyRef(r, 'ed25519')) }
    const custody = routed(Object.fromEntries(INSTALLATION_KEYS.map((k) => [k.keyRef, k.algorithm === 'ml-dsa-65' ? far : s3])))
    await ensureSigningKeys(d, s3, i3, { custody })
    const signer = await purposeSigner(d, 'qed/stamp/v1', s3, custody)
    await expect(signer.sign(Buffer.from('a stamp'))).rejects.toThrow(/without the composite's label as its context/)
  }, 30_000)
  it('a half its custodian replaced is stated anew, naming the statement it replaces; the signer refuses a half that is not the stated one', async () => {
    const d = join(root, 'replaced'), s4 = new SealedHalfCustodian(d, kek), far = new Elsewhere()
    const i4 = makeInstallation(d, 'paper')
    for (const r of ['stamp', 'checkpoint', 'checkpoint-daily'] as const) { s4.ensure(keyRef(r, 'ml-dsa-65')); far.hold(keyRef(r, 'ed25519'), 'ed25519') }
    const custody = routed(Object.fromEntries(INSTALLATION_KEYS.map((k) => [k.keyRef, k.algorithm === 'ed25519' ? far : s4])))
    await ensureSigningKeys(d, s4, i4, { custody })
    const before = currentStatement(readStatements(d), 'qed/stamp/v1', 'composite')!
    far.hold('signer/stamp/ed25519', 'ed25519')
    expect(await code(() => purposeSigner(d, 'qed/stamp/v1', s4, custody))).toBe('pq_key')
    const again = await ensureSigningKeys(d, s4, i4, { custody })
    expect(again).toHaveLength(1)
    expect(again[0]).toMatchObject({ purpose: 'qed/stamp/v1', replaces: statementFingerprint(before) })
    expect((await purposeSigner(d, 'qed/stamp/v1', s4, custody)).composite.keyId).toBe(again[0]!.keyId)
  }, 30_000)
})

describe('what vouches for a key (decision 8)', () => {
  const st = currentStatement(readStatements(dir), 'qed/stamp/v1', 'composite')!
  it('the fingerprint the owner kept vouches; a statement with no ground does not; one put into the copy with another key does not', () => {
    expect(vouched(st, { ownerFingerprints: [statementFingerprint(st)] })).toEqual({ ok: true, by: 'owner fingerprint' })
    expect(vouched(st, {}).ok).toBe(false)
    const intruder = { ...st, publicKey: newCompositeKey('qed/stamp/v1').publicKey.toString('base64') }
    expect(vouched(intruder, { ownerFingerprints: [statementFingerprint(st)] }).ok).toBe(false)
  })
  it('the owner\'s key-statement key vouches by its signature under qed/key/v1 with SLH-DSA beside it; any other key does not', () => {
    const owner = { composite: newCompositeKey('qed/key/v1'), slh: newSlhKey('qed/key/v1') }
    const sigs = signRecord(owner, statementBytes(st), 'qed/key/v1')
    const g = { keyStatementKey: { composite: owner.composite.publicKey, slh: owner.slh.publicKey }, signatures: sigs }
    expect(vouched(st, g)).toEqual({ ok: true, by: 'key-statement key' })
    expect(vouched({ ...st, sequence: st.sequence + 1 }, g).ok).toBe(false)
    expect(vouched(st, { keyStatementKey: { composite: newCompositeKey('qed/key/v1').publicKey, slh: owner.slh.publicKey }, signatures: sigs }).ok).toBe(false)
  }, 30_000)
})

describe('the stamp\'s signing suite for the money mode\'s interface', () => {
  it('signs through the custodians and verifies on the public side under one id that names the key; the public side cannot sign', async () => {
    const signer = stampSuite(await purposeSigner(dir, 'qed/stamp/v1', sealed))
    const verifier = stampSuiteFromStatement(currentStatement(readStatements(dir), 'qed/stamp/v1', 'composite')!)
    const body = new TextEncoder().encode(JSON.stringify({ stamp: 'qed-store-stamp-v1', body: { installationId: inst.id, store: 'main', mode: 'paper' } }))
    expect(signer.id).toBe(verifier.id)
    expect(signer.id).toMatch(/^qed-stamp\/id-MLDSA65-Ed25519-SHA512\/sk_stamp_c_/)
    const s = await signer.sign(body)
    expect(verifier.verify(body, s)).toBe(true)
    await expect(verifier.sign(body)).rejects.toThrow(/public key only/)
    const edited = Uint8Array.from(body); edited[5]! ^= 1
    expect(verifier.verify(edited, s)).toBe(false)
    expect(await code(async () => stampSuite(await purposeSigner(dir, 'qed/checkpoint/v1', sealed)))).toBe('pq_purpose')
  }, 30_000)
})
