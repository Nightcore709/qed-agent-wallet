/**
 * Wise Platform, behind the Cross-border port (R17, ADR-3; research docs/research/qed-fin-infra-compliance/20261210-r17-launch-requirements-india.md row IN-020 and the
 * US/UK/EU study: cross-border money goes through a licensed provider with its own quote, recipient and transfer; QED holds none of it). Chosen because it publishes an
 * OpenAPI reference, a documented sandbox, an idempotency field on the transfer and the statuses in plain words.
 *
 * Pages read on 10 Dec 2026 (the provider's own, as Markdown at each page's `.md` address; robots https://wise.com/robots.txt does not disallow docs.wise.com; no account, no key,
 * nothing sent to Wise):
 *   - https://docs.wise.com/api-reference  the servers (https://api.wise-sandbox.com/2026Q4 and https://api.wise.com/2026Q4: the API version is in the path)
 *   - https://docs.wise.com/guides/developer/environments  the sandbox: no real money, GBP, USD and EUR are the stable currencies there; the TLS-only hosts
 *   - https://docs.wise.com/api-reference/quote/quotecreate  POST /profiles/{profileId}/quotes (sourceCurrency, targetCurrency, sourceAmount; answer id, rate, rateExpirationTime,
 *     targetAmount, payOut, paymentOptions with payIn, payOut, disabled, price.total.value.{amount,currency}: "always show the price.total.value.amount of a payment option")
 *   - https://docs.wise.com/api-reference/standard-transfer/transfercreate  POST /transfers (targetAccount, quoteUuid, customerTransactionId, details); "customerTransactionId ...
 *     retry the call using the same value ... will not create duplicate transfers"; "you can only create one transfer per one quote"
 *   - https://docs.wise.com/api-reference/transfer/transferget  GET /transfers/{transferId}; https://docs.wise.com/api-reference/transfer/transfercancel  PUT /transfers/{id}/cancel,
 *     allowed only in incoming_payment_waiting, else 409 `transfer.cancellation.not.allowed`
 *   - https://docs.wise.com/guides/product/send-money/tracking/transfer-statuses  the statuses; https://docs.wise.com/guides/product/send-money/funding  a transfer must be FUNDED
 *     (the funding model and method are agreed with Wise: pre-funding from a balance, a bank transfer, or post-funding)
 *
 * What it does NOT do: it does not create the recipient (the transfer's `targetAccount` is Wise's own recipient id, kept and sent as text, which the flow keeps from the recipient step: `accountRef`
 * here), and it does not FUND the transfer: the funding model is a partner agreement. Until a funding step exists a transfer waits in `incoming_payment_waiting` (state
 * `created`), which the readiness row says. A return is a CANCEL, which Wise allows only before funds arrive; after that Wise's own refund process applies (statuses
 * `funds_refunded`, `bounced_back`), and `track` reports them as `returned`. The credential is a bearer token; its format does not say test from live, so there is no proof.
 * `customerTransactionId` is made from the QED key by hash into a UUID, the one shape Wise documents for it elsewhere; the same key always gives the same id. Idempotency is
 * documented (a repeat is not a second transfer); its window is not, so it is null. There is no lookup by that id in the pages read, so `lookupByReference` is false.
 */
import { createHash } from 'node:crypto'
import { CallFailure, type Abilities } from '../../ports/common.ts'
import { mapProviderState } from '../../ports/states.ts'
import type { CrossBorderPayment, CrossBorderPort, CrossBorderQuote } from '../../ports/cross-border.ts'
import { currencyCode, decimalOf, isObject, jsonCall, jsonNumber, moneyFrom, plainDecimal, refusal, type Reply, str } from '../markets-util.ts'
import type { AdapterContext, AdapterInstance, AdapterModule } from '../types.ts'

