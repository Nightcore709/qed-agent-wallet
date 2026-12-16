/**
 * Airwallex Transactional FX, behind the Exchange port (R17, ADR-3; a partner's firm quote with its reference, spread and fee, and the fill). Chosen because it publishes
 * an API reference, a firm "quote" with a validity and a quote id, a conversion that takes that id and an idempotency field, and a self-serve sandbox.
 *
 * Pages read on 10 Dec 2026 (the provider's own, as Markdown at each page's `.md` address; robots https://www.airwallex.com/robots.txt allows /docs/; no account, no key,
 * nothing sent to Airwallex):
 *   - https://www.airwallex.com/docs/transactional-fx/get-started/create-a-conversion  the flow: quote (POST /api/v1/fx/quotes/create: buy_currency, sell_currency, buy_amount OR
 *     sell_amount, validity; answer quote_id, client_rate (the rate the client gets), awx_rate, mid_rate (the reference), valid_from_at, valid_to_at, usage), then the conversion
 *     (POST /api/v1/conversions/create: buy_currency, sell_currency, an amount, request_id, quote_id; answer conversion_id, status, rates, amounts, created_at), then
 *     GET /api/v1/conversions/{id}; "the details in the conversion request must match the quote"
 *   - https://www.airwallex.com/docs/api/transactional_fx/quotes/create  validity MIN_1, MIN_15, MIN_30, HR_1, HR_4, HR_8, HR_24; usage SINGLE_USE or MULTI_USE
 *   - https://www.airwallex.com/docs/api/transactional_fx/conversion/create  request_id: "Client-generated idempotency key ... Conversion requests with the same request_id
 *     will be rejected. Parameter supports a maximum of 64 characters"; status SCHEDULED, CANCELLED, OVERDUE or SETTLED
 *   - https://www.airwallex.com/docs/transactional-fx/get-started/create-a-conversion/conversion-statuses  the statuses' meaning
 *   - https://www.airwallex.com/docs/api/authentication/api_access_token/login  POST /api/v1/authentication/login with x-client-id and x-api-key headers; answer token and expires_at
 *     (valid 30 minutes, to be reused, not fetched before every call)
 *   - https://www.airwallex.com/docs/developer-tools/sandbox-environment  the sandbox host api.sandbox.airwallex.com; production api.airwallex.com
 *
 * Idempotency: a repeated request_id is REJECTED, not replayed (so a re-send cannot book twice, but it also does not return the first answer), `supported` is true and its
 * window is not documented (null). No lookup by request_id was read (a list call exists; its filters were not), so `lookupByReference` is false and an in-doubt conversion
 * waits for a statement and then an operator. The quote carries no separate fee: the client_rate already holds the partner's margin, so the fee is null; the spread
 * is derived from the two rates the provider states. A fill is a conversion SCHEDULED for its settlement date; the port's fill records its terms, and its final state is read
 * by getFill. The credential is the client id and the API key joined by a colon; its format does not say test from live, so there is no credential proof.
 */
import { createHash } from 'node:crypto'
import { CallFailure, type Abilities, type Amount } from '../../ports/common.ts'
import type { ExchangeFill, ExchangePort, FirmQuote } from '../../ports/exchange.ts'
import { currencyCode, decimalOf, isObject, jsonCall, jsonNumber, moneyFrom, plainDecimal, refusal, type Reply, str } from '../markets-util.ts'
import type { AdapterContext, AdapterInstance, AdapterModule } from '../types.ts'

