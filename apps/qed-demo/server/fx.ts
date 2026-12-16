/**
 * The paper FX desk and the paper bank's foreign-currency balances (R13 sections 1 to 3; R7-038; R10-003).
 *
 * Three kinds of figure are kept apart, in data and in words:
 * - a REFERENCE rate says what a currency was worth by a published benchmark; nobody can trade at it. The desk prices from
 *   the ONE recorded set (fx-rates.ts): the European Central Bank's euro reference rates of 9 Dec 2026 since R17 G-RATES (FBIL's of
 *   18 Nov 2026 before, kept for an instant before the European Central Bank's and pricing nothing after it),
 *   or from a fresh ECB day (or a test's) when the market has one COMPLETE (R17 G-RATES2: the dollar, the euro, the pound and the yen
 *   of one date, used whole or not at all; never a mix with the recorded set). AED, SGD and BHD have no recorded
 *   reference: their rates are synthetic crosses from the US dollar, labelled synthetic. The synthetic random walk of the
 *   local market is never used to price a conversion.
 * - an EXECUTABLE quote is the paper desk's own price: the reference moved by a stated spread against the owner, stated to
 *   six decimal places, with a fee charged apart, an expiry, and its source. It is the terms of an approval document
 *   (format 2, stage S4 of the global money model): the owner's passkey signs exactly those terms.
 * - a FILL is what happened: it keeps the rate, the spread (and what it cost against the reference mid) and the fee in
 *   separate columns (fx_fills), and the ledger books each currency on its own accounts, balanced in each.
 *
 * Rounding: once, at a stated point, under a named rule. The rate is stated to six places, rounded against the owner by
 * less than 0.000001 (up when the owner buys a currency, down when they sell one). The amount is then converted once at
 * that stated rate, to the minor unit of its currency (ISO 4217): what the owner pays is rounded up and what they receive
 * is rounded down, so the desk never pays out more than the money covers.
 *
 * Every conversion of rupees into another currency counts toward India's Liberalised Remittance Scheme ceiling for the
 * financial year, at its US-dollar equivalent rounded up (lrsStatus; RBI's Master Direction, cited below). Modelled, not
 * advice. Paper only: no real money moves and no market is asked.
 */
import { PRODUCTION_WAIT_SEC } from './production-waits.ts'
import { consumeApproval, createApproval, getApproval } from './approvals.ts'
import { assertPart } from './parts-effect.ts'
import { AppError, audit, bad, type Db, emit, j, newId, notFound, refused } from './core.ts'
import { approvalDocumentFormat, readApprovalDocument } from './document-versions.ts'
import { assertOffered, FX_DESK_OFFER } from './eligibility.ts'
import { countedValue, HAIRCUT_LIST } from './foreign-worst.ts'
import { directionText, INR_ID, noRateReason, noRateShort, rateProblem, type RateProblem, rateText, referenceRates } from './fx-rates.ts'
import { householdHome, requireRupeeHome } from './home-currency.ts'
import { format3 } from './document-format3.ts'
import { getProfile, jurisdictionOf, TZ_VERSION, zoneOf } from './household.ts'
import { account, available, balance, ensureAccount, post } from './ledger.ts'
import { paperHolders } from './movements.ts'
import type { Market } from './market.ts'
import { issueReceipt, sha256hex } from './receipts.ts'
import { dateText, staysLiquid } from './liquidity.ts'
import { dueLater, worstCase } from './valuation.ts'
import type { Ctx } from './types.ts'
import { codeOf, convertMinor, type Currency, CURRENCY_NAMES, currencyInstrument, currencyOfInstrumentId, exactMinor, FOREIGN_CURRENCIES, instrumentIdOf, isPaperCurrency, leadingSign, minorUnit, money, moneyFromDecimal, moneyText, PAPER_CURRENCIES, plainName, pluralName, resolveWrittenCurrency, signCanMean } from '../shared/currency.ts'
import { absRatio, addRatio, type Amount, type AmountJSON, amountToJSON, convert, invRatio, makeRate, MoneyError, mulRatio, parseRatio, type Rate, type Ratio, ratio, ratioParts, roundRatio, showRatio, subRatio } from '../shared/instrument.ts'
import { canonical } from '../shared/sha256.ts'
import { offsetMs, whenIn, zonedInstant, zonedParts, zoneLabel } from '../shared/zone.ts'
import { assertNoOutgoingStop } from './statement-recon.ts'

type Raw = Record<string, unknown>
type Foreign = Exclude<Currency, 'INR'>

export { TZ_VERSION }

// ------------------------------------------------------------------------------------------------ reference rates (fx-rates.ts)

export { CBB_PEG, directionText, FX_RECORDED, noRateReason, noRateShort, rateText, RECORDED_BY_HAND, HKMA_USD, RECORDED_REFERENCES, type RecordedReference, noneRecorded, shippedReferences, referenceRates, SYNTHETIC_CROSSES, useRecordedReferences } from './fx-rates.ts'

// ------------------------------------------------------------------------------------------------ the desk

/** The paper desk's own modelled figures, not a bank's. */
export const DESK = {
  name: 'QED paper FX desk',
  feeMinor: 5_000n, // ₹50.00 a conversion, charged apart from the rate
  /**
   * The paper desk's own modelled spread, in basis points over the reference: not a bank's and not a market's. The rule the
   * existing eight follow, read from their values (the repository states no other): 50 where the currency's rupee reference is
   * one recorded directly (USD, EUR, GBP, JPY: the set's own entries), 75 where it is crossed through the US dollar (AED and SGD synthetic, BHD
   * from the dinar's peg). CNY and CNH are synthetic figures per US dollar and HKD is the HKMA's figure crossed with the dollar's
   * reference (fx-rates.ts), so all three take 75 by the same rule; one recorded directly as a rupee rate would take 50. NOT
   * VERIFIED that this rule was the original intent: currencies-cn-hk.test.ts holds the figures to it.
   */
  spreadBps: { USD: 50, EUR: 50, GBP: 50, JPY: 50, AED: 75, SGD: 75, BHD: 75, CNY: 75, CNH: 75, HKD: 75 } as Readonly<Record<Foreign, number>>,
  words: 'The paper desk\'s own modelled spread and fee, not a bank\'s. Research found bank mark-ups of 1.5% to 3.5% over the mid-market rate in commentary (FX-04, Hypothesis-S).',
} as const

/** How long an executable quote holds: the same setting as an order's priced estimate (owner.ts QUOTE_TTL_MS). */
export const FX_QUOTE_TTL_MS = Number(process.env.QED_QUOTE_TTL_SEC) > 0 ? Number(process.env.QED_QUOTE_TTL_SEC) * 1000 : PRODUCTION_WAIT_SEC.quoteTtl * 1000

export const ROUNDING_RULE = 'The desk states its rate to six decimal places, moved by its spread against you and rounded against you by less than 0.000001. The amount is then converted once, at that rate, to the currency\'s minor unit (ISO 4217): what you pay is rounded up and what you receive is rounded down.'

/**
 * `home` is the household's side of the pair: the rupee when not named, which is the desk as it is offered today. `reference.mid`
 * is whole units of the home currency for ONE whole unit of the other currency.
 */
export interface PriceInput { sell: string; buy: string; amount: bigint; fixed: 'sell' | 'buy'; reference: { mid: Ratio }; spreadBps: number; home?: Currency }
export interface Priced { sell: bigint; buy: bigint; rate: string; micro: bigint; foreign: Currency; ownerBuysForeign: boolean }

/**
 * The terms of one conversion between the home currency (the rupee unless named) and one other currency, worked out in integers. Pure.
 * R17 (ADR-5 decision 1, A10): the stated rate is made with the conversion module's ratio arithmetic, and the amount is then
 * converted ONCE by shared/currency.ts convertMinor, which takes both currencies' decimal places itself. Nothing here names an
 * exponent or assumes the home currency is the rupee: a yen or a dinar home is priced by the same lines. Every figure of the rupee
 * desk is the one the earlier arithmetic gave (conversion-differential.r17-arith.test.ts).
 */
