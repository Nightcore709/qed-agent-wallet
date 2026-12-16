/**
 * GoCardless's webhook verifier (ADR-3 section 4). READ 11 Dec 2026: https://docs.gocardless.com/docs/api-reference/webhooks
 *   `Webhook-Signature` is the HMAC SHA256 hex digest of the RAW body keyed with the endpoint's secret; an invalid one is answered 498 and not retried; the body is
 *   { events: [ { id, resource_type, action, links, details { cause, ... } } ] } and may hold several events; delivery is at least once and may be out of order, so the event is
 *   a hint and the resource is fetched. `meta.webhook_id` names the delivery, not the event, so it is not used. The signature carries no time: `toleranceMs` is null and the id QED
 *   keeps is a digest of the signed body. Headers and the body's size are checked before the body is touched. Pure: node:crypto only.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { HookEvent, HookVerifier } from '../types.ts'

const MAX = 1_000_000
const NAME = /^[a-z][a-z0-9_]{1,40}$/
const OBJ = /^[A-Z]{2,4}[A-Za-z0-9]{1,40}$/

export const hook: HookVerifier = {
  scheme: 'HMAC-SHA256 (hex) of the raw body, key = the endpoint secret, in the Webhook-Signature header',
  toleranceMs: null,
  maxBytes: MAX,
  checkHeaders(headers) {   // on the headers alone, before the body is read
    const sig = headers['webhook-signature']
    if (!sig) return 'unsigned'
    return /^[0-9a-f]{64}$/.test(sig) ? 'ok' : 'bad-signature'
  },
  verify({ rawBody, headers, secret }) {
    const c = hook.checkHeaders(headers, secret)
    if (c !== 'ok') return { ok: false, reason: c }
    const sig = headers['webhook-signature']!
    if (rawBody.length > MAX) return { ok: false, reason: 'malformed' }
    const want = createHmac('sha256', secret).update(rawBody).digest(), got = Buffer.from(sig, 'hex')
    if (got.length !== want.length || !timingSafeEqual(got, want)) return { ok: false, reason: 'bad-signature' }
    let j: unknown
    try { j = JSON.parse(rawBody.toString('utf8')) } catch { return { ok: false, reason: 'malformed' } }
    const events = (j as { events?: unknown } | null)?.events
    if (!Array.isArray(events) || events.length === 0 || events.length > 1000) return { ok: false, reason: 'malformed' }
    const parsed: { resource: string; action: string; cause: string | null; obj: string | null }[] = []
    const objects = new Set<string>()
    for (const e of events as Record<string, unknown>[]) {
      if (typeof e !== 'object' || e === null || typeof e.resource_type !== 'string' || !NAME.test(e.resource_type) || typeof e.action !== 'string' || !NAME.test(e.action)) return { ok: false, reason: 'malformed' }
      const links = (typeof e.links === 'object' && e.links !== null ? e.links : {}) as Record<string, unknown>
      const ids = Object.values(links).filter((v): v is string => typeof v === 'string' && OBJ.test(v)); for (const i of ids) objects.add(i)
      const first = (typeof links.payment === 'string' && OBJ.test(links.payment) ? links.payment : undefined) ?? ids[0]
      const cause = (e.details as { cause?: unknown } | undefined)?.cause
      parsed.push({ resource: e.resource_type, action: e.action, cause: typeof cause === 'string' && NAME.test(cause) ? cause : null, obj: first ?? null })
    }
    const one = parsed.length === 1, p0 = parsed[0]!
    const sameObj = parsed.every((x) => x.obj !== null && x.obj === p0.obj)
    const ev: HookEvent = {
      eventId: `gocardless:${createHash('sha256').update(rawBody).digest('hex').slice(0, 40)}`,
      // a delivery of several objects names ALL of them (a comma-separated list of ids, at most 50): `owner` maps each to its household
      kind: one ? `${p0.resource}.${p0.action}` : 'batch', objectRef: one || sameObj ? p0.obj : objects.size ? [...objects].sort().slice(0, 50).join(',') : null, eventTime: null,
      // the allow-list: names only. Never a description, a name, an address or an account detail.
      // every object the delivery names, by id (names only), so that each can be fetched: a delivery of several keeps none out
      hint: { resource: one ? p0.resource : null, action: one ? p0.action : null, cause: one ? p0.cause : null, events: parsed.length, objects: [...objects].sort().slice(0, 50).join(',') },
    }
    return { ok: true, event: ev }
  },
  // The household of each object named, where QED knows the object (an outbox row made it: its `provider_ref` is the id). A mandate id that no row names is not known: left to polling. A delivery whose known objects all belong to ONE
  // household is that household's; objects QED does not know are left to polling (the debit stays unconfirmed until it is read); two households, or none known, name none.
  owner: (db, ref) => {
    const ids = ref.split(',')
    if (ids.length === 0 || ids.length > 50 || ids.some((i) => !/^[A-Za-z0-9]{3,40}$/.test(i))) return null
    const homes = new Set<string>()
    for (const i of ids) { const u = db.get<{ user_id: string }>("SELECT user_id FROM outbox WHERE provider = 'gocardless' AND provider_ref = ? LIMIT 1", i)?.user_id; if (u) homes.add(u) }
    return homes.size === 1 ? [...homes][0]! : null
  },
}
