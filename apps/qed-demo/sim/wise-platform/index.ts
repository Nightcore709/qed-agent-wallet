/**
 * The simulator of Wise Platform's sandbox for the subset server/adapters/wise-platform uses: POST /profiles/{id}/quotes, POST /transfers, GET /transfers/{id},
 * PUT /transfers/{id}/cancel (the API version is part of the base address, so the paths here are the page's own). Documented rules applied: a bearer token is required
 * (401); a quote needs a source and a target currency and one amount; the sandbox's stable currencies are GBP, USD and EUR; a transfer needs a quote and a target
 * account, one transfer per quote, and a repeated customerTransactionId returns the SAME transfer (not a second); a cancel is allowed only in incoming_payment_waiting
 * and is otherwise 409 `transfer.cancellation.not.allowed`. It offers exactly the abilities its adapter declares: idempotency, no lookup.
 *
 * Rates, ids and fees are made up. Tests move a transfer along Wise's documented statuses with `advance`.
 */
import type { Abilities } from '../../server/ports/common.ts'
import type { SimProvider, SimRequest, SimResponse } from '../host.ts'
import { bodyJson, header, reply } from '../markets-util.ts'

export const SIM_PROFILE = '12345678'
export const abilities: Abilities = {
  lookupByReference: false, idempotency: { supported: true, windowMs: null }, refunds: false, partFills: false, webhooks: false, statements: false, retentionMs: null,
  source: [
    { url: 'https://docs.wise.com/api-reference', readOn: '2026-12-10' },
    { url: 'https://docs.wise.com/guides/developer/environments', readOn: '2026-12-10' },
    { url: 'https://docs.wise.com/api-reference/quote/quotecreate', readOn: '2026-12-10' },
    { url: 'https://docs.wise.com/api-reference/standard-transfer/transfercreate', readOn: '2026-12-10' },
    { url: 'https://docs.wise.com/api-reference/transfer/transferget', readOn: '2026-12-10' },
    { url: 'https://docs.wise.com/api-reference/transfer/transfercancel', readOn: '2026-12-10' },
    { url: 'https://docs.wise.com/guides/product/send-money/tracking/transfer-statuses', readOn: '2026-12-10' },
    { url: 'https://docs.wise.com/guides/product/send-money/funding', readOn: '2026-12-10' },
  ],
}
export const RATES: Readonly<Record<string, number>> = { 'GBP/USD': 1.3, 'GBP/EUR': 1.15, 'USD/EUR': 0.9, 'USD/GBP': 0.77, 'EUR/USD': 1.1, 'EUR/GBP': 0.87 }
export interface SimTransfer { id: number; status: string; quoteUuid: string; targetAccount: number; customerTransactionId: string; details: Record<string, unknown>; sourceCurrency: string; targetCurrency: string; sourceValue: number; targetValue: number; rate: number }
export interface SimWiseQuote { id: string; sourceCurrency: string; targetCurrency: string; sourceAmount: number; targetAmount: number; rate: number; expires: number; payOut: string }
export interface WiseSim extends SimProvider {
  /** the chosen payment option states another target currency than asked; every option is disabled; a transfer reply leaves out its source value */
  optionTargetCurrency: string | null; onlyDisabledOptions: boolean; omitSourceValue: boolean; /** the quote's top-level targetAmount is moved by this much from the chosen option's */ topLevelTargetOffset: number; /** the recipient ids exactly as they were written in each transfer request */ rawTargetAccounts: string[]; /** a transfer reply that states this source value instead of the quote's */ skewSource: number | null; now: number; quotes: SimWiseQuote[]; transfers: SimTransfer[]; advance(id: number, status: string): void }
const err = (status: number, code: string, message: string): SimResponse => reply(status, { errors: [{ code, message }] })