export function priceConversion(p: PriceInput): Priced {
  const home = p.home ?? 'INR'
  if ((p.sell === home) === (p.buy === home)) throw new MoneyError('invalid-argument', `a conversion is between ${home} and one other currency, not ${p.sell} into ${p.buy}`)
  const ownerBuysForeign = p.sell === home
  const foreign = (ownerBuysForeign ? p.buy : p.sell) as Currency
  // the reference moved by the spread against the owner, stated to six places and rounded against the owner (up when they buy the other currency, down when they sell it)
  const moved = mulRatio(p.reference.mid, ratio(BigInt(10_000 + (ownerBuysForeign ? p.spreadBps : -p.spreadBps)), 10_000n))
  const micro = roundRatio(mulRatio(moved, ratio(1_000_000n)), ownerBuysForeign ? 'ceil' : 'floor')
  if (micro <= 0n) throw new AppError(409, 'rate_too_small', `The ${foreign} rate is too small to state to six places.`)
  // the amount, once, at the stated rate (home units for one unit of the other currency): what the owner pays is rounded up, what they receive is rounded down
  const stated = ratio(micro, 1_000_000n)
  let fx: bigint, hm: bigint
  if (p.fixed === (ownerBuysForeign ? 'buy' : 'sell')) {
    fx = p.amount
    hm = convertMinor(fx, foreign, home, stated, ownerBuysForeign ? 'ceil' : 'floor')
  } else {
    hm = p.amount
    fx = convertMinor(hm, home, foreign, invRatio(stated), ownerBuysForeign ? 'floor' : 'ceil')
  }
  const s = micro.toString().padStart(7, '0')
  return { sell: ownerBuysForeign ? hm : fx, buy: ownerBuysForeign ? fx : hm, rate: `${s.slice(0, -6)}.${s.slice(-6)}`, micro, foreign, ownerBuysForeign }
}

/**
 * What the spread cost against the reference mid, in the home currency's smallest units (paise on the rupee desk): the distance
 * between the home money of a fill and the other currency's amount at the mid, rounded half away from zero. Derived: it describes
 * a fill and decides nothing, which is why a half mode is allowed here. `mid` is home units for one unit of `foreign`.
 */
export function spreadCost(homeMinor: bigint, foreignMinor: bigint, foreign: Currency, mid: Ratio, home: Currency = 'INR'): bigint {
  return roundRatio(absRatio(subRatio(ratio(homeMinor), exactMinor(foreignMinor, foreign, home, mid))), 'halfExpand')
}
/**
 * The same distance as a percent of what the other currency's amount is worth at the mid, rounded UP to the hundredth (never
 * understated): "0.51%". Every sheet's "Cost from the reference" states it: the exchange's (server/exchange.ts costFromReference)
 * and the rupee desk's (withCost, below). Derived: it describes a quote or a fill and decides nothing.
 */
export function costPercentText(homeMinor: bigint, foreignMinor: bigint, foreign: Currency, mid: Ratio, home: Currency = 'INR'): string {
  const worth = exactMinor(foreignMinor, foreign, home, mid)
  const hundredths = foreignMinor <= 0n ? 0n : roundRatio(mulRatio(mulRatio(absRatio(subRatio(ratio(homeMinor), worth)), ratio(10_000n)), invRatio(worth)), 'ceil')
  return `${hundredths / 100n}.${(hundredths % 100n).toString().padStart(2, '0')}%`
}

// ------------------------------------------------------------------------------------------------ the Liberalised Remittance Scheme

/** RBI's ceiling, read from the primary source on the dates given. Modelled, not advice. */
export const LRS = {
  ceilingCents: 25_000_000n, // USD 250,000.00 (the quotation below is the regulator's own text, kept as written)
  source: 'RBI, Master Direction – Liberalised Remittance Scheme (LRS), updated as on 6 Sep 2024',
  url: 'https://www.rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=10192',
  read: 'read 18 Nov 2026 (compliance research, FX-01) and again 24 Nov 2026 (R13: the page still lists "Updated as on September 06, 2024" as its latest version, paragraph 1; page SHA-256 7432c7895e4259c503b6e0c8f48058fba33896e2084f1e8ae98b17e404418279)',
  quote: 'Authorised Dealers may freely allow remittances by resident individuals up to USD 2,50,000 per Financial Year (April-March) for any permitted current or capital account transaction or a combination of both.',
  label: 'Modelled from the RBI text, not advice. Your bank decides; QED counts every rupee conversion into another currency at its US-dollar equivalent on the reference rates of the day, rounded up.',
} as const

/** Said wherever a conversion of rupees is shown (the sheet, the money view): the cautious reading of what counts. */
export const LRS_HELD_NOTE = 'Rupees changed into another currency count now, even when the money stays in your account here and is never sent abroad, and changing it back does not give the count back: QED counts on the cautious side. Your bank decides what counts.'

/** The start of India's financial year (1 April, 00:00 IST) that contains an instant. The scheme is India's, so IST. */
export function financialYearStart(ms: number): number {
  const t = zonedParts(ms, 'Asia/Kolkata')
  return zonedInstant(`${t.m >= 4 ? t.y : t.y - 1}-04-01`, '00:00', 'Asia/Kolkata')
}

/**
 * R15-FA-17: the desk prices and counts only from a reference the one rate rule accepts (fx-rates.ts rateProblem, with the
 * desk's labelled synthetic crosses allowed): for this currency, already observed, not lapsed. Otherwise it refuses, in one
 * sentence naming the currency and the reason, before anything is quoted, held or sent.
 */
const DESK_REASON: Record<RateProblem, (c: string) => string> = {
  missing: (c) => `there is no reference rate for ${c}`,
  'another-currency': (c) => `the reference filed for ${c} is for another currency`,
  'observed-later': (c) => `the reference rate for ${c} has not been observed yet at this time`,
  synthetic: (c) => `the reference rate for ${c} is synthetic`,
  lapsed: (c) => `the reference rate for ${c} is out of date`,
}
export function assertDeskReference(r: Rate | undefined, c: Foreign, at: number, what = 'gives no quote'): Rate {
  const problem = rateProblem(r, c, at, { synthetic: 'allow' })
  if (problem) throw new AppError(409, 'no_reference', `The paper desk ${what} in ${c}: ${problem === 'missing' ? (noRateReason(c) ?? `${DESK_REASON.missing(c)}.`) : `${DESK_REASON[problem](c)}.`} Nothing was quoted, held or sent.`)
  return r!
}

/**
 * US cents an amount of a foreign currency counts as, at the reference rates of the time, rounded up (never undercounted).
 * `at` is required: both references must pass the desk's rate rule at that instant, so no caller can skip the time rule.
 */
export function usdCents(a: Amount, refs: Map<Foreign, Rate>, at: number): bigint {
  const c = codeOf(a)
  if (c === 'USD') { assertDeskReference(refs.get('USD'), 'USD', at, 'cannot count the scheme\'s figure'); return a.minor }
  if (c === 'INR') throw new MoneyError('invalid-argument', 'rupees are not counted toward the scheme')
  const r = refs.get(c as Foreign), usd = refs.get('USD')
  if (!r || !usd) throw new AppError(409, 'no_reference', `There is no reference rate for ${c} or the US dollar, so the scheme's figure cannot be counted.`)
  assertDeskReference(r, c as Foreign, at, 'cannot count the scheme\'s figure'); assertDeskReference(usd, 'USD', at, 'cannot count the scheme\'s figure')
  // a × (rupees per unit of c) / (rupees per dollar): the cross of the two references, then ONE conversion into cents, rounded up
  return convertMinor(a.minor, c, 'USD', mulRatio(r.mid, invRatio(usd.mid)), 'ceil')
}

