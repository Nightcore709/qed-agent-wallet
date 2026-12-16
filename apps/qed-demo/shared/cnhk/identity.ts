/**
 * China and Hong Kong paper desk, identities (R15). Six things are kept apart, each with its own id, and none is parsed to
 * find another:
 *   security   the legal share or fund (`sec:cn:600519`; one security can have two Hong Kong counters)
 *   listing    a code on an exchange and board, in one currency (`lst:XSHG:600519`, `lst:XHKG:16`, `lst:XHKG:80016`)
 *   exchange   its MIC (XSHG, XSHE, XHKG)
 *   board      QED's own enum (SSE Main, STAR, SZSE Main, ChiNext, ETF market; HKEX Main, GEM, ETF)
 *   currency   the trading and settlement currency of the listing on that route (CNY, CNH, HKD)
 *   route      how the listing is reached; the route, never the balance, decides what an order may do
 * Eligibility attaches to listing x route x investor kind, with the date of the list it was read from.
 *
 * ISINs are NOT recorded: QED does not invent one. Codes and names are from HKEX's own lists, read by the lead on 28 Nov 2026
 * (docs/research/lead/20261128-hkex-first-hand-checks.md). Every price in this desk is synthetic.
 */
export type RouteId = 'cn-domestic' | 'northbound-shanghai' | 'northbound-shenzhen' | 'hk-direct'
export type Mic = 'XSHG' | 'XSHE' | 'XHKG'
export type BoardId = 'sse-main' | 'sse-star' | 'sse-etf' | 'szse-main' | 'szse-chinext' | 'szse-etf' | 'szse-b' | 'hkex-main' | 'hkex-gem' | 'hkex-etp'
export type TradeCurrency = 'CNY' | 'CNH' | 'HKD'
export type InvestorKind = 'individual' | 'institutional-professional'

/** A board in the words a person reads (the id stays QED's own enum). */
export const BOARD_NAMES: Readonly<Record<BoardId, string>> = {
  'sse-main': 'Shanghai main board', 'sse-star': 'Shanghai STAR Market', 'sse-etf': 'Shanghai funds (ETFs)', 'szse-main': 'Shenzhen main board', 'szse-chinext': 'Shenzhen ChiNext', 'szse-etf': 'Shenzhen funds (ETFs)',
  'szse-b': 'Shenzhen B-share line', 'hkex-main': 'Hong Kong main board', 'hkex-gem': 'Hong Kong GEM', 'hkex-etp': 'Hong Kong exchange-traded funds',
}
export interface Route {
  id: RouteId
  label: string
  /** The settlement currency for a listing reached by this route (hk-direct: the listing's own). */
  currency: TradeCurrency | 'listing'
  /** Offered to a household this wallet can open? */
  household: boolean
  refusal: string | null
}
export const ROUTES: Readonly<Record<RouteId, Route>> = {
  'cn-domestic': { id: 'cn-domestic', label: 'Mainland domestic access', currency: 'CNY', household: false, refusal: 'Mainland domestic access is for investors resident in mainland China with an account at a mainland broker. QED opens no such household, so this route is closed to every household here.' },
  'northbound-shanghai': { id: 'northbound-shanghai', label: 'Northbound, Shanghai Connect', currency: 'CNH', household: true, refusal: null },
  'northbound-shenzhen': { id: 'northbound-shenzhen', label: 'Northbound, Shenzhen Connect', currency: 'CNH', household: true, refusal: null },
  'hk-direct': { id: 'hk-direct', label: 'Hong Kong, HKEX', currency: 'listing', household: true, refusal: null },
}
export const routeOf = (id: string): Route | undefined => (Object.hasOwn(ROUTES, id) ? ROUTES[id as RouteId] : undefined)

/** The date of the HKEX Stock Connect lists the Northbound statuses below were read from ("Updated: 27 November 2026"). */
export const CONNECT_LIST_DATE = '2026-11-27'
export const CONNECT_LIST_SOURCE = 'HKEX Stock Connect eligible securities (SSE_Securities.csv, Special_SSE_Securities.csv, SZSE_Securities.csv, Special_SZSE_Securities.csv), read first-hand 28 Nov 2026'

