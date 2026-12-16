/**
 * R17 LEDGER lane, ADR-2 decision 14 and A14, as the review of stage 1 required: where money is decided, a figure is exact or
 * the decision is refused, and a protective action is never stopped by it.
 *
 * The worst case (server/valuation.ts) is read by protective paths too (the floor's own check, server/programs.ts), so it never
 * throws: it turns each balance into a number as it always did. The decisions that are not protective (a payment or a purchase in
 * the policy, server/policy.ts decide, and the fill gate of a purchase, floorVerdict) first ask `figuresExact`: when a money
 * balance of the household is beyond what a double holds exactly, they refuse, in plain words, before any figure is computed.
 */
import { fromAmountText } from '../shared/amount-text.ts'
import type { Db } from './core.ts'

const MAX_EXACT = BigInt(Number.MAX_SAFE_INTEGER)
export const FIGURES_NOT_EXACT = 'A balance in this household is too large for QED to decide on exactly, so it does not decide: nothing was done. Protective sales go on.'

/**
 * Whether every money balance of the household (each account in a currency: the figures these decisions read as numbers) is one a
 * double holds exactly, within 2^53 - 1 minor units either sign. Holdings in units are not asked: an 18-decimal token's balance is
 * past 2^53 by design, is kept exactly in the books, and is valued through its price, not read as a number of minor units.
 */
export function figuresExact(db: Pick<Db, 'all'>, userId: string): boolean {
  for (const r of db.all<{ code: string; t: string }>(`SELECT a.code, b.amount_text t FROM accounts a JOIN balances b ON b.account_id = a.id JOIN assets s ON s.id = a.asset_id WHERE a.user_id = ? AND s.kind = 'fiat'`, userId)) {
    const v = fromAmountText(r.t, `the balance of ${r.code}`)
    if (v > MAX_EXACT || v < -MAX_EXACT) return false
  }
  return true
}