export interface LrsStatus { usedCents: bigint; ceilingCents: bigint; leftCents: bigint; fyStart: number; source: string; url: string; read: string; quote: string; label: string }
export function lrsStatus(db: Db, userId: string, now: number): LrsStatus {
  const fyStart = financialYearStart(now)
  const used = BigInt(db.get<{ s: string }>('SELECT amount_sum(lrs_usd_text) s FROM fx_fills WHERE user_id = ? AND filled_at >= ? AND lrs_usd_text IS NOT NULL', userId, fyStart)?.s ?? '0')
  const left = LRS.ceilingCents - used
  return { usedCents: used, ceilingCents: LRS.ceilingCents, leftCents: left > 0n ? left : 0n, fyStart, source: LRS.source, url: LRS.url, read: LRS.read, quote: LRS.quote, label: LRS.label }
}

const usdText = (cents: bigint): string => moneyText(money('USD', cents))

/** Refuses what would take the year's conversions of rupees past the scheme's ceiling, with the source. */
export function assertWithinLrs(db: Db, userId: string, addCents: bigint, now: number): LrsStatus {
  const s = lrsStatus(db, userId, now)
  if (s.usedCents + addCents > s.ceilingCents) {
    throw new AppError(409, 'lrs_ceiling', `This would bring what you have changed out of rupees since ${whenIn(s.fyStart, 'Asia/Kolkata').replace(', 00:00 IST', '')} to ${usdText(s.usedCents + addCents)}, above the Liberalised Remittance Scheme's ${usdText(s.ceilingCents)} a financial year (${LRS.source}). More needs the Reserve Bank's permission. ${LRS.label}`)
  }
  return s
}

// ------------------------------------------------------------------------------------------------ the protections a payment has

/**
 * What rupees leaving the bank account would do to what must stay there and to the floor, said before approval in the
 * words a payment's preview uses (owner.ts previewAction): the owner may go ahead; QED's instructions may not. Money held in another
 * currency counts in the worst case at its reference rate less a stated haircut (foreign-worst.ts), so a balance that is spent here counts less afterwards.
 */
export function rupeeOutflowWarnings(ctx: Ctx, userId: string, rupees: bigint, now: number, boughtForeign?: Amount, spentForeign?: Amount): { warnings: string[]; acknowledged: OutflowAccepted } {
  const v = outflowVerdicts(ctx, userId, rupees, now, boughtForeign, spentForeign)
  const warnings: string[] = []
  const home = householdHome(ctx.db, userId)
  const foreignRule = home === 'INR' ? `The worst case counts money held in other currencies at its reference rate less QED's allowance (${HAIRCUT_LIST}).` : `The worst case counts money held in other currencies for nothing: QED has not measured how far another currency can fall against ${home}.`
  if (v.floor) warnings.push(`This takes ${v.floor}. You may do it yourself; QED's instructions may not. ${foreignRule}`)
  if (v.later) warnings.push(`With ${v.later}. You may do it yourself; QED's instructions may not.`)
  if (v.reserve) warnings.unshift(`This leaves ${v.reserve}. You may do it yourself; QED's instructions may not.`)
  return { warnings, acknowledged: { belowFloor: v.floor !== null, intoReserve: v.reserve !== null, ...(v.later !== null ? { belowFloorWithLaterDues: true as const } : {}) } }
}
/** What the owner accepted on the sheet, as the signed document records it. `belowFloorWithLaterDues` is written only when it is so (R17, P8). */
export interface OutflowAccepted { belowFloor: boolean; intoReserve: boolean; belowFloorWithLaterDues?: true }
/**
 * The three judgments on rupees leaving the bank account, each as the rest of its sentence, or null when it holds: what must stay
 * in the bank; the floor on the worst case; and (R17, P8) the floor with what is on record to fall due after the worst case's 30 days
 * counted (valuation.ts dueLater), which is said only when something does fall due then.
 */
function outflowVerdicts(ctx: Ctx, userId: string, rupees: bigint, now: number, boughtForeign?: Amount, spentForeign?: Amount): { reserve: string | null; floor: string | null; later: string | null } {
  const out = Number(rupees)
  const home = householdHome(ctx.db, userId) // the sentences are in the household's own money: the rupee's are unchanged (R17 EXCHANGE: one verdict for every home)
  const w = worstCase(ctx.db, ctx.market, userId, now)
  // a conversion into a currency that stays in the paper bank gives a balance that counts too (at the haircut)
  const refs = referenceRates(ctx.market, now)
  const credit = boughtForeign ? Number(countedValue(refs, codeOf(boughtForeign) as Foreign, boughtForeign.minor, now, home).counted) : 0
  // R17 (round 2, O-17): money PAID from a currency balance leaves the worst case too, at what it counted for: the balance's counted value
  // before less after (the counted value rounds down, so this is never less than the counted value of the amount alone)
  let spent = 0
  if (spentForeign) {
    const c = codeOf(spentForeign) as Foreign
    const held = balance(ctx.db, userId, `bank:${c}`) + (account(ctx.db, userId, `recv:${c}`) ? balance(ctx.db, userId, `recv:${c}`) : 0n)
    const left = held > spentForeign.minor ? held - BigInt(spentForeign.minor) : 0n
    spent = Number(countedValue(refs, c, held, now, home).counted - countedValue(refs, c, left, now, home).counted)
  }
  const after = Math.round(w.gHat - out + credit - spent), line = Math.round(w.line)
  const later = dueLater(ctx.db, userId, now).total
  const l = staysLiquid(ctx.db, userId, now, out)
  return {
    reserve: l.ok ? null : `${moneyText(money(home, Math.round(l.leftAfter)))} in your bank account, and ${moneyText(money(home, Math.round(l.needAfter)))} is needed for what is due${l.before.binding ? ` by ${dateText(l.before.binding.date)}` : ''}`,
    floor: after < line ? `your worst case to ${moneyText(money(home, after))}, below your floor of ${moneyText(money(home, line))}` : null,
    later: later > 0 && after - later < line ? `the ${moneyText(money(home, later))} on record that falls due after the next 30 days counted, this takes your worst case to ${moneyText(money(home, after - later))}, below your floor of ${moneyText(money(home, line))}` : null,
  }
}
/**
 * R17 (P6, finding E1): the same judgment made AGAIN at the moment the rupees leave, for a conversion and for a payment abroad. Until
 * R17 it was made once, when the terms were prepared, and booking them decided nothing: a bill paid, or a due registered, in the
 * minute between could leave the bank short of what must stay, or the household below its floor, on terms that said neither. Now the
 * terms go ahead only if every judgment that fails at this moment is one the signed document says the owner was shown and accepted
 * (going below the floor on the worst case covers the same with later dues counted, as in the engine: policy.ts FLOOR_LATER_CHECK).
 * Returns why these terms may not go ahead as they stand, or null. Nothing here is loosened: what was accepted then is all that passes.
 */
export function rupeeOutflowChanged(ctx: Ctx, userId: string, rupees: bigint, now: number, signed: unknown, o: { boughtForeign?: Amount; spentForeign?: Amount; nothingWas: 'changed' | 'sent' }): string | null {
  const s = (typeof signed === 'object' && signed !== null ? signed : {}) as { belowFloor?: unknown; intoReserve?: unknown; belowFloorWithLaterDues?: unknown }
  const v = outflowVerdicts(ctx, userId, rupees, now, o.boughtForeign, o.spentForeign)
  const news: string[] = []
  if (v.reserve && s.intoReserve !== true) news.push(`it would leave ${v.reserve}`)
  if (v.floor && s.belowFloor !== true) news.push(`it would take ${v.floor}`)
  else if (v.later && s.belowFloor !== true && s.belowFloorWithLaterDues !== true) news.push(`with ${v.later.replace('this takes', 'it would take')}`)
  if (!news.length) return null
  return `Your balances or what is due have changed since these terms were prepared: ${news.join('; and ')}. You were not shown that, so nothing was ${o.nothingWas}. Prepare it again: the new terms will say so, and you may then go ahead yourself.`
}

// ------------------------------------------------------------------------------------------------ accounts and balances