export type ConnectStatus = 'buy-and-sell' | 'sell-only' | 'not-on-list'
export interface Listing {
  id: string
  securityId: string
  isin: null
  mic: Mic
  board: BoardId
  code: string
  name: string
  kind: 'equity' | 'etf'
  /** Currency the listing trades and settles in on its own market (CNY for a mainland line; the Northbound route settles it in CNH). */
  currency: TradeCurrency
  counter?: 'hkd' | 'rmb'
  siblingOf?: string
  /** Hong Kong board lot (HKEX quote page, read 28 Nov 2026). Mainland lots come from the board's rule. */
  lot?: number
  riskWarning?: boolean
  /** The status on the Stock Connect list of CONNECT_LIST_DATE; a Hong Kong listing is not on it. */
  connect: ConnectStatus
  /** The instrument id the registry and the market view use. */
  instrumentId: string
  /** Where the security is bought from in the synthetic series: a round starting level, never a real price. */
  synthetic: { start: string; prevClose: string }
}
const sh = (code: string, name: string, board: BoardId, kind: 'equity' | 'etf', connect: ConnectStatus, start: string, extra: Partial<Listing> = {}): Listing =>
  ({ id: `lst:XSHG:${code}`, securityId: `sec:cn:${code}`, isin: null, mic: 'XSHG', board, code, name, kind, currency: 'CNY', connect, instrumentId: `xcn:${code}`, synthetic: { start, prevClose: start }, ...extra })
const sz = (code: string, name: string, board: BoardId, kind: 'equity' | 'etf', connect: ConnectStatus, start: string, extra: Partial<Listing> = {}): Listing =>
  ({ id: `lst:XSHE:${code}`, securityId: `sec:cn:${code}`, isin: null, mic: 'XSHE', board, code, name, kind, currency: 'CNY', connect, instrumentId: `xcn:${code}`, synthetic: { start, prevClose: start }, ...extra })
const hk = (code: string, name: string, board: BoardId, kind: 'equity' | 'etf', lot: number, start: string, extra: Partial<Listing> = {}): Listing =>
  ({ id: `lst:XHKG:${code}`, securityId: `sec:hk:${code}`, isin: null, mic: 'XHKG', board, code, name, kind, currency: 'HKD', lot, connect: 'not-on-list', instrumentId: `xhk:${code}`, synthetic: { start, prevClose: start }, ...extra })

/** Synthetic starting levels are round numbers chosen here; they are not any exchange's price. */
export const LISTINGS: readonly Listing[] = [
  sh('600519', 'KWEICHOW MOUTAI', 'sse-main', 'equity', 'buy-and-sell', '1500.00'),
  sh('601318', 'PING AN INSURANCE', 'sse-main', 'equity', 'buy-and-sell', '50.00'),
  sh('510300', 'HUATAI-PB CSI 300 ETF', 'sse-etf', 'etf', 'buy-and-sell', '4.000'),
  sh('688981', 'SEMICONDUCTOR MANUFACTURING INTL CORP', 'sse-star', 'equity', 'buy-and-sell', '90.00'),
  sh('510800', 'CCB PRINCIPAL SSE 50 INDEX ETF', 'sse-etf', 'etf', 'sell-only', '3.000'),
  sz('000333', 'MIDEA GROUP', 'szse-main', 'equity', 'buy-and-sell', '60.00'),
  sz('159919', 'CSI300ETF', 'szse-etf', 'etf', 'buy-and-sell', '4.000'),
  sz('300750', 'CONTEMPORARY AMPEREX TECHNOLOGY', 'szse-chinext', 'equity', 'buy-and-sell', '200.00'),
  sz('000010', 'SHENZHEN ECOBEAUTY (*ST)', 'szse-main', 'equity', 'sell-only', '5.00', { riskWarning: true }),
  sz('200725', 'A SHENZHEN B-SHARE LINE (code 200725)', 'szse-b', 'equity', 'not-on-list', '1.00'),
  hk('700', 'TENCENT HOLDINGS LTD.', 'hkex-main', 'equity', 100, '480.00'),
  hk('5', 'HSBC HOLDINGS PLC', 'hkex-main', 'equity', 400, '85.00'),
  hk('941', 'CHINA MOBILE LTD.', 'hkex-main', 'equity', 500, '72.00'),
  hk('2800', 'TRACKER FUND OF HONG KONG', 'hkex-etp', 'etf', 500, '25.00'),
  hk('16', 'SUN HUNG KAI PROPERTIES LTD.', 'hkex-main', 'equity', 500, '90.00', { counter: 'hkd' }),
  { ...hk('80016', 'SUN HUNG KAI PROPERTIES LTD. (RMB counter)', 'hkex-main', 'equity', 500, '82.00', { counter: 'rmb', siblingOf: 'lst:XHKG:16' }), securityId: 'sec:hk:16', currency: 'CNH' },
]
export const listingById = (id: string): Listing | undefined => LISTINGS.find((l) => l.id === id)
export const listingByInstrument = (id: string): Listing | undefined => LISTINGS.find((l) => l.instrumentId === id)
/** A listing is mainland when its exchange is Shanghai or Shenzhen. */
export const isMainland = (l: Listing): boolean => l.mic !== 'XHKG'

