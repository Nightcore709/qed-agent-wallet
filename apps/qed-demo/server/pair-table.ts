/**
 * THE REFERENCE SET AND THE PAIR TABLE (R17 EXCHANGE, the brief's step 3; ADR-5 decision 3 with amendments A3 and A11).
 *
 * A rate between ANY two of the eleven currencies, for the exchange of every home (step 4): "units of `quote` for ONE unit of `base`".
 *
 *   ONE SET. Every rate is the ratio of two rupee figures of ONE set of reference rates: one source, one date (decision 3). A currency is
 *   either an entry of the set (its ROOT is itself: FBIL's dollar, euro, pound and yen in the recorded set of 18 Nov 2026; a currency
 *   recorded directly as a rupee rate), or it hangs from the set's dollar entry: by a fixed legal peg (the dinar's one figure, the
 *   dirham's two official rates), by the Hong Kong dollar's band, or by a synthetic figure. A pair whose roots come from two sets (two
 *   sources or two dates: a live dollar beside a recorded pound) is REFUSED, never crossed (A11). A fixed peg and the band carry no date,
 *   so chaining through them mixes nothing.
 *   THE KINDS, which the label says (decision 3): 'published' (a rupee against an entry of the set: the published figure), 'cross'
 *   (QED's calculation from two published figures of one set), 'peg' (QED's calculation chaining a fixed legal peg), 'band' (QED's
 *   calculation within the Hong Kong dollar's band: the REFERENCE lies within it; the rate given is the band's end against the household, then the spread), 'synthetic' (QED's illustrative figure: paper only, never
 *   in sandbox or live). The onshore and the offshore renminbi are never converted into one another.
 *   THE ENDS. A peg of two rates (the dirham) and the band (the Hong Kong dollar) give a range: `low` and `high` are its ends, which the
 *   exchange takes against the household (A3: a new use takes the edge that is tighter for it); `mid` is for labels (the dirham's middle,
 *   3.6725; the HKMA's recorded observation for the Hong Kong dollar, which lies inside its band).
 *   NINE SIGNIFICANT FIGURES. Every rate is stated to nine significant figures (decision 3; six decimal places give four for BHD per JPY).
 *   The exact ratio is kept beside the statement, and the exchange converts once at the stated figure (step 4).
 *
 * WHICH REFERENCES. The caller passes the references in use (server/fx-rates.ts referenceRates), the same the rupee desk prices from, so
 * every household meets the same rate for the same pair at the same instant, and no conversion crosses two sets. Since R17 G-RATES2
 * (the owner's decision of 14 Dec 2026) referenceRates hands out ONE COMPLETE set: a fresh reference day only when the dollar, the euro, the
 * pound and the yen are all fresh and of one date, otherwise the recorded set whole (fx-rates.ts freshSet). The refusal of a cross of
 * two sets below is unchanged and still refuses any mix a caller hands it.
 *
 * The labels change nothing that COUNTS (A4): the dirham's peg is read here only; valuation still reads the dirham as synthetic.
 */
import { AppError } from './core.ts'
import { CBB_PEG, CBUAE_PEG, EURO_REF_RECORDED, FX_RECORDED, noRateReason, rateProblem, rateText, RECORDED_REFERENCES, SYNTHETIC_CROSSES } from './fx-rates.ts'
import type { MoneyMode } from './mode.ts'
import { HKD_BAND } from './protective-table.ts'
import type { Currency } from '../shared/currency.ts'
import { invRatio, mulRatio, parseRatio, pow10, type Rate, type Ratio, ratio, roundRatio } from '../shared/instrument.ts'

type Foreign = Exclude<Currency, 'INR'>

/** Decision 3: every rate is stated to this many significant figures. */
export const SIGNIFICANT_FIGURES = 9
export const PAIR_KINDS = ['published', 'cross', 'peg', 'band', 'synthetic'] as const
export type PairKind = (typeof PAIR_KINDS)[number]

export interface PairRate {
  base: Currency
  quote: Currency
  kind: PairKind
  /** Units of `quote` for ONE unit of `base`, exactly: the middle, and the two ends the pegs and the band allow. */
  mid: Ratio
  low: Ratio
  high: Ratio
  /** The same, stated to nine significant figures: the middle to the nearest, the low end down, the high end up. */
  midText: string
  lowText: string
  highText: string
  /** What the rate is, in words (decision 3), with how many significant figures its inputs carry. */
  label: string
  /** The one set it comes from: the identity of its root entries (their label, observation and source). */
  set: string
  /** When that set's entries were observed (a fixed peg and the band carry no date). */
  observedAt: number
}
export type PairRefusalCode = 'same_currency' | 'onshore_offshore' | 'no_rate' | 'no_reference' | 'two_sets' | 'paper_only'
export interface PairRefusal { status: number; code: PairRefusalCode; words: string }

