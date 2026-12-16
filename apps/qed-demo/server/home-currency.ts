/**
 * The household's home currency (R13 stage S7): the currency its profile figures, its paper bank and everything it reads are
 * held and shown in. The rupee is the default; a household made before this stage has none written and reads the rupee, so
 * nothing about it changes. A household chooses another at set-up and cannot change it afterwards (see changeRefusal).
 *
 *   - Context. Text is written in the home currency of the household a request or a tick is working for (AsyncLocalStorage,
 *     read by shared/home-money.ts), never in a process-wide setting: two households with two currencies share one process.
 *   - Starting figures. The rupee defaults (the example household, the first-payments wait, the step-up size) are rupee figures.
 *     For another currency they are converted ONCE, at set-up, at the recorded reference rate (the European Central Bank's euro reference rates of 9 Dec 2026
 *     since R17 G-RATES; FBIL's of 18 Nov 2026 before) and rounded to two significant figures: opening figures to the nearest, thresholds DOWN, so a
 *     threshold is never looser than the rupee one is in value. The rate and its source are written into the profile
 *     (`homeBasis`) and shown beside the figures.
 *   - What is rupee-only. Orders, funds, instruments quoted in rupees, the rupee desk, payments abroad, the chain rail's test
 *     rupees, paper escrow, Indian tax and the debt planner price and settle in rupees: for a household whose home currency is
 *     another they are refused with the reason, never converted silently (INR_ONLY_REASON).
 *
 * Exponent: planners count in hundredths of a unit. A currency whose minor unit is not two places (the yen has none, the dinar
 * three) is therefore refused as a home currency for now (homeOffered), with the reason.
 * R17 (ADR-5 decision 1, first half): the arithmetic no longer assumes hundredths (fromRupeeFigure here; the goal figures, the
 * estimates "to the whole unit" and every translation of money between two currencies go through the one conversion, tested at zero
 * and three decimals in conversion-oracle.r17-arith.test.ts). The filter itself is unchanged: what is offered is another lane's.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { AppError, type Db, parse } from './core.ts'
import { FX_RECORDED, noRateReason, rateText, referenceRates } from './fx-rates.ts'
import { type Currency, CURRENCY_NAMES, exactMinor, isPaperCurrency, minorUnit, nameWithCode, PAPER_CURRENCIES } from '../shared/currency.ts'
import { divRound, mulRatio, pow10, ratio, roundRatio } from '../shared/instrument.ts'
import { DEFAULT_ZONE, isZone } from '../shared/zone.ts'
import { setHomeCurrencySource, UNITS_WORD } from '../shared/home-money.ts'

interface Home { currency: Currency; zone: string }
const store = new AsyncLocalStorage<Home>()
setHomeCurrencySource(() => store.getStore()?.currency ?? noHomeContext())

// ------------------------------------------------------------------------------------------------ no household in scope is a fault (D-250)
/**
 * Writing a household's money with no home currency in scope used to fall back to the rupee, silently: the whole 28 November
 * regression class. Now, inside a request, an engine tick or a run (inServerScope), reading the home currency with no household
 * (withHome / inHomeCurrency) is a FAULT: on a test stack (QED_TEST_STACK=1) and under vitest it throws, naming the caller; in a
 * running installation it is counted and logged once per call site (never thrown at a person) and the readiness page shows the
 * count. A caller that truly has no household (a system notice, a rupee-only module) passes the currency, or wraps its work in
 * inHomeCurrency('INR', ...), and says so. Outside any scope (a script, a test calling a function directly) nothing is observed.
 */
interface Scope { kind: 'request' | 'tick' | 'run'; label: string }
const scope = new AsyncLocalStorage<Scope>()
export const inServerScope = <T>(kind: Scope['kind'], label: string, fn: () => T): T => scope.run({ kind, label }, fn)
export interface HomeContextFault { site: string; count: number; where: string; firstAt: number }
const faults = new Map<string, HomeContextFault>()
/** Every call site that wrote money with no household in scope, with its count (the readiness page shows the total). */
export const homeContextFaults = (): HomeContextFault[] => [...faults.values()].sort((a, b) => b.count - a.count)
export const resetHomeContextFaults = (): void => faults.clear()
const strictHome = (): boolean => process.env.QED_TEST_STACK === '1' || !!process.env.VITEST
const SKIP = /home-money\.ts|home-currency\.ts|shared\/money\.ts|node:internal|node_modules/
function callerSite(): string {
  const frames = (new Error().stack ?? '').split('\n').slice(1).filter((l) => !SKIP.test(l))
  const m = /\(?([^()\s]+?):(\d+):\d+\)?\s*$/.exec(frames[0] ?? '')
  return m ? `${m[1]!.replace(/^.*\/apps\/qed-demo\//, '').replace(/^file:\/\//, '')}:${m[2]}` : 'an unknown caller'
}
function noHomeContext(): Currency {
  const sc = scope.getStore()
  if (!sc) return 'INR'
  const site = callerSite(), where = `${sc.kind} ${sc.label}`
  if (strictHome()) throw new AppError(500, 'home_context_missing', `Money was written with no household's home currency in scope (${where}) at ${site}. Pass the currency, or run the work in withHome, or in inHomeCurrency('INR', ...) if it truly has no household.`)
  const have = faults.get(site)
  if (have) have.count++
  else { faults.set(site, { site, count: 1, where, firstAt: Date.now() }); console.warn(`[home-currency] money written with no household in scope (${where}) at ${site}: read in rupees`) }
  return 'INR'
}
/**
 * Run work in a household's home currency and time zone: every money text written inside it reads in that currency, and the
 * planners (liquidity.ts, goals.ts) count their days in that zone. Outside any household: the rupee and India's zone.
 */
