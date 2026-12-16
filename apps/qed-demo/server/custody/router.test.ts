/**
 * How the port carries BOTH halves of an ADR-6 composite key (ML-DSA-65 + Ed25519 over one prepared message M'): the Ed25519 half in a PKCS #11 token
 * (SoftHSM 2.7.0) and the ML-DSA half in a sealed file; and the same two halves both in a cloud key service (the AWS KMS simulator). Each half's signature
 * verifies with node:crypto alone. The composite's own combiner is the post-quantum lane's; this proves the custody side only. Round 2 (review M1, M4): every
 * route is PINNED to a public key and the router verifies signatures itself; a reference signs only messages with its purpose's prefix.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { idempotencyKey } from '../ports/common.ts'
import type { KeyCustodyPort } from '../ports/key-custody.ts'
import { verifySignature } from './algorithms.ts'
import { forPurpose, recordPins } from './pins.ts'
import { Pkcs11Custodian } from './pkcs11.ts'
import { CustodyRouter } from './router.ts'
import { SealedFileCustodian } from './sealed-file.ts'
import { PinStore } from './pin-store.ts'
import { removeScratch, scratchDir, softHsmInstalled, softHsmToken, walletKeyring } from './test-support.ts'
import { aliasOf } from '../adapters/aws-kms/index.ts'
import { against, simHostWithAll } from '../adapters/test-support.ts'
import type { SimHost } from '../../sim/host.ts'
import type { KmsSim } from '../../sim/aws-kms/index.ts'

const mprime = (ref: string): Buffer => forPurpose(ref, Buffer.from('M-prime: prefix || label || len(ctx) || ctx || SHA-512(message)', 'utf8'))
/** The composite's ML-DSA half is signed with a non-empty context (RFC 10073): an ML-DSA route REQUIRES one. */
const CTX = Buffer.from('QED-composite-ctx').toString('hex')
const key = (n: string) => idempotencyKey(`sign:${n}-0001`)
afterAll(removeScratch)

describe.skipIf(!softHsmInstalled())('Ed25519 in the HSM, ML-DSA-65 in a sealed file', () => {
  it('both halves sign the same M\' through one port, each verifies, and a half routed to the wrong custodian is refused', async () => {
    const root = scratchDir('router')
    const t = softHsmToken(root)
    const pins: Record<string, string> = {}
    const hsm = new Pkcs11Custodian({ library: t.library, token: t.label, pin: () => t.pin, softhsmConf: t.confPath, pins })
    const file = new SealedFileCustodian({ pins: PinStore.memory(), dir: `${root}/custody`, sealer: walletKeyring(root) })
    const ed = await hsm.generate('signer/root/ed25519', 'ed25519')
    const pq = await file.generate('signer/root/ml-dsa-65', 'ml-dsa-65')
    pins['signer/root/ed25519'] = ed.publicKeyHex
    const router = new CustodyRouter([{ keyRef: 'signer/root/ed25519', algorithm: 'ed25519', publicKeyHex: ed.publicKeyHex, custodian: hsm }, { keyRef: 'signer/root/ml-dsa-65', algorithm: 'ml-dsa-65', requiredContextHex: CTX, publicKeyHex: pq.publicKeyHex, custodian: file }])
    expect((await router.check()).map((k) => k.algorithm)).toEqual(['ed25519', 'ml-dsa-65'])
    const m1 = mprime('signer/root/ed25519'), m2 = mprime('signer/root/ml-dsa-65')
    const [a, b] = await Promise.all([router.sign({ keyRef: 'signer/root/ed25519', messageHex: m1.toString('hex'), idempotencyKey: key('a') }), router.sign({ keyRef: 'signer/root/ml-dsa-65', messageHex: m2.toString('hex'), contextHex: CTX, idempotencyKey: key('b') })])
    expect(verifySignature('ed25519', ed.publicKeyHex, m1, a.signatureHex)).toBe(true)
    expect(verifySignature('ml-dsa-65', pq.publicKeyHex, m2, b.signatureHex, Buffer.from(CTX, 'hex'))).toBe(true)
    await expect(hsm.generate('signer/root/ml-dsa-65', 'ml-dsa-65')).rejects.toMatchObject({ detail: { code: 'wrong_algorithm' } })
    await expect(router.sign({ keyRef: 'signer/other/ed25519', messageHex: m1.toString('hex'), idempotencyKey: key('c') })).rejects.toMatchObject({ detail: { code: 'unknown_key' } })
    const wrong = new CustodyRouter([{ keyRef: 'signer/root/ed25519', algorithm: 'ml-dsa-65', requiredContextHex: CTX, publicKeyHex: ed.publicKeyHex, custodian: hsm }])
    await expect(wrong.check()).rejects.toMatchObject({ detail: { code: 'wrong_algorithm' } })
  })
})

