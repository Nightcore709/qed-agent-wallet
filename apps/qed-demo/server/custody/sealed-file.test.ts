/**
 * The sealed-file custodian (ADR-3 key custody port, paper flavour): keys sealed under a real keyring in a scratch folder, signatures that verify
 * with node:crypto alone, and every way a file can be tampered with ends in a refusal (never a wrong signature).
 */
import { chmodSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { idempotencyKey } from '../ports/common.ts'
import { ALGORITHMS, type Algorithm, PUBLIC_KEY_BYTES, SIGNATURE_BYTES, verifySignature } from './algorithms.ts'
import { nameOf, SealedFileCustodian } from './sealed-file.ts'
import { PinStore } from './pin-store.ts'
import type { SignEvent } from './types.ts'
import { removeScratch, scratchDir, walletKeyring } from './test-support.ts'

afterAll(removeScratch)
const MSG = Buffer.from('composite message M-prime: one message for both halves', 'utf8')
const key = (n: string) => idempotencyKey(`sign:${n}-0001`)
function world() {
  const root = scratchDir('sealed')
  const events: SignEvent[] = []
  const c = new SealedFileCustodian({ pins: PinStore.memory(), dir: join(root, 'custody'), sealer: walletKeyring(root), onSign: (e) => events.push(e), now: () => 1_700_000_000_000 })
  return { root, dir: join(root, 'custody'), c, events }
}

describe('sealed-file custody signs with every algorithm the port names', () => {
  for (const alg of ALGORITHMS) {
    it(`${alg}: the key is generated, the public key has its documented size and the signature verifies with node:crypto`, async () => {
      const { c } = world()
      const info = await c.generate(`test/${alg}`, alg)
      expect(info.publicKeyHex).toHaveLength(PUBLIC_KEY_BYTES[alg] * 2)
      expect(await c.publicKey(`test/${alg}`)).toEqual(info)
      const { signatureHex } = await c.sign({ keyRef: `test/${alg}`, messageHex: MSG.toString('hex'), idempotencyKey: key(alg) })
      expect(signatureHex).toHaveLength(SIGNATURE_BYTES[alg] * 2)
      expect(verifySignature(alg, info.publicKeyHex, MSG, signatureHex)).toBe(true)
      expect(verifySignature(alg, info.publicKeyHex, Buffer.from('another message'), signatureHex)).toBe(false)
    })
  }
})

describe('what is on disk', () => {
  it('holds no private key in the clear: the sealed file is not a PKCS #8 document and carries no part of one; folder 700, files 600', async () => {
    const { c, dir } = world()
    const kp = await c.generate('disk/ed25519', 'ed25519')
    const files = readdirSync(dir)
    expect(files.every((f) => /^[0-9a-f]{40}\.(key|pub\.json)$/.test(f))).toBe(true) // names are a hash: a reference never names a path
    const sealed = readFileSync(join(dir, files.find((f) => f.endsWith('.key'))!))
    expect(sealed.includes(Buffer.from('3067020100', 'hex'))).toBe(false) // PKCS #8 prefix of an Ed25519 key is 302e020100...
    expect(sealed.includes(Buffer.from('302e020100', 'hex'))).toBe(false)
    expect(sealed.includes(Buffer.from(kp.publicKeyHex, 'hex'))).toBe(false)
    expect((await import('node:fs')).statSync(dir).mode & 0o777).toBe(0o700)
    for (const f of files) expect((await import('node:fs')).statSync(join(dir, f)).mode & 0o777).toBe(0o600)
  })
  it('never replaces a key, and refuses a reference that is not one, an unknown algorithm and a message that is not hex', async () => {
    const { c } = world()
    await c.generate('once/key', 'ed25519')
    await expect(c.generate('once/key', 'ed25519')).rejects.toMatchObject({ kind: 'refused', detail: { code: 'key_exists' } })
    await expect(c.generate('../escape', 'ed25519')).rejects.toMatchObject({ detail: { code: 'bad_request' } })
    await expect(c.generate('Upper/Case', 'ed25519')).rejects.toMatchObject({ detail: { code: 'bad_request' } })
    await expect(c.generate('fine/key', 'rsa-2048' as Algorithm)).rejects.toMatchObject({ detail: { code: 'bad_request' } })
    await expect(c.sign({ keyRef: 'once/key', messageHex: 'not hex', idempotencyKey: key('a') })).rejects.toMatchObject({ detail: { code: 'bad_request' } })
    await expect(c.sign({ keyRef: 'once/key', messageHex: '', idempotencyKey: key('b') })).rejects.toMatchObject({ detail: { code: 'bad_request' } })
    await expect(c.sign({ keyRef: 'once/key', messageHex: 'ab'.repeat(4097), idempotencyKey: key('c') })).rejects.toMatchObject({ detail: { code: 'bad_request' } })
    await expect(c.sign({ keyRef: 'no/such', messageHex: 'ab', idempotencyKey: key('d') })).rejects.toMatchObject({ detail: { code: 'unknown_key' } })
  })
  it('lists what it holds', async () => {
    const { c } = world()
    await c.generate('list/a', 'ed25519'); await c.generate('list/b', 'ml-dsa-65')
    expect((await c.list()).map((k) => `${k.keyRef}:${k.algorithm}`).sort()).toEqual(['list/a:ed25519', 'list/b:ml-dsa-65'])
  })
})

describe('tampering ends in a refusal, never a wrong signature', () => {
  const nameOfFile = (dir: string, ext: string): string => join(dir, readdirSync(dir).find((f) => f.endsWith(ext))!)
  it('a sealed file with one flipped byte does not open', async () => {
    const { c, dir } = world()
    await c.generate('t/flip', 'ed25519')
    const p = nameOfFile(dir, '.key'); const b = readFileSync(p); b[b.length - 5]! ^= 1; writeFileSync(p, b)
    await expect(c.sign({ keyRef: 't/flip', messageHex: 'ab', idempotencyKey: key('flip') })).rejects.toMatchObject({ detail: { code: 'tampered' } })
  })
  it('a sealed key copied over another reference does not open there (the context binds the reference)', async () => {
    const { c, dir } = world()
    await c.generate('t/one', 'ed25519'); await c.generate('t/two', 'ed25519')
    const [pa, pb] = readdirSync(dir).filter((f) => f.endsWith('.key')).map((f) => join(dir, f))
    writeFileSync(pa!, readFileSync(pb!))
    const outcomes = await Promise.all(['t/one', 't/two'].map((r) => c.sign({ keyRef: r, messageHex: 'ab', idempotencyKey: key(r.replace('/', '')) }).then(() => 'signed', (e: { detail: { code: string } }) => e.detail.code)))
    expect(outcomes.filter((o) => o === 'tampered')).toHaveLength(1)
  })
  it('both files copied under ANOTHER reference with the public file\'s keyRef edited are refused: only the context binding (the reference and algorithm as AAD) stops it', async () => {
    const { c, dir } = world()
    const a = await c.generate('t/src', 'ed25519')
    const from = nameOf('t/src'), to = nameOf('t/dst')
    writeFileSync(join(dir, `${to}.key`), readFileSync(join(dir, `${from}.key`)), { mode: 0o600 })
    const pub = JSON.parse(readFileSync(join(dir, `${from}.pub.json`), 'utf8')); pub.keyRef = 't/dst'
    writeFileSync(join(dir, `${to}.pub.json`), JSON.stringify(pub), { mode: 0o600 })
    expect(pub.publicKeyHex).toBe(a.publicKeyHex) // the public file is genuine and agrees with the private key: nothing but the sealed context differs
    await expect(c.publicKey('t/dst')).rejects.toMatchObject({ detail: { code: 'tampered' } })
    await expect(c.sign({ keyRef: 't/dst', messageHex: 'ab', idempotencyKey: key('copy') })).rejects.toMatchObject({ detail: { code: 'tampered' } })
    expect((await c.sign({ keyRef: 't/src', messageHex: 'ab', idempotencyKey: key('orig') })).signatureHex).toHaveLength(128)
  })
  it('a public file swapped for another key\'s is refused: the public key must belong to the private one', async () => {
    const { c, dir } = world()
    const a = await c.generate('t/a', 'ed25519'); const b = await c.generate('t/b', 'ed25519')
    const pubs = readdirSync(dir).filter((f) => f.endsWith('.pub.json')).map((f) => join(dir, f))
    for (const p of pubs) { const j = JSON.parse(readFileSync(p, 'utf8')); if (j.keyRef === 't/a') { j.publicKeyHex = b.publicKeyHex; writeFileSync(p, JSON.stringify(j)); chmodSync(p, 0o600) } }
    expect(a.publicKeyHex).not.toBe(b.publicKeyHex)
    await expect(c.publicKey('t/a')).rejects.toMatchObject({ detail: { code: 'tampered' } })
    await expect(c.sign({ keyRef: 't/a', messageHex: 'ab', idempotencyKey: key('swap') })).rejects.toMatchObject({ detail: { code: 'tampered' } })
  })
  it('a relabelled algorithm is refused, and a key file readable by others is refused', async () => {
    const { c, dir } = world()
    await c.generate('t/lab', 'ed25519')
    const p = nameOfFile(dir, '.pub.json'); const j = JSON.parse(readFileSync(p, 'utf8')); j.algorithm = 'ecdsa-p256'; writeFileSync(p, JSON.stringify(j)); chmodSync(p, 0o600)
    await expect(c.publicKey('t/lab')).rejects.toMatchObject({ detail: { code: 'tampered' } })
    j.algorithm = 'ed25519'; writeFileSync(p, JSON.stringify(j))
    chmodSync(nameOfFile(dir, '.key'), 0o644)
    await expect(c.publicKey('t/lab')).rejects.toMatchObject({ detail: { code: 'tampered' } })
  })
})

describe('every signature is recorded for the audit trail without the message or a key', () => {
  it('names the custodian, the reference, the algorithm, the idempotency key and the message\'s SHA-256, and nothing else', async () => {
    const { c, events } = world()
    await c.generate('aud/k', 'ed25519')
    await c.sign({ keyRef: 'aud/k', messageHex: MSG.toString('hex'), idempotencyKey: key('aud') })
    expect(events).toEqual([{ custodian: 'sealed-file', keyRef: 'aud/k', algorithm: 'ed25519', idempotencyKey: 'sign:aud-0001', messageSha256: (await import('node:crypto')).createHash('sha256').update(MSG).digest('hex'), at: 1_700_000_000_000 }])
    await expect(c.sign({ keyRef: 'aud/none', messageHex: 'ab', idempotencyKey: key('none') })).rejects.toBeDefined()
    expect(events).toHaveLength(1) // a refused signature is not recorded as made
  })
})
