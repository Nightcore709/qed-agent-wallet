/**
 * Money held in other currencies, in the worst-case figure (R13 second pass, item 7; valuation.ts worstCase).
 *
 * A foreign balance counts at its reference rate (fx-rates.ts) less a haircut, rounded down to the paisa. The haircut is
 * QED's own modelled allowance, not a market's figure and not advice. Until 14 Dec 2026 it was 10% for every currency, argued as
 * "wider than a bad year"; measured on the European Central Bank's history since 2009 it was not (a rupee household's euros, pounds and yen lost
 * more than 10% within a year in 13%, 19% and 27% of one-year windows). R17 G-RATES (the owner's decision of 14 Dec 2026): the
 * haircut is the one MEASURED for each currency (FOREIGN_HAIRCUTS_BPS below: the 99th percentile of one-year falls against the
 * rupee, docs/research/qed-quant-finance/20261210-r17-haircut-by-pair.md). A currency whose reference is a synthetic cross, or
 * that has none usable, or that has no measured haircut, counts for nothing, and the figure says so: synthetic data is never
 * counted as money.
 *
 * R17 (ADR-5 amendment A2): THAT RULE IS A RUPEE HOUSEHOLD'S. The haircut is measured on the rupee's own history; it is no evidence
 * for how far dollars can fall against the yen or sterling, and nothing has been measured for another pair. So for a household
 * whose home currency is not the rupee, money in another currency counts NOTHING, and each such balance is listed as not counted
 * with the reason. Every function here takes the household's home currency and answers in ITS smallest units; before, each
 * answered in rupee paise whoever asked, and the caller added paise to a figure in the home currency's own units.
 */
import { balance, account } from './ledger.ts'
import { rateUnusable, referenceRates } from './fx-rates.ts'
import { householdHome } from './home-currency.ts'
import type { Db } from './core.ts'
import type { Market } from './market.ts'
import { convertMinor, FOREIGN_CURRENCIES, type Currency } from '../shared/currency.ts'
import { divRound } from '../shared/instrument.ts'

/**
 * Basis points taken off a rupee household's balance in each currency, at its reference rate: 1200 is 12%. The measured table (R17
 * G-RATES, 14 Dec 2026): the dinar takes the dollar's, to which it is pegged. A currency with no row counts NOTHING (ADR-5 A2: a row
 * is added only when its haircut has been measured and the owner has decided it). Raising a figure tightens; lowering one loosens and
 * is the owner's decision.
 */
export const FOREIGN_HAIRCUTS_BPS: Readonly<Partial<Record<Exclude<Currency, 'INR'>, number>>> = Object.freeze({ USD: 1200, HKD: 1200, BHD: 1200, GBP: 1900, EUR: 2100, JPY: 2500 })
/** The day the measured haircuts took the place of the single 10% (the announcement's date). */
export const FOREIGN_HAIRCUTS_SINCE = '2026-12-14'
/** One currency's haircut in basis points, or null when none has been measured for it (it then counts nothing). */
export const haircutBps = (c: string): number | null => (Object.hasOwn(FOREIGN_HAIRCUTS_BPS, c) ? FOREIGN_HAIRCUTS_BPS[c as keyof typeof FOREIGN_HAIRCUTS_BPS]! : null)
/** "12% for US dollars, Hong Kong dollars and Bahraini dinars, 19% for pounds, 21% for euros and 25% for yen": the table in words, for every sentence that states the rule. */
export const HAIRCUT_LIST = '12% for US dollars, Hong Kong dollars and Bahraini dinars, 19% for pounds, 21% for euros and 25% for yen'

export interface ForeignLine { currency: string; balance: bigint; counted: string; why: string | null }
export interface ForeignWorst { total: bigint; lines: ForeignLine[]; words: string; /** Money on its way abroad (xb:<currency>): left out, cautiously, and listed. */ abroad: { currency: string; amount: bigint }[] }

export const FOREIGN_WORDS = `Each balance in another currency counts at its reference rate less QED's own cautious allowance (${HAIRCUT_LIST}; not a market's figure), rounded down; a currency with only a synthetic rate counts for nothing.`
/**
 * The same line for a household whose home currency is not the one the allowance was argued for: nothing counts, and why. `own` is
 * set when money in the household's own currency, held apart from its bank account, is among what is listed. (Its sale money on its
 * way is not listed: it counts in full as money in transit, valuation.ts worstCase. R17 EXCHANGE, ADR-5 A2.)
 */