/** The accounts a foreign currency is booked in: its balance, what was bought and sold, what is on its way abroad, what was paid abroad. */
export function ensureCurrencyAccounts(db: Db, userId: string, c: Foreign): void {
  const name = CURRENCY_NAMES[c], plural = pluralName(c)
  ensureAccount(db, userId, `bank:${c}`, 'asset', c, `${name} balance (paper)`, true)
  ensureAccount(db, userId, `fx:${c}`, 'trading', c, `${plural} bought and sold`, false)
  ensureAccount(db, userId, `xb:${c}`, 'clearing', c, `${plural} on their way abroad`, true)
  ensureAccount(db, userId, `exp:abroad:${c}`, 'expense', c, `Paid abroad in ${plural}`, false)
  ensureAccount(db, userId, 'fx:INR', 'trading', 'INR', 'Rupees exchanged for other currencies', false)
}

export const balanceAccount = (c: Currency): string => (c === 'INR' ? 'bank' : `bank:${c}`)
const freeIn = (db: Db, userId: string, c: Currency): bigint => (account(db, userId, balanceAccount(c)) ? available(db, userId, balanceAccount(c)) : 0n)

export interface CurrencyBalance { currency: Currency; name: string; minorUnit: number; account: string; balance: Amount; available: Amount }
/** Each currency the household holds, apart: rupees first, then every foreign balance opened, in the paper bank's order. */
export function balancesByCurrency(db: Db, userId: string): CurrencyBalance[] {
  const out: CurrencyBalance[] = []
  for (const c of PAPER_CURRENCIES) {
    const code = balanceAccount(c)
    if (c !== 'INR' && !account(db, userId, code)) continue
    out.push({ currency: c, name: CURRENCY_NAMES[c], minorUnit: minorUnit(c), account: code, balance: money(c, balance(db, userId, code)), available: money(c, account(db, userId, code) ? available(db, userId, code) : 0n) })
  }
  return out
}

export interface PricedLine { currency: Currency; balance: Amount; balanceText: string; rate: string | null; source: string | null; label: string | null; observedAt: number | null; value: Amount | null; valueText: string | null; exact: { n: string; d: string } }
export interface PricedTotal { total: Amount | null; totalText: string | null; why: string | null; rule: string; numeraire: 'INR'; at: number; lines: PricedLine[] }

export const TOTAL_RULE = 'Each balance is converted exactly at its reference rate; the sum is rounded once, half away from zero, to the paisa. A reference rate is not a price anyone can trade at.'

/**
 * One total in rupees across currencies, only with a priced conversion for every line: each names its rate, the rate's
 * source and the time it was observed. A currency without a usable rate means no total at all, and says which.
 */
export function pricedTotal(balances: readonly CurrencyBalance[], rates: Map<Foreign, Rate>, at: number): PricedTotal {
  const inr = currencyInstrument('INR')
  const lines: PricedLine[] = []
  const missing: string[] = []
  let sum = ratio(0n) // the exact total so far, in paise: added exactly (the conversion module's ratio arithmetic), rounded once at the end
  for (const b of balances) {
    if (b.currency === 'INR') {
      lines.push({ currency: 'INR', balance: b.balance, balanceText: moneyText(b.balance), rate: null, source: null, label: null, observedAt: null, value: b.balance, valueText: moneyText(b.balance), exact: ratioParts(ratio(b.balance.minor)) })
      sum = addRatio(sum, ratio(b.balance.minor))
      continue
    }
    const r = rates.get(b.currency as Foreign)
    let conv: ReturnType<typeof convert> | null = null
    let why = `no reference rate recorded for ${b.currency}`
    if (r) {
      try { conv = convert(b.balance, r, currencyInstrument(b.currency), inr, { at, use: 'valuation', bound: 'mid', rounding: 'halfExpand' }) } catch (e) { why = `the ${b.currency} reference cannot be used now (${e instanceof Error ? e.message : String(e)})` }
    }
    if (!conv || !r) {
      missing.push(why)
      lines.push({ currency: b.currency, balance: b.balance, balanceText: moneyText(b.balance), rate: null, source: null, label: null, observedAt: null, value: null, valueText: null, exact: ratioParts(ratio(0n)) })
      continue
    }
    lines.push({ currency: b.currency, balance: b.balance, balanceText: moneyText(b.balance), rate: rateText(r.mid), source: r.source, label: r.label, observedAt: r.observedAt, value: conv.to, valueText: moneyText(conv.to), exact: ratioParts(conv.exact) })
    sum = addRatio(sum, conv.exact)
  }
  if (missing.length) return { total: null, totalText: null, why: `No total is given: ${missing.join('; ')}. Currencies are never added without a priced conversion.`, rule: TOTAL_RULE, numeraire: 'INR', at, lines }
  const total = money('INR', roundRatio(sum, 'halfExpand'))
  return { total, totalText: moneyText(total), why: null, rule: TOTAL_RULE, numeraire: 'INR', at, lines }
}

// ------------------------------------------------------------------------------------------------ quotes, approval, fill

export interface QuoteDoc {
  id: string; desk: string; sell: AmountJSON; buy: AmountJSON; fixed: 'sell' | 'buy'
  rate: { kind: 'executable'; base: string; quote: string; value: string; source: string; label: 'sandbox' }
  reference: { kind: 'reference'; base: string; quote: string; mid: string; midText: string; source: string; label: string; observedAt: number }
  spreadBps: number; fee: AmountJSON; quotedAt: number; expiresAt: number; rounding: string
  /**
   * Present on a payment that several members must sign (abroad.ts): the quote is INDICATIVE. Its rate and terms are what the desk
   * would give now; what is signed is the ceiling in rupees. At the moment of sending a fresh quote is asked for, and it is used
   * only if its price is within the ceiling. `expiresAt` is then when the approval closes, not a 60-second quote's expiry.
   */
  indicative?: { bandBps: number; ceiling: AmountJSON }
}
export interface SheetLine { label: string; value: string; basis: 'exact' | 'rule' | 'reference' | 'estimate'; note?: string }

/** "10:31:05 IST": a quote's expiry, to the second, in the household's zone. */
export function clockText(ms: number, zone: string): string {
  const seconds = new Date(ms + offsetMs(ms, zone)).getUTCSeconds()
  return `${zonedParts(ms, zone).hm}:${String(seconds).padStart(2, '0')} ${zoneLabel(ms, zone)}`
}

/** What a currency's decimal places are counted from, in words: ISO 4217 List One, or (CNH, not an ISO code) the entry of CNY. */
export const precisionSource = (c: Currency): string => (c === 'CNH' ? 'CNH is not an ISO 4217 code: its two places are those of CNY' : 'ISO 4217')

const cleanCode = (v: unknown): string => (typeof v === 'string' ? v.trim().toUpperCase().slice(0, 8) : '')

/** An amount the owner typed in a currency, refused in words when it is not one. */
export function amountIn(c: Currency, v: unknown, field = 'amount'): Amount {
  let text = typeof v === 'string' ? v.normalize('NFKC').trim().replace(/,/g, '') : typeof v === 'number' && Number.isFinite(v) ? String(v) : ''
  // A currency sign typed with the digits. The field names its currency (c), so a sign that can mean it is taken as it
  // ("$20" in a US-dollar field, "¥500" in a yen field); one that cannot is refused, never converted or guessed.
  const sign = typeof v === 'string' ? leadingSign(v) : null
  if (sign) {
    const can = signCanMean(sign, c)
    if (can === null) throw bad(`${sign} is not a currency sign QED knows. Enter an amount of ${c}.`, { [field]: `This field takes ${c}.` })
    if (!can) {
      const r = resolveWrittenCurrency(sign)
      throw bad(r.status === 'one' ? `That is an amount of ${r.currency}, and this field takes ${c}.` : `"${sign}" cannot mean ${c}, and this field takes ${c}.`, { [field]: `This field takes ${c}.` })
    }
    text = text.slice(text.indexOf(sign) + sign.length).trim()
  }
  const e = minorUnit(c)
  let a: Amount
  try { a = moneyFromDecimal(c, text) } catch { throw bad(`Enter an amount of ${c} with ${e === 0 ? 'no decimal places' : `at most ${e} decimal place${e === 1 ? '' : 's'}`}.`, { [field]: `${c} has ${e} decimal place${e === 1 ? '' : 's'} (ISO 4217).` }) }
  if (a.minor <= 0n) throw bad('Enter an amount above zero.', { [field]: 'Enter an amount above zero.' })
  return a
}

