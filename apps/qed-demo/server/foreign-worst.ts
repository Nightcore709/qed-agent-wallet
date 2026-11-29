/**
 * Money held in other currencies, in the worst-case figure (R13 second pass, item 7; valuation.ts worstCase).
 *
 * A foreign balance counts at its reference rate (fx-rates.ts) less a haircut, rounded down to the paisa. The haircut is
 * QED's own modelled allowance, not a market's figure and not advice: 10%, a deliberately cautious fall in the rupee value of
 * a foreign balance before it could be changed back (the rupee's yearly moves against the major currencies have been smaller
 * than this in most years, so it is meant to be wider than a bad year). A currency whose reference is a synthetic cross, or
 * that has none usable, counts for nothing, and the figure says so: synthetic data is never counted as money.
 */
import { balance, account } from './ledger.ts'
import { rateUnusable, referenceRates } from './fx-rates.ts'
import type { Db } from './core.ts'
import type { Market } from './market.ts'
import { FOREIGN_CURRENCIES, minorUnit, type Currency } from '../shared/currency.ts'
import { divRound, pow10 } from '../shared/instrument.ts'

/** Basis points taken off a foreign balance's value at its reference rate: 1000 is 10%. */
export const FOREIGN_HAIRCUT_BPS = 1000

export interface ForeignLine { currency: string; balance: bigint; counted: string; why: string | null }
export interface ForeignWorst { total: bigint; lines: ForeignLine[]; words: string; /** Money on its way abroad (xb:<currency>): left out, cautiously, and listed. */ abroad: { currency: string; amount: bigint }[] }

export const FOREIGN_WORDS = `Each balance in another currency counts at its reference rate less ${FOREIGN_HAIRCUT_BPS / 100}% (QED's own cautious allowance, not a market's figure), rounded down; a currency with only a synthetic rate counts for nothing.`

/** What a foreign amount would count for in the worst case, in paise, or null with the reason it counts for nothing. */
export function countedValue(refs: ReturnType<typeof referenceRates>, c: Exclude<Currency, 'INR'>, held: bigint, now: number): { counted: bigint; why: string | null } {
  const r = refs.get(c)
  // R15-FA-09 and the one rule (fx-rates.ts rateUnusable): this currency's own rate, observed by now, in date, not synthetic
  const why = rateUnusable(r, c, now)
  if (why || !r) return { counted: 0n, why: why ?? `no reference rate for ${c}` }
  // rupees (in paise) = held × (rupees per unit) × 10^2 / 10^(exponent of the currency), rounded down, then the haircut, rounded down
  const paise = divRound(held * r.mid.n * pow10(minorUnit('INR')), r.mid.d * pow10(minorUnit(c)), 'floor')
  return { counted: (paise * BigInt(10_000 - FOREIGN_HAIRCUT_BPS)) / 10_000n, why: null }
}

/**
 * THE RULE FOR SALE PROCEEDS ON THEIR WAY (R15, one rule for every currency): what a sale of shares has brought into a currency but
 * cash settlement has not yet moved into the balance (`recv:<currency>`: US dollars, CNH, Hong Kong dollars) is the household's already,
 * so it is added to that currency's balance and counted with it: at the currency's reference rate by the one rate rule (rateUnusable),
 * rupees rounded down, then the haircut, rounded down. A currency whose rate is unusable or synthetic adds nothing, and its line says so
 * (it is listed with the reason, "not counted"). Money on its way ABROAD (`xb:<currency>`) is not counted, which is the cautious side as
 * a rupee payment in progress is; it is listed so the note says so, never counted here.
 */
export function foreignHeldWorst(db: Db, market: Market | null, userId: string, now: number): ForeignWorst {
  const lines: ForeignLine[] = []
  const abroad: ForeignWorst['abroad'] = []
  let total = 0n
  let refs: ReturnType<typeof referenceRates> | null = null
  for (const c of FOREIGN_CURRENCIES as readonly Exclude<Currency, 'INR'>[]) {
    if (account(db, userId, `xb:${c}`)) { const a = balance(db, userId, `xb:${c}`); if (a > 0n) abroad.push({ currency: c, amount: a }) }
    if (!account(db, userId, `bank:${c}`)) continue
    const held = balance(db, userId, `bank:${c}`) + (account(db, userId, `recv:${c}`) ? balance(db, userId, `recv:${c}`) : 0n)
    if (held <= 0n) continue
    refs ??= referenceRates(market, now)
    const { counted, why } = countedValue(refs, c, held, now)
    total += counted
    lines.push({ currency: c, balance: held, counted: counted.toString(), why })
  }
  return { total, lines, words: FOREIGN_WORDS, abroad }
}
