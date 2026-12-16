/**
 * Lithic's webhook verifier (ADR-3 section 4). READ 10 Dec 2026: https://docs.lithic.com/docs/events-api, "Verifying Webhooks":
 *   - three headers: `webhook-id` (the event's token; unchanged when the same message is sent again), `webhook-timestamp` (Unix seconds) and
 *     `webhook-signature` (space-separated `v1,<base64>` signatures; more than one during a secret's rotation);
 *   - the signed content is `${webhook-id}.${webhook-timestamp}.${raw body}`; HMAC-SHA256 keyed with the base64-DECODED part of the
 *     subscription's secret after `whsec_` (Lithic's own example code decodes it); compared in constant time;
 *   - the timestamp is checked against a tolerance (Lithic's example: five minutes either way) to refuse a replay;
 *   - retries: immediately, then 5 s, 5 min, 30 min, 2 h, 5 h, 10 h, 10 h; a non-2xx answer is a failed attempt.
 * The bodies (the OpenAPI's `webhooks`): `card_transaction.updated` is the transaction with `event_type`; `three_ds_authentication.challenge`
 * carries `authentication_object` and `challenge` (`expiry_time`); `dispute.updated` is the dispute; `tokenization.updated` carries
 * `card_token` and `tokenization`; `card.updated` carries `card_token` and `state`.
 * The EVENT'S OWN TIME (review M5: Lithic retries for hours, so arrival says nothing of order) is kept in each hint's `at`: a transaction's
 * `updated`, a check's `updated` or its challenge's `start_time`, a dispute's latest dated step, a tokenization event's `created`. A
 * `card.updated` body carries no time at all, so its hint has none, and nothing may order it.
 *
 * Order (the lead's rule of 10 Dec): the headers are checked first (present, well-formed, inside the tolerance, a declared length within the
 * limit), then the signature over the exact bytes, and only then is the body read as JSON. `headerProblem` is the same first step on its own,
 * for a dispatcher that checks before it reads a body. The event's time kept is the time Lithic signed this delivery (the tolerance applies to
 * it; an event's own creation can be hours older on a retry). The household is found by the card QED issued (`card_token`, an outbox row's
 * provider reference) or, for a dispute, by the dispute QED opened. Pure: no call, no import but node:crypto, so the API may load it.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import type { HookEvent, HookRefusal, HookVerifier } from '../types.ts'

export const LITHIC_TOLERANCE_MS = 5 * 60_000
export const LITHIC_MAX_BYTES = 256 * 1024
const ID = /^[A-Za-z0-9_-]{1,100}$/
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/

type Headers = Readonly<Record<string, string | undefined>>
/** The first step, before any byte of the body is read: what is wrong with the headers, or null. */
export function headerProblem(headers: Headers, now: number): HookRefusal | null {
  const id = headers['webhook-id'], ts = headers['webhook-timestamp'], sig = headers['webhook-signature']
  if (!id || !ts || !sig) return 'unsigned'
  if (!ID.test(id) || !/^\d{1,12}$/.test(ts) || sig.length > 2_000) return 'malformed'
  if (Math.abs(now - Number(ts) * 1000) > LITHIC_TOLERANCE_MS) return 'stale'
  const len = headers['content-length']
  if (len !== undefined && (!/^\d{1,9}$/.test(len) || Number(len) > LITHIC_MAX_BYTES)) return 'malformed'
  return null
}

function signedBy(secret: string, content: Buffer, sig: string): boolean {
  if (!secret.startsWith('whsec_')) return false
  const key = Buffer.from(secret.slice('whsec_'.length), 'base64')
  if (key.length < 16) return false
  const want = createHmac('sha256', key).update(content).digest()
  for (const part of sig.split(' ')) {
    const m = /^v1,([A-Za-z0-9+/=]{1,200})$/.exec(part)
    if (!m) continue
    const got = Buffer.from(m[1]!, 'base64')
    if (got.length === want.length && timingSafeEqual(got, want)) return true
  }
  return false
}

const text = (v: unknown, max = 40): string | null => (typeof v === 'string' ? v.replace(/[^\x20-\x7e]/g, '').slice(0, max) : null)
const whole = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) ? Math.abs(v) : null)
const code = (v: unknown): string | null => (typeof v === 'string' && /^[A-Z]{3}$/.test(v) ? v : null)
const ref = (v: unknown): string | null => (typeof v === 'string' && UUID.test(v) ? v : null)
type O = Record<string, unknown>
const obj = (v: unknown): O | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as O : null)
/** An ISO time from a field, or null: never a time the body does not state. */
const time = (v: unknown): string | null => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null)
/** The latest of a dispute's dated steps: when its state last moved. */
const latest = (...vs: unknown[]): string | null => vs.map(time).filter((x): x is string => x !== null).sort().pop() ?? null