/** The pair, checked: two currencies the paper bank holds, one of them rupees. */
export function checkPair(sellRaw: unknown, buyRaw: unknown): { sell: Currency; buy: Currency; foreign: Foreign } {
  const sell = cleanCode(sellRaw), buy = cleanCode(buyRaw)
  for (const c of [sell, buy]) if (!isPaperCurrency(c)) throw new AppError(400, 'currency_not_held', `The paper bank does not hold ${c || 'that currency'}. It holds ${PAPER_CURRENCIES.join(', ')}.`)
  if (sell === buy) throw bad('Choose two different currencies.')
  if (sell !== 'INR' && buy !== 'INR') throw new AppError(409, 'pair_not_offered', `The paper desk changes rupees and one other currency. To change ${sell} into ${buy}, change ${sell} into rupees first: it never routes through a third currency for you.`)
  return { sell: sell as Currency, buy: buy as Currency, foreign: (sell === 'INR' ? buy : sell) as Foreign }
}

/** The executable quote's terms, priced now from the reference, with the desk's (or a route's) fee. Refuses what cannot be filled. */
export function makeQuote(ctx: Ctx, userId: string, req: { sell: Currency; buy: Currency; foreign: Foreign; fixed: 'sell' | 'buy'; amount: Amount; fee?: bigint }, now: number): { quote: QuoteDoc; reference: Rate } {
  const reference = assertDeskReference(referenceRates(ctx.market, now).get(req.foreign), req.foreign, now)
  const spreadBps = DESK.spreadBps[req.foreign]
  const p = priceConversion({ sell: req.sell, buy: req.buy, amount: req.amount.minor, fixed: req.fixed, reference, spreadBps })
  if (p.sell <= 0n || p.buy <= 0n) throw refused('too_small', `That comes to less than one minor unit of ${p.sell <= 0n ? req.sell : req.buy} at this rate.`)
  const fee = req.fee ?? DESK.feeMinor
  const id = newId('fxq', now)
  const quote: QuoteDoc = {
    id, desk: DESK.name, sell: amountToJSON(money(req.sell, p.sell)), buy: amountToJSON(money(req.buy, p.buy)), fixed: req.fixed,
    rate: { kind: 'executable', base: instrumentIdOf(req.foreign), quote: INR_ID, value: p.rate, source: `${DESK.name}: the reference moved ${spreadBps} basis points against you (modelled)`, label: 'sandbox' },
    reference: { kind: 'reference', base: reference.base, quote: reference.quote, mid: showRatio(reference.mid), midText: rateText(reference.mid), source: reference.source, label: reference.label, observedAt: reference.observedAt },
    spreadBps, fee: amountToJSON(money('INR', fee)), quotedAt: now, expiresAt: now + FX_QUOTE_TTL_MS, rounding: ROUNDING_RULE,
  }
  return { quote, reference }
}

/** The lines the owner reads before approving: rate, reference, spread and fee kept apart, and when the quote expires. */
export function quoteLines(q: QuoteDoc, zone: string): SheetLine[] {
  const sell = money(currencyOfInstrumentId(q.sell.instrument)!, q.sell.minor), buy = money(currencyOfInstrumentId(q.buy.instrument)!, q.buy.minor)
  const foreign = currencyOfInstrumentId(q.rate.base)!
  const fee = money('INR', q.fee.minor)
  return [
    { label: 'Rate', value: `₹${q.rate.value} per ${foreign}`, basis: 'exact', note: 'The paper desk\'s executable price until the quote expires: not a market\'s, and no real money' },
    { label: 'Reference', value: `₹${q.reference.midText} per ${foreign}`, basis: 'reference', note: `${q.reference.source}. A reference rate: nobody can trade at it.${q.reference.label === 'synthetic' ? ' Synthetic.' : ''}` },
    { label: 'Spread', value: `${(q.spreadBps / 100).toFixed(2)}%`, basis: 'rule', note: 'The desk\'s modelled spread over the reference, apart from the fee' },
    { label: 'Fee', value: moneyText(fee), basis: 'rule', note: 'Charged apart from the rate (modelled)' },
    { label: 'You pay', value: moneyText(sell), basis: 'exact', note: q.fixed === 'sell' ? 'As you asked' : 'Rounded up to the minor unit' },
    { label: 'You receive', value: moneyText(buy), basis: 'exact', note: q.fixed === 'buy' ? 'As you asked' : 'Rounded down to the minor unit' },
    { label: 'Quote expires', value: clockText(q.expiresAt, zone), basis: 'exact', note: 'After this it is refused, even if approved: ask for a new one' },
  ]
}

/**
 * The rupee desk's sheet with the line every other home's sheet has (server/exchange.ts exchangeLines; R17 FIX-X): "Cost from the
 * reference", directly after the spread. This desk prices from the reference's middle, so the cost is its spread's: as a percent rounded
 * up to the hundredth, and in rupees exactly as the fill records it (bookConversion: spreadCost), so the sheet and the record agree.
 */
function withCost(lines: SheetLine[], q: QuoteDoc): SheetLine[] {
  const sellsRupees = q.sell.instrument === INR_ID
  const foreign = currencyOfInstrumentId(sellsRupees ? q.buy.instrument : q.sell.instrument)!
  const rupees = BigInt(sellsRupees ? q.sell.minor : q.buy.minor), foreignMinor = BigInt(sellsRupees ? q.buy.minor : q.sell.minor)
  const mid = parseRatio(q.reference.mid)
  const cost: SheetLine = { label: 'Cost from the reference', value: `${costPercentText(rupees, foreignMinor, foreign, mid)} (${moneyText(money('INR', spreadCost(rupees, foreignMinor, foreign, mid)))})`, basis: 'exact', note: 'Everything between the reference\'s middle and the price: the desk\'s spread, apart from the fee. The same figure is recorded when it is filled' }
  const at = lines.findIndex((l) => l.label === 'Spread') + 1
  return [...lines.slice(0, at), cost, ...lines.slice(at)]
}

// ------------------------------------------------------------------------------------------------ what moves on the bank account (R17 G-FX)

/**
 * One conversion's money as a person reads it (R17 G-FX, walk faults W-09 and W-19): the fee is charged in the home currency apart from
 * the rate, so it is added to what leaves the bank account when home money is sold, and taken from what reaches it when another currency
 * is sold for home money. `bank` is that signed figure, exactly as the conversion books it on the bank account (bookConversion,
 * bookExchange); `what` names what changed and the fee, without a second figure in the home currency beside the bank's own. It reads
 * the quote's or the fill's figures and prices nothing.
 */
export function conversionTerms(sellCcy: string, sellMinor: bigint, buyCcy: string, buyMinor: bigint, feeMinor: bigint, home: Currency): { ownerBuys: boolean; other: Currency; bank: bigint; bankText: string; feeText: string; what: string } {
  const ownerBuys = sellCcy === home
  const other = (ownerBuys ? buyCcy : sellCcy) as Currency
  const bank = ownerBuys ? -(sellMinor + feeMinor) : buyMinor - feeMinor
  const feeText = moneyText(money(home, feeMinor))
  const homeWords = home === 'INR' ? 'rupees' : pluralName(home)
  const what = ownerBuys ? `Changed ${homeWords} into ${moneyText(money(buyCcy, buyMinor))} with a ${feeText} fee` : `Changed ${moneyText(money(sellCcy, sellMinor))} into ${homeWords} with a ${feeText} fee`
  return { ownerBuys, other, bank, bankText: moneyText(money(home, bank < 0n ? -bank : bank)), feeText, what }
}

/**
 * The sheet's bank line, the fee included (W-09): "You pay" states the total that leaves the bank account when home money is sold, and
 * "You receive" what reaches it when another currency is sold for home money; each note splits it into the rate's figure and the fee.
 * The rate, the reference, the spread and the fee keep their own lines. Used by both desks (this file and server/exchange.ts).
 */
