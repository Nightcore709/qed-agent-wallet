/**
 * GoCardless (UK and EU Direct Debit: Bacs and SEPA Core) behind the Mandate port. Chosen because its documentation is open (robots.txt allows `/`), its sandbox is self-serve
 * on its own host, it honours an idempotency key, and the payer sets the mandate up on GoCardless's own hosted page, so QED sends GoCardless no personal detail of the payer.
 *
 * Read 11 Dec 2026 (https://docs.gocardless.com; the API reference renders only in a browser, so it was read with a browser as an ordinary visitor):
 *   /docs/api-reference/making-requests  hosts https://api.gocardless.com and https://api-sandbox.gocardless.com; `Authorization: Bearer <access token>`; every request carries
 *                                        `GoCardless-Version: 2015-07-06`; JSON in and out
 *   /docs/api-reference/limits           429 rate_limit_exceeded; `Idempotency-Key` (128 characters at most) "honoured for at least 30 days"; a repeat is a 409
 *                                        `idempotent_creation_conflict` with `links.conflicting_resource_id` naming the first resource
 *   /docs/api-reference/responses-and-errors  { error { type, code, message, errors [ { reason, message, links } ], request_id } }; types gocardless, invalid_api_usage, invalid_state, validation_failed
 *   /docs/api-reference/billing-request  POST /billing_requests { mandate_request { currency }, metadata } -> { id BRQ, status, mandate_request { links { mandate } } }; GET /billing_requests/{id};
 *                                        POST /billing_requests/{id}/actions/cancel; the guide "Setting up Mandates" (collect-payments) says "Pass currency rather than scheme"
 *   /docs/api-reference/billing-request-flow  POST /billing_request_flows { redirect_uri, exit_uri, links { billing_request } } -> { authorisation_url }
 *   /docs/api-reference/mandate          GET /mandates/{id} -> status; POST /mandates/{id}/actions/cancel; payments may be created on mandates pending customer approval, pending
 *                                        submission, submitted and active (and fail on a cancelled or failed one)
 *   /docs/api-reference/payment          POST /payments { amount (minor units), currency, reference, metadata, links { mandate } } -> { id PM, status pending_submission ... }; statuses
 *                                        pending_customer_approval, pending_submission, submitted, confirmed, paid_out, cancelled, customer_approval_denied, failed, charged_back
 *   /docs/api-reference/anatomy          Bacs: the payer is notified at least 3 working days before payment; SEPA Core 2 working days; GoCardless sends the notices
 *   /docs/api-reference/webhooks         `Webhook-Signature`: HMAC SHA256 hex of the raw body keyed with the endpoint secret; a body is { events [ ... ] } and may hold several
 *
 * What a GoCardless Direct Debit mandate does NOT have, so this adapter enforces it: no maximum amount, no end date and no frequency (those are a subscription's). The TERMS
 * (maximum, start, end, frequency) are QED's OWN record of what the owner signed: a debit CARRIES them (bound by the owner's approval of that debit) and the adapter enforces them;
 * they are never read back from GoCardless, whose metadata anyone with the API key or a dashboard login can rewrite. A compact copy is put in the billing request's metadata
 * (`qed_terms`) for a person to read, and nothing is ever written to the mandate by a read. The metadata limits are NOT VERIFIED on a page read. The CHARGE DATE is set
 * explicitly, to the mandate's own `next_possible_charge_date` (GoCardless's lead time: Bacs collects days after submission), and THAT date is what is checked against the terms
 * (start, end, one debit a period); sending a debit on the end date does not make it collected on it. No merchant pause. The advance notice is GoCardless's own: `notify` is refused. A
 * debit is taken only on an ACTIVE mandate (QED's rule: stricter than the documentation's list). A lookup by QED's key reads the payments created in the 30-day window (GET /payments
 * lists newest first with `created_at` and `mandate` filters, a cursor and `meta.cursors.after`) and matches the `qed_ref` in their metadata; a scan that ends with pages unread
 * throws. `getDebit` reads a payment's status: nothing is assumed paid until GoCardless says confirmed or paid out. No key format is documented that separates sandbox from live: only the simulator runs.
 */