// Always set, the rupee included: with the guard (below) a household in scope is one that was SAID to be in the rupee, not one that was forgotten.
export const inHomeCurrency = <T>(currency: Currency, fn: () => T, zone: string = DEFAULT_ZONE): T => store.run({ currency, zone }, fn)
/** The zone the household being worked for counts its days in (India's when none). */
export const homeZone = (): string => store.getStore()?.zone ?? DEFAULT_ZONE
/** The same household and currency, in another zone: for a call that is handed a profile and knows its zone best. */
export const inZone = <T>(zone: string, fn: () => T): T => store.run({ currency: store.getStore()?.currency ?? 'INR', zone }, fn)

/**
 * The currencies the paper bank holds and a household may choose at set-up: those counted in hundredths, as the planners count,
 * and that have a recorded rupee reference (R15: the starting figures are converted once at it, so a currency with none cannot
 * be a home currency until one is recorded: CNY, CNH and HKD today). Read at the time of asking, not when the module loads.
 */
export const homeOffered = (): readonly Currency[] => PAPER_CURRENCIES.filter((c) => minorUnit(c) === 2 && (c === 'INR' || noRateReason(c) === null))
export const homeRefusal = (c: Currency): string | null => {
  const offered = homeOffered()
  if (offered.includes(c)) return null
  if (minorUnit(c) !== 2) return `${CURRENCY_NAMES[c]} cannot be a home currency yet: its smallest unit is not one hundredth, and the planners count in hundredths. Choose one of ${offered.join(', ')}.`
  return `${CURRENCY_NAMES[c]} cannot be a home currency yet: ${noRateReason(c)} Your starting figures are converted from the rupee example's once, at a recorded rate. Choose one of ${offered.join(', ')}.`
}

/** A household's home currency as stored: the rupee when none was written. */
export function homeCurrencyOfJson(profileJson: string | null | undefined): Currency {
  const c = parse<{ homeCurrency?: unknown }>(profileJson ?? undefined, {}).homeCurrency
  return isPaperCurrency(c) ? c : 'INR'
}
const profileJsonOf = (db: Db, userId: string): string | undefined => db.get<{ profile_json: string }>('SELECT profile_json FROM users WHERE id = ?', userId)?.profile_json
export const householdHome = (db: Db, userId: string): Currency => homeCurrencyOfJson(profileJsonOf(db, userId))
export const zoneOfJson = (profileJson: string | null | undefined): string => { const z = parse<{ timeZone?: unknown }>(profileJson ?? undefined, {}).timeZone; return isZone(z) ? z : DEFAULT_ZONE }
/** Run work for one household in its own home currency and zone (a request, a tick's pass over one household). */
export const withHome = <T>(db: Db, userId: string, fn: () => T): T => { const j = profileJsonOf(db, userId); return inHomeCurrency(homeCurrencyOfJson(j), fn, zoneOfJson(j)) }

/** Why a part of QED that works in rupees only is closed to a household whose home currency is another. */
export const INR_ONLY_REASON = (home: Currency, what: string): string =>
  `${what} works in rupees only, and your home currency is ${nameWithCode(home)}. QED keeps your money in your own currency rather than convert it without asking.`
export function requireRupeeHome(home: Currency, what: string): void { if (home !== 'INR') throw new AppError(409, 'rupees_only', INR_ONLY_REASON(home, what)) }

// ------------------------------------------------------------------------------------------------ starting figures

/** `lapsedOn` (R15): the day the reference went out of date, when it already had at the instant the figures were made; else null. */
export interface HomeBasis { currency: Currency; rupeesPerUnit: string; source: string; label: string; observedAt: number; rounding: string; lapsedOn?: string | null }
const dayWords = (ms: number): string => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(ms)
// R17 EXCHANGE (review m4): the floor and the new payee's waiting size come from the protective table now (server/protective-table.ts)
const ROUNDING = 'to two significant figures: balances and monthly figures to the nearest, your floor up, and the size of payment that waits for a new payee down'

/**
 * The recorded rupee rate of one home-currency unit, with its source and label (never a live or a synthetic walk). The figures
 * are converted at the reference's own observation instant, deliberately; `at` is when they are made (the set-up screen's
 * request, the opening), and a reference already lapsed by then is said so (`lapsedOn`).
 */
