/**
 * The simulator of Razorpay's documented subset that server/adapters/razorpay uses (read 10 Dec 2026, the pages cited there):
 *   POST /v1/payouts                       header X-Payout-Idempotency (4 to 36 of letters, digits, hyphen, underscore, space) is MANDATORY; a repeat with the same
 *                                          body returns the first payout, a repeat with another body is 400 BAD_REQUEST_ERROR; account_number, fund_account_id, amount
 *                                          (paise, at least 100), currency INR, mode NEFT|RTGS|IMPS|UPI, purpose, reference_id (at most 40). status `processing`, or
 *                                          `queued` when the balance is short and queue_if_low_balance is set (else 400)
 *   GET  /v1/payouts, /v1/payouts/{id}     account_number required; reference_id, count (at most 100), skip; { entity: collection, count, items }
 *   GET  /v1/transactions                  account_number required; from, to (unix), count (at most 100), skip; transactions with credit, debit, balance (after) and a `source`
 *                                          (the payout: id, entity, amount, fees, mode); a payout posts a debit of its AMOUNT only (fees are not in the balance, as the sample shows)
 *   POST /v1/orders, GET /v1/orders(?receipt=), GET /v1/orders/{id}     amount, currency INR, receipt, payment_capture, notification { token_id, payment_after }
 *   POST /v1/subscription_registration/auth_links, GET /v1/invoices/{id}  customer name, email, contact mandatory; type link; subscription_registration { method upi,
 *                                          max_amount, expire_at, frequency }; answers an invoice with `short_url`, status issued
 *   POST /v1/invoices/{id}/cancel          only an `issued` registration link can be cancelled (documented)
 *   GET  /v1/customers/{id}/tokens, PUT /v1/customers/{id}/tokens/{token}/cancel   tokens: initiated, confirmed, rejected, paused, cancellation_initiated, cancelled
 *   POST /v1/payments/create/recurring, GET /v1/payments/{id}   a debit needs a confirmed token, an amount at most max_amount, an unexpired token, an order of the same
 *                                          amount that has not been used (it does NOT enforce the 24-hour gap: test mode documents it does not, so the ADAPTER does); the documented failure amounts (201 insufficient funds, 101 bank error) end `failed`; 100 is captured
 * Errors are { error: { code, description, source, step, reason, metadata } } with 400 BAD_REQUEST_ERROR, 401 for a bad key.
 * Test mode as documented: it does NOT simulate a customer's pause or revoke in their UPI app, the 24-hour notice gap, retries or the debit windows, and neither does this.
 * Faults are the host's. `webhookRequest` builds a delivery signed as Razorpay documents.
 */
import { createHash, createHmac } from 'node:crypto'
import type { Abilities } from '../../server/ports/common.ts'
import type { SimProvider, SimRequest, SimResponse } from '../host.ts'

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
export const SIM_KEY = 'rzp_test_simulatedkey1:simulatedsecret0001'
export const SIM_ACCOUNT = 'SIMACCT0000000001'
export const SIM_FUND_ACCOUNT = 'fa_simulatedfund0001'
/** The documented auto-debit failure amounts this simulator reproduces (paise): the payment ends `failed`, the token stays confirmed. */
export const DEBIT_FAILURES: Readonly<Record<number, { code: string; reason: string; description: string }>> = {
  101: { code: 'GATEWAY_ERROR', reason: 'remitter_bank_error', description: 'Your bank is experiencing technical issues. Please try again later.' },
  201: { code: 'GATEWAY_ERROR', reason: 'insufficient_funds', description: 'Insufficient balance in your account. Please add funds and try again.' },
}

type Obj = Record<string, unknown>
export interface RazorpaySim extends SimProvider {
  /** Paise on the RazorpayX account. */
  balance: number
  transactions: Obj[]
  payouts: Obj[]; orders: Obj[]; invoices: Obj[]; tokens: Obj[]; payments: Obj[]
  now: () => number
  /** The simulated banks finish a payout. */
  finishPayout(id: string, to: 'processed' | 'reversed' | 'failed'): void
  /** The simulated customer approves or declines the registration of this link (what test mode does by itself). */
  /** Money arriving in the account (a bank transfer into it). */
  credit(paise: number): void
  registerMandate(invoiceId: string, outcome: 'confirmed' | 'rejected'): { customerId: string; tokenId: string } | null
  setTokenStatus(tokenId: string, status: string): void
  webhookRequest(event: { id: string; event: string; payload: Obj }, secret: string): { headers: Record<string, string>; body: string }
}

