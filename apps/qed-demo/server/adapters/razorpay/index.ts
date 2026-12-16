/**
 * Razorpay (India) behind the Pay-in and pay-out port (RazorpayX payouts; Orders for collections) and the Mandate port (UPI Autopay through Recurring Payments).
 * Chosen because it publishes its whole API in Markdown pages, gives a self-serve test mode (keys that start `rzp_test_`), documents a payout idempotency header,
 * and its UPI Autopay test mode registers mandates, runs debits and simulates failures by amount.
 *
 * Read 10 Dec 2026 (https://razorpay.com/docs/...):
 *   api/x/payout-idempotency/make-request.md   header `X-Payout-Idempotency`, 4 to 36 characters (letters, digits, hyphen, underscore, space), mandatory since 15 Mar 2025;
 *                                              a retry must repeat the same body or it is a BAD_REQUEST; POST /v1/payouts { account_number, fund_account_id, amount (paise,
 *                                              minimum 100), currency INR, mode NEFT|RTGS|IMPS|card (UPI payouts are listed in the fetch filter), purpose, reference_id,
 *                                              queue_if_low_balance }; the payout `status` is queued, pending, scheduled, processing, processed, reversed, cancelled,
 *                                              rejected or failed (x/payouts/states-life-cycle.md)
 *   api/x/payouts/fetch-all.md                 GET /v1/payouts?account_number=&reference_id=(40 characters at most)&count=(at most 100)&skip=: asking for a payout by
 *                                              the caller's own reference. "We do not recommend using the Fetch Payout API to check the status": webhooks first.
 *   api/orders/fetch-all.md and create.md      POST /v1/orders { amount, currency, receipt, payment_capture }; GET /v1/orders?receipt=: an order by the caller's receipt
 *   payments/recurring-payments/upi/*.md       registration link POST /v1/subscription_registration/auth_links (customer name, email and contact mandatory; type link;
 *                                              subscription_registration { method upi, max_amount, expire_at, frequency }; the answer is an invoice with `short_url`),
 *                                              GET /v1/invoices/{id}, GET /v1/customers/{id}/tokens, PUT .../tokens/{token}/cancel (answer `cancellation_initiated`),
 *                                              POST /v1/orders with `notification { token_id, payment_after }` (the DECOUPLED pre-debit notice: Razorpay then does not
 *                                              schedule the debit or retry it), POST /v1/payments/create/recurring { email, contact, amount, currency, order_id,
 *                                              customer_id, token, recurring, method upi } answering { razorpay_payment_id }; token states initiated, confirmed, rejected,
 *                                              paused, cancellation_initiated, cancelled; only a `confirmed` token can be debited
 *   payments/recurring-payments/upi/test-mode.md   "Keys that start with `rzp_test_` send all requests to test mode"; test mode does not simulate a customer's pause or revoke
 *                                              in their UPI app, the 24-hour notice gap, retries or the debit windows
 *   webhooks/validate-test.md                  `X-Razorpay-Signature`: HMAC SHA256 of the RAW body with the webhook secret; `x-razorpay-event-id` is unique per event
 *   x/apis/subscribe.md                        payout.pending, queued, initiated, processed, updated, reversed, failed
 *
 * Statement: GET /v1/transactions?account_number=&from=&to=&count=(at most 100)&skip= (api/x/transactions/fetch-all.md): each transaction has `credit`, `debit`, the
 * account `balance` after it and a `source` (the payout, with its id). QED's reference is the source payout's `reference_id` (one GET /v1/payouts/{id} per payout).
 * The fee is NOT a line or a netting here: the documentation's sample moves the balance by `amount` only (10,000,000 then 1,000,000 out leaves 9,000,000 though the
 * payout shows fees 3 and tax 1), so `fee` is null. Days are India Standard Time days. More than STATEMENT_PAGES pages of 100 is a failed read, never a short statement.
 *
 * What it does not do, so the flags and the refusals say so: a customer's UPI pause is made in their UPI app, so `pause` is refused here; no refund call (a refund is a new
 * payout, approved as one); no virtual account (Smart Collect is enabled on request); no payee-name check (Razorpay's account validation is a separate product, not read);
 * UPI person-to-person collect is not offered (IN-021). The payout idempotency window is not documented, so it is null: an in-doubt payout that the lookup cannot find goes
 * to an operator, never to a second send. Payer details (name, email, phone) are sent to Razorpay only on a mandate, because Razorpay requires them there.
 */
