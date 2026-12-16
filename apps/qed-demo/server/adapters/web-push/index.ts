/**
 * Web push behind the Message port (R17 CUSTODY lane; ADR-3 section 2, "web push"). Not a company's API: three IETF standards, read 10 Dec 2026 from
 * https://www.rfc-editor.org:
 *   RFC 8030 Generic Event Delivery Using HTTP Push (POST to the subscription's push resource; the TTL header MUST be present; Urgency and Topic optional;
 *            "201 (Created)": the message was accepted and the Location header names it, "This does not indicate that the message was delivered"; 410 Gone for a
 *            message the user agent never acknowledged; 413 only above 4,096 bytes; 429 may reject)
 *   RFC 8291 Message Encryption for Web Push (aes128gcm: ECDH P-256 with the user agent's key, HKDF-SHA-256 with the 16-byte authentication secret and
 *            key_info = "WebPush: info" || 0 || ua_public || as_public, the record of RFC 8188 with a 0x02 padding delimiter; Appendix A's intermediate values are the
 *            test vector in the contract test)
 *   RFC 8292 VAPID (Authorization: `vapid t=<JWT>, k=<application server public key>`; JWT ES256 with aud = the push resource's origin, exp at most 24 hours ahead, sub)
 * A subscription is JSON in the Message request's `to`: {"endpoint": "https://...", "keys": {"p256dh": "<base64url>", "auth": "<base64url>"}} (the browser's
 * PushSubscription.toJSON()). The push service is whichever host the browser named (FCM for Chrome, Mozilla autopush, Apple): there is no QED account at any of them,
 * so there is no test environment and no provider credential: QED's own VAPID key (a P-256 key) is held by key custody and signs through it (see `VapidSigner`);
 * it is never given to this adapter.
 *
 * LIMIT, said plainly: the shared transport allows one origin per flavour, so live reaches the one in `live.baseUrl` (FCM). Mozilla's and Apple's push hosts need the
 * egress door to allow a set of origins per flavour (a change in the adapters framework, not made here); a subscription for another host is REFUSED, not sent.
 * No idempotency, no lookup by reference (a push message has no reference we can ask by), no webhook (RFC 8030's receipts are not used): `lookupByReference` false.
 *
 * Failure classification (lead's rule of 10 Dec): only the shared transport says "not sent"; 404 and 410 (the subscription is gone) and 400, 401, 403, 413 are
 * refused (final); 408, 409, 425, 429, 5xx and a 201 without a Location are in doubt.
 */
import { createCipheriv, createECDH, createHmac, createPrivateKey, randomBytes, sign as nodeSign } from 'node:crypto'
import { CallFailure, idempotencyKey, type Abilities, type Keyed } from '../../ports/common.ts'
import type { KeyCustodyPort } from '../../ports/key-custody.ts'
import type { MessagePort, MessageReceipt, MessageRecord, MessageRequest } from '../../ports/message.ts'
import { custodyFailure } from '../../custody/types.ts'
import { OutboundRefused } from '../outbound.ts'
import { transportFailure } from '../http.ts'
import type { AdapterContext, AdapterModule } from '../types.ts'

export const FCM_HOST = 'fcm.googleapis.com'
export const MAX_PLAINTEXT = 3993 // RFC 8291 section 4: a 4,096-byte record less 86 bytes of header... less the delimiter and tag; the largest plaintext a push service must accept
export const DEFAULT_TTL_S = 3600
const b64u = (b: Buffer | Uint8Array): string => Buffer.from(b).toString('base64url')

