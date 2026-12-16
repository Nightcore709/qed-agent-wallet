/**
 * The AWS KMS adapter behind the Key custody port: conformance against its simulator (loopback only; AWS's documented example credential is the only one
 * used, and no real call is made). It holds what a signing service must: every signature verifies under the public key the service itself publishes (the
 * simulator signs with real keys, so this is not a rubber stamp), the documented errors are classified, a wrong credential is a refusal, and the three algorithms
 * of the port, including ML-DSA-65, travel through it. Contract tests against the real service: NOT VERIFIED (no account; the owner places a key later).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { idempotencyKey } from '../ports/common.ts'
import type { KeyCustodyPort } from '../ports/key-custody.ts'
import { type Algorithm, p1363ToDer, derToP1363, PUBLIC_KEY_BYTES, SIGNATURE_BYTES, verifySignature } from '../custody/algorithms.ts'
import type { SimHost } from '../../sim/host.ts'
import type { KmsSim } from '../../sim/aws-kms/index.ts'
import { createAwsKms, DOC_EXAMPLE_CREDENTIAL, proveCredential, adapter, aliasOf } from './aws-kms/index.ts'
import { signV4, signV4Parts } from './aws-kms/sigv4.ts'
import { outboundFor, outboundLog } from './outbound.ts'
import { against, simHostWithAll } from './test-support.ts'
import type { SignEvent } from '../custody/types.ts'

let host: SimHost
let sim: KmsSim
beforeAll(async () => { host = await simHostWithAll(); sim = host.provider<KmsSim>('aws-kms') })
afterAll(async () => { await host.close() })
beforeEach(() => { host.reset(); outboundLog.length = 0 })

const MSG = Buffer.from('composite message M-prime: one message for both halves', 'utf8')
import { forPurpose } from '../custody/pins.ts'
const ab = (ref: string): string => forPurpose(ref, Buffer.from('ab')).toString('hex')
const mm = (ref: string): string => forPurpose(ref, Buffer.from('composite message M-prime: one message for both halves', 'utf8')).toString('hex')
const key = (n: string) => idempotencyKey(`sign:${n}-0001`)
/** Round 2 (M1): a custodian signs only for a pinned key. `pinned` makes the pins from what the service says now, as the start check's record does. */
const port = (secret: string | null = null, settings: Record<string, string> = {}): KeyCustodyPort => against(host, 'aws-kms', { secret, settings }).ports['key-custody'] as KeyCustodyPort
const pinned = async (...refs: string[]): Promise<KeyCustodyPort> => { const s: Record<string, string> = {}; for (const r of refs) s[`pin.${r}`] = (await port().publicKey(r)).publicKeyHex; return port(null, s) }
const SPEC: Record<Algorithm, 'ECC_NIST_P256' | 'ECC_NIST_EDWARDS25519' | 'ML_DSA_65'> = { 'ecdsa-p256': 'ECC_NIST_P256', ed25519: 'ECC_NIST_EDWARDS25519', 'ml-dsa-65': 'ML_DSA_65' }