// ------------------------------------------------------------------------------------------------ nine significant figures

const TEN = ratio(10n)
/** The power of ten of x's first significant digit (0 for 1 <= x < 10; -3 for 0.00236). x > 0. */
function magnitude(x: Ratio): number {
  let e = 0, y = x
  while (roundRatio(y, 'floor') >= 10n) { y = mulRatio(y, invRatio(TEN)); e++ }
  while (roundRatio(y, 'floor') < 1n) { y = mulRatio(y, TEN); e-- }
  return e
}
const scaleBy = (x: Ratio, places: number): Ratio => (places >= 0 ? mulRatio(x, ratio(pow10(places))) : mulRatio(x, ratio(1n, pow10(-places))))
const roundingOf = (mode: 'half' | 'down' | 'up') => (mode === 'half' ? 'halfExpand' as const : mode === 'down' ? 'floor' as const : 'ceil' as const)
/** x (> 0) to `sig` significant figures, rounded by `mode`: the digits and the decimal places they stand for. */
function sigDigits(x: Ratio, mode: 'half' | 'down' | 'up', sig: number): { n: bigint; places: number } {
  let places = sig - 1 - magnitude(x)
  let n = roundRatio(scaleBy(x, places), roundingOf(mode))
  if (n >= pow10(sig)) { places -= 1; n = roundRatio(scaleBy(x, places), roundingOf(mode)) } // 9.99... carried into a new digit
  return { n, places }
}
/** x (> 0) stated to nine significant figures as plain decimal text ("93.3558000", "0.00236068464", "1234567890"). */
export function sigText(x: Ratio, mode: 'half' | 'down' | 'up', sig = SIGNIFICANT_FIGURES): string {
  const { n, places } = sigDigits(x, mode, sig)
  if (places <= 0) return (n * pow10(-places)).toString()
  const s = n.toString().padStart(places + 1, '0')
  return `${s.slice(0, s.length - places)}.${s.slice(s.length - places)}`
}
/** The same figure as an exact ratio: what the exchange converts at (step 4). */
export function sigRatio(x: Ratio, mode: 'half' | 'down' | 'up', sig = SIGNIFICANT_FIGURES): Ratio {
  const { n, places } = sigDigits(x, mode, sig)
  return places >= 0 ? ratio(n, pow10(places)) : ratio(n * pow10(-places))
}
const significant = (text: string): number => text.replace('.', '').replace(/^0+/, '').length

// ------------------------------------------------------------------------------------------------ one currency in the set

/** One currency: rupees for ONE unit (middle and ends), the root entry it hangs from (null for the rupee), its kind and its inputs. */
interface Leg { currency: Currency; mid: Ratio; low: Ratio; high: Ratio; kind: 'inr' | 'published' | 'peg' | 'band' | 'synthetic'; root: Rate | null; inputs: string[]; via?: string }
/**
 * R17 G-RATES (A12): the European Central Bank's set is published AGAINST THE EURO, so its figures are euro figures: a pair with the euro is the
 * published figure, and every other pair of two entries (the rupee with the dollar, the dollar with the pound) is QED's calculation
 * from two published figures. A set published against the rupee (FBIL's, kept for an instant before the European Central Bank's; a test's) is as before.
 */
const isEuroSet = (r: Rate | null): boolean => r !== null && r.source === EURO_REF_RECORDED.source
/** What an entry of the set was made from, as the file prints it: for the European Central Bank's, the rupee's entry and the currency's own. */
const entryInputs = (r: Rate, c: 'USD' | 'EUR' | 'GBP' | 'JPY'): string[] => (isEuroSet(r) ? (c === 'EUR' ? [EURO_REF_RECORDED.perEur.INR] : [EURO_REF_RECORDED.perEur.INR, EURO_REF_RECORDED.perEur[c]]) : [rateText(r.mid)])
const point = (currency: Currency, mid: Ratio, kind: Leg['kind'], root: Rate | null, inputs: string[], via?: string): Leg => ({ currency, mid, low: mid, high: mid, kind, root, inputs, ...(via ? { via } : {}) })
const identity = (r: Rate): string => `${r.label}|${r.observedAt}|${r.source}`

