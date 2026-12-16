/**
 * The money side of US shares (R14): which account pays for them, and how a US-dollar figure is translated into the household's
 * home currency, always at a REFERENCE rate (fx-rates.ts) and never as a price anyone can trade at.
 *
 *   - A rupee household pays from its US-dollar paper balance (`bank:USD`). The dollars come only from the existing paper
 *     FX desk (server/fx.ts: a quoted conversion with its spread and fee, signed with the passkey, counted against the
 *     Liberalised Remittance Scheme ceiling). Buying a share never converts rupees on its own and never touches that count.
 *   - A household whose home currency is the US dollar pays from its bank account, natively; nothing is translated.
 *   - Any other home currency is refused with the reason: there is no conversion between two foreign currencies here.
 *   - In the worst case a US holding counts at the reference rate less the same haircut a dollar balance has (12%, foreign-worst.ts)
 *     (foreign-worst.ts), then less its own limit; a rate that is synthetic, missing or out of date counts for nothing.
 */
import type { Db } from './core.ts'
import { rateProblem, referenceRates } from './fx-rates.ts'
import { countedValue, FOREIGN_HAIRCUTS_BPS } from './foreign-worst.ts'
import type { Market } from './market.ts'
import { convertMinor, type Currency } from '../shared/currency.ts'
import { type Ratio, ratioDecimal } from '../shared/instrument.ts'
import { householdHome } from './home-currency.ts'
import { usSharesOpenTo } from './parts-table.ts'

/** Households that can hold US shares: those the row of US shares in the parts table is open to (today the rupee and the US dollar). */
export const usHomeOk = (home: Currency): boolean => usSharesOpenTo(home)
export const US_HOME_REASON = (home: Currency): string =>
  `US shares are bought with US dollars, and your home currency is ${home}. QED never converts one foreign currency into another, so it keeps your money in your own currency.`
/** The account that pays for a US share: the bank account for a US-dollar household, else the US-dollar paper balance. */
export const usCashAccount = (home: Currency): string => (home === 'USD' ? 'bank' : 'bank:USD')
export const usCashOf = (db: Db, userId: string): string => usCashAccount(householdHome(db, userId))

export interface Translation {
  /** The home-currency minor units; null when there is no usable rate. */
  home: bigint | null
  /** Rupees per US dollar at the reference, to four places; null for a US-dollar household or when none is usable. */
  rate: string | null
  source: string | null
  label: string | null
  observedAt: number | null
  why: string | null
}
const NONE = (why: string): Translation => ({ home: null, rate: null, source: null, label: null, observedAt: null, why })
const fourPlaces = (r: Ratio): string => ratioDecimal(r, 4, 'floor')

/**
 * Whether the US dollar's reference rate may be used at an instant, worded for a sentence about a dollar figure (R15-FA-15).
 * The decision is fx-rates.ts rateProblem, the one rule every translation of a foreign figure asks (the rate is for the dollar
 * itself, observed at or before the instant, not synthetic, not past its validity), so a share and the dollars beside it are
 * both counted or both left out, with the reason. Only the words are this function's own.
 */
export function rateUnusable(r: { base: string; observedAt: number; validUntil: number; label: string } | undefined, now: number): string | null {
  switch (rateProblem(r as Parameters<typeof rateProblem>[0], 'USD', now)) {
    case null: return null
    case 'missing': return 'there is no reference rate for the US dollar'
    case 'another-currency': return `the rate filed for the US dollar is for another currency (${r!.base})`
    case 'observed-later': return 'the US dollar\'s reference rate was observed after the time asked about'
    case 'synthetic': return 'the US dollar\'s rate is synthetic, not a published one'
    case 'lapsed': return 'the US dollar\'s reference rate is out of date'
  }
}

/**
 * US cents expressed in the household's home currency at the reference rate: rounded `ceil` for what a payment may cost (an
 * upper bound) and `floor` for what a holding is worth. A US-dollar household reads the figure as it is. Null with the reason
 * when the rate is synthetic, out of date or missing (never the walk of the local market).
 */
export function translateUsd(market: Market | null, now: number, cents: bigint, home: Currency, mode: 'floor' | 'ceil'): Translation {
  if (home === 'USD') return { home: cents, rate: null, source: 'US dollars; nothing is translated', label: null, observedAt: null, why: null }
  if (home !== 'INR') return NONE(US_HOME_REASON(home))
  const r = referenceRates(market, now).get('USD')
  const why = rateUnusable(r, now)
  if (!r || why) return NONE(why ?? 'there is no reference rate for the US dollar')
  // R17: the one conversion (shared/currency.ts convertMinor) takes the dollar's and the home currency's decimal places itself, and refuses a rate that is not between the two
  return { home: convertMinor(cents, 'USD', home, r, mode), rate: fourPlaces(r.mid), source: r.source, label: r.label, observedAt: r.observedAt, why: null }
}

/** What US cents count for in the worst case: at the reference rate less the foreign haircut (rounded down), or all of it for a US-dollar household. */
export function countedUsd(market: Market | null, now: number, cents: bigint, home: Currency): { counted: bigint; why: string | null } {
  if (home === 'USD') return { counted: cents, why: null }
  if (home !== 'INR') return { counted: 0n, why: US_HOME_REASON(home) }
  return countedValue(referenceRates(market, now), 'USD', cents, now, home)
}
export const US_HAIRCUT_WORDS = `A US holding counts in your worst case at the US dollar's reference rate less ${FOREIGN_HAIRCUTS_BPS.USD! / 100}% (QED's own cautious allowance), then less its own limit; a reference rate that is synthetic or out of date counts for nothing.`