export function homeBasis(currency: Currency, at?: number): HomeBasis | null {
  if (currency === 'INR') return null
  const r = referenceRates(null, FX_RECORDED.observedAt).get(currency)
  if (!r) throw new AppError(409, 'no_rate', noRateReason(currency) ?? `No recorded rate for ${currency}.`)
  return { currency, rupeesPerUnit: rateText(r.mid), source: r.source, label: r.label, observedAt: r.observedAt, rounding: ROUNDING, lapsedOn: at !== undefined && at > r.validUntil ? dayWords(r.validUntil) : null }
}
/** The basis sentence; one clause more when the reference had lapsed by the time the figures were made. */
export const lapsedClause = (b: HomeBasis): string => (b.lapsedOn ? `, a rate that had gone out of date on ${b.lapsedOn} when these figures were made` : '')
export const basisWords = (b: HomeBasis): string =>
  `Starting figures are the rupee example's, at ${b.rupeesPerUnit} rupees to one ${CURRENCY_NAMES[b.currency]}: ${b.source} (${b.label})${lapsedClause(b)}, rounded ${b.rounding}. Change any of them to your own.`

/**
 * A rupee figure in paise as the smallest units of another currency (its own: whole yen, cents, thousandths of a dinar), at the
 * recorded rate, to two significant figures: DOWN for a threshold, UP for a minimum, to the nearest (a half up) for an opening
 * figure. R17 (ADR-5 decision 1): the translation is the one conversion (shared/currency.ts exactMinor), which takes both
 * currencies' decimal places itself; before, the figure came out in hundredths whatever the currency, a hundred times too many
 * yen. Whole numbers throughout: a threshold and an opening figure are kept to three decimals of one smallest unit (cut, as they always were), then stepped; a minimum is the exact ceiling (no cut).
 * For a currency with two decimals every result is the one the earlier arithmetic gave (conversion-differential.r17-arith.test.ts).
 */
export function fromRupeeFigure(paise: number, currency: Currency, mode: 'nearest' | 'down' | 'up'): number {
  if (currency === 'INR' || paise <= 0) return paise
  const ref = referenceRates(null, FX_RECORDED.observedAt).get(currency)
  if (!ref) throw new AppError(409, 'no_rate', noRateReason(currency) ?? `No recorded rate for ${currency}.`)
  const exact = exactMinor(BigInt(paise), 'INR', currency, ref) // smallest units of the currency, exactly
  // a threshold (down) and an opening figure (nearest) are kept to three decimals of one smallest unit (cut, as they always were); a MINIMUM (up) is NOT cut:
  // it is the exact ceiling, so that it is never lower in value than the rupee figure (the cut left it one step low for 187 figures between INR 1 and INR 1,00,000)
  const thousandths = roundRatio(mulRatio(exact, ratio(1000n)), 'trunc')
  const whole = thousandths / 1000n
  const digits = whole > 0n ? whole.toString().length : 1
  const step = pow10(Math.max(0, digits - 2))
  const stepped = (mode === 'up' ? roundRatio(mulRatio(exact, ratio(1n, step)), 'ceil') : divRound(thousandths, 1000n * step, mode === 'down' ? 'floor' : 'halfExpand')) * step
  const least = mode === 'down' ? 0n : 1n
  return Number(stepped > least ? stepped : least)
}

export { UNITS_WORD } from '../shared/home-money.ts'

/**
 * A rupee threshold (D-064: the passkey step-up size, the password-free daily limit) in the household's home currency: the
 * rupee figure itself for the rupee, otherwise converted at the recorded rate and rounded DOWN, so it is never looser in value.
 */
export const thresholdIn = (home: Currency, inrPaise: number): number => (home === 'INR' ? inrPaise : fromRupeeFigure(inrPaise, home, 'down'))
/**
 * R17 DF-5: a rupee MINIMUM (the least goal, ₹100; the least bills cap, ₹1) in the household's home currency. These are floors
 * a figure must reach, so they are rounded UP: the converted minimum is never lower in value than the rupee one (a household in
 * another currency is never let below what a rupee household is), and exceeds it by no more than the rounding (two significant
 * figures, never less than one smallest unit). A threshold that triggers a protection rounds the other way (thresholdIn).
 */
export const floorIn = (home: Currency, inrPaise: number): number => (home === 'INR' ? inrPaise : fromRupeeFigure(inrPaise, home, 'up'))

// ------------------------------------------------------------------------------------------------ what a household may use

/**
 * R17 (ADR-5 decision 14): the two lists that stood here (the /api areas closed to a household whose home currency is not the rupee,
 * for changes and for reads) are rows of ONE table now, server/parts-table.ts: the dispatcher's gate reads the row of the part a
 * route belongs to, and the session is told from the same rows (server/features.ts). No list is kept here, and none anywhere else.
 * The words of the refusal stay above (INR_ONLY_REASON): the table's reason calls them.
 */