export const foreignWordsFor = (home: Currency, other = true, own = false): string => [
  ...(other ? [`Money held in another currency counts for nothing here: QED has not measured how far another currency can fall against ${home}, so it allows for all of it.`] : []),
  ...(own ? [`Money in ${home}, your own currency, held apart from your bank account counts for nothing here.`] : []),
].join(' ')
/** Why one balance counts nothing for such a household, for the list of what is not counted. */
const notMeasured = (home: Currency, c: string): string => (c === home
  ? 'your own currency, held apart from your bank account'
  : `how far ${c} can fall against ${home} has not been measured`)

/**
 * What an amount of another currency counts for in the worst case of a household whose home currency is `home`, in `home`'s
 * smallest units, or nothing with the reason. Only a rupee household's counts (A2): at the reference rate into rupees, rounded
 * down to the paisa, then less the haircut, rounded down. `home` is REQUIRED, with no default, so that the compiler refuses a caller that forgets it: a forgotten home was silently the rupee.
 */
export function countedValue(refs: ReturnType<typeof referenceRates>, c: Exclude<Currency, 'INR'>, held: bigint, now: number, home: Currency): { counted: bigint; why: string | null } {
  if (home !== 'INR') return { counted: 0n, why: notMeasured(home, c) }
  const r = refs.get(c)
  // R15-FA-09 and the one rule (fx-rates.ts rateUnusable): this currency's own rate, observed by now, in date, not synthetic
  const why = rateUnusable(r, c, now)
  if (why || !r) return { counted: 0n, why: why ?? `no reference rate for ${c}` }
  // the one conversion (shared/currency.ts convertMinor): both currencies' decimal places are taken there, and the rate must be this pair's
  const bps = haircutBps(c)
  if (bps === null) return { counted: 0n, why: `no allowance has been measured for ${c}` }
  const atReference = convertMinor(held, c, home, r, 'floor')
  return { counted: divRound(atReference * BigInt(10_000 - bps), 10_000n, 'floor'), why: null }
}

/**
 * THE RULE FOR SALE PROCEEDS ON THEIR WAY (R15, one rule for every currency): what a sale of shares has brought into a currency but
 * cash settlement has not yet moved into the balance (`recv:<currency>`: US dollars, CNH, Hong Kong dollars) is the household's already,
 * so it is added to that currency's balance and counted with it: at the currency's reference rate by the one rate rule (rateUnusable),
 * rupees rounded down, then the haircut, rounded down. A currency whose rate is unusable or synthetic adds nothing, and its line says so
 * (it is listed with the reason, "not counted"). Money on its way ABROAD (`xb:<currency>`) is not counted, which is the cautious side as
 * a rupee payment in progress is; it is listed so the note says so, never counted here.
 *
 * R17: `home` is the household's home currency (read from its profile when the caller does not name it). For a home that is not
 * the rupee nothing is counted and every balance is listed with the reason (countedValue). Sale money in the household's OWN
 * currency still on its way (`recv:HKD` of a Hong Kong dollar household, beside the empty `bank:HKD` the desk opened) was counted
 * at the rupee rate, in paise. R17 EXCHANGE (ADR-5 A2; the lead's decision of 10 Dec, the question this lane left open): it counts
 * in full as money in transit (valuation.ts worstCase), as a dollar household's `recv:USD` always did, so it is not listed here and
 * nothing counts it twice.
 */
export function foreignHeldWorst(db: Db, market: Market | null, userId: string, now: number, home: Currency = householdHome(db, userId)): ForeignWorst {
  const lines: ForeignLine[] = []
  const abroad: ForeignWorst['abroad'] = []
  let total = 0n
  let refs: ReturnType<typeof referenceRates> | null = null
  for (const c of FOREIGN_CURRENCIES as readonly Exclude<Currency, 'INR'>[]) {
    if (account(db, userId, `xb:${c}`)) { const a = balance(db, userId, `xb:${c}`); if (a > 0n) abroad.push({ currency: c, amount: a }) }
    if (!account(db, userId, `bank:${c}`)) continue
    // the household's OWN currency's sale money on its way is counted in full as money in transit (valuation.ts worstCase; R17 EXCHANGE, A2)
    const held = balance(db, userId, `bank:${c}`) + (c !== home && account(db, userId, `recv:${c}`) ? balance(db, userId, `recv:${c}`) : 0n)
    if (held <= 0n) continue
    refs ??= referenceRates(market, now)
    const { counted, why } = countedValue(refs, c, held, now, home)
    total += counted
    lines.push({ currency: c, balance: held, counted: counted.toString(), why })
  }
  return { total, lines, words: home === 'INR' ? FOREIGN_WORDS : foreignWordsFor(home, lines.some((l) => l.currency !== home) || lines.length === 0, lines.some((l) => l.currency === home)), abroad }
}