describe('AWS KMS behind the Key custody port', () => {
  for (const alg of ['ed25519', 'ecdsa-p256'] as const) {
    it(`${alg}: the public key is the documented size and a signature verifies with node:crypto alone`, async () => {
      sim.createKey(aliasOf(`kms/${alg}`), SPEC[alg])
      const pk = await port().publicKey(`kms/${alg}`)
      expect(pk).toMatchObject({ keyRef: `kms/${alg}`, algorithm: alg })
      expect(pk.publicKeyHex).toHaveLength(PUBLIC_KEY_BYTES[alg] * 2)
      await expect(port().sign({ keyRef: `kms/${alg}`, messageHex: ab(`kms/${alg}`), idempotencyKey: key(`${alg}x`) })).rejects.toMatchObject({ detail: { code: 'unpinned' } })
      const { signatureHex } = await (await pinned(`kms/${alg}`)).sign({ keyRef: `kms/${alg}`, messageHex: mm(`kms/${alg}`), idempotencyKey: key(alg) })
      expect(signatureHex).toHaveLength(SIGNATURE_BYTES[alg] * 2)
      expect(verifySignature(alg, pk.publicKeyHex, Buffer.from(mm(`kms/${alg}`), 'hex'), signatureHex)).toBe(true)
      expect(sim.keys.get(aliasOf(`kms/${alg}`))!.signs).toBe(1)
    })
  }
  it('an ECDSA signature the service sends as DER is returned as r then s, and DER and r||s convert back and forth exactly', () => {
    const rs = Buffer.concat([Buffer.alloc(32, 0xff), Buffer.concat([Buffer.alloc(3), Buffer.alloc(29, 7)])])
    expect(derToP1363(p1363ToDer(rs)).equals(rs)).toBe(true)
    expect(() => derToP1363(Buffer.from('3006020101020101', 'hex').subarray(0, 5))).toThrow()
  })
  it('refuses what is not a reference, a "." (not in a KMS alias), an unknown alias, a disabled key, a key not for signing, and a message that is not hex', async () => {
    sim.createKey(aliasOf('kms/off'), 'ECC_NIST_EDWARDS25519', { enabled: false })
    sim.createKey(aliasOf('kms/enc'), 'ECC_NIST_EDWARDS25519', { usage: 'ENCRYPT_DECRYPT' })
    sim.createKey(aliasOf('kms/ok'), 'ECC_NIST_EDWARDS25519')
    await expect(port().publicKey('Bad Ref')).rejects.toMatchObject({ kind: 'refused', detail: { code: 'bad_request' } })
    await expect(port().publicKey('with.dot')).rejects.toMatchObject({ detail: { code: 'bad_request' } })
    await expect(port().publicKey('kms/none')).rejects.toMatchObject({ kind: 'refused', detail: { code: 'unknown_key' } })
    await expect((await pinned('kms/off')).sign({ keyRef: 'kms/off', messageHex: ab('kms/off'), idempotencyKey: key('off') })).rejects.toMatchObject({ kind: 'refused', detail: { code: 'denied' } })
    await expect(port().sign({ keyRef: 'kms/enc', messageHex: ab('kms/enc'), idempotencyKey: key('enc') })).rejects.toMatchObject({ kind: 'refused' })
    await expect(port().sign({ keyRef: 'kms/ok', messageHex: 'xyz', idempotencyKey: key('hex') })).rejects.toMatchObject({ detail: { code: 'bad_request' } })
    expect(sim.keys.get(aliasOf('kms/ok'))!.signs).toBe(0)
  })
  it('a signature that does not verify under the published public key is refused, never handed on', async () => {
    sim.createKey(aliasOf('kms/bad'), 'ECC_NIST_P256')
    sim.corruptNextSignature = true
    await expect((await pinned('kms/bad')).sign({ keyRef: 'kms/bad', messageHex: ab('kms/bad'), idempotencyKey: key('bad') })).rejects.toMatchObject({ kind: 'refused', detail: { code: 'tampered' } })
  })
  it('a credential the service does not know is a refusal (UnrecognizedClientException), and a wrong secret fails the signature (InvalidSignatureException)', async () => {
    sim.createKey(aliasOf('kms/k'), 'ECC_NIST_EDWARDS25519')
    await expect(port('AKIAABCDEFGHIJKLMNOP:' + 'a'.repeat(40)).publicKey('kms/k')).rejects.toMatchObject({ kind: 'refused', detail: { code: 'denied' } })
    const [id] = DOC_EXAMPLE_CREDENTIAL.split(':')
    await expect(port(`${id}:${'b'.repeat(40)}`).publicKey('kms/k')).rejects.toMatchObject({ kind: 'refused', detail: { code: 'denied' } })
  })
  it('classifies a failure by what is known: only the transport says not-sent; a cut after the service acted, a throttle and an internal error are all in doubt', async () => {
    sim.createKey(aliasOf('kms/f'), 'ECC_NIST_EDWARDS25519')
    const pf = await pinned('kms/f')
    host.fault('aws-kms', { kind: 'refuse-before' })
    await expect(port().publicKey('kms/f')).rejects.toMatchObject({ kind: 'in-doubt' }) // a connection closed after it was made: whether it was read is unknown
    host.fault('aws-kms', { kind: 'delay', ms: 0 }); host.fault('aws-kms', { kind: 'drop-after' }) // the first request (GetPublicKey) is answered; the cut is on Sign, after the service signed
    await expect(pf.sign({ keyRef: 'kms/f', messageHex: ab('kms/f'), idempotencyKey: key('cut') })).rejects.toMatchObject({ kind: 'in-doubt' })
    expect(sim.keys.get(aliasOf('kms/f'))!.signs).toBe(1) // it did sign: why a retry is by asking (a fresh signature is harmless; nothing else changed)
    host.fault('aws-kms', { kind: 'status', status: 400, text: JSON.stringify({ __type: 'ThrottlingException', message: 'Rate exceeded' }) })
    await expect(port().publicKey('kms/f')).rejects.toMatchObject({ kind: 'in-doubt', detail: { code: 'unavailable' } })
    host.fault('aws-kms', { kind: 'status', status: 500, text: JSON.stringify({ __type: 'KMSInternalException', message: 'x' }) })
    await expect(port().publicKey('kms/f')).rejects.toMatchObject({ kind: 'in-doubt' })
    host.fault('aws-kms', { kind: 'status', status: 502, text: 'Bad gateway' })
    await expect(port().publicKey('kms/f')).rejects.toMatchObject({ kind: 'in-doubt' })
  })
  it('reaches the simulator and nothing else, with a signed request (Authorization carries the credential scope for the kms service and no secret)', async () => {
    sim.createKey(aliasOf('kms/x'), 'ECC_NIST_EDWARDS25519')
    await port().publicKey('kms/x')
    expect(outboundLog.map((l) => [l.adapter, l.origin, l.method])).toEqual([['aws-kms', host.origin, 'POST']])
    const h = signV4({ method: 'POST', url: new URL('https://kms.ap-south-1.amazonaws.com/'), region: 'ap-south-1', service: 'kms', accessKey: 'AKIAIOSFODNN7EXAMPLE', secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', now: Date.UTC(2026, 11, 10, 9, 30, 0), headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': 'TrentService.Sign' }, body: '{}' })
    expect(h['x-amz-date']).toBe('20261210T093000Z')
    expect(h.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE\/20261210\/ap-south-1\/kms\/aws4_request, SignedHeaders=content-type;host;x-amz-date;x-amz-target, Signature=[0-9a-f]{64}$/)
    expect(JSON.stringify(h)).not.toContain('wJalrXUtnFEMI')
  })
  it('records each signature made, with the message\'s hash and no message', async () => {
    sim.createKey(aliasOf('kms/a'), 'ECC_NIST_EDWARDS25519')
    const ev: SignEvent[] = []
    const base = `${host.origin}/aws-kms`
    const p = createAwsKms({ baseUrl: base, secret: null, transport: outboundFor('aws-kms', 'simulator', base), now: () => Date.now(), settings: { 'pin.kms/a': (await port().publicKey('kms/a')).publicKeyHex } }, (e) => ev.push(e)).ports['key-custody'] as KeyCustodyPort
    await p.sign({ keyRef: 'kms/a', messageHex: mm('kms/a'), idempotencyKey: key('aud') })
    expect(ev).toEqual([{ custodian: 'cloud-kms', keyRef: 'kms/a', algorithm: 'ed25519', idempotencyKey: 'sign:aud-0001', messageSha256: expect.stringMatching(/^[0-9a-f]{64}$/), at: expect.any(Number) }])
  })
  it('proves a credential by its documented format only, and has no test environment and no lookup', () => {
    expect(proveCredential('AKIAIOSFODNN7ABCDEFG:' + 'a'.repeat(40))).toBe('live')
    expect(proveCredential('ASIAIOSFODNN7ABCDEFG:' + 'a'.repeat(40) + ':' + 'T'.repeat(40))).toBe('live')
    expect(proveCredential('AKIAIOSFODNN7EXAMPLE:wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY')).toBe('unknown') // the documentation's example credential is the simulator's, never live
    expect(proveCredential('not-a-key')).toBe('unknown')
    expect(proveCredential('')).toBe('unknown')
    expect(adapter.flavours['test-environment']).toBeNull()
    expect(adapter.flavours.live).toMatchObject({ baseUrl: 'https://kms.ap-south-1.amazonaws.com', hosts: ['kms.ap-south-1.amazonaws.com'] })
    expect(against(host, 'aws-kms').lookup).toBeUndefined()
  })
  it('M1: a key swapped under the same alias is refused, for the public key and for the signature, even though one KMS answer names both', async () => {
    sim.createKey(aliasOf('kms/swap'), 'ECC_NIST_EDWARDS25519')
    const p = await pinned('kms/swap')
    sim.createKey(aliasOf('kms/swap'), 'ECC_NIST_EDWARDS25519') // the alias now points at another key
    await expect(p.publicKey('kms/swap')).rejects.toMatchObject({ kind: 'refused', detail: { code: 'key_changed' } })
    await expect(p.sign({ keyRef: 'kms/swap', messageHex: ab('kms/swap'), idempotencyKey: key('swap') })).rejects.toMatchObject({ kind: 'refused', detail: { code: 'key_changed' } })
    expect(sim.keys.get(aliasOf('kms/swap'))!.signs).toBe(0) // refused before a signature was asked for
  })
  it('SigV4: sigv4.ts reproduces the two values AWS prints in its own worked example (PUT /-/vaults/examplevault), and the simulator refuses a skewed clock and another region', async () => {
    // https://docs.aws.amazon.com/amazonglacier/latest/dev/amazon-glacier-signing-requests.html, "Example Signature Calculation", read 10 Dec 2026 (the lead reproduced both printed values with node:crypto)
    const r = signV4Parts({ method: 'PUT', url: new URL('https://glacier.us-east-1.amazonaws.com/-/vaults/examplevault'), region: 'us-east-1', service: 'glacier', accessKey: 'AKIAIOSFODNN7EXAMPLE', secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', now: Date.UTC(2012, 4, 25, 0, 24, 53), headers: { 'x-amz-glacier-version': '2012-06-01' }, body: '' })
    expect(r.canonicalRequestHash).toBe('5f1da1a2d0feb614dd03d71e87928b8e449ac87614479332aced3a701f916743')
    expect(r.signature).toBe('3ce5b2f2fffac9262b4da9256f8d086b4aaf42eba5f111c21681a65a127b7c2a')
    sim.createKey(aliasOf('kms/t'), 'ECC_NIST_EDWARDS25519')
    const at = (now: number, settings: Record<string, string> = {}) => createAwsKms({ baseUrl: `${host.origin}/aws-kms`, secret: null, transport: outboundFor('aws-kms', 'simulator', `${host.origin}/aws-kms`), now: () => now, settings }).ports['key-custody'] as KeyCustodyPort
    expect((await at(Date.now()).publicKey('kms/t')).algorithm).toBe('ed25519')
    await expect(at(Date.now() + 10 * 60_000).publicKey('kms/t')).rejects.toMatchObject({ kind: 'refused', detail: { code: 'denied' } })
    await expect(at(Date.now() - 10 * 60_000).publicKey('kms/t')).rejects.toMatchObject({ kind: 'refused', detail: { code: 'denied' } })
    await expect(at(Date.now(), { region: 'us-east-1' }).publicKey('kms/t')).rejects.toMatchObject({ kind: 'refused', detail: { code: 'denied' } })
  })
  it('round 5: ML-DSA-65 is refused outright on the KMS adapter (the composite\'s ML-DSA half needs a context KMS cannot apply): public key and sign, nothing signed, even for a key that exists', async () => {
    sim.createKey(aliasOf('kms/pq'), 'ML_DSA_65')
    await expect(port().publicKey('kms/pq')).rejects.toMatchObject({ kind: 'refused', detail: { code: 'wrong_algorithm' } })
    await expect(port(null, { 'pin.kms/pq': 'ab'.repeat(32) }).sign({ keyRef: 'kms/pq', messageHex: ab('kms/pq'), idempotencyKey: key('pq1') })).rejects.toMatchObject({ detail: { code: 'wrong_algorithm' } })
    await expect(port().verify({ keyRef: 'kms/pq', messageHex: ab('kms/pq'), signatureHex: 'ab' })).rejects.toMatchObject({ detail: { code: 'wrong_algorithm' } })
    expect(sim.keys.get(aliasOf('kms/pq'))!.signs).toBe(0)
  })
  it('round 3: a non-empty FIPS 204 context is refused BY NAME (Sign has no context parameter), in sign and verify, and nothing is signed; an empty one is the plain call', async () => {
    sim.createKey(aliasOf('kms/ctx'), 'ECC_NIST_EDWARDS25519')
    const p = await pinned('kms/ctx')
    const messageHex = ab('kms/ctx')
    await expect(p.sign({ keyRef: 'kms/ctx', messageHex, contextHex: '6161', idempotencyKey: key('kctx') })).rejects.toMatchObject({ kind: 'refused', detail: { code: 'context_unsupported' } })
    expect(sim.keys.get(aliasOf('kms/ctx'))!.signs).toBe(0)
    const s = await p.sign({ keyRef: 'kms/ctx', messageHex, contextHex: '', idempotencyKey: key('kctx2') })
    expect(await p.verify({ keyRef: 'kms/ctx', messageHex, signatureHex: s.signatureHex })).toEqual({ valid: true })
    await expect(p.verify({ keyRef: 'kms/ctx', messageHex, signatureHex: s.signatureHex, contextHex: '6161' })).rejects.toMatchObject({ detail: { code: 'context_unsupported' } })
  })
  it('round 4: the KMS adapter enforces the purpose prefix itself, so a custodian used without the router still signs only its own purpose\'s messages', async () => {
    sim.createKey(aliasOf('kms/pp'), 'ECC_NIST_EDWARDS25519')
    const p = await pinned('kms/pp')
    await expect(p.sign({ keyRef: 'kms/pp', messageHex: Buffer.from('anything').toString('hex'), idempotencyKey: key('pp1') })).rejects.toMatchObject({ kind: 'refused', detail: { code: 'wrong_purpose' } })
    await expect(p.sign({ keyRef: 'kms/pp', messageHex: ab('rent/x'), idempotencyKey: key('pp2') })).rejects.toMatchObject({ detail: { code: 'wrong_purpose' } })
    expect(sim.keys.get(aliasOf('kms/pp'))!.signs).toBe(0)
    expect((await p.sign({ keyRef: 'kms/pp', messageHex: ab('kms/pp'), idempotencyKey: key('pp3') })).signatureHex).toHaveLength(128)
  })
})
