/**
 * The simulator of a Web Push service (RFC 8030, RFC 8291, RFC 8292, read 10 Dec 2026; the documented subset server/adapters/web-push uses): `POST /push/<id>`
 * with TTL (required), `Content-Encoding: aes128gcm`, `Authorization: vapid t=<JWT>, k=<key>`. It checks the VAPID token (ES256 over the header and claims, aud = the
 * origin of the push resource, exp not past and at most 24 hours ahead), answers 201 with a Location, and keeps the message; the simulated USER AGENT (it holds each
 * subscription's private key and authentication secret) can decrypt what arrived, with its OWN decryption code (not the adapter's). 404 for an unknown
 * subscription, 410 for an unsubscribed one, 413 above 4,096 bytes, 400 for a missing TTL or a bad body, 403 for an invalid VAPID token, 401 for none.
 */
import { createDecipheriv, createECDH, createHmac, createPublicKey, randomBytes, verify } from 'node:crypto'
import type { Abilities } from '../../server/ports/common.ts'
import type { SimProvider, SimRequest, SimResponse } from '../host.ts'

export const abilities: Abilities = {
  lookupByReference: false, idempotency: { supported: false, windowMs: null }, refunds: false, partFills: false, webhooks: false, statements: false, retentionMs: null,
  source: [
    { url: 'https://www.rfc-editor.org/rfc/rfc8030', readOn: '2026-12-10' },
    { url: 'https://www.rfc-editor.org/rfc/rfc8291', readOn: '2026-12-10' },
    { url: 'https://www.rfc-editor.org/rfc/rfc8292', readOn: '2026-12-10' },
  ],
}
export interface SimSubscription { id: string; ecdh: ReturnType<typeof createECDH>; auth: Buffer; gone: boolean; restrictedTo: string | null; received: { at: number; ttl: number; plaintext: Buffer }[] }
export interface WebPushSim extends SimProvider {
  /** The browser side: a new subscription, as PushSubscription.toJSON() would give it. `base` is the origin the service is reached at (the host's origin). */
  subscribe(base: string, o?: { restrictedTo?: string }): { json: string; sub: SimSubscription }
  readonly subs: Map<string, SimSubscription>
  now: () => number
}
const b64u = (b: Buffer): string => b.toString('base64url')
const hm = (k: Buffer, d: Buffer): Buffer => createHmac('sha256', k).update(d).digest()
const reply = (status: number, headers: Record<string, string> = {}, body = ''): SimResponse => ({ status, headers, body })

export function simulator(o: { now?: () => number } = {}): WebPushSim {
  let n = 0
  const s: WebPushSim = {
    id: 'web-push', abilities, subs: new Map(), now: o.now ?? Date.now,
    reset() { s.subs.clear(); n = 0 },
    subscribe(base, opt = {}) {
      const ecdh = createECDH('prime256v1'); ecdh.generateKeys()
      const sub: SimSubscription = { id: `sub${++n}-${randomBytes(6).toString('hex')}`, ecdh, auth: randomBytes(16), gone: false, restrictedTo: opt.restrictedTo ?? null, received: [] }
      s.subs.set(sub.id, sub)
      return { sub, json: JSON.stringify({ endpoint: `${base}/web-push/push/${sub.id}`, expirationTime: null, keys: { p256dh: b64u(ecdh.getPublicKey()), auth: b64u(sub.auth) } }) }
    },
    handle(req: SimRequest): SimResponse {
      const m = /^\/push\/([a-z0-9-]+)$/.exec(req.path)
      if (!m || req.method !== 'POST') return reply(404)
      const sub = s.subs.get(m[1]!)
      if (!sub) return reply(404)
      if (sub.gone) return reply(410)
      // RFC 8292: the vapid scheme
      const auth = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(String(req.headers.authorization ?? ''))
      if (!req.headers.authorization) return reply(401)
      if (!auth) return reply(403)
      const [, h, c, sig, k] = auth as unknown as [string, string, string, string, string]
      const kb = Buffer.from(k, 'base64url')
      if (kb.length !== 65) return reply(403)
      let claims: { aud?: string; exp?: number; sub?: string }
      try {
        claims = JSON.parse(Buffer.from(c, 'base64url').toString('utf8')) as typeof claims
        const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(kb.subarray(1, 33)), y: b64u(kb.subarray(33)) }, format: 'jwk' })
        if (!verify('sha256', Buffer.from(`${h}.${c}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url'))) return reply(403)
      } catch { return reply(403) }
      const now = Math.floor(s.now() / 1000)
      const host = String(req.headers.host ?? '')
      if (claims.aud !== `http://${host}` || typeof claims.exp !== 'number' || claims.exp < now || claims.exp > now + 24 * 3600 || typeof claims.sub !== 'string') return reply(403)
      if (sub.restrictedTo !== null && sub.restrictedTo !== k) return reply(403)
      // RFC 8030: TTL is required
      const ttl = Number(req.headers.ttl)
      if (req.headers.ttl === undefined || !Number.isInteger(ttl) || ttl < 0) return reply(400)
      if (req.body.length > 4096 + 103) return reply(413)
      if (req.headers['content-encoding'] !== 'aes128gcm') return reply(400)
      // RFC 8291 / 8188: decrypt as the user agent
      try {
        const salt = req.body.subarray(0, 16), rs = req.body.readUInt32BE(16), idlen = req.body[20]!
        const asPublic = req.body.subarray(21, 21 + idlen), cipher = req.body.subarray(21 + idlen)
        if (rs < 18 || cipher.length > rs) return reply(400)
        const uaPublic = sub.ecdh.getPublicKey()
        const ikm = hm(hm(sub.auth, sub.ecdh.computeSecret(asPublic)), Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic, Buffer.from([1])]))
        const prk = hm(salt, ikm)
        const d = createDecipheriv('aes-128-gcm', hm(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16), hm(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12))
        d.setAuthTag(cipher.subarray(cipher.length - 16))
        const padded = Buffer.concat([d.update(cipher.subarray(0, cipher.length - 16)), d.final()])
        const end = padded.lastIndexOf(2)
        if (end < 0 || padded.subarray(end + 1).some((x) => x !== 0)) return reply(400)
        sub.received.push({ at: s.now(), ttl, plaintext: padded.subarray(0, end) })
      } catch { return reply(400) }
      return reply(201, { location: `http://${host}/web-push/message/${randomBytes(12).toString('hex')}` })
    },
  }
  return s
}