const json = (status: number, o: unknown): SimResponse => ({ status, headers: { 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify(o) })
const bad = (description: string, field?: string, status = 400): SimResponse => json(status, { error: { code: 'BAD_REQUEST_ERROR', description, source: 'business', step: null, reason: 'input_validation_failed', metadata: {}, ...(field ? { field } : {}) } })

export function simulator(o: { now?: () => number } = {}): RazorpaySim {
  let n = 0
  const idem = new Map<string, { hash: string; id: string }>()
  const nid = (p: string): string => `${p}_${(++n).toString(36).padStart(3, '0')}Sim${n}Razor`
  const post = (credit: number, debit: number, source: Obj): void => { s.transactions.push({ id: nid('txn'), entity: 'transaction', account_number: SIM_ACCOUNT, amount: credit || debit, currency: 'INR', credit, debit, balance: s.balance, source, created_at: Math.floor(s.now() / 1000) }) }
  const s: RazorpaySim = {
    id: 'razorpay', abilities, balance: 10_000_000, transactions: [], payouts: [], orders: [], invoices: [], tokens: [], payments: [], now: o.now ?? Date.now,
    reset() { s.balance = 10_000_000; for (const a of [s.transactions, s.payouts, s.orders, s.invoices, s.tokens, s.payments]) a.length = 0; idem.clear(); n = 0 },
    finishPayout(id, to) {
      const p = s.payouts.find((x) => x.id === id); if (!p) return
      if (to === 'reversed' || to === 'failed') { s.balance += p.amount as number; post(p.amount as number, 0, { id: `rvrs_${String(p.id).slice(5)}`, entity: 'reversal', payout_id: p.id, amount: p.amount }) }
      p.status = to
      p.status_details = { description: to === 'processed' ? 'Payout is processed and the money has been credited into the beneficiaries account' : 'The payout did not reach the beneficiary.', source: to === 'processed' ? 'beneficiary_bank' : 'business', reason: `payout_${to}` }
    },
    credit(paise) { s.balance += paise; post(paise, 0, { id: nid('bt'), entity: 'bank_transfer', payer_name: 'Simulated payer', mode: 'NEFT', amount: paise }) },
    registerMandate(invoiceId, outcome) {
      const inv = s.invoices.find((x) => x.id === invoiceId); if (!inv) return null
      const customerId = String(inv.customer_id), tokenId = nid('token')
      const reg = inv.subscription_registration as Obj
      s.tokens.push({ id: tokenId, entity: 'token', customer_id: customerId, method: 'upi', status: outcome, max_amount: reg.max_amount, expire_at: reg.expire_at ?? null, frequency: reg.frequency, created_at: Math.floor(s.now() / 1000) })
      if (outcome === 'confirmed') {
        const pid = nid('pay')
        s.payments.push({ id: pid, entity: 'payment', status: 'captured', amount: inv.amount, currency: 'INR', method: 'upi', customer_id: customerId, token_id: tokenId, invoice_id: invoiceId, order_id: inv.order_id })
        inv.status = 'paid'; inv.payment_id = pid
      }
      return { customerId, tokenId }
    },
    setTokenStatus(tokenId, status) { const t = s.tokens.find((x) => x.id === tokenId); if (t) t.status = status },
    webhookRequest: (event, secret) => { const body = JSON.stringify({ entity: 'event', account_id: 'acc_SimulatedAcct1', event: event.event, contains: Object.keys(event.payload), payload: event.payload, created_at: Math.floor(s.now() / 1000) }); return { headers: { 'x-razorpay-signature': createHmac('sha256', secret).update(body).digest('hex'), 'x-razorpay-event-id': event.id, 'content-type': 'application/json' }, body } },
    handle(req: SimRequest): SimResponse {
      const auth = req.headers.authorization
      const cred = auth?.startsWith('Basic ') ? Buffer.from(auth.slice(6), 'base64').toString('utf8') : ''
      if (cred !== SIM_KEY) return json(401, { error: { code: 'BAD_REQUEST_ERROR', description: 'The api key provided is invalid', source: 'business', step: null, reason: null, metadata: {} } })
      let b: Obj = {}
      if (req.method !== 'GET' && req.body.length) { try { const x = JSON.parse(req.body.toString('utf8')) as unknown; if (typeof x !== 'object' || x === null || Array.isArray(x)) throw new Error('shape'); b = x as Obj } catch { return bad('The request body is not valid JSON.') } }
      const m = req.method, p = req.path
      const page = <T>(items: T[]): T[] => { const count = req.query.has('count') ? Number(req.query.get('count')) : 10, skip = req.query.has('skip') ? Number(req.query.get('skip')) : 0; return items.slice(skip, skip + Math.min(count, 100)) }
      const collection = (items: Obj[]): SimResponse => { const r = page(items); return json(200, { entity: 'collection', count: r.length, items: r }) }
      const t = Math.floor(s.now() / 1000)

      if (m === 'POST' && p === '/v1/payouts') {
        const key = req.headers['x-payout-idempotency']
        if (typeof key !== 'string' || key === '') return bad('Idempotency key is missing. Include idempotency header and key in the request.', 'X-Payout-Idempotency')
        if (!/^[A-Za-z0-9_\- ]{4,36}$/.test(key)) return bad('The idempotency key must be 4 to 36 characters: letters, numbers, hyphens, underscores and spaces.', 'X-Payout-Idempotency')
        const hash = createHash('sha256').update(JSON.stringify(Object.entries(b).sort())).digest('hex')
        const have = idem.get(key)
        if (have) return have.hash === hash ? json(200, s.payouts.find((x) => x.id === have.id)) : bad('The idempotency key was used with a different request body.', 'X-Payout-Idempotency')
        if (b.account_number !== SIM_ACCOUNT) return bad('The account number is invalid.', 'account_number')
        if (typeof b.fund_account_id !== 'string' || !/^fa_[A-Za-z0-9]+$/.test(b.fund_account_id)) return bad('The fund account id is invalid.', 'fund_account_id')
        if (!Number.isSafeInteger(b.amount) || (b.amount as number) < 100) return bad('The amount must be at least 100 paise.', 'amount')   // rupee-ok: an Indian rail, in rupees and paise
        if (b.currency !== 'INR') return bad('The currency must be INR.', 'currency')
        if (!['NEFT', 'RTGS', 'IMPS', 'UPI'].includes(String(b.mode))) return bad('The payout mode is invalid (it is case-sensitive).', 'mode')
        if (typeof b.purpose !== 'string' || b.purpose === '') return bad('The purpose is required.', 'purpose')
        if (b.reference_id !== undefined && (typeof b.reference_id !== 'string' || b.reference_id.length > 40)) return bad('The reference id is at most 40 characters.', 'reference_id')
        const amount = b.amount as number
        let status = 'processing'
        if (s.balance < amount) { if (b.queue_if_low_balance === true) status = 'queued'; else return bad('Your account does not have enough balance to carry out the fund transfer operation.') }
        else s.balance -= amount
        const po: Obj = { id: nid('pout'), entity: 'payout', fund_account_id: b.fund_account_id, amount, currency: 'INR', fees: 0, tax: 0, status, utr: null, mode: b.mode, purpose: b.purpose, reference_id: b.reference_id ?? null, narration: null, batch_id: null, status_details: null, created_at: t }
        s.payouts.push(po); idem.set(key, { hash, id: String(po.id) }); if (status === 'processing') post(0, amount, { id: po.id, entity: 'payout', fund_account_id: po.fund_account_id, amount, fees: 3, tax: 1, status, mode: po.mode, created_at: t }); return json(200, po)
      }
      if (m === 'GET' && p === '/v1/transactions') {
        if (req.query.get('account_number') !== SIM_ACCOUNT) return bad('account_number is required.', 'account_number')
        const count = req.query.has('count') ? Number(req.query.get('count')) : 10, skip = req.query.has('skip') ? Number(req.query.get('skip')) : 0
        if (!Number.isInteger(count) || count < 1 || count > 100 || !Number.isInteger(skip) || skip < 0) return bad('count')
        const from = req.query.has('from') ? Number(req.query.get('from')) : null, to = req.query.has('to') ? Number(req.query.get('to')) : null
        const all = s.transactions.filter((x) => (from === null || (x.created_at as number) >= from) && (to === null || (x.created_at as number) <= to)).reverse()
        const items = all.slice(skip, skip + count); return json(200, { entity: 'collection', count: items.length, items })
      }
      if (m === 'GET' && p === '/v1/payouts') {
        if (req.query.get('account_number') !== SIM_ACCOUNT) return bad('account_number is required.', 'account_number')
        const ref = req.query.get('reference_id')
        return collection(s.payouts.filter((x) => ref === null || x.reference_id === ref))
      }
      const po = /^\/v1\/payouts\/(pout_[A-Za-z0-9]+)$/.exec(p)
      if (m === 'GET' && po) { const x = s.payouts.find((y) => y.id === po[1]); return x ? json(200, x) : bad('The id provided does not exist', undefined, 400) }

      if (m === 'POST' && p === '/v1/orders') {
        if (!Number.isSafeInteger(b.amount) || (b.amount as number) < 100) return bad('The amount must be at least INR 1.00.', 'amount')
        if (b.currency !== 'INR') return bad('The currency should be INR when method is upi', 'currency')
        if (b.receipt !== undefined && (typeof b.receipt !== 'string' || b.receipt.length > 40)) return bad('receipt: the length must be no more than 40.', 'receipt')
        const ord: Obj = { id: nid('order'), entity: 'order', amount: b.amount, amount_paid: 0, amount_due: b.amount, currency: 'INR', receipt: b.receipt ?? null, status: 'created', attempts: 0, notes: b.notes ?? {}, created_at: t }
        if (b.notification !== undefined) {   // the pre-debit notice: accepted and acted on by Razorpay, NOT returned on the order (the documented order response has no such field)
          const nt = b.notification as Obj
          if (!s.tokens.some((x) => x.id === nt.token_id) || !Number.isSafeInteger(nt.payment_after)) return bad('The notification needs a known token_id and a payment_after time.', 'notification')
        }
        s.orders.push(ord); return json(200, ord)
      }
      if (m === 'GET' && p === '/v1/orders') { const r = req.query.get('receipt'); return collection(s.orders.filter((x) => r === null || x.receipt === r)) }
      const od = /^\/v1\/orders\/(order_[A-Za-z0-9]+)$/.exec(p)
      if (m === 'GET' && od) { const x = s.orders.find((y) => y.id === od[1]); return x ? json(200, x) : bad('The id provided does not exist') }

      if (m === 'POST' && p === '/v1/subscription_registration/auth_links') {
        const c = b.customer as Obj | undefined, r = b.subscription_registration as Obj | undefined
        if (!c || typeof c.name !== 'string' || typeof c.email !== 'string' || typeof c.contact !== 'string') return bad('The customer name, email and contact are required.', 'customer')
        if (b.type !== 'link') return bad('The type must be link.', 'type')
        if (!Number.isSafeInteger(b.amount) || (b.amount as number) < 100) return bad('The amount must be at least 100 paise.', 'amount')   // rupee-ok: an Indian rail, in rupees and paise
        if (!r || r.method !== 'upi' || !Number.isSafeInteger(r.max_amount) || (r.max_amount as number) < 100 || !['daily', 'weekly', 'monthly', 'yearly', 'as_presented'].includes(String(r.frequency))) return bad('The subscription registration is invalid.', 'subscription_registration')
        const id = nid('inv')
        const inv: Obj = { id, entity: 'invoice', receipt: b.receipt ?? null, customer_id: `cust_${createHash('sha256').update(String(c.contact)).digest('hex').slice(0, 14)}`, order_id: nid('order'), status: 'issued', amount: b.amount, currency: 'INR', short_url: `https://rzp.io/i/${id.slice(4)}`, payment_id: null, expire_by: b.expire_by ?? null, subscription_registration: r, type: 'link' }
        s.invoices.push(inv); return json(200, inv)
      }
      const ic = /^\/v1\/invoices\/(inv_[A-Za-z0-9]+)\/cancel$/.exec(p)
      if (m === 'POST' && ic) { const x = s.invoices.find((y) => y.id === ic[1]); if (!x) return bad('The id provided does not exist'); if (x.status !== 'issued') return bad('Only a registration link in the issued state can be cancelled.'); x.status = 'cancelled'; return json(200, x) }
      const iv = /^\/v1\/invoices\/(inv_[A-Za-z0-9]+)$/.exec(p)
      if (m === 'GET' && iv) { const x = s.invoices.find((y) => y.id === iv[1]); return x ? json(200, x) : bad('The id provided does not exist') }

      const tk = /^\/v1\/customers\/(cust_[A-Za-z0-9]+)\/tokens$/.exec(p)
      if (m === 'GET' && tk) { const items = s.tokens.filter((x) => x.customer_id === tk[1]); return json(200, { entity: 'collection', count: items.length, items }) }
      const tc = /^\/v1\/customers\/(cust_[A-Za-z0-9]+)\/tokens\/(token_[A-Za-z0-9]+)\/cancel$/.exec(p)
      if (m === 'PUT' && tc) {
        const x = s.tokens.find((y) => y.id === tc[2] && y.customer_id === tc[1]); if (!x) return bad('The token does not belong to this customer.')
        if (!['initiated', 'confirmed', 'paused', 'cancellation_initiated'].includes(String(x.status))) return bad('The mandate is not in a cancellable state.')
        x.status = 'cancellation_initiated'; return json(200, { status: 'cancellation_initiated' })
      }

      if (m === 'POST' && p === '/v1/payments/create/recurring') {
        for (const k of ['email', 'contact', 'currency', 'order_id', 'customer_id', 'token', 'method']) if (typeof b[k] !== 'string' || b[k] === '') return bad(`${k} is required.`, k)
        if (b.recurring !== true || b.method !== 'upi' || b.currency !== 'INR') return bad('A UPI recurring payment is in INR with recurring set.')
        const tok = s.tokens.find((x) => x.id === b.token && x.customer_id === b.customer_id)
        if (!tok) return bad('The token does not exist for this customer.', 'token')
        if (tok.status !== 'confirmed') return bad(`The token is ${String(tok.status)}: only a confirmed token can be debited.`, 'token')
        if (typeof tok.expire_at === 'number' && tok.expire_at < t) return bad('The mandate has expired.', 'token')
        const ord = s.orders.find((x) => x.id === b.order_id)
        if (!ord) return bad('The order does not exist.', 'order_id')
        if (ord.amount !== b.amount) return bad('The amount does not match the order.', 'amount')
        if ((b.amount as number) > (tok.max_amount as number)) return bad('Amount exceeds maximum amount allowed', 'amount')
        if (s.payments.some((x) => x.order_id === ord.id)) return bad('A debit for this order has already been requested.', 'order_id')
        const fail = DEBIT_FAILURES[b.amount as number]
        const pay: Obj = { id: nid('pay'), entity: 'payment', status: fail ? 'failed' : 'captured', amount: b.amount, currency: 'INR', method: 'upi', order_id: ord.id, customer_id: b.customer_id, token_id: tok.id, ...(fail ? { error_code: fail.code, error_reason: fail.reason, error_description: fail.description } : {}) }
        s.payments.push(pay)
        if (!fail) { ord.status = 'paid'; ord.amount_paid = ord.amount; ord.amount_due = 0 } else { ord.status = 'attempted'; ord.attempts = (ord.attempts as number) + 1 }
        return json(200, { razorpay_payment_id: pay.id })
      }
      const py = /^\/v1\/payments\/(pay_[A-Za-z0-9]+)$/.exec(p)
      if (m === 'GET' && py) { const x = s.payments.find((y) => y.id === py[1]); return x ? json(200, x) : bad('The id provided does not exist') }
      return json(404, { error: { code: 'BAD_REQUEST_ERROR', description: 'The requested URL was not found on the server.', source: null, step: null, reason: null, metadata: {} } })
    },
  }
  return s
}