describe('M1 and M4 at the router', () => {
  it('a route pinned to one key refuses a custodian that answers with another (public key and signature), and a custodian that returns a bad signature is caught by the router\'s own verification', async () => {
    const root = scratchDir('router-pin')
    const file = new SealedFileCustodian({ pins: PinStore.memory(), dir: `${root}/custody`, sealer: walletKeyring(root) })
    const real = await file.generate('signer/a', 'ed25519')
    const other = await file.generate('signer/b', 'ed25519')
    const swapped = new CustodyRouter([{ keyRef: 'signer/a', algorithm: 'ed25519', publicKeyHex: other.publicKeyHex, custodian: file }])
    await expect(swapped.publicKey('signer/a')).rejects.toMatchObject({ detail: { code: 'key_changed' } })
    await expect(swapped.sign({ keyRef: 'signer/a', messageHex: mprime('signer/a').toString('hex'), idempotencyKey: key('s') })).rejects.toMatchObject({ detail: { code: 'key_changed' } })
    const liar: KeyCustodyPort = { publicKey: (r) => file.publicKey(r), verify: (q) => file.verify(q), sign: async (q) => ({ signatureHex: (await file.sign({ ...q, keyRef: 'signer/b', messageHex: q.messageHex })).signatureHex }) }
    const r = new CustodyRouter([{ keyRef: 'signer/a', algorithm: 'ed25519', publicKeyHex: real.publicKeyHex, custodian: liar }])
    await expect(r.sign({ keyRef: 'signer/a', messageHex: mprime('signer/a').toString('hex'), idempotencyKey: key('l') })).rejects.toMatchObject({ detail: { code: 'tampered' } })
  })
  it('a reference signs only messages that begin with its purpose\'s prefix; a purpose may register its own prefix', async () => {
    const root = scratchDir('router-purpose')
    const file = new SealedFileCustodian({ pins: PinStore.memory(), dir: `${root}/custody`, sealer: walletKeyring(root) })
    const a = await file.generate('rent/a', 'ed25519'), b = await file.generate('notes/b', 'ed25519')
    const route = (ref: string, p: string) => ({ keyRef: ref, algorithm: 'ed25519' as const, publicKeyHex: p, custodian: file })
    const r = new CustodyRouter([route('rent/a', a.publicKeyHex), route('notes/b', b.publicKeyHex)])
    await expect(r.sign({ keyRef: 'rent/a', messageHex: Buffer.from('anything at all').toString('hex'), idempotencyKey: key('p1') })).rejects.toMatchObject({ detail: { code: 'wrong_purpose' } })
    await expect(r.sign({ keyRef: 'rent/a', messageHex: mprime('notes/b').toString('hex'), idempotencyKey: key('p2') })).rejects.toMatchObject({ detail: { code: 'wrong_purpose' } }) // another purpose's prefix
    expect((await r.sign({ keyRef: 'rent/a', messageHex: mprime('rent/a').toString('hex'), idempotencyKey: key('p3') })).signatureHex).toHaveLength(128)
    const std = new CustodyRouter([route('rent/a', a.publicKeyHex)], { purposes: { rent: Buffer.from('CompositeAlgorithmSignatures2025') } })
    expect((await std.sign({ keyRef: 'rent/a', messageHex: Buffer.from('CompositeAlgorithmSignatures2025 rest').toString('hex'), idempotencyKey: key('p4') })).signatureHex).toHaveLength(128)
  })
  it('the start check\'s record pins what the custodian says, and a later swap is then refused', async () => {
    const root = scratchDir('router-record')
    const file = new SealedFileCustodian({ pins: PinStore.memory(), dir: `${root}/custody`, sealer: walletKeyring(root) })
    await file.generate('signer/x', 'ed25519')
    const pins = await recordPins(file, ['signer/x'])
    expect(Object.keys(pins)).toEqual(['signer/x'])
    const other = new SealedFileCustodian({ dir: `${scratchDir('router-record2')}/custody`, sealer: walletKeyring(scratchDir('router-record3')), pins })
    await other.generate('signer/x', 'ed25519')
    await expect(other.publicKey('signer/x')).rejects.toMatchObject({ detail: { code: 'key_changed' } })
  })
})

