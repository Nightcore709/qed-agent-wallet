/**
 * US returns, from the books (R14): reads the household's own US fills (pv_orders and pv_fills on the paper US exchange), the
 * paper FX desk's conversions (fx_fills: the rupees that bought the dollars) and the reference rate, and hands them to the pure
 * arithmetic in us-returns.ts. Read-only. Corporate actions come in as a list: today there is no source, so it is empty.
 */
import { instrumentsPricedByDenied, notShownLines } from './fill-provenance.ts'
import { type Db, ist } from './core.ts'
import { settlementBasis } from './securities.ts'
import { referenceRates } from './fx-rates.ts'
import type { Market } from './market.ts'
import { householdHome } from './home-currency.ts'
import { US_VENUE } from './us-equities.ts'
import { translateUsd, usCashOf } from './us-money.ts'
import { available, balance } from './ledger.ts'
import { computeReturns, portfolioOf, type CorpEvent, type PoolEvent, type RateNow, type UsFill, type UsReturns } from './us-returns.ts'
import { holdings } from './valuation.ts'
import { instrument } from './registry.ts'
import { rateText } from './fx-rates.ts'

/** The sourced corporate actions for the household's US names. No feed exists yet, so this is empty and says so; never invented. */
export const corporateActions = (_db: Db): CorpEvent[] => []

export function usFills(db: Db, userId: string, venues: readonly string[] = [US_VENUE]): UsFill[] {
  const hiddenFills = instrumentsPricedByDenied(db, userId)
  return db.all<{ id: string; ts: number; instrument_id: string; side: string; qty: string; amount: string; fee: string }>(
    `SELECT f.id, f.ts, f.instrument_id, f.side, CAST(f.qty AS TEXT) qty, CAST(f.amount AS TEXT) amount, CAST(f.fee + f.tax AS TEXT) fee
       FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE f.user_id = ? AND o.venue IN (${venues.map(() => '?').join(',')}) ORDER BY f.ts, f.rowid`, userId, ...venues)
    .filter((f) => f.side === 'buy' || f.side === 'sell')
    .filter((f) => !hiddenFills.has(f.instrument_id)) // a fill priced by a source this installation may not display is not worked into a return (fill-provenance.ts)
    .map((f) => ({ id: f.id, ts: f.ts, instrumentId: f.instrument_id, side: f.side as 'buy' | 'sell', qty: BigInt(f.qty), amountCents: BigInt(f.amount), feeCents: BigInt(f.fee) }))
}

/** The dollar balance's conversions (purpose 'conversion' only: dollars bought for a payment abroad go to the in-transit account, never to this balance, R15-FA-13): rupees (with the fee) in for dollars, and dollars out. */
export function dollarPool(db: Db, userId: string): PoolEvent[] {
  return db.all<{ sell_ccy: string; sell_text: string; buy_ccy: string; buy_text: string; fee_text: string; filled_at: number }>(
    `SELECT sell_ccy, sell_text, buy_ccy, buy_text, fee_text, filled_at FROM fx_fills WHERE user_id = ? AND purpose = 'conversion' AND (buy_ccy = 'USD' OR sell_ccy = 'USD') ORDER BY filled_at, rowid`, userId)
    .map((r): PoolEvent => r.buy_ccy === 'USD' && r.sell_ccy === 'INR'
      ? { ts: r.filled_at, kind: 'in', usd: BigInt(r.buy_text), inr: BigInt(r.sell_text) + BigInt(r.fee_text) }
      : r.sell_ccy === 'USD' ? { ts: r.filled_at, kind: 'out', usd: BigInt(r.sell_text) } : { ts: r.filled_at, kind: 'out', usd: 0n })
}

/** How a share's price is described, and whether it may value the holding: only a fresh price does (a stale, missing or held-for-checking one is "not available now"). */
export type PriceLabel = 'Live' | 'Synthetic' | 'Stale' | 'Unavailable'
export function priceLabel(h: { price: string | null; provider: string | null; fresh: { stale: boolean } }, held = false): { label: PriceLabel; usable: boolean } {
  if (held || h.price === null) return { label: 'Unavailable', usable: false }
  if (h.fresh.stale) return { label: 'Stale', usable: false }
  return { label: h.provider === 'synthetic-markets' || h.provider === 'synthetic' ? 'Synthetic' : 'Live', usable: true }
}

export interface UsReturnsView extends Omit<UsReturns, 'holdings' | 'total'> { currency?: string; notShown?: { instrumentId: string; name: string; why: string }[]; holdings: unknown[]; total: unknown; home: string; any: boolean; prices: Record<string, { label: PriceLabel; usable: boolean }>; portfolio: unknown }

/** JSON-safe: bigints as text (minor units), the rest as they are. */
const j = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x)))