export function simulator(): WiseSim {
  const s: WiseSim = {
    id: 'wise-platform', abilities, now: Date.parse('2026-12-10T09:00:00Z'), quotes: [], transfers: [], topLevelTargetOffset: 0, optionTargetCurrency: null, onlyDisabledOptions: false, omitSourceValue: false, rawTargetAccounts: [], skewSource: null,
    advance(id, status) { const t = s.transfers.find((x) => x.id === id); if (!t) throw new Error('no such transfer'); t.status = status },
    reset() { s.optionTargetCurrency = null; s.onlyDisabledOptions = false; s.omitSourceValue = false; s.topLevelTargetOffset = 0; s.rawTargetAccounts.length = 0; s.skewSource = null; s.now = Date.parse('2026-12-10T09:00:00Z'); s.quotes.length = 0; s.transfers.length = 0 },
    handle(req: SimRequest): SimResponse {
      if (!/^Bearer \S+$/.test(header(req, 'authorization') ?? '')) return err(401, 'unauthorized', 'Unauthorized')
      const view = (t: SimTransfer): Record<string, unknown> => ({ id: t.id, user: 4342275, targetAccount: t.targetAccount, sourceAccount: null, quote: null, quoteUuid: t.quoteUuid, status: t.status, reference: '', rate: t.rate, created: new Date(s.now).toISOString(), sourceCurrency: t.sourceCurrency, ...(s.omitSourceValue ? {} : { sourceValue: s.skewSource ?? t.sourceValue }), targetCurrency: t.targetCurrency, targetValue: t.targetValue, customerTransactionId: t.customerTransactionId, hasActiveIssues: false })
      if (req.method === 'POST' && req.path === `/profiles/${SIM_PROFILE}/quotes`) {
        const b = bodyJson(req)
        if (!b || typeof b.sourceCurrency !== 'string' || typeof b.targetCurrency !== 'string') return err(400, 'field.required', 'sourceCurrency and targetCurrency are required')
        if ((b.sourceAmount == null) === (b.targetAmount == null)) return err(400, 'quote.amount.invalid', 'Either sourceAmount or targetAmount is required, never both')
        const rate = RATES[`${b.sourceCurrency}/${b.targetCurrency}`]
        if (rate === undefined) return err(422, 'quote.route.unavailable', 'That route is not available in the sandbox')
        const source = Number(b.sourceAmount), fee = Number((source * 0.005 + 0.5).toFixed(2))
        const payOut = typeof b.payOut === 'string' ? b.payOut : 'BANK_TRANSFER'
        const q: SimWiseQuote = { id: `11144c35-9fe8-4c32-b7fd-${String(s.quotes.length + 1).padStart(12, '0')}`, sourceCurrency: b.sourceCurrency, targetCurrency: b.targetCurrency, sourceAmount: source, targetAmount: Number(((source - fee) * rate).toFixed(2)), rate, expires: s.now + 30 * 60_000, payOut }
        s.quotes.push(q)
        const opt = (payIn: string, disabled: boolean, skew: number) => ({ disabled, payIn, payOut, sourceCurrency: q.sourceCurrency, targetCurrency: s.optionTargetCurrency ?? q.targetCurrency, sourceAmount: q.sourceAmount, targetAmount: Number((q.targetAmount + skew * 50).toFixed(2)), price: { priceSetId: 238, total: { type: 'TOTAL', label: 'Total fees', value: { amount: fee, currency: q.sourceCurrency, label: `${fee} ${q.sourceCurrency}` } } }, fee: { total: fee } })
        return reply(200, { id: q.id, sourceCurrency: q.sourceCurrency, targetCurrency: q.targetCurrency, sourceAmount: q.sourceAmount, targetAmount: q.targetAmount + s.topLevelTargetOffset, payOut, rate, createdTime: new Date(s.now).toISOString(), rateType: 'FIXED', rateExpirationTime: new Date(q.expires).toISOString(), paymentOptions: s.onlyDisabledOptions ? [opt('SWIFT', true, 1), opt('BANK_TRANSFER', true, 0)] : [opt('SWIFT', true, 1), opt('BANK_TRANSFER', false, 0)] })
      }
      if (req.method === 'POST' && req.path === '/transfers') {
        const raw = /"targetAccount":(\d+)/.exec(req.body.toString('utf8'))
        const b = bodyJson(req)
        if (!b || typeof b.quoteUuid !== 'string' || !Number.isInteger(b.targetAccount) || typeof b.customerTransactionId !== 'string') return err(400, 'field.required', 'targetAccount, quoteUuid and customerTransactionId are required')
        if (raw) s.rawTargetAccounts.push(raw[1]!)
        const have = s.transfers.find((t) => t.customerTransactionId === b.customerTransactionId)
        if (have) return reply(200, view(have)) // a repeat is not a second transfer
        const q = s.quotes.find((x) => x.id === b.quoteUuid)
        if (!q) return err(404, 'quote.not.found', 'The quote does not exist')
        if (s.now > q.expires) return err(422, 'quote.expired', 'The quote has expired')
        if (s.transfers.some((t) => t.quoteUuid === q.id)) return err(422, 'quote.already.used', 'You can only create one transfer per quote')
        const t: SimTransfer = { id: 16521632 + s.transfers.length, status: 'incoming_payment_waiting', quoteUuid: q.id, targetAccount: b.targetAccount as number, customerTransactionId: b.customerTransactionId, details: (b.details as Record<string, unknown>) ?? {}, sourceCurrency: q.sourceCurrency, targetCurrency: q.targetCurrency, sourceValue: q.sourceAmount, targetValue: q.targetAmount, rate: q.rate }
        s.transfers.push(t)
        return reply(200, view(t))
      }
      const one = /^\/transfers\/(\d+)(\/cancel)?$/.exec(req.path)
      if (one) {
        const t = s.transfers.find((x) => String(x.id) === one[1])
        if (!t) return err(404, 'transfer.not.found', 'The transfer does not exist')
        if (req.method === 'GET' && !one[2]) return reply(200, view(t))
        if (req.method === 'PUT' && one[2]) {
          if (t.status !== 'incoming_payment_waiting') return err(409, 'transfer.cancellation.not.allowed', 'The transfer cannot be cancelled in this state')
          t.status = 'cancelled'; return reply(200, view(t))
        }
      }
      return err(404, 'not.found', 'Not found')
    },
  }
  return s
}