import { createHash } from 'node:crypto'
import { CallFailure, type Abilities, type Keyed, type Party, type Resolved } from '../../ports/common.ts'
import type { Debit, Mandate, MandatePort, MandateRequest } from '../../ports/mandate.ts'
import type { Payment, PaymentRequest, PaymentsPort, Rail } from '../../ports/payments.ts'
import type { Statement, StatementLine, StatementPort } from '../../ports/statement.ts'
import { mapProviderState } from '../../ports/states.ts'
import { basic, fiatAmount, jsonCall, minorFor, optStr, str, refOfResult } from '../banking-support.ts'
import type { AdapterContext, AdapterInstance, AdapterModule } from '../types.ts'

export const RAZORPAY_HOST = 'https://api.razorpay.com'
/** The key the simulator accepts when the caller gives none: `key_id:key_secret`. */
/** The most pages of 100 transactions one statement reads. */
export const STATEMENT_PAGES = 20
export const RAZORPAY_SIM_KEY = 'rzp_test_simulatedkey1:simulatedsecret0001'
/**
 * The largest debit with no extra authentication, in paise: Rs 15,000 (the study's IN-023, source S04 paras 4-10). NOT VERIFIED against RBI's own circular: RBI's
 * and NPCI's pages refuse programs (robots), so they are not read by one. The study's higher limit (Rs 1,00,000 for insurance, fund subscriptions and card bills) is NOT
 * used: it depends on the KIND of payment, no verified record of the household's own data decides that, and a caller must not lift the cap by naming a category.
 */
export const UPI_AUTOPAY_CAP = 1_500_000
const IST_OFFSET_MS = 330 * 60_000
const DAY_MS = 86_400_000

export const abilities: Abilities = {
  lookupByReference: true, idempotency: { supported: true, windowMs: null }, refunds: false, partFills: false, webhooks: true, statements: true, retentionMs: null,
  source: [
    { url: 'https://razorpay.com/docs/api/x/payout-idempotency/make-request.md', readOn: '2026-12-10' },
    { url: 'https://razorpay.com/docs/api/x/payouts/fetch-all.md', readOn: '2026-12-10' },
    { url: 'https://razorpay.com/docs/x/payouts/states-life-cycle.md', readOn: '2026-12-10' },
    { url: 'https://razorpay.com/docs/api/orders/fetch-all.md', readOn: '2026-12-10' },
    { url: 'https://razorpay.com/docs/api/x/transactions/fetch-all.md', readOn: '2026-12-10' },
    { url: 'https://razorpay.com/docs/api/payments/recurring-payments/upi/create-authorization-transaction.md', readOn: '2026-12-10' },
    { url: 'https://razorpay.com/docs/api/payments/recurring-payments/upi/create-subsequent-payments.md', readOn: '2026-12-10' },
    { url: 'https://razorpay.com/docs/api/payments/recurring-payments/upi/tokens.md', readOn: '2026-12-10' },
    { url: 'https://razorpay.com/docs/payments/recurring-payments/upi/test-mode.md', readOn: '2026-12-10' },
    { url: 'https://razorpay.com/docs/webhooks/validate-test.md', readOn: '2026-12-10' },
  ],
}

/**
 * A key is `key_id:key_secret` (HTTP Basic). Only what a page read says is a proof: "Keys that start with `rzp_test_` send all requests to test mode"
 * (https://razorpay.com/docs/payments/recurring-payments/upi/test-mode.md, read 10 Dec 2026). No page read documents the live prefix, so a live key proves
 * NOTHING (`unknown`, refused everywhere) until the live format is read on an official page. Razorpay serves test and live from ONE host: `sandbox` is protected
 * by this proof and by the installation holding no live credential (ADR-1 A2; the register line is in the lane's design note).
 */
