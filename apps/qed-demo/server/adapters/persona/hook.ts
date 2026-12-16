/**
 * Persona's webhook verifier (ADR-3 section 4). READ 10 Dec 2026:
 *   https://docs.withpersona.com/2026-09-29/webhooks-best-practices ("Checking signatures": a `Persona-Signature` header of one or more space-separated
 *   sets `t=<unix_timestamp>,v1=<signature>`; the signature is the hexadecimal HMAC-SHA256, keyed by the webhook secret, of "<t>.<request body>"; while
 *   secrets rotate there is one set per active secret and the request is authentic if ANY set matches; an event may arrive more than once and out of
 *   order, so order by `data.attributes.created-at`)
 *   https://docs.withpersona.com/2026-09-29/webhooks (the event: `data.id` evt_..., `data.attributes.name` such as inquiry.approved, `payload.data` the
 *   inquiry; up to 7 further deliveries, the last about 32 hours after the first)
 *
 * Checked over the exact bytes received (the HMAC is fed the raw Buffer, never a decoded string), in constant time. Persona states no tolerance for `t`, and a retried delivery may or may not be signed afresh
 * (NOT VERIFIED), so the window is the longest retry (33 hours) and an event id seen before changes nothing. The hint keeps the event name, the inquiry's
 * status and nothing else: no field, no name, no document, no address. Pure: only node:crypto and types.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import type { HookEvent, HookVerifier } from '../types.ts'

export const PERSONA_TOLERANCE_MS = 33 * 3_600_000
const ID = /^[A-Za-z0-9_-]{4,80}$/
const NAME = /^[a-z][a-z0-9_.-]{2,60}$/

function matches(got: string, want: string): boolean {
  const a = Buffer.from(got, 'utf8'), b = Buffer.from(want, 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

/** The signature sets of a Persona-Signature header (at most four), or why it has none. */
function sigSets(h: string | undefined): { t: string; v1: string }[] | 'unsigned' | 'malformed' {
  if (!h) return 'unsigned'
  const sets = h.trim().split(/\s+/).slice(0, 4).map((set) => { const m = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/.exec(set); return m ? { t: m[1]!, v1: m[2]! } : null })
  return sets.length === 0 || sets.some((x) => x === null) ? 'malformed' : (sets as { t: string; v1: string }[])
}

export const hook: HookVerifier = {
  scheme: 'Persona-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "<t>.<body>">, one set per active secret',
  toleranceMs: PERSONA_TOLERANCE_MS,
  maxBytes: 1_000_000,
  // On the headers alone, before the body is read: no signature header, or one that is not of the documented shape, is refused without reading what it carries.
  checkHeaders(headers) { return sigSets(headers['persona-signature']) === 'unsigned' ? 'unsigned' : sigSets(headers['persona-signature']) === 'malformed' ? 'malformed' : 'ok' },
  verify({ rawBody, headers, secret, now }) {
    if (rawBody.length > 1_000_000) return { ok: false, reason: 'malformed' } // the framework's reader also bounds the body; this is the verifier's own limit
    const sets = sigSets(headers['persona-signature'])
    if (sets === 'unsigned' || sets === 'malformed') return { ok: false, reason: sets }
    let good: { t: string } | null = null
    for (const x of sets) if (matches(x.v1, createHmac('sha256', secret).update(`${x.t}.`).update(rawBody).digest('hex'))) good = x
    if (!good) return { ok: false, reason: 'bad-signature' }
    const sent = Number(good.t) * 1000
    if (Math.abs(now - sent) > PERSONA_TOLERANCE_MS) return { ok: false, reason: 'stale' }
    let j: unknown
    try { j = JSON.parse(rawBody.toString('utf8')) } catch { return { ok: false, reason: 'malformed' } }
    const d = (j as { data?: { id?: unknown; attributes?: { name?: unknown; payload?: { data?: { id?: unknown; attributes?: { status?: unknown } } }; 'created-at'?: unknown } } } | null)?.data
    const id = d?.id, name = d?.attributes?.name, obj = d?.attributes?.payload?.data
    if (typeof id !== 'string' || !ID.test(id) || typeof name !== 'string' || !NAME.test(name) || typeof obj?.id !== 'string' || !ID.test(obj.id)) return { ok: false, reason: 'malformed' }
    const created = typeof d?.attributes?.['created-at'] === 'string' ? Date.parse(d.attributes['created-at']) : NaN
    const status = typeof obj.attributes?.status === 'string' && /^[a-z_]{2,30}$/.test(obj.attributes.status) ? obj.attributes.status : null
    const ev: HookEvent = { eventId: `persona:${id}`, kind: name, objectRef: obj.id, eventTime: Number.isFinite(created) ? created : sent, hint: { name, status } }
    return { ok: true, event: ev }
  },
  // No `owner`: a check QED starts opens a session and writes no outbox row, so an inquiry reaches a household only once the identity flow stores its own
  // record of the check (NOT BUILT here); until then the default (an outbox row's provider_ref) finds nobody and the event is recorded and ignored.
}
