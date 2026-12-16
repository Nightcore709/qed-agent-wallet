/**
 * The simulator of GoCardless's documented subset that server/adapters/gocardless uses (read 11 Dec 2026, the pages cited there):
 *   POST /billing_requests            { billing_requests { mandate_request { currency }, metadata } } -> 201 { billing_requests { id BRQ, status pending, mandate_request { currency, links } } }
 *   GET  /billing_requests/{id}       status pending, then fulfilled with mandate_request.links.mandate once the payer has authorised (`authorise`)
 *   POST /billing_requests/{id}/actions/cancel      only a request not yet fulfilled
 *   POST /billing_request_flows       { redirect_uri, exit_uri, links { billing_request } } -> { authorisation_url }; prefilled_customer is accepted and kept (the adapter sends none)
 *   GET  /mandates/{id}, POST /mandates/{id}/actions/cancel   status pending_submission, then active, cancelled ...; scheme bacs (GBP) or sepa_core (EUR)
 *   POST /payments                    amount (minor units), currency, links.mandate, metadata; a payment on a cancelled or failed mandate is 422 mandate_is_inactive; pending_submission at first
 *   GET  /payments/{id}; GET /payments (newest first; filters mandate, created_at[gte], limit, after) -> { payments, meta { cursors { before, after }, limit } }
 *   PUT  /mandates/{id}               accepts only `metadata` (merged)
 *   next_possible_charge_date on a mandate (its scheme's lead time from now) and `charge_date` on a payment (an earlier date than that is 422; none given means that date)
 *   Idempotency-Key: honoured for 30 days; a repeat is 409 with error.errors[0] { reason idempotent_creation_conflict, links.conflicting_resource_id } and nothing is created
 *   Errors: { error { type, code, message, errors [ { reason, message } ], request_id } }; 401 invalid_api_usage unauthorized without the token; every request needs `GoCardless-Version: 2015-07-06`
 * Faults are the host's. `webhookRequest` builds a delivery signed as GoCardless documents (HMAC SHA256 hex of the body).
 */
import { createHmac } from 'node:crypto'
import type { Abilities } from '../../server/ports/common.ts'
import type { SimProvider, SimRequest, SimResponse } from '../host.ts'