export function proveCredential(secret: string): 'test' | 'live' | 'unknown' {
  return /^rzp_test_[A-Za-z0-9]{8,}:[A-Za-z0-9]{8,}$/.test(secret) ? 'test' : 'unknown'
}

export const PAYOUT_STATES: Readonly<Record<string, string>> = { pending: 'created', queued: 'created', scheduled: 'created', processing: 'submitted', processed: 'settled', reversed: 'reversed', cancelled: 'failed', rejected: 'failed', failed: 'failed' }
export const ORDER_STATES: Readonly<Record<string, string>> = { created: 'created', attempted: 'submitted', paid: 'settled' }
export const PAYMENT_STATES: Readonly<Record<string, string>> = { created: 'submitted', authorized: 'submitted', captured: 'settled', failed: 'failed', refunded: 'returned' }
export const TOKEN_STATES: Readonly<Record<string, string>> = { initiated: 'pending-approval', confirmed: 'active', rejected: 'failed', paused: 'paused', cancellation_initiated: 'revoking', cancelled: 'revoked' }
export const INVOICE_STATES: Readonly<Record<string, string>> = { draft: 'created', issued: 'pending-approval', partially_paid: 'pending-approval', paid: 'pending-approval', cancelled: 'revoked', expired: 'expired', deleted: 'revoked' }
const RAILS: Readonly<Partial<Record<Rail, string>>> = { imps: 'IMPS', neft: 'NEFT', rtgs: 'RTGS', upi: 'UPI' }
const FREQ: Readonly<Record<MandateRequest['frequency'], string>> = { daily: 'daily', weekly: 'weekly', monthly: 'monthly', yearly: 'yearly', 'as-presented': 'as_presented' }

/** QED's key as Razorpay's payout idempotency header (4 to 36 of letters, digits, hyphen, underscore, space): always a digest, so any QED key fits. */
export const idempotencyHeader = (key: string): string => createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 36)
/** QED's key as Razorpay's `reference_id` and `receipt` (40 characters at most): the key itself when it fits, else a digest of it. Stable, so the lookup asks for the same text. */
export const referenceOf = (key: string): string => (key.length <= 40 ? key : `q${createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 39)}`)
const FUND = /^fa_[A-Za-z0-9]+$/, ORDER = /^order_[A-Za-z0-9]+$/, PAYOUT = /^pout_[A-Za-z0-9]+$/, PAYMENT = /^pay_[A-Za-z0-9]+$/, INVOICE = /^inv_[A-Za-z0-9]+$/
const TOKEN_ID = /^(cust_[A-Za-z0-9]+):(token_[A-Za-z0-9]+)$/
const unix = (ms: number): number => Math.floor(ms / 1000)
/** The start of a calendar date in India Standard Time, as a unix second. */
const istStart = (d: string): number => { const t = Date.parse(`${d}T00:00:00Z`); if (!Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== d) throw new CallFailure('refused', 'A date is YYYY-MM-DD.'); return unix(t - IST_OFFSET_MS) }