export const WISE_VERSION = '2026Q4'
export const WISE_SANDBOX = `https://api.wise-sandbox.com/${WISE_VERSION}`
export const WISE_LIVE = `https://api.wise.com/${WISE_VERSION}`
/** The payout methods the quote page names; the port's `route` is one of them. */
export const ROUTES: readonly string[] = ['BANK_TRANSFER', 'SWIFT', 'SWIFT_OUR', 'BALANCE']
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
/** Wise's transfer status onto QED's payment machine. `unknown` and anything unlisted become `unknown` with an alert. */
export const STATUS: Readonly<Record<string, string>> = {
  incoming_payment_waiting: 'created', incoming_payment_initiated: 'submitted', processing: 'submitted', funds_converted: 'submitted', outgoing_payment_sent: 'settled',
  cancelled: 'failed', funds_refunded: 'returned', bounced_back: 'returned', charged_back: 'returned',
}
/** A UUID made from QED's key by hash (version 4 shape): the same key, the same id. */
export function uuidOf(key: string): string {
  const h = createHash('sha256').update(key).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${'89ab'[parseInt(h.slice(16, 17), 16) % 4]}${h.slice(17, 20)}-${h.slice(20, 32)}`
}
const instant = (v: unknown): number | null => { const t = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : null }

export function createWise(ctx: AdapterContext): CrossBorderPort {
  const who = 'Wise'
  const headers = { Authorization: `Bearer ${ctx.secret ?? 'simulator-token'}` }
  // The household's own profile, from the request: a number kept as text (never `Number()`), encoded into the path. There is none fixed per installation (review M3).
  const profile = (account: string): string => {
    if (!/^[1-9]\d{0,17}$/.test(account)) throw new CallFailure('refused', 'Wise\'s profile id (a number, kept in QED\'s register when the profile was linked) is missing or not one.')
    return encodeURIComponent(account)
  }
  const codeOf = (j: unknown): string | undefined => (isObject(j) && Array.isArray(j.errors) && isObject(j.errors[0]) ? str(j.errors[0].code) ?? undefined : isObject(j) ? str(j.code) ?? undefined : undefined)
  const body = (r: Reply, o: { definite?: readonly string[] } = {}): Record<string, unknown> => { if (r.status !== 200 || !isObject(r.json)) throw refusal(who, r, codeOf(r.json), o); return r.json }
  // A send and a cancel may be resent after a lost answer: nothing the provider answers to them is final (a resend meets 401, an expired or a used quote after the first one worked).
  const RESENT = { definite: [] as readonly string[] }
  const paymentOf = (j: Record<string, unknown>): CrossBorderPayment => {
    const id = typeof j.id === 'number' || typeof j.id === 'string' ? String(j.id) : null
    const status = str(j.status)
    if (!id || !status) throw new CallFailure('in-doubt', `${who} answered with a transfer that has no id or no status: it may have acted.`)
    return { paymentId: id, state: mapProviderState('payment', STATUS, status).state as CrossBorderPayment['state'], expectedValueDate: null }
  }
  return {
    async quote(req): Promise<CrossBorderQuote> {
      if (!ROUTES.includes(req.route)) throw new CallFailure('refused', `Wise's payout methods are ${ROUTES.join(', ')}.`)
      if (req.send.minor <= 0n) throw new CallFailure('refused', 'A quote is for an amount above zero.')
      const source = currencyCode(req.send)
      const r = await jsonCall(ctx.transport, who, 'POST', `${ctx.baseUrl}/profiles/${profile(req.account)}/quotes`, { headers, body: { sourceCurrency: source, targetCurrency: req.receiveCurrency, sourceAmount: jsonNumber(decimalOf(req.send), who), payOut: req.route } })
      const j = body(r)
      const id = str(j.id), expires = instant(j.rateExpirationTime)
      if (!id || expires === null) throw new CallFailure('in-doubt', `${who} answered a quote without its id or its expiry.`)
      const options = Array.isArray(j.paymentOptions) ? j.paymentOptions.filter(isObject) : []
      const option = options.find((o) => o.payIn === 'BANK_TRANSFER' && o.payOut === (j.payOut ?? req.route) && o.disabled !== true) // never "any enabled option": what is charged is the one asked for
      const total = option && isObject(option.price) && isObject(option.price.total) && isObject(option.price.total.value) ? option.price.total.value : null
      if (!option || !total || !str(total.currency)) throw new CallFailure('in-doubt', `${who} answered a quote with no usable payment option.`)
      // What is received, what is sent and the fee are all of the ONE option chosen: the quote's top-level figures belong to whichever option the provider presented first (review M7).
      if (option.targetCurrency !== req.receiveCurrency || option.sourceCurrency !== source) throw new CallFailure('refused', `${who}'s payment option is not in the currency asked (${String(option.sourceCurrency)} to ${String(option.targetCurrency)}).`)
      const send = moneyFrom(source, option.sourceAmount, who, 'the option\'s source amount')
      if (send.minor !== req.send.minor) throw new CallFailure('refused', `${who}'s quote is not for the amount asked.`)
      return {
        quoteId: id, send, receive: moneyFrom(req.receiveCurrency, option.targetAmount, who, 'the option\'s target amount'),
        fee: moneyFrom(String(total.currency), total.amount, who, 'the fee'), rate: plainDecimal(j.rate, who, 'the rate'), expiresAt: expires,
      }
    },
    async send(req): Promise<CrossBorderPayment> {
      const b = req.beneficiary
      if (!/^[1-9]\d{0,17}$/.test(b.accountRef)) throw new CallFailure('refused', 'Wise\'s recipient id is a number: it comes from the recipient step.')
      if (!b.name.trim() || !b.country || !/^[A-Z]{2}$/.test(b.country)) throw new CallFailure('refused', 'A transfer names its recipient and the recipient\'s country (two capital letters).')
      if (!/^[A-Z0-9_]{2,40}$/.test(req.purposeCode)) throw new CallFailure('refused', 'A purpose code is capital letters, digits and underscores.')
      profile(req.account)
      if (req.amount.minor <= 0n) throw new CallFailure('refused', 'A transfer is for an amount above zero.')
      // the recipient id goes out as the exact integer it is written as, not through a floating-point number
      const text = JSON.stringify({ targetAccount: '__ID__', quoteUuid: req.quoteId, customerTransactionId: uuidOf(req.idempotencyKey), details: { transferPurpose: req.purposeCode } }).replace('"__ID__"', b.accountRef)
      const r = await jsonCall(ctx.transport, who, 'POST', `${ctx.baseUrl}/transfers`, { headers, rawBody: text })
      const j = body(r, RESENT)
      // the transfer must be of the amount SENT asked, which is the quote's; a reply that does not state it is not accepted
      if (j.sourceValue === undefined) throw new CallFailure('in-doubt', `${who}'s transfer reply has no source value: it may have acted, and what it sent is not known.`)
      if ((typeof j.sourceCurrency !== 'string' || moneyFrom(j.sourceCurrency, j.sourceValue, who, 'the transfer\'s source value').minor !== req.amount.minor || j.sourceCurrency !== currencyCode(req.amount))) throw new CallFailure('in-doubt', `${who}'s transfer differs from the request in the amount sent: it may have acted.`)
      return paymentOf(j)
    },
    async track(paymentId): Promise<CrossBorderPayment> { return paymentOf(body(await jsonCall(ctx.transport, who, 'GET', `${ctx.baseUrl}/transfers/${encodeURIComponent(paymentId)}`, { headers }))) },
    async returnPayment(req): Promise<CrossBorderPayment> {
      profile(req.account)
      const r = await jsonCall(ctx.transport, who, 'PUT', `${ctx.baseUrl}/transfers/${encodeURIComponent(req.paymentId)}/cancel`, { headers })
      return paymentOf(body(r, RESENT))
    },
  }
}
export const adapter: AdapterModule = {
  id: 'wise-platform', name: 'Wise Platform (cross-border transfers)', ports: ['cross-border'], abilities,
  flavours: {
    simulator: { path: '/wise-platform' },
    'test-environment': { baseUrl: WISE_SANDBOX, hosts: ['api.wise-sandbox.com'], credential: 'required' },
    live: { baseUrl: WISE_LIVE, hosts: ['api.wise.com'], credential: 'required' },
  },
  create: (ctx): AdapterInstance => ({ ports: { 'cross-border': createWise(ctx) } }),
}