export function withBankTotal(lines: SheetLine[], q: QuoteDoc, home: Currency): SheetLine[] {
  const sell = currencyOfInstrumentId(q.sell.instrument)!, buy = currencyOfInstrumentId(q.buy.instrument)!
  const s = BigInt(q.sell.minor), b = BigInt(q.buy.minor), fee = BigInt(q.fee.minor)
  const t = (minor: bigint): string => moneyText(money(home, minor))
  return lines.map((l) => {
    if (sell === home && l.label === 'You pay') return { ...l, value: t(s + fee), note: `${t(s)} at the rate (${q.fixed === 'sell' ? 'as you asked' : 'rounded up to the minor unit'}) and the ${t(fee)} fee: what leaves your bank account` }
    if (buy === home && l.label === 'You receive') return { ...l, value: t(b - fee), note: `${t(b)} at the rate (${q.fixed === 'buy' ? 'as you asked' : 'rounded down to the minor unit'}), less the ${t(fee)} fee: what reaches your bank account` }
    return l
  })
}

/** The sheet's headline, which the passkey signs as the document's `what`: what is changed into what, and the fee (W-09). */
export function conversionSummary(q: QuoteDoc, home: Currency): string {
  const sell = money(currencyOfInstrumentId(q.sell.instrument)!, q.sell.minor), buy = money(currencyOfInstrumentId(q.buy.instrument)!, q.buy.minor)
  const fee = moneyText(money(home, q.fee.minor))
  return `Change ${moneyText(sell)} into ${moneyText(buy)}, ${codeOf(sell) === home ? 'plus' : 'less'} the ${fee} fee`
}

/**
 * A conversion's receipt (W-19), issued in the transaction that books it, like every finished action's (execute.ts): chained, with what
 * changed and the fee, what moved on the bank account, the approval the passkey gave and the ledger entry. Its subject is the fill.
 */
export function conversionReceipt(db: Db, userId: string, f: FillRow, home: Currency, approvalId: string, docHash: string, now: number): void {
  const t = conversionTerms(f.sell_ccy, BigInt(f.sell_text), f.buy_ccy, BigInt(f.buy_text), BigInt(f.fee_text), home)
  const a = getApproval(db, userId, approvalId)
  issueReceipt(db, userId, 'fx-conversion', f.id, {
    what: t.what, outcome: 'done', amount: String(t.bank < 0n ? -t.bank : t.bank), origin: 'owner',
    approval: { id: approvalId, documentHash: docHash, method: a?.method ?? null, confirmedAt: a?.confirmed_at ?? null },
    ledgerEntries: [f.entry_id], counterparty: 'The paper exchange desk',
    conversion: { fillId: f.id, quoteId: f.quote_id, sold: moneyText(money(f.sell_ccy, f.sell_text)), bought: moneyText(money(f.buy_ccy, f.buy_text)), rate: `${home === 'INR' ? '₹' : `${home} `}${f.rate} per ${t.other}`, fee: t.feeText, bank: `${t.bank < 0n ? '−' : '+'}${t.bankText}`, bankDirection: t.ownerBuys ? 'out' : 'in' },
  }, now)
}

/** One conversion as Activity lists it (GET /api/activity, `conversions`): its words, its signed figure on the bank account, its receipt. */
export interface ConversionRow { id: string; ts: number; what: string; other: Currency; otherName: string; bankMinor: number; bankText: string; feeText: string; rateText: string; receiptId: string | null; entryId: string }
/** The household's conversions (not a payment abroad's), newest first, filled inside the span when one is given ([from, to)). */
export function conversionsForActivity(db: Db, userId: string, span: { from?: number; to?: number }, limit = 80): ConversionRow[] {
  const home = householdHome(db, userId)
  // ties are ordered by id, in the SQL both stores share (no rowid: server/db-ratchet-constructs.test.ts)
  const rows = db.all<FillRow>(`SELECT * FROM fx_fills WHERE user_id = ? AND purpose = 'conversion' AND filled_at >= ? AND filled_at < ? ORDER BY filled_at DESC, id DESC LIMIT ?`, userId, span.from ?? 0, span.to ?? Number.MAX_SAFE_INTEGER, Math.min(Math.max(limit, 1), 500))
  return rows.map((f) => {
    const t = conversionTerms(f.sell_ccy, BigInt(f.sell_text), f.buy_ccy, BigInt(f.buy_text), BigInt(f.fee_text), home)
    const r = db.get<{ id: string }>(`SELECT id FROM receipts WHERE user_id = ? AND kind = 'fx-conversion' AND subject = ? LIMIT 1`, userId, f.id)
    return { id: f.id, ts: f.filled_at, what: t.what, other: t.other, otherName: plainName(t.other), bankMinor: Number(t.bank), bankText: t.bankText, feeText: t.feeText, rateText: `${home === 'INR' ? '₹' : `${home} `}${f.rate} per ${t.other}`, receiptId: r?.id ?? null, entryId: f.entry_id }
  })
}

export interface FxPreview { approvalId: string; document: string; docHash: string; expiresAt: number; quote: QuoteDoc; lines: SheetLine[]; warnings: string[]; summary: string; lrs: { usedText: string; afterText: string; ceilingText: string; source: string } | null }

/** Ask the desk for an executable quote, and open the approval of its exact terms (POST /api/fx/quote). */
export function prepareConversion(ctx: Ctx, userId: string, raw: Raw): FxPreview {
  const { db } = ctx
  assertPart(db, 'fx.exchange', userId) // R17 ACCESS (M6): the exchange's row, asked again behind the gate
  requireRupeeHome(householdHome(db, userId), 'The rupee desk') // R17 EXCHANGE: the row is open to every home since the wiring; this desk is the rupee's, the others take server/exchange.ts
  const now = ctx.clock.now()
  const profile = getProfile(db, userId)
  assertOffered(FX_DESK_OFFER, jurisdictionOf(profile))
  const { sell, buy, foreign } = checkPair(raw.sell, raw.buy)
  const fixed = raw.fixed === 'sell' ? 'sell' : raw.fixed === 'buy' ? 'buy' : null
  if (!fixed) throw bad('Say which amount is fixed: what you sell or what you buy.', { fixed: 'Choose sell or buy.' })
  const amt = amountIn(fixed === 'sell' ? sell : buy, raw.amount)
  // R17 EXCHANGE F7 (11 Dec): `sizePaise` below is a JSON number, so an amount it could not hold exactly is refused here, before any quote
  if (amt.minor > BigInt(Number.MAX_SAFE_INTEGER)) throw bad(`That amount is larger than QED can state exactly (${Number.MAX_SAFE_INTEGER.toLocaleString('en-US')} minor units). Enter a smaller amount.`, { amount: 'This amount is too large.' })
  const { quote } = makeQuote(ctx, userId, { sell, buy, foreign, fixed, amount: amt }, now)
  const s = BigInt(quote.sell.minor), b = BigInt(quote.buy.minor)
  // F7: the signed size is a JSON number, so the size DERIVED from the quote is refused above 2^53 as the typed amount is (before any balance is read)
  if ((sell === 'INR' ? s + DESK.feeMinor : b) > BigInt(Number.MAX_SAFE_INTEGER)) throw bad(`That conversion is larger than QED can state exactly (${Number.MAX_SAFE_INTEGER.toLocaleString('en-US')} minor units). Enter a smaller amount.`, { amount: 'This amount is too large.' })
  let lrs: FxPreview['lrs'] = null
  const guard: ReturnType<typeof rupeeOutflowWarnings> = sell === 'INR' ? rupeeOutflowWarnings(ctx, userId, s + DESK.feeMinor, now, money(buy, b)) : { warnings: [], acknowledged: { belowFloor: false, intoReserve: false } }
  const warnings: string[] = guard.warnings
  if (sell === 'INR') {
    const need = s + DESK.feeMinor, free = freeIn(db, userId, 'INR')
    if (need > free) throw new AppError(409, 'insufficient_funds', `You have ${moneyText(money('INR', free))} free in your bank account; this needs ${moneyText(money('INR', need))} with the fee.`)
    const cents = usdCents(money(buy, b), referenceRates(ctx.market, now), now)
    const st = assertWithinLrs(db, userId, cents, now)
    lrs = { usedText: usdText(st.usedCents), afterText: usdText(st.usedCents + cents), ceilingText: usdText(st.ceilingCents), source: LRS.source }
  } else {
    const free = freeIn(db, userId, sell)
    if (s > free) throw new AppError(409, 'insufficient_funds', `You have ${moneyText(money(sell, free))} free; this needs ${moneyText(money(sell, s))}.`)
    if (b <= DESK.feeMinor) throw refused('too_small', `This would give you ${moneyText(money('INR', b))}, no more than the desk's fee of ${moneyText(money('INR', DESK.feeMinor))}.`)
  }
  const zone = zoneOf(profile)
  const lines = withBankTotal(withCost(quoteLines(quote, zone), quote), quote, 'INR') // R17 G-FX (W-09): "You pay" is what leaves the bank, the fee included
  if (lrs) lines.push({ label: 'Liberalised Remittance Scheme', value: `${lrs.afterText} of ${lrs.ceilingText} this financial year`, basis: 'rule', note: `${LRS.source}. ${LRS_HELD_NOTE} ${LRS.label}` })
  const summary = conversionSummary(quote, 'INR') // W-09: the headline names the fee
  const rupees = sell === 'INR' ? s + DESK.feeMinor : b
  const doc = canonical({
    ...format3(db, householdHome(db, userId)), kind: 'fx-conversion', what: summary, quote,
    account: { from: balanceAccount(sell), to: balanceAccount(buy) }, rail: 'paper-fx-desk', recipient: 'Yourself: your own balances at the paper bank',
    timeZone: zone, tzVersion: TZ_VERSION, calendar: 'none: a conversion settles at once on paper',
    sizePaise: Number(rupees), sizeInstrument: INR_ID, acknowledged: guard.acknowledged, estimate: lines, warnings,
    note: 'Approving lets QED make exactly this conversion, once, before the quote expires. Paper desk: no real money moves.',
  })
  const a = createApproval(db, userId, { purpose: 'fx-conversion', subject: `fx:${quote.id}`, document: doc, ttlMs: FX_QUOTE_TTL_MS, requiresStepUp: true }, now)
  return { approvalId: a.id, document: a.document, docHash: a.doc_hash, expiresAt: quote.expiresAt, quote, lines, warnings, summary, lrs }
}

