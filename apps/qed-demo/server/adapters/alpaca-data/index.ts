/**
 * Alpaca's Market Data API, behind the Market data port (R17, ADR-3; research ...-us-uk-eu.md row US-030: "does the broker's market-data licence cover display in
 * QED's app?" is a question for a lawyer, so every use is recorded UNVERIFIED in shared/price-rights.ts and mayUse() allows it only for the owner's own review).
 *
 * Pages read on 10 Dec 2026 (the provider's own, as OpenAPI definitions at the `.md` address; robots https://docs.alpaca.markets/robots.txt allows /us/; no account, no key,
 * nothing sent to Alpaca):
 *   - https://docs.alpaca.markets/us/reference/stocklatesttradesingle-1  GET /v2/stocks/{symbol}/trades/latest?feed= (trade.p price, trade.t time); servers
 *     https://data.alpaca.markets and https://data.sandbox.alpaca.markets; security: the key and secret headers (APCA-API-KEY-ID, APCA-API-SECRET-KEY) or HTTP Basic
 *   - https://docs.alpaca.markets/us/reference/stockbarsingle-1  GET /v2/stocks/{symbol}/bars?timeframe=&start=&end=&limit=&feed=&page_token= (bars o,h,l,c,t; next_page_token;
 *     the feed `iex` is one exchange; `sip` is all exchanges)
 *   - https://docs.alpaca.markets/us/docs/about-market-data-api  the plans: the free plan has IEX only and history without the latest 15 minutes
 *
 * It asks for the `iex` feed only: it is the one the free plan entitles. Prices are kept as the TEXT the provider sent (JSON numbers are read with the shortest exact
 * text, never as floating point arithmetic). A latest trade is a LAST price, not a bid or ask, and it is labelled so by the port's provider id. No reference-rate set
 * is offered (those are the ECB's).
 */
import { PROVIDER_RIGHTS } from '../../../shared/price-rights.ts'
import { CallFailure, type Abilities } from '../../ports/common.ts'
import type { Bar, MarketDataPort, Quote } from '../../ports/market-data.ts'
import { isObject, jsonCall, notOffered, plainDecimal, refusal, str } from '../markets-util.ts'
import type { AdapterContext, AdapterInstance, AdapterModule } from '../types.ts'

export const ALPACA_DATA_REGISTER_ID = 'alpaca-market-data'
export const ALPACA_DATA_SANDBOX = 'https://data.sandbox.alpaca.markets'
export const ALPACA_DATA_LIVE = 'https://data.alpaca.markets'
export const MAX_PAGES = 10
export const abilities: Abilities = {
  lookupByReference: false, idempotency: { supported: false, windowMs: null }, refunds: false, partFills: false, webhooks: false, statements: false, retentionMs: null,
  source: [
    { url: 'https://docs.alpaca.markets/us/reference/stocklatesttradesingle-1', readOn: '2026-12-10' },
    { url: 'https://docs.alpaca.markets/us/reference/stockbarsingle-1', readOn: '2026-12-10' },
    { url: 'https://docs.alpaca.markets/us/docs/about-market-data-api', readOn: '2026-12-10' },
  ],
}
const SYMBOL = /^[A-Z][A-Z0-9.]{0,9}$/
const DAY = /^\d{4}-\d{2}-\d{2}$/

export function createAlpacaData(ctx: AdapterContext): MarketDataPort {
  const who = 'Alpaca market data'
  const headers = { 'APCA-API-KEY-ID': (ctx.secret ?? 'simulator-key:simulator-secret').split(':')[0]!, 'APCA-API-SECRET-KEY': (ctx.secret ?? 'simulator-key:simulator-secret').split(':')[1] ?? '' }
  const timeOf = (v: unknown): number | null => { const t = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : null }
  return {
    async quote(instrument): Promise<Quote> {
      if (!SYMBOL.test(instrument)) throw new CallFailure('refused', 'A US ticker is capital letters and digits.')
      const r = await jsonCall(ctx.transport, who, 'GET', `${ctx.baseUrl}/v2/stocks/${instrument}/trades/latest?feed=iex`, { headers })
      if (r.status !== 200) throw refusal(who, r)
      const t = isObject(r.json) && isObject(r.json.trade) ? r.json.trade : null
      if (!t) throw new CallFailure('in-doubt', `${who} answered without a trade for ${instrument}.`)
      return { instrument, price: plainDecimal(t.p, who, 'a price'), sourceTime: timeOf(t.t), provider: ALPACA_DATA_REGISTER_ID }
    },
    async bars(instrument, from, to): Promise<readonly Bar[]> {
      if (!SYMBOL.test(instrument)) throw new CallFailure('refused', 'A US ticker is capital letters and digits.')
      if (!DAY.test(from) || !DAY.test(to) || from > to) throw new CallFailure('refused', 'Dates are YYYY-MM-DD, the first not after the last.')
      const out: Bar[] = []
      let token: string | null = null
      for (let page = 0; page < MAX_PAGES; page++) {
        const q: string = `timeframe=1Day&start=${from}&end=${to}&limit=1000&feed=iex${token ? `&page_token=${encodeURIComponent(token)}` : ''}`
        const r = await jsonCall(ctx.transport, who, 'GET', `${ctx.baseUrl}/v2/stocks/${instrument}/bars?${q}`, { headers })
        if (r.status !== 200) throw refusal(who, r)
        if (!isObject(r.json) || !Array.isArray(r.json.bars)) throw new CallFailure('refused', `${who} answered without bars.`)
        for (const b of r.json.bars) {
          const start = isObject(b) ? timeOf(b.t) : null
          if (!isObject(b) || start === null) throw new CallFailure('refused', `${who} answered with a bar that has no time.`)
          out.push({ instrument, open: plainDecimal(b.o, who, 'a bar open'), high: plainDecimal(b.h, who, 'a bar high'), low: plainDecimal(b.l, who, 'a bar low'), close: plainDecimal(b.c, who, 'a bar close'), start, end: start + 86_400_000 })
        }
        token = str(r.json.next_page_token)
        if (!token) return out
      }
      throw new CallFailure('refused', `${who} has more than ${MAX_PAGES} pages of bars for that range: ask for fewer days.`)
    },
    referenceRates: notOffered(who, 'reference rates (the ECB\'s file is that)'),
    async entitlement(use) {
      const r = PROVIDER_RIGHTS[ALPACA_DATA_REGISTER_ID]!.rights[use]
      return { status: r.status === 'permitted' ? 'permitted' : r.status === 'conditional' ? 'conditional' : r.status === 'unverified' ? 'unknown' : 'forbidden', condition: r.condition ?? null }
    },
  }
}
export const adapter: AdapterModule = {
  id: 'alpaca-data', name: 'Alpaca Market Data API (US stocks, IEX feed)', ports: ['market-data'], abilities,
  flavours: {
    simulator: { path: '/alpaca-data' },
    'test-environment': { baseUrl: ALPACA_DATA_SANDBOX, hosts: ['data.sandbox.alpaca.markets'], credential: 'required' },
    live: { baseUrl: ALPACA_DATA_LIVE, hosts: ['data.alpaca.markets'], credential: 'required' },
  },
  create: (ctx): AdapterInstance => ({ ports: { 'market-data': createAlpacaData(ctx) } }),
}