export const abilities: Abilities = {
  lookupByReference: false, idempotency: { supported: false, windowMs: null }, refunds: false, partFills: false, webhooks: false, statements: false, retentionMs: null,
  source: [
    { url: 'https://www.rfc-editor.org/rfc/rfc8030', readOn: '2026-12-10' },
    { url: 'https://www.rfc-editor.org/rfc/rfc8291', readOn: '2026-12-10' },
    { url: 'https://www.rfc-editor.org/rfc/rfc8292', readOn: '2026-12-10' },
  ],
}
/**
 * The VAPID signing key is QED's own and it NEVER enters this adapter's process memory in live: the ES256 signature over the JWT is made by key custody (round 2, review M2),
 * through a `VapidSigner` the worker registers at start (`setVapidSigner(custodySigner(custody, 'vapid/web-push'))`). The adapter has no credential (`live.credential: 'none'`),
 * so no secret is handed to it at all. Only the SIMULATOR flavour (loopback) may run without a registered signer, with a throw-away key made in memory for that run.
 * A custody key for it is an `ecdsa-p256` reference whose purpose is `vapid`: it signs only messages that begin with the JWT header (`VAPID_PURPOSE`, below).
 */
export interface VapidSigner { publicKey(): Promise<Buffer>; sign(message: Buffer): Promise<Buffer> }
export const JWT_HEADER = b64u(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })))
/** The purpose prefix for custody's purpose check: a `vapid/...` reference signs only `<JWT header>.<claims>`. */
export const VAPID_PURPOSE: Readonly<Record<string, Uint8Array>> = { vapid: Buffer.from(`${JWT_HEADER}.`) }
/**
 * Round 3: the prefix binds only the JWT header, so custody also checks the CLAIMS before it signs: `aud` is on the push origin set, `exp` is in the future and within
 * RFC 8292's 24 hours, `sub` is the configured one, and there is nothing else to say. Give it to the router: `validators: { vapid: vapidClaimsValidator(...) }`.
 */
export function vapidClaimsValidator(o: { audiences: ReadonlySet<string>; subject: string; now: () => number }): (keyRef: string, message: Buffer) => void {
  const refuse = (why: string): never => { throw custodyFailure('refused', 'wrong_purpose', `A VAPID token is not signed: ${why}.`) }
  return (_keyRef, message) => {
    const parts = message.toString('utf8').split('.')
    if (parts.length !== 2 || parts[0] !== JWT_HEADER) return refuse('it is not a JWT header and claims')
    let c: { aud?: unknown; exp?: unknown; sub?: unknown }
    try { c = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')) as typeof c } catch { return refuse('the claims are not JSON') }
    if (typeof c !== 'object' || c === null || Array.isArray(c)) return refuse('the claims are not an object')
    const nowS = Math.floor(o.now() / 1000)
    if (typeof c.aud !== 'string' || !o.audiences.has(c.aud)) return refuse('the audience is not a push service QED may reach')
    if (typeof c.exp !== 'number' || !Number.isInteger(c.exp) || c.exp <= nowS || c.exp > nowS + 24 * 3600) return refuse('the expiry is not within the next 24 hours')
    if (c.sub !== o.subject) return refuse('the subject is not the configured one')
    if (Object.keys(c).some((k) => !['aud', 'exp', 'sub'].includes(k))) return refuse('the claims carry more than aud, exp and sub')
  }
}
export function custodySigner(custody: KeyCustodyPort, keyRef: string): VapidSigner {
  return {
    async publicKey() { const k = await custody.publicKey(keyRef); if (k.algorithm !== 'ecdsa-p256') throw new CallFailure('refused', 'The VAPID key must be an ECDSA P-256 key.'); return Buffer.from(k.publicKeyHex, 'hex') },
    async sign(m) { return Buffer.from((await custody.sign({ keyRef, messageHex: m.toString('hex'), idempotencyKey: idempotencyKey(`vapid:${randomBytes(12).toString('hex')}`) })).signatureHex, 'hex') },
  }
}
let registered: VapidSigner | null = null
export function setVapidSigner(s: VapidSigner | null): void { registered = s }
function ephemeralSigner(): VapidSigner {
  const e = createECDH('prime256v1'); e.generateKeys()
  const pub = e.getPublicKey()
  const key = createPrivateKey({ key: { kty: 'EC', crv: 'P-256', d: b64u(e.getPrivateKey()), x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33)) }, format: 'jwk' })
  return { publicKey: async () => pub, sign: async (m) => nodeSign('sha256', m, { key, dsaEncoding: 'ieee-p1363' }) }
}