export interface FillRow { id: string; user_id: string; quote_id: string; approval_id: string; entry_id: string; purpose: string; sell_ccy: string; sell_text: string; buy_ccy: string; buy_text: string; rate: string; reference_json: string; spread_bps: number; spread_text: string; fee_text: string; lrs_usd_text: string | null; filled_at: number }

/**
 * Book a conversion at its quote's terms: rupees and the other currency each on their own accounts, balanced in each, the
 * fee apart; then the fill record with rate, spread and fee in separate columns. `toAccount` sends what is bought abroad
 * (a payment's money in transit) instead of into the balance. Runs inside the caller's transaction.
 */
export function bookConversion(ctx: Ctx, userId: string, q: QuoteDoc, o: { approvalId: string; now: number; purpose: 'conversion' | 'payment'; ref?: string; kind?: string; memo?: string; toAccount?: string; extraLines?: { account: string; amount: bigint }[] }): { fill: FillRow; entryId: string } {
  const { db } = ctx
  const sell = currencyOfInstrumentId(q.sell.instrument)!, buy = currencyOfInstrumentId(q.buy.instrument)!
  const foreign = (sell === 'INR' ? buy : sell) as Foreign
  // R15-FA-17: a quote made while its reference was usable is filled only while it still is (the quote's own life is short,
  // but a reference can lapse inside it): checked here, at the one place every conversion and payment abroad is booked
  assertDeskReference(referenceRates(ctx.market, o.now).get(foreign), foreign, o.now, 'fills nothing')
  const s = BigInt(q.sell.minor), b = BigInt(q.buy.minor), fee = BigInt(q.fee.minor)
  ensureCurrencyAccounts(db, userId, foreign)
  const lines = sell === 'INR'
    ? [{ account: 'bank', amount: -(s + fee) }, { account: 'fx:INR', amount: s }, { account: 'exp:fees', amount: fee }, { account: `fx:${buy}`, amount: -b }, { account: o.toAccount ?? `bank:${buy}`, amount: b }]
    : [{ account: `bank:${sell}`, amount: -s }, { account: `fx:${sell}`, amount: s }, { account: 'fx:INR', amount: -b }, { account: 'bank', amount: b - fee }, { account: 'exp:fees', amount: fee }]
  // R17 G-FX (W-19): the line's own amount is the one figure for what left (or reached) the bank; the words name what changed and the
  // fee, before the rate (Home's recent activity shows a line's words up to " at ")
  const memo = o.memo ?? `${conversionTerms(sell, s, buy, b, fee, 'INR').what} at ₹${q.rate.value} per ${foreign} (paper desk)`
  const e = post(db, { userId, ts: o.now, kind: o.kind ?? 'fx-conversion', ref: o.ref ?? `fx:${q.id}`, memo, meta: { paper: true, quoteId: q.id, rate: q.rate.value, spreadBps: q.spreadBps, fee: q.fee.minor, reference: { mid: q.reference.mid, source: q.reference.source, observedAt: q.reference.observedAt } }, lines: [...lines, ...(o.extraLines ?? [])],
    movement: o.kind === 'xb-payment' ? { at: 'opened', source: 'desk:abroad', kind: 'abroad-payment', counterparty: 'paper-abroad', rail: 'paper-abroad', legs: paperHolders([...lines, ...(o.extraLines ?? [])]), outsideRef: q.id, approvalId: o.approvalId } : { at: 'booked', source: 'desk:fx', kind: 'conversion', counterparty: 'paper-fx-desk', rail: 'paper-fx-desk', legs: paperHolders([...lines, ...(o.extraLines ?? [])]), outsideRef: q.id, approvalId: o.approvalId } })
  const mid = parseRatio(q.reference.mid)
  const rupees = sell === 'INR' ? s : b, foreignMinor = sell === 'INR' ? b : s
  let lrsCents: bigint | null = null
  if (sell === 'INR') lrsCents = usdCents(money(buy, b), referenceRates(ctx.market, o.now), o.now)
  const id = newId('fxf', o.now)
  db.run(`INSERT INTO fx_fills (id, user_id, quote_id, approval_id, entry_id, purpose, sell_ccy, sell_text, buy_ccy, buy_text, rate, reference_json, spread_bps, spread_text, fee_text, lrs_usd_text, filled_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  id, userId, q.id, o.approvalId, e.id, o.purpose, sell, q.sell.minor, buy, q.buy.minor, q.rate.value, j(q.reference), q.spreadBps, spreadCost(rupees, foreignMinor, foreign, mid).toString(), q.fee.minor, lrsCents === null ? null : lrsCents.toString(), o.now)
  return { fill: db.get<FillRow>('SELECT * FROM fx_fills WHERE id = ?', id)!, entryId: e.id }
}

export interface FillView { fillId: string; duplicate: boolean; entryId: string; sellText: string; buyText: string; rate: string; spreadBps: number; spreadText: string; feeText: string; reference: QuoteDoc['reference']; filledAt: number; /** R17 G-FX: what left the bank account ('out', the fee included) or reached it ('in', after the fee). */ bankText: string; bankWay: 'out' | 'in' }
export function fillView(f: FillRow, duplicate: boolean, home: Currency = 'INR'): FillView {
  return {
    fillId: f.id, duplicate, entryId: f.entry_id, sellText: moneyText(money(f.sell_ccy, f.sell_text)), buyText: moneyText(money(f.buy_ccy, f.buy_text)), rate: f.rate,
    spreadBps: f.spread_bps, spreadText: moneyText(money(home, f.spread_text)), feeText: moneyText(money(home, f.fee_text)), reference: JSON.parse(f.reference_json) as QuoteDoc['reference'], filledAt: f.filled_at,
    ...bankOf(f, home),
  }
}
/** What a fill moved on the bank account, as its line there states it (R17 G-FX). */
export function bankOf(f: FillRow, home: Currency): { bankText: string; bankWay: 'out' | 'in' } {
  const t = conversionTerms(f.sell_ccy, BigInt(f.sell_text), f.buy_ccy, BigInt(f.buy_text), BigInt(f.fee_text), home)
  return { bankText: t.bankText, bankWay: t.ownerBuys ? 'out' : 'in' }
}

/** The approved quote, read back and checked: the terms come from the approved document, never from the request. */
export function approvedQuote(db: Db, userId: string, approvalId: string, purpose: string, now: number, zone: string): { doc: Record<string, unknown> & { quote: QuoteDoc }; hash: string; subject: string } {
  const a = getApproval(db, userId, approvalId)
  if (!a || a.purpose !== purpose) throw notFound('That quote')
  if (!a.confirmed_at || a.cancelled_at) throw refused('approval_missing', 'Approve the quote with your passkey first.')
  if (a.consumed_at) throw refused('approval_used', 'That approval has already been used.')
  if (sha256hex(a.document) !== a.doc_hash) throw new AppError(500, 'approval_corrupt', 'The stored terms do not match their hash. Nothing was done.')
  const doc = readApprovalDocument<Record<string, unknown> & { quote: QuoteDoc }>(a).doc // R17 DOCV: integrity, purpose, version, then the document
  if (now > doc.quote.expiresAt) throw refused('quote_expired', `This quote expired at ${clockText(doc.quote.expiresAt, zone)}. Nothing was changed. Ask for a new quote.`)
  return { doc, hash: a.doc_hash, subject: a.subject }
}

/** Make the approved conversion (POST /api/fx/convert). Once: the same approval again returns the same fill. */
export function convertApproved(ctx: Ctx, userId: string, approvalId: string): FillView {
  const { db } = ctx
  assertPart(db, 'fx.exchange', userId) // R17 ACCESS (M6)
  requireRupeeHome(householdHome(db, userId), 'The rupee desk') // R17 EXCHANGE: as in prepareConversion
  const done = db.get<FillRow>('SELECT * FROM fx_fills WHERE user_id = ? AND approval_id = ?', userId, approvalId)
  if (done) return fillView(done, true)
  const now = ctx.clock.now()
  assertNoOutgoingStop(db, 'paper-fx-desk', 'conversion', null, now) // R17 LEDGER (ADR-2 decision 9)
  const zone = zoneOf(getProfile(db, userId))
  const { doc, hash, subject } = approvedQuote(db, userId, approvalId, 'fx-conversion', now, zone)
  return db.tx(() => {
    consumeApproval(db, userId, approvalId, subject, hash, now)
    const q = doc.quote
    // R17 (P6): decided again as it is booked, on what leaves the bank account under these terms (bookConversion: the rupees sold and the
    // fee). Thrown inside this transaction, so the approval used just above is not used up.
    if (q.sell.instrument === INR_ID) {
      const why = rupeeOutflowChanged(ctx, userId, BigInt(q.sell.minor) + BigInt(q.fee.minor), now, doc.acknowledged, { boughtForeign: money(currencyOfInstrumentId(q.buy.instrument)!, q.buy.minor), nothingWas: 'changed' })
      if (why) throw refused('prepare_again', why)
    }
    if (q.sell.instrument === INR_ID) assertWithinLrs(db, userId, usdCents(money(currencyOfInstrumentId(q.buy.instrument)!, q.buy.minor), referenceRates(ctx.market, now), now), now)
    const { fill } = bookConversion(ctx, userId, q, { approvalId, now, purpose: 'conversion' })
    audit(db, now, userId, 'owner', 'fx.fill', fill.id, { approvalId, docHash: hash, quoteId: q.id, rate: q.rate.value, spreadBps: q.spreadBps, fee: q.fee.minor })
    // R17 G-FX: a receipt, as every finished action has (W-19), and the topic Home, My accounts, Activity and the statement reload on (W-08)
    conversionReceipt(db, userId, fill, 'INR', approvalId, hash, now)
    emit(db, now, userId, 'action', { kind: 'fx-conversion', fillId: fill.id })
    return fillView(fill, false)
  })
}

/** Every fill, newest first, for the record (GET /api/fx/fills). */
export const fills = (db: Db, userId: string, limit = 50): FillView[] =>
  db.all<FillRow>('SELECT * FROM fx_fills WHERE user_id = ? ORDER BY filled_at DESC, rowid DESC LIMIT ?', userId, Math.min(Math.max(limit, 1), 500)).map((f) => fillView(f, false, householdHome(db, userId))) // the fee and the cost are in the household's home currency (R17 EXCHANGE)

/** What the screens read (GET /api/money): balances by currency, the priced total with its rates, the scheme's figure, the references. */
export function moneyView(ctx: Ctx, userId: string): Record<string, unknown> {
  const { db } = ctx
  const now = ctx.clock.now()
  const profile = getProfile(db, userId)
  const zone = zoneOf(profile)
  const refs = referenceRates(ctx.market, now)
  const balances = balancesByCurrency(db, userId)
  const total = pricedTotal(balances, refs, now)
  const lrs = lrsStatus(db, userId, now)
  return {
    zone, zoneLabel: zoneLabel(now, zone), tzVersion: TZ_VERSION, jurisdiction: jurisdictionOf(profile), at: now, atText: whenIn(now, zone),
    currencies: PAPER_CURRENCIES.map((c) => ({ code: c, name: plainName(c), minorUnit: minorUnit(c), precisionSource: precisionSource(c), rateUnavailable: noRateReason(c), rateUnavailableShort: noRateShort(c) })),
    balances: balances.map((b) => ({ currency: b.currency, name: plainName(b.currency), minorUnit: b.minorUnit, precisionSource: precisionSource(b.currency), account: b.account, minor: b.balance.minor.toString(), text: moneyText(b.balance), availableText: moneyText(b.available) })),
    total: { text: total.totalText, minor: total.total?.minor.toString() ?? null, why: total.why, rule: total.rule, lines: total.lines.map((l) => ({ currency: l.currency, balanceText: l.balanceText, rate: l.rate, source: l.source, label: l.label, observedAt: l.observedAt, observedText: l.observedAt === null ? null : whenIn(l.observedAt, zone), valueText: l.valueText })) },
    references: FOREIGN_CURRENCIES.map((c) => {
      const r = refs.get(c as Foreign)
      // a currency with no recorded rate is listed as such, with the reason: never left out and never given a made-up rate
      if (!r) return { currency: c, state: 'none-recorded', direction: `1 ${c} = ? INR`, why: noRateReason(c) ?? `No reference rate for ${c}.`, kind: null, mid: null, source: null, label: null, observedAt: null, observedText: null }
      return { currency: c, state: 'recorded', direction: directionText(r), kind: r.kind, mid: rateText(r.mid), source: r.source, label: r.label, observedAt: r.observedAt, observedText: whenIn(r.observedAt, zone), why: null }
    }),
    desk: { name: DESK.name, feeText: moneyText(money('INR', DESK.feeMinor)), spreadBps: DESK.spreadBps, words: DESK.words, ttlSeconds: FX_QUOTE_TTL_MS / 1000, rounding: ROUNDING_RULE },
    lrs: { usedText: usdText(lrs.usedCents), leftText: usdText(lrs.leftCents), ceilingText: usdText(lrs.ceilingCents), fyStartText: whenIn(lrs.fyStart, 'Asia/Kolkata'), source: lrs.source, url: lrs.url, read: lrs.read, quote: lrs.quote, label: lrs.label, heldNote: LRS_HELD_NOTE },
    fills: fills(db, userId, 20),
  }
}
