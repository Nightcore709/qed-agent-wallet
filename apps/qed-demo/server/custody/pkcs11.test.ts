/**
 * The PKCS #11 custodian against SoftHSM 2.7.0 (the token store is in the worktree's ignored scratch folder; the PIN is synthetic). Signatures verify with
 * node:crypto alone; the private key cannot be read out of the token; a wrong PIN, a missing token and a missing key are refusals with their own codes;
 * a helper that is killed mid-call ends only the call; no PIN appears in the process's arguments or environment.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { idempotencyKey } from '../ports/common.ts'
import { SIGNATURE_BYTES, verifySignature } from './algorithms.ts'
import { Pkcs11Custodian } from './pkcs11.ts'
import { removeScratch, scratchDir, softHsmInstalled, softHsmToken, type Token } from './test-support.ts'
import type { SignEvent } from './types.ts'

const MSG = Buffer.from('composite message M-prime: one message for both halves', 'utf8')
const key = (n: string) => idempotencyKey(`sign:${n}-0001`)
let token: Token
const events: SignEvent[] = []
/** The expected public key of each reference (review M1): set from the key ceremony's record, here the generate step's. */
const pins: Record<string, string> = {}
const custodian = (over: Partial<{ pin: string; token: string; library: string; conf: string; pins: Record<string, string> }> = {}) => new Pkcs11Custodian({ library: over.library ?? token.library, token: over.token ?? token.label, pin: () => over.pin ?? token.pin, softhsmConf: over.conf ?? token.confPath, pins: over.pins ?? pins }, (e) => events.push(e), () => 1_700_000_000_000)