export const AIRWALLEX_SANDBOX = 'https://api.sandbox.airwallex.com'
export const AIRWALLEX_LIVE = 'https://api.airwallex.com'
export const QUOTE_VALIDITY = 'MIN_1'
/** The conversion page's documented codes that are about the request alone, not about what an earlier identical request did: only these end a conversion for good. */
export const FINAL_CODES: readonly string[] = ['amount_below_limit', 'field_required', 'unsupported_currency']
export const abilities: Abilities = {
  lookupByReference: false, idempotency: { supported: true, windowMs: null }, refunds: false, partFills: false, webhooks: false, statements: false, retentionMs: null,
  source: [
    { url: 'https://www.airwallex.com/docs/transactional-fx/get-started/create-a-conversion', readOn: '2026-12-10' },
    { url: 'https://www.airwallex.com/docs/api/transactional_fx/quotes/create', readOn: '2026-12-10' },
    { url: 'https://www.airwallex.com/docs/api/transactional_fx/conversion/create', readOn: '2026-12-10' },
    { url: 'https://www.airwallex.com/docs/transactional-fx/get-started/create-a-conversion/conversion-statuses', readOn: '2026-12-10' },
    { url: 'https://www.airwallex.com/docs/api/authentication/api_access_token/login', readOn: '2026-12-10' },
    { url: 'https://www.airwallex.com/docs/developer-tools/sandbox-environment', readOn: '2026-12-10' },
  ],
}
/** The documented request_id is at most 64 characters; a longer QED key is shortened by its hash, the same key always giving the same id. */
export const requestIdOf = (key: string): string => (key.length <= 64 ? key : `q${createHash('sha256').update(key).digest('hex').slice(0, 40)}`)
/** Airwallex writes an offset as `+1100`; the instant is read with the colon the standard wants. */
export const instantOf = (v: unknown): number | null => { const t = typeof v === 'string' ? Date.parse(v.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')) : NaN; return Number.isFinite(t) ? t : null }

export function createAirwallex(ctx: AdapterContext): ExchangePort {
  const who = 'Airwallex'
  const [clientId, apiKey] = (ctx.secret ?? 'simulator-client:simulator-key').split(':') as [string, string]
  let session: { token: string; until: number } | null = null
  const codeOf = (j: unknown): string | undefined => (isObject(j) ? str(j.code) ?? undefined : undefined)
  /** `resent`: the call may be a resend, and a refused sign-in is then in doubt (the first send may have worked), never final. */
  async function bearer(resent = false): Promise<Record<string, string>> {
    if (!session || session.until - 60_000 <= ctx.now()) {
      const r = await jsonCall(ctx.transport, who, 'POST', `${ctx.baseUrl}/api/v1/authentication/login`, { headers: { 'x-client-id': clientId, 'x-api-key': apiKey } })
      if (r.status !== 201 && r.status !== 200) throw refusal(who, r, codeOf(r.json), resent ? { definite: [] } : {})
      const token = isObject(r.json) ? str(r.json.token) : null
      const until = isObject(r.json) ? instantOf(r.json.expires_at) : null
      if (!token || until === null) throw new CallFailure('in-doubt', `${who} answered the sign-in without a token.`)
      session = { token, until }
    }
    return { Authorization: `Bearer ${session.token}` }
  }
  const body = (r: Reply): Record<string, unknown> => { if (!isObject(r.json) || (r.status !== 200 && r.status !== 201)) throw refusal(who, r, codeOf(r.json)); return r.json }
  const amountOf = (j: Record<string, unknown>, side: 'sell' | 'buy') => {
    const cur = str(j[`${side}_currency`])
    if (!cur) throw new CallFailure('in-doubt', `${who} answered without the ${side} currency: it may have acted.`)
    return moneyFrom(cur, j[`${side}_amount`], who, `the ${side} amount`)
  }
  const fillOf = (j: Record<string, unknown>, quoteId: string | null): ExchangeFill => {
    const id = str(j.conversion_id)
    if (!id) throw new CallFailure('in-doubt', `${who} answered without a conversion id: it may have acted.`)
    return { fillId: id, quoteId: quoteId ?? str(j.quote_id) ?? '', sold: amountOf(j, 'sell'), bought: amountOf(j, 'buy'), at: instantOf(j.created_at) ?? ctx.now() }
  }

  const differs = (what: string): never => { throw new CallFailure('in-doubt', `${who}'s reply differs from the request in ${what}: it may have acted, and what it did is not what was asked.`) }
  const sameAmount = (a: Amount, b: Amount): boolean => a.minor === b.minor && currencyCode(a) === currencyCode(b)
  return {
    async quote(req): Promise<FirmQuote> {
      if (req.sell.minor <= 0n) throw new CallFailure('refused', 'A quote is for an amount above zero.')
      const sellCurrency = currencyCode(req.sell)
      if (sellCurrency === req.buyCurrency) throw new CallFailure('refused', 'A conversion is between two currencies.')
      const r = await jsonCall(ctx.transport, who, 'POST', `${ctx.baseUrl}/api/v1/fx/quotes/create`, { headers: await bearer(), body: { sell_currency: sellCurrency, buy_currency: req.buyCurrency, sell_amount: jsonNumber(decimalOf(req.sell), who), validity: QUOTE_VALIDITY } })
      const j = body(r)
      const quoteId = str(j.quote_id), expires = instantOf(j.valid_to_at)
      if (!quoteId || expires === null) throw new CallFailure('in-doubt', `${who} answered a quote without its id or its expiry.`)
      // The quote must be what was asked, and single use: the request cannot ask for single use (the quotes page lists `usage` in the reply only), so the reply is checked.
      if (j.usage !== 'SINGLE_USE') throw new CallFailure('refused', `${who} gave a quote that is not single use (${String(j.usage)}): a quote QED holds is used once.`)
      const sell = amountOf(j, 'sell'), buy = amountOf(j, 'buy')
      if (!sameAmount(sell, req.sell) || currencyCode(buy) !== req.buyCurrency) throw new CallFailure('refused', `${who}'s quote is not for the amount and currencies asked.`)
      const rate = plainDecimal(j.client_rate, who, 'the client rate')
      // The rate is units of the BUY currency per one unit of the SELL currency (the conversion page's example: 10000 USD bought for 12832.41 AUD at client_rate 0.779277, and
      // 12832.41 x 0.779277 = 10000). A reply whose figures do not agree with its rate in that direction is refused, not trusted.
      const implied = Number(decimalOf(sell)) * Number(rate), got = Number(decimalOf(buy))
      if (Math.abs(implied - got) > Math.max(0.011, got * 0.0005)) throw new CallFailure('refused', `${who}'s rate (${rate}) does not agree with its own amounts in the direction buy per sell: it is not used.`)
      const mid = j.mid_rate === undefined ? null : plainDecimal(j.mid_rate, who, 'the mid rate')
      // the partner's margin against the mid-market reference in whole basis points: NEGATIVE when the client's rate is better than the reference (never clamped to zero)
      const spreadBps = mid === null || Number(mid) === 0 ? null : Math.round(((Number(mid) - Number(rate)) / Number(mid)) * 10_000)
      return { quoteId, sell, buy, rate, referenceRate: mid, spreadBps, fee: null, expiresAt: expires }
    },
    async fill(req): Promise<ExchangeFill> {
      const sellCurrency = currencyCode(req.amount), buyCurrency = currencyCode(req.buy)
      const r = await jsonCall(ctx.transport, who, 'POST', `${ctx.baseUrl}/api/v1/conversions/create`, { headers: await bearer(true), body: { quote_id: req.quoteId, request_id: requestIdOf(req.idempotencyKey), sell_currency: sellCurrency, buy_currency: buyCurrency, sell_amount: jsonNumber(decimalOf(req.amount), who) } })
      // Only codes that cannot be the answer to a repeat of a conversion that worked are final (review B1); a duplicate request id, a used quote and an expired one are in doubt.
      if (r.status !== 200 && r.status !== 201) throw refusal(who, r, codeOf(r.json), { definite: FINAL_CODES })
      const j = body(r)
      if (j.quote_id !== req.quoteId) differs('the quote it booked against (a reply without a quote id included)')
      const f = fillOf(j, req.quoteId)
      if (!sameAmount(f.sold, req.amount)) differs('the amount sold')
      if (!sameAmount(f.bought, req.buy)) differs('the amount bought (the quote promised another)')
      return f
    },
    async getFill(fillId): Promise<ExchangeFill | null> {
      const r = await jsonCall(ctx.transport, who, 'GET', `${ctx.baseUrl}/api/v1/conversions/${encodeURIComponent(fillId)}`, { headers: await bearer() })
      if (r.status === 404) return null
      return fillOf(body(r), null)
    },
  }
}
export const adapter: AdapterModule = {
  id: 'airwallex', name: 'Airwallex Transactional FX (firm quote and conversion)', ports: ['exchange'], abilities,
  flavours: {
    simulator: { path: '/airwallex' },
    'test-environment': { baseUrl: AIRWALLEX_SANDBOX, hosts: ['api.sandbox.airwallex.com'], credential: 'required' },
    live: { baseUrl: AIRWALLEX_LIVE, hosts: ['api.airwallex.com'], credential: 'required' },
  },
  create: (ctx): AdapterInstance => ({ ports: { exchange: createAirwallex(ctx) } }),
}