const hmac = (key: Buffer, data: Buffer): Buffer => createHmac('sha256', key).update(data).digest()
/** RFC 8291 + RFC 8188: the `aes128gcm` body for one push message. `salt` and the application server key are injectable only so the RFC's own vector can be tested. */
export function encryptPayload(o: { plaintext: Buffer; uaPublic: Buffer; authSecret: Buffer; asKey?: { ecdh: ReturnType<typeof createECDH> }; salt?: Buffer; recordSize?: number }): Buffer {
  if (o.uaPublic.length !== 65 || o.uaPublic[0] !== 4) throw new Error('The user agent key is not an uncompressed P-256 point.')
  if (o.authSecret.length !== 16) throw new Error('The authentication secret is 16 bytes.')
  if (o.plaintext.length > MAX_PLAINTEXT) throw new Error(`A push payload is at most ${MAX_PLAINTEXT} bytes.`)
  const ecdh = o.asKey?.ecdh ?? (() => { const e = createECDH('prime256v1'); e.generateKeys(); return e })()
  const asPublic = ecdh.getPublicKey()
  const salt = o.salt ?? randomBytes(16)
  const rs = o.recordSize ?? 4096
  const secret = ecdh.computeSecret(o.uaPublic)
  const prkKey = hmac(o.authSecret, secret)
  const ikm = hmac(prkKey, Buffer.concat([Buffer.from('WebPush: info\0'), o.uaPublic, asPublic, Buffer.from([1])]))
  const prk = hmac(salt, ikm)
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16)
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12)
  const c = createCipheriv('aes-128-gcm', cek, nonce)
  const body = Buffer.concat([c.update(Buffer.concat([o.plaintext, Buffer.from([2])])), c.final(), c.getAuthTag()])
  const head = Buffer.alloc(21); salt.copy(head, 0); head.writeUInt32BE(rs, 16); head[20] = asPublic.length
  return Buffer.concat([head, asPublic, body])
}

/** The VAPID JWT (RFC 8292): ES256 over base64url(header).base64url(claims); the signature is r then s (JWS form). */
export async function vapidHeader(o: { signer: VapidSigner; endpoint: URL; subject: string; now: number }): Promise<string> {
  const head = JWT_HEADER
  const claims = b64u(Buffer.from(JSON.stringify({ aud: o.endpoint.origin, exp: Math.floor(o.now / 1000) + 12 * 3600, sub: o.subject })))
  const sig = await o.signer.sign(Buffer.from(`${head}.${claims}`))
  return `vapid t=${head}.${claims}.${b64u(sig)}, k=${b64u(await o.signer.publicKey())}`
}

interface Subscription { endpoint: URL; p256dh: Buffer; auth: Buffer }
function parseSubscription(to: string): Subscription {
  let j: { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }
  try { j = JSON.parse(to) as typeof j } catch { throw new CallFailure('refused', 'A push recipient is the browser\'s subscription as JSON.') }
  if (typeof j.endpoint !== 'string' || typeof j.keys?.p256dh !== 'string' || typeof j.keys?.auth !== 'string') throw new CallFailure('refused', 'The subscription needs an endpoint and the p256dh and auth keys.')
  let endpoint: URL
  try { endpoint = new URL(j.endpoint) } catch { throw new CallFailure('refused', 'The subscription\'s endpoint is not an address.') }
  const p256dh = Buffer.from(j.keys.p256dh, 'base64url'), auth = Buffer.from(j.keys.auth, 'base64url')
  if (p256dh.length !== 65 || p256dh[0] !== 4 || auth.length !== 16) throw new CallFailure('refused', 'The subscription\'s keys are not a P-256 point and a 16-byte secret.')
  if (endpoint.username || endpoint.password) throw new CallFailure('refused', 'A push endpoint carries no credential in its address.')
  return { endpoint, p256dh, auth }
}

