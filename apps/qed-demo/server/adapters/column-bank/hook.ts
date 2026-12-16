/**
 * Column's webhook verifier (ADR-3 section 4). READ 10 Dec 2026: https://docs.column.com/markdown/working-with-the-api/events-and-webhooks.md
 *   "every webhook event payload is signed ... the HTTP header `Column-Signature`. The signature is a hash-based message authentication code (HMAC)
 *   with SHA-256, by applying the webhook endpoint's signing secret as the key, and the JSON payload (i.e., the request body) as the message", over the
 *   raw bytes ("any pre-processing ... may result in different signatures"). The event is { id, created_at, type, data }; `id` stays the same when an event
 *   is sent again; events may arrive out of order; delivery is retried up to 25 times in 3 days. No timestamp is part of the signature, so `toleranceMs`
 *   is null and an event id seen before changes nothing instead. The header is the HMAC as hexadecimal text (the form Column's examples use is NOT
 *   VERIFIED against a real delivery: it is compared as lower-case hexadecimal, and the base64 form is refused). The event is a hint: QED fetches the
 *   transfer before it acts on it. Pure: node:crypto only.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import type { HookEvent, HookVerifier } from '../types.ts'

const TYPE = /^[a-z][a-z0-9_.]{2,80}$/
const ID = /^[A-Za-z0-9_]{6,64}$/

export const hook: HookVerifier = {
  scheme: 'HMAC-SHA256 of the raw body, key = the endpoint secret, in the Column-Signature header',
  toleranceMs: null,
  maxBytes: 1_000_000,
  checkHeaders(headers) {   // on the headers alone, before the body is read
    const sig = headers['column-signature']
    if (!sig) return 'unsigned'
    return /^[0-9a-f]{64}$/.test(sig) ? 'ok' : 'bad-signature'
  },
  verify({ rawBody, headers, secret }) {
    const c = hook.checkHeaders(headers, secret)
    if (c !== 'ok') return { ok: false, reason: c }
    if (rawBody.length > 1_000_000) return { ok: false, reason: 'malformed' }   // the size is checked before anything is computed or parsed
    const sig = headers['column-signature']!
    const want = createHmac('sha256', secret).update(rawBody).digest()
    const got = Buffer.from(sig, 'hex')
    if (got.length !== want.length || !timingSafeEqual(got, want)) return { ok: false, reason: 'bad-signature' }
    let j: unknown
    try { j = JSON.parse(rawBody.toString('utf8')) } catch { return { ok: false, reason: 'malformed' } }
    if (typeof j !== 'object' || j === null || Array.isArray(j)) return { ok: false, reason: 'malformed' }
    const o = j as { id?: unknown; type?: unknown; created_at?: unknown; data?: unknown }
    if (typeof o.id !== 'string' || !ID.test(o.id) || typeof o.type !== 'string' || !TYPE.test(o.type)) return { ok: false, reason: 'malformed' }
    const data = typeof o.data === 'object' && o.data !== null && !Array.isArray(o.data) ? (o.data as Record<string, unknown>) : {}
    const objectRef = typeof data.id === 'string' && ID.test(data.id) ? data.id : null
    const at = typeof o.created_at === 'string' ? Date.parse(o.created_at) : NaN
    const ev: HookEvent = {
      eventId: `column:${o.id}`, kind: o.type, objectRef, eventTime: Number.isFinite(at) ? at : null,
      // the allow-list: the state words only. Never a name, an account number, a description (QED's key) or a counterparty.
      hint: { type: o.type, status: typeof data.status === 'string' ? data.status.slice(0, 40) : null },
    }
    return { ok: true, event: ev }
  },
}
