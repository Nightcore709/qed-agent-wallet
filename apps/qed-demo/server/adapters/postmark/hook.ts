/**
 * Postmark's webhook verifier (ADR-3 section 4). READ 10 Dec 2026:
 *   https://postmarkapp.com/developer/webhooks/webhooks-overview ("Postmark does not currently support HMAC webhook signature verification. The
 *   recommended approach to protect your webhook endpoint is HTTP Basic Authentication ... combined with allowlisting Postmark's IP ranges";
 *   a 4xx other than 408 and 429 is NOT retried and drops the event; 5xx, 408, 429 and network failures are retried on an escalating schedule)
 *   https://postmarkapp.com/developer/webhooks/delivery-webhook and .../bounce-webhook (the event bodies: RecordType, MessageID, DeliveredAt,
 *   BouncedAt, ID, TypeCode, Inactive, Metadata, Recipient/Email; Delivery has no event id of its own)
 *
 * So the "signature" is the Basic credential in the webhook's address, checked in constant time against the secret of THIS installation's mode
 * (the framework never holds another mode's secret here). Postmark carries no timestamp to bound, so `toleranceMs` is null and an event id seen
 * before changes nothing instead. The id is derived: RecordType, MessageID and the event's own id or time. The IP allow-list is the platform's
 * (it needs the operator's network; NOT VERIFIED here). Pure: no call, no import but node:crypto, so the API may load it.
 */
import { timingSafeEqual } from 'node:crypto'
import type { HookEvent, HookVerifier } from '../types.ts'

const RECORD_TYPES = new Set(['Delivery', 'Bounce', 'SpamComplaint', 'Open', 'Click', 'SubscriptionChange'])
const UUIDISH = /^[0-9a-fA-F-]{8,64}$/

function sameSecret(got: string, want: string): boolean {
  const a = Buffer.from(got, 'utf8'), b = Buffer.from(want, 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

export const hook: HookVerifier = {
  scheme: 'HTTP Basic Auth in the webhook address (Postmark does not sign webhooks)',
  toleranceMs: null,
  maxBytes: 1_000_000,
  checkHeaders(headers, secret) {
    const h = headers.authorization
    if (!h) return 'unsigned'
    const m = /^Basic ([A-Za-z0-9+/=]+)$/.exec(h)
    if (!m) return 'unsigned'
    return sameSecret(Buffer.from(m[1]!, 'base64').toString('utf8'), secret) ? 'ok' : 'bad-signature'
  },
  verify({ rawBody, headers, secret }) {
    const c = hook.checkHeaders(headers, secret)
    if (c !== 'ok') return { ok: false, reason: c }
    let j: unknown
    try { j = JSON.parse(rawBody.toString('utf8')) } catch { return { ok: false, reason: 'malformed' } }
    if (typeof j !== 'object' || j === null || Array.isArray(j)) return { ok: false, reason: 'malformed' }
    const o = j as Record<string, unknown>
    const type = o.RecordType, id = o.MessageID
    if (typeof type !== 'string' || !RECORD_TYPES.has(type) || typeof id !== 'string' || !UUIDISH.test(id)) return { ok: false, reason: 'malformed' }
    const own = o.ID, at = [o.DeliveredAt, o.BouncedAt, o.ReceivedAt].find((x) => typeof x === 'string') as string | undefined
    const parsed = at ? Date.parse(at) : NaN
    const tail = typeof own === 'number' || typeof own === 'string' ? String(own) : at ?? ''
    const ev: HookEvent = {
      eventId: `postmark:${type}:${id}:${tail}`.slice(0, 200), kind: type, objectRef: id, eventTime: Number.isFinite(parsed) ? parsed : null,
      // the allow-list: no recipient, no content, no metadata (they can hold a person's address or text)
      hint: { recordType: type, stream: typeof o.MessageStream === 'string' ? o.MessageStream.slice(0, 50) : null, typeCode: typeof o.TypeCode === 'number' ? o.TypeCode : null, inactive: typeof o.Inactive === 'boolean' ? o.Inactive : null },
    }
    return { ok: true, event: ev }
  },
  // The object is a message QED handed to Postmark: the household is the person of that message (outbound_messages.provider_ref).
  owner: (db, ref) => db.get<{ person_id: string | null }>("SELECT person_id FROM outbound_messages WHERE adapter = 'postmark' AND provider_ref = ?", ref)?.person_id ?? null,
}