/** A root entry of the set in `refs`, checked by THE one rate rule at `at` (fx-rates.ts rateProblem); or why it cannot be used. */
function rootOf(refs: ReadonlyMap<Foreign, Rate>, c: Foreign, at: number): Rate | PairRefusal {
  const r = refs.get(c)
  const problem = rateProblem(r, c, at, { synthetic: 'allow' })
  if (problem === 'missing') return { status: 409, code: 'no_rate', words: noRateReason(c) ?? `There is no reference rate for ${c}.` }
  if (problem) return { status: 409, code: 'no_reference', words: problem === 'lapsed' ? `The reference rate for ${c} is out of date.` : problem === 'observed-later' ? `The reference rate for ${c} has not been observed yet at this time.` : `The reference rate filed for ${c} cannot be used.` }
  return r!
}
const refusal = (x: unknown): x is PairRefusal => typeof x === 'object' && x !== null && 'code' in x && 'words' in x

function legOf(refs: ReadonlyMap<Foreign, Rate>, c: Currency, at: number): Leg | PairRefusal {
  if (c === 'INR') return point('INR', ratio(1n), 'inr', null, [])
  if (c === 'USD' || c === 'EUR' || c === 'GBP' || c === 'JPY') { const r = rootOf(refs, c, at); return refusal(r) ? r : point(c, r.mid, 'published', r, entryInputs(r, c)) }
  if (c === 'CNY' || c === 'CNH' || c === 'HKD') {
    const rec = RECORDED_REFERENCES[c]
    if (rec.state === 'none-recorded') return { status: 409, code: 'no_rate', words: noRateReason(c) ?? `There is no reference rate for ${c}.` }
    if (rec.state === 'recorded') { const r = rootOf(refs, c, at); return refusal(r) ? r : point(c, r.mid, 'published', r, [rateText(r.mid)]) }
  }
  const usd = rootOf(refs, 'USD', at)
  if (refusal(usd)) return usd
  const perUsd = (text: string): Ratio => mulRatio(usd.mid, invRatio(parseRatio(text)))
  const dollar = isEuroSet(usd) ? `${EURO_REF_RECORDED.perEur.INR}/${EURO_REF_RECORDED.perEur.USD}` : rateText(usd.mid)
  if (c === 'BHD') return point(c, mulRatio(usd.mid, parseRatio(CBB_PEG.usdPerBhd)), 'peg', usd, [dollar, CBB_PEG.usdPerBhd], CBB_PEG.source)
  // the dirham: two official rates; more dirhams to the dollar is fewer rupees to the dirham
  if (c === 'AED') return { currency: c, mid: perUsd(SYNTHETIC_CROSSES.AED.perUsd), low: perUsd(CBUAE_PEG.buys), high: perUsd(CBUAE_PEG.sells), kind: 'peg', root: usd, inputs: [dollar, CBUAE_PEG.sells, CBUAE_PEG.buys], via: CBUAE_PEG.source }
  if (c === 'SGD') return point(c, perUsd(SYNTHETIC_CROSSES.SGD.perUsd), 'synthetic', usd, [dollar, SYNTHETIC_CROSSES.SGD.perUsd])
  const rec = RECORDED_REFERENCES[c as 'CNY' | 'CNH' | 'HKD']
  if (rec.state === 'synthetic') return point(c, perUsd(rec.perUsd), 'synthetic', usd, [dollar, rec.perUsd])
  if (rec.state !== 'cross') return { status: 409, code: 'no_rate', words: `There is no reference rate for ${c}.` }
  // the Hong Kong dollar (A3): a band, 7.75 to 7.85 per US dollar; the recorded observation lies inside it and names the middle
  return { currency: c, mid: perUsd(rec.perUsd), low: perUsd(HKD_BAND.minimum), high: perUsd(HKD_BAND.limit), kind: 'band', root: usd, inputs: [dollar, HKD_BAND.limit, HKD_BAND.minimum, rec.perUsd] }
}

// ------------------------------------------------------------------------------------------------ a pair