describe('the Ed25519 half in a cloud key service', () => {
  let host: SimHost
  beforeAll(async () => { host = await simHostWithAll() })
  afterAll(async () => { await host.close() })
  it('Ed25519 (ECC_NIST_EDWARDS25519) signs M\' through the KMS adapter behind the router, pinned; the ML-DSA half cannot be routed to KMS at all (the adapter refuses ml-dsa-65)', async () => {
    const sim = host.provider<KmsSim>('aws-kms')
    sim.createKey(aliasOf('signer/root/ed25519'), 'ECC_NIST_EDWARDS25519'); sim.createKey(aliasOf('signer/root/ml-dsa-65'), 'ML_DSA_65')
    const first = against(host, 'aws-kms').ports['key-custody'] as KeyCustodyPort
    const pins = await recordPins(first, ['signer/root/ed25519'])
    const kms = against(host, 'aws-kms', { settings: Object.fromEntries(Object.entries(pins).map(([k, v]) => [`pin.${k}`, v])) }).ports['key-custody'] as KeyCustodyPort
    const router = new CustodyRouter([{ keyRef: 'signer/root/ed25519', algorithm: 'ed25519', publicKeyHex: pins['signer/root/ed25519']!, custodian: kms }])
    const m = mprime('signer/root/ed25519')
    const s = await router.sign({ keyRef: 'signer/root/ed25519', messageHex: m.toString('hex'), idempotencyKey: key('kms-ed') })
    expect(verifySignature('ed25519', pins['signer/root/ed25519']!, m, s.signatureHex)).toBe(true)
    await expect(kms.publicKey('signer/root/ml-dsa-65')).rejects.toMatchObject({ detail: { code: 'wrong_algorithm' } })
  })
})

describe('round 3 and 4: the FIPS 204 context string, in sign AND verify, required per route', () => {
  async function pqRouter(required: string | undefined) {
    const root = scratchDir('router-ctx')
    const file = new SealedFileCustodian({ pins: PinStore.memory(), dir: `${root}/custody`, sealer: walletKeyring(root) })
    const pq = await file.generate('signer/pq', 'ml-dsa-65')
    return { file, pq, router: new CustodyRouter([{ keyRef: 'signer/pq', algorithm: 'ml-dsa-65', ...(required === undefined ? {} : { requiredContextHex: required }), publicKeyHex: pq.publicKeyHex, custodian: file }]) }
  }
  it('an ML-DSA route without a required context cannot be built, and an Ed25519 route cannot have one', async () => {
    const root = scratchDir('router-ctx0')
    const file = new SealedFileCustodian({ pins: PinStore.memory(), dir: `${root}/custody`, sealer: walletKeyring(root) })
    const pq = await file.generate('signer/pq', 'ml-dsa-65'), ed = await file.generate('signer/ed', 'ed25519')
    expect(() => new CustodyRouter([{ keyRef: 'signer/pq', algorithm: 'ml-dsa-65', publicKeyHex: pq.publicKeyHex, custodian: file }])).toThrow(/context/)
    expect(() => new CustodyRouter([{ keyRef: 'signer/pq', algorithm: 'ml-dsa-65', requiredContextHex: '', publicKeyHex: pq.publicKeyHex, custodian: file }])).toThrow(/context/)
    expect(() => new CustodyRouter([{ keyRef: 'signer/ed', algorithm: 'ed25519', requiredContextHex: CTX, publicKeyHex: ed.publicKeyHex, custodian: file }])).toThrow(/context/)
  })
  it('an ML-DSA route signs and verifies with its context; an empty, a missing or another context is refused (context_required) in sign AND verify, and the custodian is never asked', async () => {
    const { router, pq, file } = await pqRouter(CTX)
    const messageHex = mprime('signer/pq').toString('hex')
    const s = await router.sign({ keyRef: 'signer/pq', messageHex, contextHex: CTX, idempotencyKey: key('ctx1') })
    expect(await router.verify({ keyRef: 'signer/pq', messageHex, signatureHex: s.signatureHex, contextHex: CTX })).toEqual({ valid: true })
    expect(await file.verify({ keyRef: 'signer/pq', messageHex, signatureHex: s.signatureHex, contextHex: CTX })).toEqual({ valid: true })
    for (const other of ['', undefined, Buffer.from('other').toString('hex')]) {
      const c = other === undefined ? {} : { contextHex: other }
      await expect(router.sign({ keyRef: 'signer/pq', messageHex, ...c, idempotencyKey: key('ctx2') })).rejects.toMatchObject({ detail: { code: 'context_required' } })
      await expect(router.verify({ keyRef: 'signer/pq', messageHex, signatureHex: s.signatureHex, ...c })).rejects.toMatchObject({ detail: { code: 'context_required' } })
    }
    // sign and verify that differ at the CUSTODIAN fail too (the context is part of what is signed)
    const empty = await file.sign({ keyRef: 'signer/pq', messageHex, idempotencyKey: key('ctx3') })
    expect(await file.verify({ keyRef: 'signer/pq', messageHex, signatureHex: empty.signatureHex, contextHex: CTX })).toEqual({ valid: false })
    expect(pq.algorithm).toBe('ml-dsa-65')
    await expect(router.sign({ keyRef: 'signer/pq', messageHex, contextHex: '00'.repeat(256), idempotencyKey: key('ctx4') })).rejects.toMatchObject({ detail: { code: 'bad_request' } })
  })
  it('a key with no context string (Ed25519, P-256) refuses a non-empty one by name, in sign and verify; it is never signed with an empty one instead', async () => {
    const root = scratchDir('router-ctx2')
    const file = new SealedFileCustodian({ pins: PinStore.memory(), dir: `${root}/custody`, sealer: walletKeyring(root) })
    const ed = await file.generate('signer/ed', 'ed25519')
    const router = new CustodyRouter([{ keyRef: 'signer/ed', algorithm: 'ed25519', publicKeyHex: ed.publicKeyHex, custodian: file }])
    const messageHex = mprime('signer/ed').toString('hex')
    await expect(router.sign({ keyRef: 'signer/ed', messageHex, contextHex: '6161', idempotencyKey: key('ctx5') })).rejects.toMatchObject({ detail: { code: 'context_unsupported' } })
    const s = await router.sign({ keyRef: 'signer/ed', messageHex, idempotencyKey: key('ctx6') })
    await expect(router.verify({ keyRef: 'signer/ed', messageHex, signatureHex: s.signatureHex, contextHex: '6161' })).rejects.toMatchObject({ detail: { code: 'context_unsupported' } })
  })
})