export function createRazorpay(ctx: AdapterContext): AdapterInstance {
  const secret = ctx.secret ?? RAZORPAY_SIM_KEY
  const [keyId, keySecret] = [secret.slice(0, secret.indexOf(':')), secret.slice(secret.indexOf(':') + 1)]
  const headers = (extra: Record<string, string> = {}): Record<string, string> => ({ authorization: basic(keyId, keySecret), accept: 'application/json', 'content-type': 'application/json', ...extra })
  const call = (method: string, path: string, body?: unknown, extra?: Record<string, string>) => jsonCall(ctx.transport, 'Razorpay', `${ctx.baseUrl}${path}`, { method, headers: headers(extra), ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const account = (): string => { const a = ctx.settings.accountNumber; if (!a || !/^[A-Za-z0-9]{6,24}$/.test(a)) throw new CallFailure('refused', 'No RazorpayX account number is set for this household.'); return a }
  const paise = (n: unknown): ReturnType<typeof fiatAmount> => { if (typeof n !== 'number' || !Number.isSafeInteger(n)) throw new CallFailure('in-doubt', 'Razorpay\'s object has no exact amount: it may have acted.'); return fiatAmount('INR', n) }
  /** The payer, as the framework resolved it at send time (the request held only a `party:` reference): Razorpay mandates a name, an email and a phone. */
  const needPayer = (p: Party): { name: string; email: string; contact: string } => {
    if (!p || !p.name || !p.email || !p.phone) throw new CallFailure('refused', 'Razorpay needs the payer\'s name, email and phone for a UPI mandate, and QED holds them for this payer.')
    return { name: p.name, email: p.email, contact: p.phone.replace(/[^\d+]/g, '') }
  }
  const standardOnly = (c: string): void => { if (c !== 'standard') throw new CallFailure('refused', 'Only a standard payment is accepted: no verified record of the household\'s own data decides another kind, so the higher limit is not given.') }

  const payoutPayment = (o: Record<string, unknown>): Payment => {
    const m = mapProviderState('payout', PAYOUT_STATES, str(o, 'status', 'Razorpay'))
    const sd = o.status_details as { description?: unknown } | null | undefined
    const rail = (Object.entries(RAILS).find(([, v]) => v === o.mode)?.[0] ?? 'imps') as Rail
    return { paymentId: str(o, 'id', 'Razorpay'), qedReference: optStr(o, 'reference_id') ?? '', state: m.state as Payment['state'], rail, amount: paise(o.amount), reason: sd && typeof sd.description === 'string' ? sd.description.slice(0, 200) : null }
  }
  const orderPayment = (o: Record<string, unknown>): Payment => ({ paymentId: str(o, 'id', 'Razorpay'), qedReference: optStr(o, 'receipt') ?? '', state: mapProviderState('payment', ORDER_STATES, str(o, 'status', 'Razorpay')).state as Payment['state'], rail: 'upi', amount: paise(o.amount), reason: null })

  const payments: PaymentsPort = {
    async payout(req: Keyed<Resolved<PaymentRequest>>) {
      const mode = RAILS[req.rail]
      if (!mode) throw new CallFailure('refused', `Razorpay pays by UPI, IMPS, NEFT and RTGS here; ${req.rail} is not offered.`)
      if (!FUND.test(req.payee.accountRef)) throw new CallFailure('refused', 'An Indian payee is a Razorpay fund account id (fa_...): the payee is added and checked before a payout.')
      const amount = minorFor(req.amount, 'INR')
      if (amount < 100) throw new CallFailure('refused', 'Razorpay\'s smallest payout is 100 paise.')   // rupee-ok: an Indian rail, in rupees and paise
      const body = { account_number: account(), fund_account_id: req.payee.accountRef, amount, currency: 'INR', mode, purpose: 'payout', queue_if_low_balance: false, reference_id: referenceOf(req.idempotencyKey) }
      return payoutPayment((await call('POST', '/v1/payouts', body, { 'x-payout-idempotency': idempotencyHeader(req.idempotencyKey) })).body)
    },
    async collect(req: Keyed<Resolved<PaymentRequest>>) {
      if (req.rail !== 'upi') throw new CallFailure('refused', 'Razorpay collections here are UPI orders the payer completes in their own UPI app.')
      const body = { amount: minorFor(req.amount, 'INR'), currency: 'INR', receipt: referenceOf(req.idempotencyKey), payment_capture: true }
      return orderPayment((await call('POST', '/v1/orders', body)).body)
    },
    cancel: async () => { throw new CallFailure('refused', 'Razorpay payouts here are never queued, and only a queued payout can be cancelled: there is nothing to cancel.') },
    refund: async () => { throw new CallFailure('refused', 'Razorpay has no customer refund call here: a refund is a new payout, approved as one.') },
    createVirtualAccount: async () => { throw new CallFailure('refused', 'Razorpay virtual accounts are enabled on request: not offered here.') },
    checkPayeeName: async () => ({ match: 'unavailable', registeredName: null }),
    async getPayment(id) {
      if (PAYOUT.test(id)) return payoutPayment((await call('GET', `/v1/payouts/${id}`)).body)
      if (ORDER.test(id)) return orderPayment((await call('GET', `/v1/orders/${id}`)).body)
      if (PAYMENT.test(id)) {   // a mandate debit is a payment: read it here (the Mandate port has no debit getter)
        const o = (await call('GET', `/v1/payments/${id}`)).body
        const e = optStr(o, 'error_description')
        return { paymentId: id, qedReference: '', state: mapProviderState('payment', PAYMENT_STATES, str(o, 'status', 'Razorpay')).state as Payment['state'], rail: 'upi', amount: paise(o.amount), reason: e ? e.slice(0, 200) : null }
      }
      throw new CallFailure('refused', 'That is not a Razorpay payout, order or payment id.')
    },
    async lookupByReference(ref) { const f = await find(ref); return f ? (f.outcome as Payment) : null },
  }

  async function find(key: string): Promise<{ providerRef: string; outcome: unknown } | null> {
    const ref = referenceOf(key)
    const p = (await call('GET', `/v1/payouts?${new URLSearchParams({ account_number: account(), reference_id: ref, count: '100' })}`)).body
    if (!Array.isArray(p.items)) throw new CallFailure('in-doubt', 'Razorpay\'s list was not the documented shape.')
    const hit = p.items.find((x) => typeof x === 'object' && x !== null && (x as Record<string, unknown>).reference_id === ref) as Record<string, unknown> | undefined
    if (hit) { const pay = payoutPayment(hit); return { providerRef: pay.paymentId, outcome: pay } }
    if (p.items.length >= 100) throw new CallFailure('in-doubt', 'Razorpay has more payouts under this reference than one lookup reads.')
    const o = (await call('GET', `/v1/orders?${new URLSearchParams({ receipt: ref, count: '100' })}`)).body
    if (!Array.isArray(o.items)) throw new CallFailure('in-doubt', 'Razorpay\'s list was not the documented shape.')
    const ho = o.items.find((x) => typeof x === 'object' && x !== null && (x as Record<string, unknown>).receipt === ref) as Record<string, unknown> | undefined
    if (ho) { const pay = orderPayment(ho); return { providerRef: pay.paymentId, outcome: pay } }
    if (o.items.length >= 100) throw new CallFailure('in-doubt', 'Razorpay has more orders under this receipt than one lookup reads.')
    return null
  }

  // ------------------------------------------------------------------------------------------------ the mandate (UPI Autopay)
  const tokenMandate = async (cust: string, token: string): Promise<Mandate> => {
    const b = (await call('GET', `/v1/customers/${cust}/tokens`)).body
    const t = Array.isArray(b.items) ? (b.items.find((x) => typeof x === 'object' && x !== null && (x as Record<string, unknown>).id === token) as Record<string, unknown> | undefined) : undefined
    if (!t) throw new CallFailure('refused', 'Razorpay has no such token for that customer.', { status: 404 })
    return { mandateId: `${cust}:${token}`, state: mapProviderState('mandate', TOKEN_STATES, str(t, 'status', 'Razorpay')).state as Mandate['state'], redirectUrl: null }
  }
  const idsOf = (mandateId: string): { cust: string; token: string } => { const m = TOKEN_ID.exec(mandateId); if (!m) throw new CallFailure('refused', 'A Razorpay mandate to act on is "<customer id>:<token id>" (known once the payer has approved it).'); return { cust: m[1]!, token: m[2]! } }

  const mandate: MandatePort = {
    async create(req) {
      if (req.maxPerDebit.instrument !== 'iso4217:INR') throw new CallFailure('refused', 'UPI Autopay is in rupees.')   // rupee-ok: an Indian rail, in rupees and paise
      const max = minorFor(req.maxPerDebit, 'INR')
      standardOnly(req.category)
      if (max < 100) throw new CallFailure('refused', 'A mandate\'s maximum debit is at least 100 paise.')   // rupee-ok: an Indian rail, in rupees and paise
      if (max > UPI_AUTOPAY_CAP) throw new CallFailure('refused', `A UPI mandate's maximum is at most ${UPI_AUTOPAY_CAP / 100} rupees (the e-mandate rule): a larger one needs extra authentication on every debit.`)   // rupee-ok: UPI Autopay is in rupees
      const payer = needPayer(req.payerRef)
      const body = {
        customer: payer, type: 'link', amount: 100, currency: 'INR', description: 'Set up a recurring payment',
        subscription_registration: { method: 'upi', max_amount: max, ...(req.endsOn ? { expire_at: istStart(req.endsOn) + 86_399 } : {}), frequency: FREQ[req.frequency] },
        receipt: referenceOf(req.idempotencyKey), email_notify: false, sms_notify: false, expire_by: unix(ctx.now()) + 7 * 86_400,
      }
      const o = (await call('POST', '/v1/subscription_registration/auth_links', body)).body
      return { mandateId: str(o, 'id', 'Razorpay'), state: 'pending-approval', redirectUrl: str(o, 'short_url', 'Razorpay') }
    },
    async notify(req) {
      standardOnly(req.category)   // a payer is never warned of a debit that would never be taken
      if (minorFor(req.amount, 'INR') > UPI_AUTOPAY_CAP) throw new CallFailure('refused', `A debit above ${UPI_AUTOPAY_CAP / 100} rupees needs extra authentication: it is not taken, so the payer is not warned of it.`)   // rupee-ok: UPI Autopay is in rupees
      const { cust, token } = idsOf(req.mandateId)
      const at = istStart(req.debitOn)
      if (at * 1000 - ctx.now() < DAY_MS) throw new CallFailure('refused', 'The payer is told at least 24 hours before a debit (the e-mandate rule): the debit date is too near.')
      void cust
      const o = (await call('POST', '/v1/orders', { amount: minorFor(req.amount, 'INR'), currency: 'INR', payment_capture: true, receipt: referenceOf(req.idempotencyKey), notes: { qed_token: token, qed_after: String(at) }, notification: { token_id: token, payment_after: at } })).body
      return { noticeId: str(o, 'id', 'Razorpay') }
    },
    async debit(req): Promise<Debit> {
      const { cust, token } = idsOf(req.mandateId)
      const amount = minorFor(req.amount, 'INR')
      standardOnly(req.category)
      if (req.terms && req.amount.minor > req.terms.maxPerDebit.minor) throw new CallFailure('refused', 'That debit is above the mandate\'s maximum.')
      if (amount > UPI_AUTOPAY_CAP) throw new CallFailure('refused', `A debit above ${UPI_AUTOPAY_CAP / 100} rupees needs extra authentication: it is not taken.`)   // rupee-ok: UPI Autopay is in rupees
      if (req.noticeId === null || !ORDER.test(req.noticeId)) throw new CallFailure('refused', 'A UPI debit follows its pre-debit notice: name the notice (a Razorpay order id).')
      // The debit IS the notice: same token, same amount, not used before, and not before the day the payer was told (24 hours ahead, IN-023).
      const o = (await call('GET', `/v1/orders/${req.noticeId}`)).body
      const notes = (typeof o.notes === 'object' && o.notes !== null ? (o.notes as Record<string, unknown>) : {})
      const after = Number(notes.qed_after)
      if (notes.qed_token !== token || !Number.isSafeInteger(after)) throw new CallFailure('refused', 'That notice is not for this mandate.')
      if (o.amount !== amount) throw new CallFailure('refused', 'That notice is for another amount.')
      if (o.status !== 'created') throw new CallFailure('refused', 'That notice has been used.')
      if (ctx.now() < after * 1000) throw new CallFailure('refused', 'The payer was told of a later day: the debit is not taken before it.')
      if (ctx.now() >= after * 1000 + 86_400_000) throw new CallFailure('refused', 'That notice has expired: it covered one day (India\'s date), and a debit later than that day needs a new notice.')   // `after` is the start of that day in India
      const payer = needPayer(req.payerRef)
      const r = (await call('POST', '/v1/payments/create/recurring', { email: payer.email, contact: payer.contact, amount, currency: 'INR', order_id: req.noticeId, customer_id: cust, token, recurring: true, method: 'upi', description: 'Recurring payment' })).body
      return { debitId: str(r, 'razorpay_payment_id', 'Razorpay'), mandateId: req.mandateId, state: 'submitted', amount: fiatAmount('INR', amount) }
    },
    pause: async () => { throw new CallFailure('refused', 'A UPI mandate is paused by the payer in their UPI app: Razorpay has no merchant call for it.') },
    async revoke(req) {
      if (INVOICE.test(req.mandateId)) {   // a registration link the payer has not approved: withdrawn (only an `issued` link can be, per the documentation)
        const r = (await call('POST', `/v1/invoices/${req.mandateId}/cancel`)).body
        return { mandateId: req.mandateId, state: mapProviderState('mandate', INVOICE_STATES, str(r, 'status', 'Razorpay')).state as Mandate['state'], redirectUrl: null }
      }
      const { cust, token } = idsOf(req.mandateId)
      const r = (await call('PUT', `/v1/customers/${cust}/tokens/${token}/cancel`)).body
      // what Razorpay says: `cancellation_initiated` is NOT final (revoking); the payer's bank and NPCI confirm it
      return { mandateId: req.mandateId, state: mapProviderState('mandate', TOKEN_STATES, str(r, 'status', 'Razorpay')).state as Mandate['state'], redirectUrl: null }
    },
    async getDebit(id) {
      if (!PAYMENT.test(id)) throw new CallFailure('refused', 'A Razorpay debit is a payment (pay_...).')
      const o = (await call('GET', `/v1/payments/${id}`)).body
      const tok = optStr(o, 'token_id'), cust = optStr(o, 'customer_id')
      return { debitId: id, mandateId: tok && cust ? `${cust}:${tok}` : '', state: ({ created: 'submitted', authorized: 'submitted', captured: 'settled', failed: 'failed', refunded: 'returned' } as Record<string, Debit['state']>)[str(o, 'status', 'Razorpay')] ?? 'unknown', amount: paise(o.amount) }
    },
    async get(id) {
      if (TOKEN_ID.test(id)) { const { cust, token } = idsOf(id); return tokenMandate(cust, token) }
      if (!INVOICE.test(id)) throw new CallFailure('refused', 'That is not a Razorpay registration link or mandate id.')
      const inv = (await call('GET', `/v1/invoices/${id}`)).body
      const st = str(inv, 'status', 'Razorpay')
      const paidWith = optStr(inv, 'payment_id')
      if (st === 'paid' && paidWith) {
        const p = (await call('GET', `/v1/payments/${paidWith}`)).body
        const tid = optStr(p, 'token_id'), cid = optStr(p, 'customer_id') ?? optStr(inv, 'customer_id')
        if (tid && cid) return tokenMandate(cid, tid)
      }
      return { mandateId: id, state: mapProviderState('mandate', INVOICE_STATES, st).state as Mandate['state'], redirectUrl: optStr(inv, 'short_url') }
    },
  }

  const DAY = /^\d{4}-\d{2}-\d{2}$/
  const statement: StatementPort = {
    async fetchStatement(q) {
      if (!DAY.test(q.from) || !DAY.test(q.to) || q.from > q.to) throw new CallFailure('refused', 'A statement is two dates, from not after to.')
      if (q.account !== account()) throw new CallFailure('refused', 'That is not this household\'s RazorpayX account.')
      const fromT = istStart(q.from), toT = istStart(q.to) + 86_399
      type Tx = { id: string; at: number; credit: number; debit: number; balance: number; source: Record<string, unknown> | null }
      const txs: Tx[] = []
      for (let page = 0, skip = 0; ; page++, skip += 100) {
        const b = (await call('GET', `/v1/transactions?${new URLSearchParams({ account_number: q.account, from: String(fromT), to: String(toT), count: '100', skip: String(skip) })}`)).body
        if (!Array.isArray(b.items)) throw new CallFailure('in-doubt', 'Razorpay\'s transactions were not the documented shape.')
        for (const x of b.items as Record<string, unknown>[]) {
          if (!Number.isSafeInteger(x.credit) || !Number.isSafeInteger(x.debit) || !Number.isSafeInteger(x.balance) || !Number.isSafeInteger(x.created_at) || x.currency !== 'INR') throw new CallFailure('in-doubt', 'A Razorpay transaction has no exact amount, balance or date.')
          txs.push({ id: str(x, 'id', 'Razorpay'), at: x.created_at as number, credit: x.credit as number, debit: x.debit as number, balance: x.balance as number, source: typeof x.source === 'object' && x.source !== null ? (x.source as Record<string, unknown>) : null })
        }
        if (b.items.length < 100) break
        if (page + 1 >= STATEMENT_PAGES) throw new CallFailure('in-doubt', 'The statement has more lines than one read takes: it is not given short.')
      }
      // The provider's OWN order is kept (never re-sorted by second: several can share one). Its order is proved by the balance each line leaves: oldest first or newest
      // first, every balance must follow from the one before it; an order that chains neither way is a failed read, not a guessed one.
      const net = (t: Tx): number => t.credit - t.debit
      const chainsUp = txs.every((t, i) => i === 0 || t.balance === txs[i - 1]!.balance + net(t))
      const chainsDown = txs.every((t, i) => i === 0 || txs[i - 1]!.balance === t.balance + net(txs[i - 1]!))
      if (txs.length > 1 && !chainsUp && !chainsDown) throw new CallFailure('in-doubt', 'The balances of Razorpay\'s transactions do not chain in the order given: the statement is not built from a guessed order.')
      if (txs.length > 1 && !chainsUp) txs.reverse()
      const opening = txs.length ? txs[0]!.balance - net(txs[0]!) : 0
      const refs = new Map<string, string | null>()
      const qedRef = async (src: Record<string, unknown> | null): Promise<string | null> => {
        if (!src || src.entity !== 'payout' || typeof src.id !== 'string' || !PAYOUT.test(src.id)) return null
        if (refs.has(src.id)) return refs.get(src.id)!
        const r = optStr((await call('GET', `/v1/payouts/${src.id}`)).body, 'reference_id')
        // the reference is the key itself when it fits 40 characters; a digest otherwise (the matcher compares it with referenceOf(key))
        refs.set(src.id, r); return r
      }
      const lines: StatementLine[] = []
      const day = (t: number): string => new Date(t * 1000 + IST_OFFSET_MS).toISOString().slice(0, 10)
      for (const t of txs) {
        const amt = net(t); if (amt === 0) continue
        lines.push({ reference: typeof t.source?.id === 'string' ? t.source.id : t.id, qedReference: await qedRef(t.source), batchId: null, postedOn: day(t.at), valueDate: day(t.at), direction: amt > 0 ? 'in' : 'out', amount: fiatAmount('INR', Math.abs(amt)), fee: null, description: typeof t.source?.entity === 'string' ? t.source.entity : 'transaction' })
      }
      const closing = txs.length ? txs[txs.length - 1]!.balance : opening
      return { providerStatementId: `razorpay:${q.account}:${q.from}:${q.to}`, account: q.account, from: q.from, to: q.to, opening: fiatAmount('INR', opening), closing: fiatAmount('INR', closing), lines } satisfies Statement
    },
  }
  return {
    ports: { payments, mandate, statement },
    refOf: refOfResult,
    async lookup(portId, operation, key) {
      if (portId === 'payments' && (operation === 'payout' || operation === 'collect')) return find(key)
      throw new CallFailure('refused', `Razorpay cannot be asked for a ${portId} ${operation}.`)
    },
  }
}

export const adapter: AdapterModule = {
  id: 'razorpay', name: 'Razorpay (India: UPI, IMPS, NEFT, RTGS payouts; UPI orders; UPI Autopay)', ports: ['payments', 'mandate', 'statement'], abilities, proveCredential,
  flavours: {
    simulator: { path: '/razorpay' },
    'test-environment': { baseUrl: RAZORPAY_HOST, hosts: ['api.razorpay.com'], credential: 'required' },
    live: { baseUrl: RAZORPAY_HOST, hosts: ['api.razorpay.com'], credential: 'required' },
  },
  create: createRazorpay,
}