const setName = (r: Rate): string => r.source
function kindOf(a: Leg, b: Leg): PairKind {
  const k = [a.kind, b.kind]
  if (k.includes('synthetic')) return 'synthetic'
  if (k.includes('band')) return 'band'
  if (k.includes('peg')) return 'peg'
  // the set's own base: the euro for the European Central Bank's set, the rupee for a set published against the rupee
  const root = a.root ?? b.root
  if (isEuroSet(root)) return a.currency === 'EUR' || b.currency === 'EUR' ? 'published' : 'cross'
  return k.includes('inr') ? 'published' : 'cross'
}
function labelOf(kind: PairKind, a: Leg, b: Leg, root: Rate): string {
  const inputs = [...a.inputs, ...b.inputs].flatMap((t) => t.split('/')).map(significant)
  const carry = inputs.length ? `; its inputs carry ${Math.min(...inputs)} to ${Math.max(...inputs)} significant figures` : ''
  const pegs = [a.via, b.via].filter((v): v is string => !!v)
  switch (kind) {
    case 'published': return `the published figure: ${setName(root)}${carry}`
    case 'cross': return `QED's calculation from two published figures of one set (${setName(root)})${carry}`
    case 'peg': return `QED's calculation chaining a fixed legal peg to the US dollar (${pegs.join('; ')}) with the set's dollar (${setName(root)})${carry}`
    case 'band': return `QED's calculation within the Hong Kong dollar's band of ${HKD_BAND.limit} to ${HKD_BAND.minimum} per US dollar: the reference lies within it; the rate you are given is the band's end against you, then the spread, so it can lie outside the band (with the set's dollar: ${setName(root)})${carry}`
    case 'synthetic': return `synthetic: QED's own illustrative figure, not a published rate (paper only)${carry}`
  }
}

/** Why a pair cannot be priced from these references, or null (then pairRate gives it). `mode`: the store's money mode (paper by default). */
export function pairRefusal(refs: ReadonlyMap<Foreign, Rate>, base: Currency, quote: Currency, opts: { at: number; mode?: MoneyMode }): PairRefusal | null {
  const r = priced(refs, base, quote, opts)
  return refusal(r) ? r : null
}
/** The rate of a pair from these references, or a refusal by name (409; 400 for the same currency twice). */
export function pairRate(refs: ReadonlyMap<Foreign, Rate>, base: Currency, quote: Currency, opts: { at: number; mode?: MoneyMode }): PairRate {
  const r = priced(refs, base, quote, opts)
  if (refusal(r)) throw new AppError(r.status, r.code, r.words)
  return r
}

function priced(refs: ReadonlyMap<Foreign, Rate>, base: Currency, quote: Currency, opts: { at: number; mode?: MoneyMode }): PairRate | PairRefusal {
  if (base === quote) return { status: 400, code: 'same_currency', words: 'Choose two different currencies.' }
  if ((base === 'CNY' && quote === 'CNH') || (base === 'CNH' && quote === 'CNY')) return { status: 409, code: 'onshore_offshore', words: 'The onshore and the offshore renminbi are never converted into one another: they are two currencies with two markets, and QED prices neither from the other.' }
  const a = legOf(refs, base, opts.at)
  if (refusal(a)) return a
  const b = legOf(refs, quote, opts.at)
  if (refusal(b)) return b
  const roots = [a.root, b.root].filter((r): r is Rate => r !== null)
  if (roots.length === 2 && identity(roots[0]!) !== identity(roots[1]!)) {
    return { status: 409, code: 'two_sets', words: `QED never crosses two sets of reference rates: ${base}'s comes from ${setName(roots[0]!)} and ${quote}'s from ${setName(roots[1]!)}. Nothing was quoted.` }
  }
  const kind = kindOf(a, b)
  const mode = opts.mode ?? 'paper'
  if (kind === 'synthetic' && mode !== 'paper') {
    const synth = a.kind === 'synthetic' ? base : quote
    return { status: 409, code: 'paper_only', words: `The rate for ${synth} is synthetic, so ${base} against ${quote} is offered on paper only, not with ${mode} money.` }
  }
  const mid = mulRatio(a.mid, invRatio(b.mid)), low = mulRatio(a.low, invRatio(b.high)), high = mulRatio(a.high, invRatio(b.low))
  const root = roots[0]!
  return { base, quote, kind, mid, low, high, midText: sigText(mid, 'half'), lowText: sigText(low, 'down'), highText: sigText(high, 'up'), label: labelOf(kind, a, b, root), set: identity(root), observedAt: root.observedAt }
}

/** The set the recorded references of server/fx-rates.ts make, by its identity (its entries' own source text: the European Central Bank's file of 9 Dec 2026). */
export const RECORDED_SET_NAME = FX_RECORDED.source
