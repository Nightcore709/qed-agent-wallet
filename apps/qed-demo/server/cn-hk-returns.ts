/**
 * Returns and FX attribution for the China and Hong Kong desk (R15, stage D), through the shared returns module (us-returns.ts
 * `computeReturns`, which is currency-agnostic arithmetic in whole minor units: its `...Usd` fields hold minor units of the figure's own
 * currency). This file only feeds it: the household's fills on the paper CNHK desk in one settlement currency (CNH or HKD), the paper FX
 * desk's conversions of rupees into that currency (the pool and what the rupees cost), the value now at what a sale would fetch (the
 * synthetic bid) and the reference rate when one may be used. Read-only.
 *
 * Honesty rules inherited from the shared module and applied here: a price that is not usable (missing, stale, held, outside the limit)
 * leaves the value "not available now"; a synthetic or out-of-date reference rate gives no rupee figure (CNH's rate is always synthetic,
 * so a CNH holding is shown in CNH only, with that reason); a purchase the pool cannot cover in full gets no rupee cost; no dividend or
 * corporate action is assumed (the desk models none). A test fixture holding (no cost) is left out and a sale of it is "incomplete".
 */
import type { Db } from './core.ts'
import type { CnhkDesk } from './cn-hk-desk.ts'
import { priceState } from './cn-hk-prices.ts'
import { rateText, rateUnusable, referenceRates } from './fx-rates.ts'
import { householdHome } from './home-currency.ts'
import type { Market } from './market.ts'
import { computeReturns, type PoolEvent, type RateNow, type UsFill } from './us-returns.ts'
import { listingByInstrument, type TradeCurrency } from '../shared/cnhk/identity.ts'
import type { Currency } from '../shared/currency.ts'

const j = <T>(v: T): T => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x))) as T
const currencyOf = (instrumentId: string): TradeCurrency | null => { const l = listingByInstrument(instrumentId); if (!l) return null; return l.mic === 'XHKG' ? l.currency : 'CNH' }

/** Conversions of rupees into `c` (rupees paid with the fee, `c` received) and of `c` back out, from the paper FX desk's fills: purpose 'conversion' only. */
export function foreignPool(db: Db, userId: string, c: TradeCurrency): PoolEvent[] {
  return db.all<{ sell_ccy: string; sell_text: string; buy_ccy: string; buy_text: string; fee_text: string; filled_at: number }>(
    `SELECT sell_ccy, sell_text, buy_ccy, buy_text, fee_text, filled_at FROM fx_fills WHERE user_id = ? AND purpose = 'conversion' AND (buy_ccy = ? OR sell_ccy = ?) ORDER BY filled_at, rowid`, userId, c, c)
    .map((r): PoolEvent => r.buy_ccy === c && r.sell_ccy === 'INR'
      ? { ts: r.filled_at, kind: 'in', usd: BigInt(r.buy_text), inr: BigInt(r.sell_text) + BigInt(r.fee_text) }
      : r.sell_ccy === c ? { ts: r.filled_at, kind: 'out', usd: BigInt(r.sell_text) } : { ts: r.filled_at, kind: 'out', usd: 0n })
}

export function cnhkReturns(desk: CnhkDesk, db: Db, market: Market, userId: string, now: number, c: TradeCurrency): Record<string, unknown> {
  const rows = db.all<{ id: string; ts: number; instrument_id: string; side: string; qty: string; amount: string; fee: string; note: string | null }>(
    `SELECT f.id, f.ts, f.instrument_id, f.side, CAST(f.qty AS TEXT) qty, CAST(f.amount AS TEXT) amount, CAST(f.fee + f.tax AS TEXT) fee, f.note FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE f.user_id = ? AND o.venue = ? ORDER BY f.ts, f.rowid`, userId, 'paper-cnhk')
  const fills: UsFill[] = rows.filter((f) => (f.side === 'buy' || f.side === 'sell') && currencyOf(f.instrument_id) === c && !(f.note ?? '').startsWith('fixture'))
    .map((f) => ({ id: f.id, ts: f.ts, instrumentId: f.instrument_id, side: f.side as 'buy' | 'sell', qty: BigInt(f.qty), amountCents: BigInt(f.amount), feeCents: BigInt(f.fee) }))
  const values: Record<string, bigint | null> = {}
  const prices: Record<string, { label: string; usable: boolean }> = {}
  for (const id of new Set(fills.map((f) => f.instrumentId))) {
    const l = listingByInstrument(id)!
    const held = desk.held(userId, l)
    const q = desk.feed.quote(l.id, now)
    const ps = priceState(l, q, desk.feed.held(l.id), now)
    prices[id] = { label: ps.label, usable: ps.usable }
    // what a sale would fetch now: the bid, rounded down to the smallest unit
    values[id] = !ps.usable || !q ? null : (held * q.bid) / 100n
  }
  const home = householdHome(db, userId)
  const r = home === 'INR' ? referenceRates(market, now).get(c as Exclude<Currency, 'INR'>) : undefined
  const problem = home === 'INR' ? rateUnusable(r, c as Currency, now) : null // the one rate rule: a synthetic reference is never used to value money
  const usable = !!r && problem === null
  const rate: RateNow | null = usable && r ? { mid: r.mid, text: rateText(r.mid, 4), label: r.label, source: r.source, observedAt: r.observedAt } : null
  const out = computeReturns({ fills, events: [], pool: foreignPool(db, userId, c), now, values, rate, home, currency: c })
  const why = home !== 'INR' || !problem ? null : `No rupee figure is given for ${c}: ${problem}. A ${c} holding is not counted in your worst case or your net position for the same reason.` // rupee-ok: a sentence given only to a rupee household
  const view = j({ ...out, home, currency: c, any: fills.length > 0, prices, rupeeWhy: why })
  const fix = (s: string): string => s.replace('in US dollars', `in ${c}`)
  const t = view.total as unknown as { annual: { text: string } }
  t.annual.text = fix(t.annual.text)
  for (const h of view.holdings as unknown as { annual: { text: string } }[]) h.annual.text = fix(h.annual.text)
  return view
}