describe('O-34: a half of a composite key is never signed alone', () => {
  it('the router refuses the ML-DSA half without its composite context and a classical half with a context made up for it, and the custodian is never asked for the ML-DSA half', async () => {
    const root = scratchDir('router-alone')
    const file = new SealedFileCustodian({ pins: PinStore.memory(), dir: `${root}/custody`, sealer: walletKeyring(root) })
    const pq = await file.generate('signer/root/ml-dsa-65', 'ml-dsa-65'), ed = await file.generate('signer/root/ed25519', 'ed25519')
    let asked = 0
    const counting: KeyCustodyPort = { publicKey: (k: string) => file.publicKey(k), verify: (r) => file.verify(r), sign: (r) => { asked += 1; return file.sign(r) } }
    const router = new CustodyRouter([
      { keyRef: 'signer/root/ml-dsa-65', algorithm: 'ml-dsa-65', requiredContextHex: CTX, publicKeyHex: pq.publicKeyHex, custodian: counting },
      { keyRef: 'signer/root/ed25519', algorithm: 'ed25519', publicKeyHex: ed.publicKeyHex, custodian: counting },
    ])
    const m = (r: string) => mprime(r).toString('hex')
    await expect(router.sign({ keyRef: 'signer/root/ml-dsa-65', messageHex: m('signer/root/ml-dsa-65'), idempotencyKey: key('alone1') })).rejects.toMatchObject({ detail: { code: 'context_required' } })
    await expect(router.sign({ keyRef: 'signer/root/ml-dsa-65', messageHex: m('signer/root/ml-dsa-65'), contextHex: '', idempotencyKey: key('alone2') })).rejects.toMatchObject({ detail: { code: 'context_required' } })
    expect(asked).toBe(0)
    // the classical half refuses a context at the custodian (it has none), so it too is never signed as if it were the other half
    await expect(router.sign({ keyRef: 'signer/root/ed25519', messageHex: m('signer/root/ed25519'), contextHex: CTX, idempotencyKey: key('alone3') })).rejects.toMatchObject({ detail: { code: 'context_unsupported' } })
    asked = 0
    await router.sign({ keyRef: 'signer/root/ml-dsa-65', messageHex: m('signer/root/ml-dsa-65'), contextHex: CTX, idempotencyKey: key('alone4') })
    expect(asked).toBe(1)
  })
})