import { CallFailure, type Abilities } from '../../ports/common.ts'
import type { Debit, Mandate, MandatePort, MandateRequest } from '../../ports/mandate.ts'
import { mapProviderState } from '../../ports/states.ts'
import { fiatAmount, jsonCall, optStr, str, refOfResult } from '../banking-support.ts'
import type { AdapterContext, AdapterInstance, AdapterModule } from '../types.ts'

export const GOCARDLESS_SANDBOX = 'https://api-sandbox.gocardless.com'
export const GOCARDLESS_LIVE = 'https://api.gocardless.com'
export const GOCARDLESS_SIM_KEY = 'sim_token_gocardless_0000000001'
export const GOCARDLESS_VERSION = '2015-07-06'
export const GOCARDLESS_WINDOW_MS = 30 * 86_400_000

export const abilities: Abilities = {
  lookupByReference: true, idempotency: { supported: true, windowMs: GOCARDLESS_WINDOW_MS }, refunds: false, partFills: false, webhooks: true, statements: false, retentionMs: null,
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
/** No documented key format separates GoCardless's sandbox from live: nothing is proved, the hosted flavours stay closed (ADR-1 A1). */
export const proveCredential = (_secret: string): 'test' | 'live' | 'unknown' => 'unknown'

export const MANDATE_STATES: Readonly<Record<string, string>> = { pending_customer_approval: 'pending-approval', pending_submission: 'pending-approval', submitted: 'pending-approval', active: 'active', failed: 'failed', blocked: 'failed', cancelled: 'revoked', expired: 'expired', consumed: 'expired' }
export const PAYMENT_STATES: Readonly<Record<string, Debit['state']>> = { pending_customer_approval: 'created', pending_submission: 'created', submitted: 'submitted', confirmed: 'settled', paid_out: 'settled', cancelled: 'failed', customer_approval_denied: 'failed', failed: 'failed', charged_back: 'returned' }
const CURRENCY: Readonly<Record<string, string>> = { bacs: 'GBP', sepa_core: 'EUR' }
const BRQ = /^BRQ[A-Za-z0-9]+$/, MD = /^MD[A-Za-z0-9]+$/, PM = /^PM[A-Za-z0-9]+$/
export const LOOKUP_PAGES = 10
interface Terms { m: number; c: 'GBP' | 'EUR'; s: string; e: string | null; f: MandateRequest['frequency'] }
const DATE = /^\d{4}-\d{2}-\d{2}$/
const realDate = (d: string): boolean => DATE.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d
/** The period a debit uses up under a frequency: its calendar month, day, ISO week (the Monday it starts on) or year; as-presented has none. */
export function periodOf(freq: MandateRequest['frequency'], day: string): string | null {
  if (freq === 'as-presented') return null
  if (freq === 'daily') return day
  if (freq === 'monthly') return day.slice(0, 7)
  if (freq === 'yearly') return day.slice(0, 4)
  const t = new Date(`${day}T00:00:00Z`); const back = (t.getUTCDay() + 6) % 7; return new Date(t.getTime() - back * 86_400_000).toISOString().slice(0, 10)
}

export function createGoCardless(ctx: AdapterContext): AdapterInstance {
  const token = ctx.secret ?? GOCARDLESS_SIM_KEY
  const call = (method: string, path: string, body?: unknown, idem?: string, accept?: number[]) => jsonCall(ctx.transport, 'GoCardless', `${ctx.baseUrl}${path}`, {
    method, headers: { authorization: `Bearer ${token}`, 'gocardless-version': GOCARDLESS_VERSION, accept: 'application/json', 'content-type': 'application/json', ...(idem ? { 'idempotency-key': idem } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }, accept ? { accept } : {})
  const inner = (b: Record<string, unknown>, k: string): Record<string, unknown> => { const o = b[k]; if (typeof o !== 'object' || o === null) throw new CallFailure('in-doubt', `GoCardless's answer has no "${k}": it may have acted.`); return o as Record<string, unknown> }
  const conflict = (b: Record<string, unknown>): string | null => {
    const e = b.error as { errors?: { reason?: unknown; links?: { conflicting_resource_id?: unknown } }[] } | undefined
    const x = e?.errors?.find((y) => y.reason === 'idempotent_creation_conflict')
    return typeof x?.links?.conflicting_resource_id === 'string' ? x.links.conflicting_resource_id : null
  }
  const mandateState = (status: string): Mandate['state'] => mapProviderState('mandate', MANDATE_STATES, status).state as Mandate['state']

  /** Every payment of a list, newest first, by cursor (`meta.cursors.after`): more than LOOKUP_PAGES pages is a failed read, never a short list. */
  async function paymentsOf(path: string): Promise<Record<string, unknown>[]> {
    const out: Record<string, unknown>[] = []
    let after: string | null = null
    for (let page = 0; ; page++) {
      const b: Record<string, unknown> = (await call('GET', after ? `${path}&after=${encodeURIComponent(after)}` : path)).body
      if (!Array.isArray(b.payments)) throw new CallFailure('in-doubt', 'GoCardless\'s payments were not the documented shape.')
      out.push(...(b.payments as Record<string, unknown>[]))
      const next: unknown = ((b.meta ?? {}) as { cursors?: { after?: unknown } }).cursors?.after
      if (typeof next !== 'string' || next === '') return out
      if (page + 1 >= LOOKUP_PAGES) throw new CallFailure('in-doubt', 'GoCardless has more payments than one read takes: it cannot say what is absent.')
      after = next
    }
  }
  const toDebit = (p: Record<string, unknown>, mandateId: string, amount: Debit['amount']): Debit => {
    const st = str(p, 'status', 'GoCardless')
    return { debitId: str(p, 'id', 'GoCardless'), mandateId, state: Object.hasOwn(PAYMENT_STATES, st) ? PAYMENT_STATES[st]! : 'unknown', amount }
  }
  const port: MandatePort = {
    async create(req) {
      if (!req.payerRef || !req.payerRef.name) throw new CallFailure('refused', 'A payer is named by QED\'s own party record.')
      if (req.category !== 'standard') throw new CallFailure('refused', 'Only a standard payment is accepted.')
      const ccy = req.maxPerDebit.instrument === 'iso4217:GBP' ? 'GBP' : req.maxPerDebit.instrument === 'iso4217:EUR' ? 'EUR' : null
      if (!ccy || req.maxPerDebit.exponent !== 2 || req.maxPerDebit.minor <= 0n) throw new CallFailure('refused', 'GoCardless Direct Debit here is in pounds (Bacs) or euros (SEPA): a positive amount at two decimal places.')
      if (req.maxPerDebit.minor > BigInt(Number.MAX_SAFE_INTEGER)) throw new CallFailure('refused', 'The maximum is too large.')
      if (!realDate(req.startsOn) || (req.endsOn !== null && (!realDate(req.endsOn) || req.endsOn < req.startsOn))) throw new CallFailure('refused', 'A mandate starts on a real date and, if it ends, ends on or after it.')
      const terms: Terms = { m: Number(req.maxPerDebit.minor), c: ccy, s: req.startsOn, e: req.endsOn, f: req.frequency }
      const made = await call('POST', '/billing_requests', { billing_requests: { mandate_request: { currency: ccy }, metadata: { qed_ref: req.idempotencyKey.slice(0, 128), qed_terms: JSON.stringify(terms) } } }, req.idempotencyKey, [409])
      const id = (made.status === 409 ? conflict(made.body) : null) ?? str(inner(made.body, 'billing_requests'), 'id', 'GoCardless')
      if (!BRQ.test(id)) throw new CallFailure('in-doubt', 'GoCardless\'s billing request id is not the documented shape.')
      const flow = inner((await call('POST', '/billing_request_flows', { billing_request_flows: { redirect_uri: req.returnUrl, exit_uri: req.returnUrl, links: { billing_request: id } } })).body, 'billing_request_flows')
      return { mandateId: id, state: 'pending-approval', redirectUrl: str(flow, 'authorisation_url', 'GoCardless') }
    },
    notify: async () => { throw new CallFailure('refused', 'GoCardless sends the notice itself (Bacs: 3 working days, SEPA Core: 2): QED has no call for it, and QED\'s own reminder is not the scheme\'s notice.') },
    async debit(req) {
      if (!MD.test(req.mandateId)) throw new CallFailure('refused', 'A debit is on a GoCardless mandate (MD...): the payer has authorised it.')
      if (!req.payerRef || !req.payerRef.name) throw new CallFailure('refused', 'A payer is named by QED\'s own party record.')
      if (req.category !== 'standard') throw new CallFailure('refused', 'Only a standard payment is accepted.')
      const m = inner((await call('GET', `/mandates/${req.mandateId}`)).body, 'mandates')
      if (m.status !== 'active') throw new CallFailure('refused', 'That mandate is not active: no debit is asked for on it.')
      const ccy = CURRENCY[String(m.scheme)]
      if (!ccy) throw new CallFailure('refused', 'That mandate\'s scheme is not Bacs or SEPA Core.')
      const terms = req.terms
      if (!terms) throw new CallFailure('refused', 'A debit carries the terms the owner signed (maximum, dates, frequency): QED has none for this one, so no debit is asked for on it.')
      if (!realDate(terms.startsOn) || (terms.endsOn !== null && !realDate(terms.endsOn)) || !['daily', 'weekly', 'monthly', 'yearly', 'as-presented'].includes(terms.frequency) || terms.maxPerDebit.instrument !== `iso4217:${ccy}` || terms.maxPerDebit.exponent !== 2 || terms.maxPerDebit.minor <= 0n) throw new CallFailure('refused', 'The terms of that debit are not valid ones for this mandate (its currency, a real start and end, a known frequency): no debit is asked for on it.')
      if (req.amount.instrument !== `iso4217:${ccy}` || req.amount.exponent !== 2 || req.amount.minor <= 0n || req.amount.minor > BigInt(Number.MAX_SAFE_INTEGER)) throw new CallFailure('refused', `This mandate collects ${ccy === 'GBP' ? 'pounds' : 'euros'} only, a positive amount at two decimal places.`)
      if (req.amount.minor > terms.maxPerDebit.minor) throw new CallFailure('refused', 'That debit is above the mandate\'s maximum.')
      // The date GoCardless will COLLECT on, not the day this is sent: its own earliest date for this mandate.
      const charge = optStr(m, 'next_possible_charge_date')
      if (!charge || !realDate(charge)) throw new CallFailure('in-doubt', 'GoCardless gave no next possible charge date for the mandate: no debit is asked for.')
      if (charge < terms.startsOn) throw new CallFailure('refused', 'The mandate has not begun on the day this would be collected: its start date is later.')
      if (terms.endsOn !== null && charge > terms.endsOn) throw new CallFailure('refused', 'The mandate will have ended by the day this would be collected: its end date is earlier.')
      const period = periodOf(terms.frequency, charge)
      if (period !== null) {   // one debit a period, by CHARGE date: those on the mandate that are not failed or cancelled, other than a repeat of this very key, use it up
        for (const p of await paymentsOf(`/payments?${new URLSearchParams({ mandate: req.mandateId, limit: '500' })}`)) {
          const md = (p.metadata ?? {}) as { qed_ref?: unknown }
          if (md.qed_ref === req.idempotencyKey || ['failed', 'cancelled', 'customer_approval_denied'].includes(String(p.status))) continue
          const day = typeof p.charge_date === 'string' && realDate(p.charge_date) ? p.charge_date : String(p.created_at).slice(0, 10)
          if (periodOf(terms.frequency, day) === period) throw new CallFailure('refused', `This mandate allows one debit a ${terms.frequency === 'daily' ? 'day' : terms.frequency === 'weekly' ? 'week' : terms.frequency === 'monthly' ? 'month' : 'year'} (frequency ${terms.frequency}): one is already taken or under way for ${day}.`)
        }
      }
      const r = await call('POST', '/payments', { payments: { amount: Number(req.amount.minor), currency: ccy, charge_date: charge, metadata: { qed_ref: req.idempotencyKey.slice(0, 128) }, links: { mandate: req.mandateId } } }, req.idempotencyKey, [409])
      let pay: Record<string, unknown>
      if (r.status === 409) {   // the same key was used before: GoCardless names the first payment, which is what this call would have made
        const first = conflict(r.body)
        if (!first || !PM.test(first)) throw new CallFailure('in-doubt', 'GoCardless answered a repeated key without naming the first payment.')
        pay = inner((await call('GET', `/payments/${first}`)).body, 'payments')
      } else pay = inner(r.body, 'payments')
      if (pay.amount !== Number(req.amount.minor) || pay.currency !== ccy) throw new CallFailure('in-doubt', 'The payment GoCardless holds for that key is not this debit.')
      return toDebit(pay, req.mandateId, req.amount)
    },
    async getDebit(id) {
      if (!PM.test(id)) throw new CallFailure('refused', 'A GoCardless debit is a payment (PM...).')
      const p = inner((await call('GET', `/payments/${id}`)).body, 'payments')
      const ccy = String(p.currency)
      if (!Number.isSafeInteger(p.amount) || (ccy !== 'GBP' && ccy !== 'EUR')) throw new CallFailure('in-doubt', 'GoCardless\'s payment has no exact amount.')
      return toDebit(p, optStr((p.links ?? {}) as Record<string, unknown>, 'mandate') ?? '', fiatAmount(ccy, p.amount as number))
    },
    pause: async () => { throw new CallFailure('refused', 'GoCardless has no pause for a mandate (only for a subscription): cancel it, or stop asking for debits.') },
    async revoke(req) {
      if (BRQ.test(req.mandateId)) {
        await call('POST', `/billing_requests/${req.mandateId}/actions/cancel`, { data: { metadata: {} } })
        return { mandateId: req.mandateId, state: 'revoked', redirectUrl: null }
      }
      if (!MD.test(req.mandateId)) throw new CallFailure('refused', 'That is not a GoCardless billing request or mandate.')
      const m = inner((await call('POST', `/mandates/${req.mandateId}/actions/cancel`, { data: { metadata: {} } })).body, 'mandates')
      return { mandateId: req.mandateId, state: mandateState(str(m, 'status', 'GoCardless')), redirectUrl: null }
    },
    async get(id) {
      if (MD.test(id)) return { mandateId: id, state: mandateState(str(inner((await call('GET', `/mandates/${id}`)).body, 'mandates'), 'status', 'GoCardless')), redirectUrl: null }
      if (!BRQ.test(id)) throw new CallFailure('refused', 'That is not a GoCardless billing request or mandate.')
      const b = inner((await call('GET', `/billing_requests/${id}`)).body, 'billing_requests')
      const st = str(b, 'status', 'GoCardless')
      if (st === 'cancelled') return { mandateId: id, state: 'revoked', redirectUrl: null }
      const md = optStr(((b.mandate_request ?? {}) as { links?: Record<string, unknown> }).links ?? {}, 'mandate')
      if (st === 'fulfilled' && md && MD.test(md)) return { mandateId: md, state: mandateState(str(inner((await call('GET', `/mandates/${md}`)).body, 'mandates'), 'status', 'GoCardless')), redirectUrl: null }   // a read: it writes nothing
      return { mandateId: id, state: 'pending-approval', redirectUrl: null }
    },
  }
  return {
    ports: { mandate: port },
    refOf: refOfResult,
    async lookup(portId, operation, key) {
      if (portId !== 'mandate' || operation !== 'debit') throw new CallFailure('refused', `GoCardless cannot be asked for a ${portId} ${operation}.`)
      const since = new Date(ctx.now() - GOCARDLESS_WINDOW_MS).toISOString()
      for (const p of await paymentsOf(`/payments?${new URLSearchParams({ 'created_at[gte]': since, limit: '500' })}`)) {
        if (((p.metadata ?? {}) as { qed_ref?: unknown }).qed_ref !== key) continue
        const ccy = String(p.currency)
        if (!Number.isSafeInteger(p.amount) || (ccy !== 'GBP' && ccy !== 'EUR')) throw new CallFailure('in-doubt', 'GoCardless\'s payment has no exact amount.')
        const d = toDebit(p, optStr((p.links ?? {}) as Record<string, unknown>, 'mandate') ?? '', fiatAmount(ccy, p.amount as number))
        return { providerRef: d.debitId, outcome: d }
      }
      return null
    },
  }
}

export const adapter: AdapterModule = {
  id: 'gocardless', name: 'GoCardless (UK and EU Direct Debit)', ports: ['mandate'], abilities, proveCredential,
  flavours: {
    simulator: { path: '/gocardless' },
    'test-environment': { baseUrl: GOCARDLESS_SANDBOX, hosts: ['api-sandbox.gocardless.com'], credential: 'required' },
    live: { baseUrl: GOCARDLESS_LIVE, hosts: ['api.gocardless.com'], credential: 'required' },
  },
  create: createGoCardless,
}