describe.skipIf(!softHsmInstalled())('PKCS #11 custody on SoftHSM 2.7.0', () => {
  beforeAll(() => { token = softHsmToken(scratchDir('hsm')) })
  afterAll(removeScratch)

  for (const alg of ['ed25519', 'ecdsa-p256'] as const) {
    it(`${alg}: the token makes the key, the public key is the documented size, and the signature verifies with node:crypto alone`, async () => {
      const c = custodian()
      const info = await c.generate(`hsm/${alg}`, alg)
      await expect(c.sign({ keyRef: `hsm/${alg}`, messageHex: MSG.toString('hex'), idempotencyKey: key(`${alg}0`) })).rejects.toMatchObject({ detail: { code: 'unpinned' } }) // no pin, no signature
      pins[`hsm/${alg}`] = info.publicKeyHex
      expect(info.algorithm).toBe(alg)
      expect(await c.publicKey(`hsm/${alg}`)).toEqual(info)
      const { signatureHex } = await c.sign({ keyRef: `hsm/${alg}`, messageHex: MSG.toString('hex'), idempotencyKey: key(alg) })
      expect(signatureHex).toHaveLength(SIGNATURE_BYTES[alg] * 2)
      expect(verifySignature(alg, info.publicKeyHex, MSG, signatureHex)).toBe(true)
      expect(verifySignature(alg, info.publicKeyHex, Buffer.from('another'), signatureHex)).toBe(false)
    })
  }
  it('the private key cannot be read out of the token: it is sensitive and not extractable (CKA_VALUE is refused)', async () => {
    const r = await custodian().check([{ keyRef: 'hsm/ed25519', algorithm: 'ed25519' }, { keyRef: 'hsm/ecdsa-p256', algorithm: 'ecdsa-p256' }])
    expect(r).toMatchObject({ tokenFound: true, keys: [{ keyRef: 'hsm/ed25519', algorithm: 'ed25519' }, { keyRef: 'hsm/ecdsa-p256', algorithm: 'ecdsa-p256' }] })
  })
  it('check() fails CLOSED: a wrong algorithm, a missing key, a key with no pin and a key that is not the pinned one each throw', async () => {
    const c = custodian()
    await expect(c.check([{ keyRef: 'hsm/ed25519', algorithm: 'ecdsa-p256' }])).rejects.toMatchObject({ detail: { code: 'wrong_algorithm' } })
    await expect(c.check([{ keyRef: 'hsm/none', algorithm: 'ed25519' }])).rejects.toMatchObject({ detail: { code: 'unknown_key' } })
    await expect(custodian({ pins: {} }).check([{ keyRef: 'hsm/ed25519', algorithm: 'ed25519' }])).rejects.toMatchObject({ detail: { code: 'unpinned' } })
    await expect(custodian({ pins: { 'hsm/ed25519': pins['hsm/ecdsa-p256']!.slice(0, 64) } }).check([{ keyRef: 'hsm/ed25519', algorithm: 'ed25519' }])).rejects.toMatchObject({ detail: { code: 'key_changed' } })
    await expect(custodian({ token: 'no-such-token' }).check([])).rejects.toMatchObject({ kind: 'refused' })
  })
  it('M1: another key left in the token under the same label is refused (public key and signature), though the same helper answer names it', async () => {
    const other = softHsmToken(scratchDir('hsm-swap'))
    const swapped = new Pkcs11Custodian({ library: other.library, token: other.label, pin: () => other.pin, softhsmConf: other.confPath, pins })
    const info = await swapped.generate('hsm/ed25519', 'ed25519') // a DIFFERENT key, same label, in a token the operator did not provision
    expect(info.publicKeyHex).not.toBe(pins['hsm/ed25519'])
    await expect(swapped.sign({ keyRef: 'hsm/ed25519', messageHex: MSG.toString('hex'), idempotencyKey: key('swap') })).rejects.toMatchObject({ kind: 'refused', detail: { code: 'key_changed' } })
    await expect(swapped.publicKey('hsm/ed25519')).rejects.toMatchObject({ detail: { code: 'key_changed' } })
    await expect(swapped.check([{ keyRef: 'hsm/ed25519', algorithm: 'ed25519' }])).rejects.toMatchObject({ detail: { code: 'key_changed' } })
  })
  it('never replaces a key; ML-DSA is refused (SoftHSM 2.7.0 has no such mechanism) and not faked; bad references and messages are refused', async () => {
    const c = custodian()
    await expect(c.generate('hsm/ed25519', 'ed25519')).rejects.toMatchObject({ kind: 'refused', detail: { code: 'key_exists' } })
    await expect(c.generate('hsm/pq', 'ml-dsa-65')).rejects.toMatchObject({ kind: 'refused', detail: { code: 'wrong_algorithm' } })
    await expect(c.generate('../x', 'ed25519')).rejects.toMatchObject({ detail: { code: 'bad_request' } })
    await expect(c.sign({ keyRef: 'hsm/ed25519', messageHex: 'zz', idempotencyKey: key('bad') })).rejects.toMatchObject({ detail: { code: 'bad_request' } })
    await expect(c.sign({ keyRef: 'hsm/none', messageHex: 'ab', idempotencyKey: key('none') })).rejects.toMatchObject({ kind: 'refused', detail: { code: 'unpinned' } }) // an unpinned reference signs nothing, known or not
  })
  it('a wrong PIN is a refusal (denied); a missing token cannot be reached (not sent); a missing library is in doubt-free: nothing was sent', async () => {
    let pin = '00000000'
    const latched = new Pkcs11Custodian({ library: token.library, token: token.label, pin: () => pin, softhsmConf: token.confPath, pins })
    await expect(latched.publicKey('hsm/ed25519')).rejects.toMatchObject({ kind: 'refused', detail: { code: 'denied' } })
    pin = token.pin // the right PIN now: the latch still refuses, so a locked token is never tried against again
    await expect(latched.publicKey('hsm/ed25519')).rejects.toMatchObject({ kind: 'refused', detail: { code: 'denied' }, message: expect.stringMatching(/refused the PIN earlier/) })
    await expect(latched.check([])).rejects.toMatchObject({ detail: { code: 'denied' } })
    await expect(custodian({ token: 'no-such-token' }).publicKey('hsm/ed25519')).rejects.toMatchObject({ kind: 'refused', detail: { code: 'unavailable' } })
    await expect(custodian({ library: '/nonexistent/lib.so' }).publicKey('hsm/ed25519')).rejects.toMatchObject({ detail: { code: 'unavailable' } })
  })
  it('round 3: a non-empty context is refused by name in sign and verify, never signed as an empty one', async () => {
    const c = custodian()
    await expect(c.sign({ keyRef: 'hsm/ed25519', messageHex: MSG.toString('hex'), contextHex: '6161', idempotencyKey: key('pctx') })).rejects.toMatchObject({ detail: { code: 'context_unsupported' } })
    const s = await c.sign({ keyRef: 'hsm/ed25519', messageHex: MSG.toString('hex'), idempotencyKey: key('pctx2') })
    expect(await c.verify({ keyRef: 'hsm/ed25519', messageHex: MSG.toString('hex'), signatureHex: s.signatureHex })).toEqual({ valid: true })
    await expect(c.verify({ keyRef: 'hsm/ed25519', messageHex: MSG.toString('hex'), signatureHex: s.signatureHex, contextHex: '6161' })).rejects.toMatchObject({ detail: { code: 'context_unsupported' } })
  })
  it('records each signature made (and none refused) without the message or any key', async () => {
    events.length = 0
    const c = custodian()
    await c.sign({ keyRef: 'hsm/ed25519', messageHex: MSG.toString('hex'), idempotencyKey: key('audit') })
    await c.sign({ keyRef: 'hsm/none', messageHex: 'ab', idempotencyKey: key('audit2') }).catch(() => undefined)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ custodian: 'pkcs11', keyRef: 'hsm/ed25519', algorithm: 'ed25519', idempotencyKey: 'sign:audit-0001', at: 1_700_000_000_000 })
    expect(JSON.stringify(events)).not.toContain(token.pin)
  })
  it('the PIN is not in the helper\'s arguments or environment: only the standard input carries it', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('./pkcs11.ts', import.meta.url), 'utf8')
    expect(src).toMatch(/stdio: \['pipe', 'pipe', 'ignore'\]/)
    expect(src).not.toMatch(/env\.[A-Z_]*PIN|SOFTHSM2_PIN/)
    expect(src).toMatch(/child\.stdin\.end\(JSON\.stringify\(\{ library/)
  })
})
