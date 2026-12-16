/**
 * The web push adapter behind the Message port: RFC 8291 Appendix A's own intermediate values reproduce byte for byte, the simulator (which decrypts as the
 * user agent, with its own code) reads what the adapter sent, the VAPID token is what RFC 8292 requires, and the classification rule holds. No real push is sent.
 */
import { createECDH } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { idempotencyKey } from '../ports/common.ts'
import type { MessagePort } from '../ports/message.ts'
import type { SimHost } from '../../sim/host.ts'
import type { WebPushSim } from '../../sim/web-push/index.ts'
import { adapter, createWebPush, custodySigner, encryptPayload, JWT_HEADER, MAX_TO, setVapidSigner, VAPID_PURPOSE, vapidClaimsValidator } from './web-push/index.ts'
import { PinStore } from '../custody/pin-store.ts'
import { CustodyRouter } from '../custody/router.ts'
import { SealedFileCustodian } from '../custody/sealed-file.ts'
import { removeScratch, scratchDir, walletKeyring } from '../custody/test-support.ts'
import { outboundLog } from './outbound.ts'
import { against, simHostWithAll } from './test-support.ts'

let host: SimHost
let sim: WebPushSim
beforeAll(async () => { host = await simHostWithAll(); sim = host.provider<WebPushSim>('web-push') })
afterAll(async () => { setVapidSigner(null); removeScratch(); await host.close() })
beforeEach(() => { host.reset(); outboundLog.length = 0 })

const b = (s: string): Buffer => Buffer.from(s.replace(/\s+/g, ''), 'base64url')
const push = (n: string, to: string) => ({ channel: 'push' as const, to, subject: 'Payment due', body: 'Your rent is due tomorrow.', purpose: 'test', idempotencyKey: idempotencyKey(`msg:${n}-00000001`) })
const port = (secret: string | null = null): MessagePort => against(host, 'web-push', { secret, settings: { subject: 'mailto:alerts@example.com' } }).ports.message as MessagePort

describe('RFC 8291 encryption (the RFC\'s own Appendix A values)', () => {
  it('reproduces the 86-byte header and the ciphertext of the RFC\'s example byte for byte', () => {
    const asEcdh = createECDH('prime256v1'); asEcdh.setPrivateKey(b('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'))
    expect(asEcdh.getPublicKey().equals(b('BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8'))).toBe(true)
    const out = encryptPayload({ plaintext: b('V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24'), uaPublic: b('BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4'), authSecret: b('BTBZMqHH6r4Tts7J_aSIgg'), asKey: { ecdh: asEcdh }, salt: b('DGv6ra1nlYgDCS1FRnbzlw') })
    expect(out.subarray(0, 86).equals(b('DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8'))).toBe(true)
    expect(out.subarray(86).equals(b('8pfeW0KbunFT06SuDKoJH9Ql87S1QUrd irN6GcG7sFz1y1sqLgVi1VhjVkHsUoEs bI_0LpXMuGvnzQ'))).toBe(true)
  })
  it('refuses a malformed user-agent key, a wrong-size secret and a payload over the 4,096-byte record', () => {
    const ok = createECDH('prime256v1'); ok.generateKeys()
    expect(() => encryptPayload({ plaintext: Buffer.from('x'), uaPublic: Buffer.alloc(65), authSecret: Buffer.alloc(16) })).toThrow()
    expect(() => encryptPayload({ plaintext: Buffer.from('x'), uaPublic: ok.getPublicKey(), authSecret: Buffer.alloc(15) })).toThrow()
    expect(() => encryptPayload({ plaintext: Buffer.alloc(3994), uaPublic: ok.getPublicKey(), authSecret: Buffer.alloc(16) })).toThrow()
  })
})