/** The allow-listed fields of each event QED reads: references, states, amounts, a merchant's name. Never a card number, a person or an address. */
function hintOf(type: string, o: O): HookEvent['hint'] {
  if (type === 'card_transaction.updated') {
    const ev = Array.isArray(o.events) ? obj(o.events[0]) : null
    const ch = obj(obj(ev?.amounts)?.cardholder)
    return { purchase: ref(o.token), status: text(o.status, 20), result: text(o.result, 40), amount: whole(ch?.amount ?? o.amount), currency: code(ch?.currency ?? o.merchant_currency), merchant: text(obj(o.merchant)?.descriptor, 25), at: time(o.updated) ?? time(o.created), madeAt: time(o.created) }
  }
  if (type === 'three_ds_authentication.challenge') {
    const a = obj(o.authentication_object), t = obj(a?.transaction), c = obj(o.challenge)
    return { challenge: ref(a?.token), amount: whole(t?.amount), currency: code(t?.currency), exponent: whole(t?.currency_exponent), merchant: text(obj(a?.merchant)?.name, 25), expiresAt: time(c?.expiry_time), at: time(c?.start_time) ?? time(o.created) }
  }
  if (type === 'three_ds_authentication.created' || type === 'three_ds_authentication.updated') return { challenge: ref(o.token), result: text(o.authentication_result, 20), at: time(o.updated) ?? time(o.created) }
  if (type === 'dispute.updated') return { dispute: ref(o.token), purchase: ref(o.transaction_token), status: text(o.status, 20), resolution: text(o.resolution_reason, 40), amount: whole(o.amount), at: latest(o.created, o.customer_filed_date, o.network_filed_date, o.representment_date, o.prearbitration_date, o.arbitration_date, o.resolution_date) }
  if (type === 'tokenization.updated') { const t = obj(o.tokenization); return { token: ref(t?.token), status: text(t?.status, 20), wallet: text(t?.token_requestor_name, 40), at: time(o.created) ?? time(t?.updated_at) } }
  if (type === 'card.updated') return { state: text(o.state, 20) } // no time of its own: never ordered, never applied as a state
  return {}
}
/** The object an event is about: the card for every card event, the dispute for a dispute's. */
function objectOf(type: string, o: O): string | null {
  if (type === 'dispute.updated') return ref(o.token)
  if (type === 'three_ds_authentication.challenge') return ref(obj(o.authentication_object)?.card_token)
  return ref(o.card_token) ?? ref(obj(o.tokenization)?.card_token)
}

export const hook: HookVerifier = {
  scheme: 'Standard Webhooks: HMAC-SHA256 over "webhook-id.webhook-timestamp.body" with the subscription secret (whsec_ then base64), v1 signatures',
  toleranceMs: LITHIC_TOLERANCE_MS,
  maxBytes: LITHIC_MAX_BYTES,
  /** The framework's first step on the headers alone: presence and shape (the signature needs the body; the timestamp's tolerance is checked in `verify`, which has the clock). */
  checkHeaders(headers) {
    return headerProblem(headers, Number(headers['webhook-timestamp']) * 1000) ?? 'ok'
  },
  verify({ rawBody, headers, secret, now }) {
    const first = headerProblem(headers, now)
    if (first) return { ok: false, reason: first }
    if (rawBody.length > LITHIC_MAX_BYTES) return { ok: false, reason: 'malformed' }
    const id = headers['webhook-id']!, ts = headers['webhook-timestamp']!
    if (!signedBy(secret, Buffer.concat([Buffer.from(`${id}.${ts}.`, 'utf8'), rawBody]), headers['webhook-signature']!)) return { ok: false, reason: 'bad-signature' }
    let j: unknown
    try { j = JSON.parse(rawBody.toString('utf8')) } catch { return { ok: false, reason: 'malformed' } }
    const o = obj(j)
    const type = o ? text(o.event_type, 80) : null
    if (!o || !type || !/^[a-z_]+(\.[a-z_]+)+$/.test(type)) return { ok: false, reason: 'malformed' }
    const ev: HookEvent = { eventId: `lithic:${id}`, kind: type, objectRef: objectOf(type, o), eventTime: Number(ts) * 1000, hint: hintOf(type, o) }
    return { ok: true, event: ev }
  },
}