/** `heldForChecking`: instruments another check has put on hold (a suspected split); they are valued as Unavailable. */
export function usReturnsView(db: Db, market: Market, userId: string, now: number, events: CorpEvent[] = corporateActions(db), heldForChecking: ReadonlySet<string> = new Set()): UsReturnsView {
  const home = householdHome(db, userId)
  const fills = usFills(db, userId)
  const values: Record<string, bigint | null> = {}
  const prices: UsReturnsView['prices'] = {}
  for (const h of holdings(db, market, userId, now)) {
    if (h.quoteCurrency !== 'USD') continue
    const p = priceLabel(h, heldForChecking.has(h.instrumentId))
    prices[h.instrumentId] = p
    values[h.instrumentId] = !p.usable || h.nativeValue === null || h.nativeValue === undefined ? null : BigInt(h.nativeValue)
  }
  // the same guards as Grow's own translation (synthetic, out of date, missing: no rupee figure)
  const t = home === 'INR' ? translateUsd(market, now, 100n, home, 'floor') : null
  const r = t && !t.why ? referenceRates(market, now).get('USD') : undefined
  const rate: RateNow | null = r ? { mid: r.mid, text: rateText(r.mid, 4), label: r.label, source: r.source, observedAt: r.observedAt } : null
  const out = computeReturns({ fills, events, pool: dollarPool(db, userId), now, values, rate, home })
  const held = Object.values(values)
  const shares = held.some((v) => v === null) ? null : held.reduce<bigint>((a, v) => a + v!, 0n)
  const cashAccount = usCashOf(db, userId)
  const portfolio = portfolioOf(shares, balance(db, userId, cashAccount), balance(db, userId, 'recv:USD'), rate, home, available(db, userId, cashAccount))
  const notShown = notShownLines(db, instrumentsPricedByDenied(db, userId))
  return j({ ...out, home, any: fills.length > 0, prices, portfolio, ...(notShown.length ? { notShown } : {}) }) as UsReturnsView
}


/**
 * The same returns for Indian shares, ETFs and bills (R15): FIFO lots, cost with every charge (brokerage, stamp duty and taxes are the fee),
 * realised and unrealised gain, the yearly rate withheld under a year. It is the same module (us-returns.ts computeReturns), fed this
 * household's fills on the rupee desks and no dollar pool; the fields named ...Usd hold minor units of `currency` (paise here). The value
 * is the price a sale would fetch now (what Grow's holdings show); a stale or missing price leaves it "not available now".
 */
export const INDIAN_VENUES = ['paper-exchange', 'paper-gsec'] as const
export function securityReturnsView(db: Db, market: Market, userId: string, now: number): UsReturnsView {
  const fills = usFills(db, userId, INDIAN_VENUES)
  const ids = new Set(fills.map((f) => f.instrumentId))
  const values: Record<string, bigint | null> = {}
  const prices: UsReturnsView['prices'] = {}
  for (const h of holdings(db, market, userId, now)) {
    if (!ids.has(h.instrumentId)) continue
    const p = priceLabel(h)
    prices[h.instrumentId] = p
    values[h.instrumentId] = !p.usable || h.value === null ? null : BigInt(h.value)
  }
  const out = computeReturns({ fills, events: [], pool: [], now, values, rate: null, home: 'native' })
  // sale money not yet in the bank (T+1): apart from settled cash, as the dollars' unsettled proceeds are
  const waiting = db.all<{ instrument_id: string; venue: string; ts: number; amount: string; fee: string; cash_at: number | null }>(
    `SELECT f.instrument_id, f.ts, o.venue, CAST(f.amount AS TEXT) amount, CAST(f.fee AS TEXT) fee, f.cash_at FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE f.user_id = ? AND f.side = 'sell' AND f.cash_done = 0 AND o.venue IN (${INDIAN_VENUES.map(() => '?').join(',')}) ORDER BY f.cash_at NULLS FIRST`, userId, ...INDIAN_VENUES)
  const unsettled = { paise: waiting.reduce((t, w) => t + BigInt(w.amount) - BigInt(w.fee), 0n), settledBankPaise: balance(db, userId, 'bank'), items: waiting.map((w) => ({ instrumentId: w.instrument_id, name: instrument(db, w.instrument_id)?.name ?? w.instrument_id, paise: BigInt(w.amount) - BigInt(w.fee), arrivesAt: w.cash_at, basis: w.cash_at === null ? null : settlementBasis(ist(w.ts).date, 1, w.venue === 'paper-gsec' ? 'gsec' : 'exchange').text })) }
  const notShown = notShownLines(db, instrumentsPricedByDenied(db, userId))
  return j({ ...out, home: 'native', currency: 'INR', any: fills.length > 0, prices, portfolio: null, unsettled, ...(notShown.length ? { notShown } : {}) }) as UsReturnsView
}