export const MAX_TO = 4096
export function createWebPush(ctx: AdapterContext) {
  const loopback = /^http:\/\/(127\.0\.0\.1|\[::1\]|localhost)(:|\/|$)/.test(ctx.baseUrl)
  const signer = registered ?? (loopback ? ephemeralSigner() : null)
  const subject = ctx.settings.subject ?? 'mailto:alerts@example.com'

  async function send(req: Keyed<MessageRequest>): Promise<MessageReceipt> {
    if (!signer) throw new CallFailure('refused', 'No VAPID signer is registered: the signing key lives in key custody and the worker registers it at start.', { code: 'no_signer' })
    if (req.to.length > MAX_TO) throw new CallFailure('refused', `A push recipient is at most ${MAX_TO} characters.`)
    if (req.channel !== 'push') throw new CallFailure('refused', 'Web push is the push adapter: email and text messages are not sent through it.')
    const sub = parseSubscription(req.to)
    const plaintext = Buffer.from(JSON.stringify({ title: req.subject, body: req.body, purpose: req.purpose }), 'utf8')
    if (plaintext.length > MAX_PLAINTEXT) throw new CallFailure('refused', 'The notification is larger than a push service must accept.')
    const body = encryptPayload({ plaintext, uaPublic: sub.p256dh, authSecret: sub.auth })
    const target = sub.endpoint.toString()
    let res: Response
    try {
      res = await ctx.transport(target, { method: 'POST', headers: { authorization: await vapidHeader({ signer, endpoint: new URL(target), subject, now: ctx.now() }), ttl: String(DEFAULT_TTL_S), urgency: 'normal', 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream' }, body: new Uint8Array(body) })
    } catch (e) {
      if (e instanceof OutboundRefused) throw new CallFailure('refused', `This push service is not one QED may reach (${new URL(target).host}): nothing was sent.`)
      throw transportFailure(e, 'The push service')
    }
    const status = res.status
    await res.arrayBuffer().catch(() => undefined) // the answer's body is drained, so the connection is released
    if (status === 201) {
      const loc = res.headers.get('location')
      if (!loc) throw new CallFailure('in-doubt', 'The push service answered 201 without the Location of the message: it accepted it, and QED cannot name it.', { status })
      return { providerRef: loc }
    }
    if ([408, 409, 425, 429].includes(status) || status >= 500) throw new CallFailure('in-doubt', `The push service answered HTTP ${status}: the message may or may not be queued.`, { status })
    if (status === 404 || status === 410) throw new CallFailure('refused', 'The push subscription is gone: the browser no longer accepts messages here.', { status, code: 'gone' })
    if (status === 400 || status === 401 || status === 403 || status === 413) throw new CallFailure('refused', `The push service refused the message (HTTP ${status}).`, { status })
    throw new CallFailure('in-doubt', `The push service answered HTTP ${status}, which RFC 8030 does not define for a push.`, { status })
  }
  async function lookup(_ref: string): Promise<MessageRecord | null> { throw new CallFailure('in-doubt', 'A push message cannot be asked about by QED\'s reference.') }
  const port: MessagePort = { send, lookup }
  return { ports: { message: port } }
}

export const adapter: AdapterModule = {
  id: 'web-push', name: 'Web push (RFC 8030, 8291, 8292)', ports: ['message'], abilities,
  flavours: {
    simulator: { path: '/web-push' },
    'test-environment': null,
    live: { baseUrl: `https://${FCM_HOST}`, hosts: [FCM_HOST], credential: 'none' }, // the signing key is in key custody, not a credential handed to the adapter
  },
  create: (ctx) => createWebPush(ctx),
}
