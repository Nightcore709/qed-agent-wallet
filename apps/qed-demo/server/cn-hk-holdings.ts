/**
 * What the household holds on the China and Hong Kong desk, valued natively (at what a sale would fetch: the synthetic bid) and, where the
 * currency has a usable reference, in home money by the one rate rule (fx-rates.ts rateProblem, through rateUnusable). Read-only.
 *
 * Counted with the money beside it (D-208, D-217): valuation.ts foreignInNet adds the native value of the holdings in a currency to that
 * currency's balance, so both are counted at the same usable reference or both are left out with the same reason (CNH's reference is
 * synthetic, so a Northbound holding is listed as held and not counted, exactly as CNH cash is). The worst case counts them as zero
 * (valuation.ts worstCase), as it does US shares. Rupee statements and the tax statement do not include them (CNHK_NOT_IN_STATEMENT).
 *
 * The prices come through a feed registered at start by cn-hk-api.ts (the one that carries the deployment's data-rights gate), so this
 * file imports neither the desk nor the engine.
 */
import type { Db } from './core.ts'
import { balance } from './ledger.ts'
import { type CnhkQuote, type PriceFeed, priceState } from './cn-hk-prices.ts'
import { LISTINGS, type Listing, type TradeCurrency } from '../shared/cnhk/identity.ts'

export const CNHK_NOT_IN_STATEMENT = 'China and Hong Kong shares and ETFs are not in this statement: their gains are in CNH or Hong Kong dollars and are not translated or taxed here.'

let feed: PriceFeed | null = null
/** The feed the desk uses (gated), set once by cn-hk-api.ts. */
export function setHoldingsFeed(f: PriceFeed): void { feed = f }

export interface CnhkHolding { listing: Listing; currency: TradeCurrency; qty: bigint; nativeValue: bigint | null; why: string | null; quote: CnhkQuote | null }
const settleIn = (l: Listing): TradeCurrency => (l.mic === 'XHKG' ? l.currency : 'CNH')

export function cnhkHoldings(db: Db, userId: string, now: number): CnhkHolding[] {
  const out: CnhkHolding[] = []
  for (const l of LISTINGS) {
    if (!db.get('SELECT 1 FROM accounts WHERE user_id = ? AND code = ?', userId, `pos:${l.instrumentId}`)) continue
    const qty = balance(db, userId, `pos:${l.instrumentId}`)
    if (qty === 0n) continue
    const q = feed ? feed.quote(l.id, now) : null
    const ps = priceState(l, q, feed ? feed.held(l.id) : false, now)
    out.push({ listing: l, currency: settleIn(l), qty, nativeValue: ps.usable && q ? (qty * q.bid) / 100n : null, why: ps.usable ? null : ps.text, quote: q })
  }
  return out
}
/** The native value of the holdings in one currency, for the net position; a holding with no usable price adds nothing and is said to be unpriced by cnhkHoldings. */
export function cnhkValueIn(db: Db, userId: string, c: string, now: number): bigint {
  return cnhkHoldings(db, userId, now).filter((h) => h.currency === c).reduce((s, h) => s + (h.nativeValue ?? 0n), 0n)
}
export const cnhkHeldCount = (db: Db, userId: string, now: number): number => cnhkHoldings(db, userId, now).length