export const WINDOW_MS = 30 * 86_400_000
export const abilities: Abilities = {
  lookupByReference: true, idempotency: { supported: true, windowMs: WINDOW_MS }, refunds: false, partFills: false, webhooks: true, statements: false, retentionMs: null,
  source: [
    { url: 'https://docs.gocardless.com/docs/api-reference/making-requests', readOn: '2026-12-11' },
    { url: 'https://docs.gocardless.com/docs/api-reference/limits', readOn: '2026-12-11' },
    { url: 'https://docs.gocardless.com/docs/api-reference/responses-and-errors', readOn: '2026-12-11' },
    { url: 'https://docs.gocardless.com/docs/api-reference/billing-request', readOn: '2026-12-11' },
    { url: 'https://docs.gocardless.com/docs/api-reference/billing-request-flow', readOn: '2026-12-11' },
    { url: 'https://docs.gocardless.com/docs/api-reference/mandate', readOn: '2026-12-11' },
    { url: 'https://docs.gocardless.com/docs/api-reference/payment', readOn: '2026-12-11' },
    { url: 'https://docs.gocardless.com/docs/api-reference/anatomy', readOn: '2026-12-11' },
    { url: 'https://docs.gocardless.com/docs/api-reference/webhooks', readOn: '2026-12-11' },
  ],
}
export const SIM_TOKEN = 'sim_token_gocardless_0000000001'
type Obj = Record<string, unknown>
export interface GoCardlessSim extends SimProvider {
  billingRequests: Obj[]; flows: Obj[]; mandates: Obj[]; payments: Obj[]; now: () => number
  /** How many payments one page of the list holds (at most the `limit` asked for). */
  pageSize: number
  /** Every non-read request made on a mandate (a write to it): a read must make none. */
  writes: string[]
  /** Every body the simulator has received (so a test can prove what was NOT sent). */
  received: unknown[]
  /** The payer authorises on GoCardless's hosted page: the request is fulfilled and a mandate (pending submission) exists. */
  authorise(billingRequestId: string): string | null
  setMandateStatus(id: string, status: string): void
  webhookRequest(events: Obj[], secret: string): { headers: Record<string, string>; body: string }
}
/** The date GoCardless would earliest collect on: this many working days on (the scheme's lead time; weekends are skipped, holidays are not modelled). */
function workingDaysOn(ms: number, n: number): string {
  let t = ms
  for (let left = n; left > 0;) { t += 86_400_000; const d = new Date(t).getUTCDay(); if (d !== 0 && d !== 6) left-- }
  return new Date(t).toISOString().slice(0, 10)
}
const json = (status: number, o: unknown): SimResponse => ({ status, headers: { 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify(o) })
const err = (status: number, type: string, message: string, reason: string, links?: Obj): SimResponse => json(status, { error: { type, code: status, message, documentation_url: 'https://developer.gocardless.com/api-reference#errors', request_id: 'sim-req', errors: [{ reason, message, ...(links ? { links } : {}) }] } })

export function simulator(o: { now?: () => number } = {}): GoCardlessSim {
  let n = 0
  const idem = new Map<string, { at: number; id: string }>()
  const id = (p: string): string => `${p}${(++n).toString(36).toUpperCase().padStart(6, '0')}SIM`
  const s: GoCardlessSim = {
    id: 'gocardless', abilities, billingRequests: [], flows: [], mandates: [], payments: [], received: [], now: o.now ?? Date.now, pageSize: 50, writes: [],
    reset() { for (const a of [s.billingRequests, s.flows, s.mandates, s.payments, s.received]) a.length = 0; idem.clear(); n = 0; s.pageSize = 50; s.writes.length = 0 },
    authorise(brq) {
      const b = s.billingRequests.find((x) => x.id === brq); if (!b || b.status !== 'pending') return null
      const mid = id('MD'); const ccy = (b.mandate_request as Obj).currency
      s.mandates.push({ id: mid, status: 'pending_submission', scheme: ccy === 'GBP' ? 'bacs' : 'sepa_core', metadata: {}, links: {} })
      b.status = 'fulfilled'; ;(b.mandate_request as Obj).links = { mandate: mid }; return mid
    },
    setMandateStatus(mid, status) { const m = s.mandates.find((x) => x.id === mid); if (m) m.status = status },
    webhookRequest: (events, secret) => { const body = JSON.stringify({ events }); return { headers: { 'webhook-signature': createHmac('sha256', secret).update(body).digest('hex'), 'content-type': 'application/json', origin: 'https://api-sandbox.gocardless.com' }, body } },
    handle(req: SimRequest): SimResponse {
      const auth = req.headers.authorization
      if (auth !== `Bearer ${SIM_TOKEN}`) return err(401, 'invalid_api_usage', 'Your credentials are not recognised.', 'unauthorized')
      if (req.headers['gocardless-version'] !== '2015-07-06') return err(400, 'invalid_api_usage', 'The GoCardless-Version header is required.', 'invalid_type')
      let b: Obj = {}
      if ((req.method === 'POST' || req.method === 'PUT') && req.body.length) { try { b = JSON.parse(req.body.toString('utf8')) as Obj } catch { return err(400, 'invalid_api_usage', 'Invalid JSON.', 'invalid_type') } s.received.push(b) }
      const key = typeof req.headers['idempotency-key'] === 'string' ? (req.headers['idempotency-key'] as string) : null
      if (key !== null && key.length > 128) return err(400, 'invalid_api_usage', 'The idempotency key is at most 128 characters.', 'invalid_type')
      const tag = `${req.method} ${req.path}`
      const iso = (t: number): string => new Date(t).toISOString()
      const repeat = (): SimResponse | null => {
        if (key === null) return null
        const have = idem.get(`${tag}|${key}`)
        if (!have || s.now() - have.at > WINDOW_MS) return null
        return err(409, 'invalid_state', 'A resource has already been created with this idempotency key', 'idempotent_creation_conflict', { conflicting_resource_id: have.id })
      }
      const remember = (rid: string): void => { if (key !== null) idem.set(`${tag}|${key}`, { at: s.now(), id: rid }) }
      if (req.method === 'POST' && req.path === '/billing_requests') {
        const rep = repeat(); if (rep) return rep
        const r = (b.billing_requests as Obj | undefined)?.mandate_request as { currency?: unknown } | undefined
        if (!r || (r.currency !== 'GBP' && r.currency !== 'EUR')) return err(422, 'validation_failed', 'Validation failed', 'validation_failed')
        const rec: Obj = { id: id('BRQ'), created_at: iso(s.now()), status: 'pending', mandate_request: { currency: r.currency, links: {} }, metadata: (b.billing_requests as Obj).metadata ?? {}, links: {}, actions: [] }
        s.billingRequests.push(rec); remember(String(rec.id)); return json(201, { billing_requests: rec })
      }
      const br = /^\/billing_requests\/(BRQ[A-Za-z0-9]+)(\/actions\/cancel)?$/.exec(req.path)
      if (br) {
        const x = s.billingRequests.find((y) => y.id === br[1]); if (!x) return err(404, 'invalid_api_usage', 'Resource not found', 'resource_not_found')
        if (req.method === 'GET' && !br[2]) return json(200, { billing_requests: x })
        if (req.method === 'POST' && br[2]) { if (x.status === 'fulfilled') return err(422, 'invalid_state', 'The billing request is fulfilled.', 'billing_request_fulfilled'); x.status = 'cancelled'; return json(200, { billing_requests: x }) }
      }
      if (req.method === 'POST' && req.path === '/billing_request_flows') {
        const f = b.billing_request_flows as Obj | undefined
        const link = (f?.links as { billing_request?: unknown } | undefined)?.billing_request
        if (!f || typeof f.redirect_uri !== 'string' || !s.billingRequests.some((x) => x.id === link)) return err(422, 'validation_failed', 'Validation failed', 'validation_failed')
        const rec: Obj = { id: id('BRF'), ...f, authorisation_url: `https://pay.gocardless.example/billing/static/flow?id=${String(link)}` }
        s.flows.push(f); return json(201, { billing_request_flows: rec })
      }
      const md = /^\/mandates\/(MD[A-Za-z0-9]+)(\/actions\/cancel)?$/.exec(req.path)
      if (md) {
        const m = s.mandates.find((y) => y.id === md[1]); if (!m) return err(404, 'invalid_api_usage', 'Resource not found', 'resource_not_found')
        if (req.method !== 'GET') s.writes.push(`${req.method} ${req.path}`)
        if (req.method === 'GET') m.next_possible_charge_date = workingDaysOn(s.now(), m.scheme === 'bacs' ? 3 : 1)
        if (req.method === 'GET' && !md[2]) return json(200, { mandates: m })
        if (req.method === 'PUT' && !md[2]) {
          const md2 = (b.mandates as { metadata?: unknown } | undefined)?.metadata
          if (typeof md2 !== 'object' || md2 === null) return err(422, 'validation_failed', 'Validation failed', 'validation_failed')
          m.metadata = { ...(m.metadata as Obj), ...(md2 as Obj) }; return json(200, { mandates: m })
        }
        if (req.method === 'POST' && md[2]) { if (m.status === 'cancelled' || m.status === 'failed') return err(422, 'invalid_state', 'The mandate is already inactive.', 'cancellation_failed'); m.status = 'cancelled'; return json(200, { mandates: m }) }
      }
      if (req.method === 'POST' && req.path === '/payments') {
        const rep = repeat(); if (rep) return rep
        const p = b.payments as { amount?: unknown; currency?: unknown; links?: { mandate?: unknown }; metadata?: unknown } | undefined
        const m = s.mandates.find((y) => y.id === p?.links?.mandate)
        if (!p || !Number.isSafeInteger(p.amount) || (p.amount as number) <= 0 || typeof p.currency !== 'string' || !m) return err(422, 'validation_failed', 'Validation failed', 'validation_failed')
        if (m.status === 'cancelled' || m.status === 'failed') return err(422, 'invalid_state', 'The mandate is inactive.', 'mandate_is_inactive')
        const earliest = workingDaysOn(s.now(), m.scheme === 'bacs' ? 3 : 1)
        const cd = (b.payments as { charge_date?: unknown }).charge_date
        if (cd !== undefined && (typeof cd !== 'string' || cd < earliest)) return err(422, 'validation_failed', 'Validation failed', 'charge_date_too_soon')
        const rec: Obj = { id: id('PM'), created_at: iso(s.now()), charge_date: typeof cd === 'string' ? cd : earliest, amount: p.amount, currency: p.currency, status: 'pending_submission', metadata: p.metadata ?? {}, links: { mandate: m.id }, idempotency_key: key, scheme: m.scheme }
        s.payments.push(rec); remember(String(rec.id)); return json(201, { payments: rec })
      }
      if (req.method === 'GET' && req.path === '/payments') {
        const limit = req.query.has('limit') ? Number(req.query.get('limit')) : 50
        if (!Number.isInteger(limit) || limit < 1 || limit > 500) return err(422, 'validation_failed', 'Validation failed', 'validation_failed')
        const mand = req.query.get('mandate'), gte = req.query.get('created_at[gte]') ? Date.parse(req.query.get('created_at[gte]')!) : null
        const all = s.payments.filter((p) => (mand === null || (p.links as Obj).mandate === mand) && (gte === null || Date.parse(String(p.created_at)) >= gte)).reverse()
        const after = req.query.get('after'); let from = 0
        if (after) { const i = all.findIndex((p) => p.id === after); if (i < 0) return err(400, 'invalid_api_usage', 'Invalid cursor', 'invalid_type'); from = i + 1 }
        const n2 = Math.min(limit, s.pageSize), page = all.slice(from, from + n2)
        return json(200, { payments: page, meta: { cursors: { before: null, after: from + n2 < all.length ? page.at(-1)!.id : null }, limit: n2 } })
      }
      const pm = /^\/payments\/(PM[A-Za-z0-9]+)$/.exec(req.path)
      if (req.method === 'GET' && pm) { const x = s.payments.find((y) => y.id === pm[1]); return x ? json(200, { payments: x }) : err(404, 'invalid_api_usage', 'Resource not found', 'resource_not_found') }
      return err(404, 'invalid_api_usage', 'Path not found', 'path_not_found')
    },
  }
  return s
}
