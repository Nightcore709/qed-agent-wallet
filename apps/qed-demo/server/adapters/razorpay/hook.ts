/**
 * Razorpay's webhook verifier (ADR-3 section 4). READ 10 Dec 2026: https://razorpay.com/docs/webhooks/validate-test.md
 *   `X-Razorpay-Signature`: "calculated using HMAC with SHA256 algorithm; with your webhook secret set as the key and the webhook request body as the message", over the
 *   RAW body ("do not parse or cast"); `x-razorpay-event-id` "is unique per event" and is how a duplicate is recognised; events may arrive out of order (a payout's
 *   `processed` and `reversed` are final, any later one is ignored). The signature carries no timestamp, so `toleranceMs` is null and a seen event id changes nothing.
 *   Event names: payout.* (https://razorpay.com/docs/x/apis/subscribe.md), payment.*, order.paid, token.* (https://razorpay.com/docs/api/payments/recurring-payments/webhooks.md).
 *   `x-razorpay-event-id` is not part of the signed bytes: the event id QED keeps is a digest of the signed body.
 *   The event is a hint; QED fetches the object before it acts. Pure: node:crypto only.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { HookEvent, HookVerifier } from '../types.ts'

const NAME = /^[a-z][a-z0-9_.]{2,60}$/
const ID = /^[A-Za-z0-9_]{6,64}$/
const KINDS = ['payout', 'payment', 'order', 'token', 'invoice'] as const

export const hook: HookVerifier = {
  scheme: 'HMAC-SHA256 (hex) of the raw body, key = the webhook secret, in X-Razorpay-Signature; the event id in x-razorpay-event-id',
  toleranceMs: null,
  maxBytes: 1_000_000,
  checkHeaders(headers) {   // on the headers alone, before the body is read
    const sig = headers['x-razorpay-signature']
    if (!sig) return 'unsigned'
    if (!/^[0-9a-f]{64}$/.test(sig)) return 'bad-signature'
    const evId = headers['x-razorpay-event-id']
    return evId && /^[A-Za-z0-9_-]{6,80}$/.test(evId) ? 'ok' : 'malformed'
  },
  verify({ rawBody, headers, secret }) {
    const c = hook.checkHeaders(headers, secret)
    if (c !== 'ok') return { ok: false, reason: c }
    if (rawBody.length > 1_000_000) return { ok: false, reason: 'malformed' }   // the size is checked before anything is computed or parsed
    const sig = headers['x-razorpay-signature']!
    const want = createHmac('sha256', secret).update(rawBody).digest()
    const got = Buffer.from(sig, 'hex')
    if (got.length !== want.length || !timingSafeEqual(got, want)) return { ok: false, reason: 'bad-signature' }
    let j: unknown
    try { j = JSON.parse(rawBody.toString('utf8')) } catch { return { ok: false, reason: 'malformed' } }
    if (typeof j !== 'object' || j === null || Array.isArray(j)) return { ok: false, reason: 'malformed' }
    const o = j as { event?: unknown; payload?: unknown; created_at?: unknown }
    if (typeof o.event !== 'string' || !NAME.test(o.event) || typeof o.payload !== 'object' || o.payload === null) return { ok: false, reason: 'malformed' }
    const evId = headers['x-razorpay-event-id']
    if (!evId || !/^[A-Za-z0-9_-]{6,80}$/.test(evId)) return { ok: false, reason: 'malformed' }
    const payload = o.payload as Record<string, { entity?: Record<string, unknown> } | undefined>
    let objectRef: string | null = null, status: string | null = null
    for (const k of KINDS) {
      const e = payload[k]?.entity
      if (e && typeof e.id === 'string' && ID.test(e.id)) { objectRef = e.id; status = typeof e.status === 'string' ? e.status.slice(0, 40) : null; break }
    }
    const ev: HookEvent = {
      // `x-razorpay-event-id` is NOT covered by the signature, so a replay could carry a new one: the id is a digest of the SIGNED body (the header must still be well formed).
      eventId: `razorpay:${createHash('sha256').update(rawBody).digest('hex').slice(0, 40)}`, kind: o.event, objectRef, eventTime: typeof o.created_at === 'number' ? o.created_at * 1000 : null,
      // the allow-list: the event name and the state word. Never a name, a contact, a VPA, an account number, a notes field or a description.
      hint: { event: o.event, status },
    }
    return { ok: true, event: ev }
  },
  // The household of an object: the outbox row that made it (its `provider_ref`). A token or a payment no row names is not known: left to polling.
  owner: (db, ref) => {
    if (!/^[A-Za-z0-9_]{6,64}$/.test(ref)) return null
    return db.get<{ user_id: string }>("SELECT user_id FROM outbox WHERE provider = 'razorpay' AND provider_ref = ? LIMIT 1", ref)?.user_id ?? null
  },
}