describe('web push behind the Message port', () => {
  it('sends an encrypted message with TTL and a VAPID token; the simulated browser decrypts exactly what was sent; the Location is the provider ref', async () => {
    const { json, sub } = sim.subscribe(host.origin)
    const r = await port().send(push('a', json))
    expect(r.providerRef).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/web-push\/message\/[0-9a-f]{24}$/)
    expect(sub.received).toHaveLength(1)
    expect(JSON.parse(sub.received[0]!.plaintext.toString('utf8'))).toEqual({ title: 'Payment due', body: 'Your rent is due tomorrow.', purpose: 'test' })
    expect(sub.received[0]!.ttl).toBe(3600)
    expect(outboundLog.map((l) => [l.adapter, l.method])).toEqual([['web-push', 'POST']])
  })
  it('a wrong VAPID key against a restricted subscription is refused (403), a gone subscription is refused for good (410 and 404), and nothing is delivered', async () => {
    const restricted = sim.subscribe(host.origin, { restrictedTo: 'BA1Hxzyi1RUM1b5wjxsn7nGxAszw2u61m164i3MrAIxHF6YK5h4SDYic-dRuU_RCPCfA5aq9ojSwk5Y2EmClBPs' })
    await expect(port().send(push('b', restricted.json))).rejects.toMatchObject({ kind: 'refused', detail: { status: 403 } })
    const gone = sim.subscribe(host.origin); gone.sub.gone = true
    await expect(port().send(push('c', gone.json))).rejects.toMatchObject({ kind: 'refused', detail: { status: 410, code: 'gone' } })
    sim.subs.clear()
    await expect(port().send(push('d', gone.json))).rejects.toMatchObject({ kind: 'refused', detail: { status: 404 } })
    expect(restricted.sub.received).toHaveLength(0)
  })
  it('refuses, before anything leaves, a channel that is not push, a subscription that is not one, keys of the wrong size, a credential in the address, and an endpoint on a host QED may not reach', async () => {
    const { json } = sim.subscribe(host.origin)
    await expect(port().send({ ...push('e', json), channel: 'sms' })).rejects.toMatchObject({ kind: 'refused' })
    await expect(port().send(push('f', 'not json'))).rejects.toMatchObject({ kind: 'refused' })
    const j = JSON.parse(json)
    await expect(port().send(push('g', JSON.stringify({ ...j, keys: { p256dh: 'AAAA', auth: j.keys.auth } })))).rejects.toMatchObject({ kind: 'refused' })
    await expect(port().send(push('h', JSON.stringify({ ...j, endpoint: `http://u:p@127.0.0.1:${host.port}/web-push/push/x` })))).rejects.toMatchObject({ kind: 'refused' })
    await expect(port().send(push('i', JSON.stringify({ ...j, endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/abc' })))).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/not one QED may reach/) })
    expect(outboundLog).toHaveLength(0)
  })
  it('timeouts, cuts, 408 409 425 429 and 5xx are in doubt, and so is a 201 without a Location', async () => {
    const { json, sub } = sim.subscribe(host.origin)
    host.fault('web-push', { kind: 'drop-after' })
    await expect(port().send(push('j', json))).rejects.toMatchObject({ kind: 'in-doubt' })
    expect(sub.received).toHaveLength(1)
    for (const status of [408, 409, 425, 429, 500, 503]) { host.fault('web-push', { kind: 'status', status, text: '' }); await expect(port().send(push(`s${status}`, json))).rejects.toMatchObject({ kind: 'in-doubt', detail: { status } }) }
    host.fault('web-push', { kind: 'status', status: 201, text: '' })
    await expect(port().send(push('noloc', json))).rejects.toMatchObject({ kind: 'in-doubt' })
    expect(sub.received).toHaveLength(1)
  })
  it('has no lookup, no idempotency and no test environment; proves a VAPID key by its documented size only', async () => {
    await expect(port().lookup('msg:x-00000001')).rejects.toMatchObject({ kind: 'in-doubt' })
    expect(adapter.abilities).toMatchObject({ lookupByReference: false, idempotency: { supported: false }, webhooks: false })
    expect(adapter.flavours['test-environment']).toBeNull()
    expect(adapter.proveCredential).toBeUndefined() // no credential exists to prove: the signing key is in custody
    expect(adapter.flavours.live).toMatchObject({ credential: 'none' })
  })

  it('M2: the VAPID signature is made by key custody (the router, a sealed-file key, purpose `vapid`): the adapter holds no private key, the simulator accepts the token, and a live adapter with no signer refuses', async () => {
    const root = scratchDir('vapid')
    const file = new SealedFileCustodian({ dir: `${root}/custody`, sealer: walletKeyring(root), pins: PinStore.memory() })
    const info = await file.generate('vapid/web-push', 'ecdsa-p256')
    const router = new CustodyRouter([{ keyRef: 'vapid/web-push', algorithm: 'ecdsa-p256', publicKeyHex: info.publicKeyHex, custodian: file }], { purposes: VAPID_PURPOSE })
    setVapidSigner(custodySigner(router, 'vapid/web-push'))
    try {
      const { json, sub } = sim.subscribe(host.origin)
      await port().send(push('m2', json))
      expect(sub.received).toHaveLength(1)
      // the key that signed is the custody key: a subscription restricted to its public key accepts the token
      const pinnedSub = sim.subscribe(host.origin, { restrictedTo: Buffer.from(info.publicKeyHex, 'hex').toString('base64url') })
      await port().send(push('m2b', pinnedSub.json))
      expect(pinnedSub.sub.received).toHaveLength(1)
      // custody's purpose check: the key signs a JWT body and nothing else
      await expect(router.sign({ keyRef: 'vapid/web-push', messageHex: Buffer.from('something else').toString('hex'), idempotencyKey: idempotencyKey('vapid:other-0001') })).rejects.toMatchObject({ detail: { code: 'wrong_purpose' } })
    } finally { setVapidSigner(null) }
    const live = createWebPush({ baseUrl: 'https://fcm.googleapis.com', secret: null, transport: fetch, now: Date.now, settings: {} })
    await expect((live.ports.message as MessagePort).send(push('m2c', '{}'))).rejects.toMatchObject({ kind: 'refused', detail: { code: 'no_signer' } })
    const src = (await import('node:fs')).readFileSync(new URL('./web-push/index.ts', import.meta.url), 'utf8')
    expect(src).not.toMatch(/ctx\.secret|setPrivateKey\(/)
  })
  it('a recipient longer than the limit is refused before anything is built or sent', async () => {
    await expect(port().send(push('big', 'x'.repeat(MAX_TO + 1)))).rejects.toMatchObject({ kind: 'refused' })
    expect(outboundLog).toHaveLength(0)
  })

  it('round 3: custody checks the VAPID CLAIMS before signing: aud on the push origin set, exp within 24 hours, sub the configured one', async () => {
    const root = scratchDir('vapid-claims')
    const file = new SealedFileCustodian({ dir: `${root}/custody`, sealer: walletKeyring(root), pins: PinStore.memory() })
    const info = await file.generate('vapid/web-push', 'ecdsa-p256')
    const now = 1_800_000_000_000
    const router = new CustodyRouter([{ keyRef: 'vapid/web-push', algorithm: 'ecdsa-p256', publicKeyHex: info.publicKeyHex, custodian: file }], { purposes: VAPID_PURPOSE, validators: { vapid: vapidClaimsValidator({ audiences: new Set(['https://fcm.googleapis.com']), subject: 'mailto:alerts@example.com', now: () => now }) } })
    const jwt = (c: Record<string, unknown>): string => Buffer.from(`${JWT_HEADER}.${Buffer.from(JSON.stringify(c)).toString('base64url')}`).toString('hex')
    const ok = { aud: 'https://fcm.googleapis.com', exp: Math.floor(now / 1000) + 12 * 3600, sub: 'mailto:alerts@example.com' }
    const sign = (c: Record<string, unknown>, n: string) => router.sign({ keyRef: 'vapid/web-push', messageHex: jwt(c), idempotencyKey: idempotencyKey(`vapid:claims-${n}-0001`) })
    expect((await sign(ok, 'ok')).signatureHex).toHaveLength(128)
    await expect(sign({ ...ok, aud: 'https://evil.example' }, 'aud')).rejects.toMatchObject({ detail: { code: 'wrong_purpose' } })
    await expect(sign({ ...ok, exp: Math.floor(now / 1000) + 25 * 3600 }, 'exp')).rejects.toMatchObject({ detail: { code: 'wrong_purpose' } })
    await expect(sign({ ...ok, exp: Math.floor(now / 1000) - 5 }, 'past')).rejects.toMatchObject({ detail: { code: 'wrong_purpose' } })
    await expect(sign({ ...ok, sub: 'mailto:other@example.com' }, 'sub')).rejects.toMatchObject({ detail: { code: 'wrong_purpose' } })
    await expect(sign({ aud: ok.aud, exp: ok.exp }, 'nosub')).rejects.toMatchObject({ detail: { code: 'wrong_purpose' } })
    await expect(router.sign({ keyRef: 'vapid/web-push', messageHex: Buffer.from(`${JWT_HEADER}.!!notjson`).toString('hex'), idempotencyKey: idempotencyKey('vapid:claims-junk-0001') })).rejects.toMatchObject({ detail: { code: 'wrong_purpose' } })
  })
})