export type RefusalCode =
  | 'route-not-allowed' | 'wrong-route' | 'not-eligible' | 'sell-only' | 'institutional-professional-only'
  | 'odd-lot' | 'odd-lot-buy' | 'below-minimum' | 'over-max-quantity' | 'off-tick' | 'price-limit' | 'price-band' | 'quota-exhausted' | 't-plus-1'
  | 'market-closed' | 'calendar-ends' | 'phase-no-entry' | 'cancel-window-closed' | 'order-type' | 'not-modelled'
  | 'insufficient-buying-power' | 'insufficient-sellable' | 'no-price' | 'stale-price' | 'price-held' | 'no-fx' | 'no-rate' | 'over-cap' | 'invalid'
  | 'approval-lapsed' | 'household-paused' | 'floor' | 'home-currency'
  /** R17: a buy the household's own bank account pays for would take what that account must keep for what is due (server/cn-hk-desk.ts blockerAt). */
  | 'reserve'
export interface Refusal { code: RefusalCode; text: string }
const no = (code: RefusalCode, text: string): { ok: false; refusal: Refusal } => ({ ok: false, refusal: { code, text } })

export interface Access { ok: true; route: Route; listing: Listing; status: ConnectStatus | 'hk-open'; listDate: string | null }
/**
 * May this household open this listing by this route on this side? The check order is the model's: route allowed, listing on this
 * route's market, on the list, board rule for the investor, buy/sell status. The date of the list is carried so that a status
 * is never shown without it.
 */
export function routeAccess(listing: Listing, routeId: RouteId, side: 'buy' | 'sell', investor: InvestorKind = 'individual', listDate: string = CONNECT_LIST_DATE): Access | { ok: false; refusal: Refusal } {
  const route = ROUTES[routeId]
  if (!route) return no('invalid', 'That access route is not one QED knows.')
  if (!route.household) return no('route-not-allowed', route.refusal!)
  if (routeId === 'hk-direct') {
    if (listing.mic !== 'XHKG') return no('wrong-route', `${listing.code} is a mainland listing. It is reached by Stock Connect Northbound, not by Hong Kong trading.`)
    return { ok: true, route, listing, status: 'hk-open', listDate: null }
  }
  const want: Mic = routeId === 'northbound-shanghai' ? 'XSHG' : 'XSHE'
  if (listing.mic !== want) return no('wrong-route', listing.mic === 'XHKG' ? `${listing.code} is a Hong Kong listing. It is not reached by Stock Connect Northbound.` : `${listing.code} trades on ${listing.mic === 'XSHG' ? 'Shanghai' : 'Shenzhen'}: use ${listing.mic === 'XSHG' ? 'Shanghai' : 'Shenzhen'} Connect.`)
  const dated = `on the Stock Connect list updated ${listDate}`
  if (listing.connect === 'not-on-list') return no('not-eligible', `${listing.code} is not ${dated}${listing.board === 'szse-b' ? ' (it is a B-share line: B-shares are not in Stock Connect)' : ''}. It cannot be bought or sold by this route.`)
  if (listing.board === 'sse-star' || listing.board === 'szse-chinext') {
    if (investor !== 'institutional-professional') return no('institutional-professional-only', `${listing.code} is ${dated}, but it is on the ${listing.board === 'sse-star' ? 'STAR Market' : 'ChiNext'}, which Northbound opens to institutional professional investors only. A household is not one.`)
  }
  if (listing.connect === 'sell-only' && side === 'buy') return no('sell-only', `${listing.code} is ${dated} as eligible for sale only. It can be sold if held; it cannot be bought.`)
  return { ok: true, route, listing, status: listing.connect, listDate }
}
/** The settlement currency of an order: the route's, or for Hong Kong the listing's own counter. */
export const settlementCurrency = (listing: Listing, routeId: RouteId): TradeCurrency => (ROUTES[routeId].currency === 'listing' ? listing.currency : (ROUTES[routeId].currency as TradeCurrency))
