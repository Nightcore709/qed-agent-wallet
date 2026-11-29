/**
 * Reference rates for the paper bank's foreign currencies (R13 sections 1 and 3). Kept apart from the desk (fx.ts) so that the
 * worst-case figure (valuation.ts) can value foreign balances without depending on the desk, which depends on it.
 *
 * ONE RULE. A rate is usable only as rateProblem below decides: for this currency, observed at or before the instant asked,
 * not past its validity, and (unless the caller's rule allows it) not synthetic. Every reader of a reference rate, or of an
 * ecb: series, is listed here with the rule it decides by; fx-rates-readers.r15-finfix.test.ts fails when a file reads one
 * and is not listed, or reads more often than its count says. Keep the list exact.
 *
 * READERS (file, calls of referenceRates( or an ecb: id, what decides):
 *   server/fx-rates.ts (2)         defines referenceRates; reads the market's ecb: line only inside its live-for window
 *   server/fx.ts (7)               makeQuote, usdCents, bookConversion, convertApproved: assertDeskReference -> rateProblem (synthetic allowed);
 *                                  pricedTotal, moneyView: convert() (base and time); rupeeOutflowWarnings: countedValue -> rateProblem
 *   server/abroad.ts (2)           usdCents with the instant (desk rule); quotes and fills through makeQuote and bookConversion
 *   server/foreign-worst.ts (1)    countedValue -> rateUnusable -> rateProblem (synthetic refused)
 *   server/valuation.ts (2)        foreignInNet -> rateUnusable -> rateProblem (synthetic refused); waitingOrders (D-236): the money set aside for a
 *                                  resting buy of a foreign share, countedValue -> rateProblem (synthetic refused)
 *   server/us-money.ts (2)         translateUsd, countedUsd -> the US lane's rateUnusable -> rateProblem
 *   server/us-returns-data.ts (1)  only after translateUsd accepted the dollar's rate
 *   server/fx-goals.ts (1)         convert() with the instant (base and time), display only
 *   server/home-currency.ts (2)    homeBasis and the set-up conversion, deliberately at the recorded reference's own observation
 *                                  instant; the basis sentence states the rate, its date, and, once it has lapsed, that it has
 *   server/lab.ts (1)              the hedge what-if reads the ecb:USDINR daily series: an illustration; the screen states the
 *                                  date of the rate used beside the rupee figure (Lab.tsx)
 *   server/market.ts (1)           writes the ecb: lines from the feed; reads none
 *   server/registry.ts (2)         defines the ecb: instruments (staleAfterMs 4 days); reads none
 *   server/stress.ts (1)           the stress view moves each reference by a scenario and values the foreign part with
 *                                  countedValue -> rateUnusable -> rateProblem (synthetic refused), as the worst case does
 *   server/stress-model.ts (2)     names the ecb: lines as a class ("a reference: it cannot be held"); reads no value
 *   server/cn-hk-desk.ts (3)       homeSize: rateUnusable -> rateProblem (synthetic allowed: sizing an order in rupees only, as the desk does
 *                                  for AED and SGD); blockerAt's floor check: countedValue -> rateProblem (synthetic refused); the sheet's
 *                                  "In rupees, about" line names the rate homeSize accepted
 *   server/cn-hk-api.ts (1)        a holding's home value: rateUnusable -> rateProblem (synthetic refused); otherwise held and not counted
 *   server/cn-hk-returns.ts (1)    the rupee figures of returns: rateUnusable -> rateProblem (synthetic refused); otherwise no rupee figure
 * Readers through homeBasis (no call above): server/spending-history.ts prices the example history's foreign line at the
 * set-up rate, and the line states that rate and its date (src/ui/spending.tsx "rate of <date>"), under the example tag.
 */
import type { Market } from './market.ts'
import { type Currency, instrumentIdOf, pluralName } from '../shared/currency.ts'
import { divRound, makeRate, parseRatio, pow10, type Rate, type Ratio, ratio } from '../shared/instrument.ts'

type Foreign = Exclude<Currency, 'INR'>

// ------------------------------------------------------------------------------------------------ reference rates

/**
 * FBIL reference rates as at 1.00 pm IST on 18 Nov 2026, as displayed on the RBI home page and recorded by the compliance
 * research (docs/research/qed-fin-infra-compliance/20261118-live-data-entitlements.md section 3.7, E44: "Verified as
 * displayed"). Rupees per one unit; FBIL quotes the yen per 100, so one yen is 58.6000 / 100 = 0.586 exactly.
 */
export const FX_RECORDED = {
  source: 'FBIL reference rate as at 1.00 pm IST on 18 Nov 2026, as displayed on the RBI home page (recorded by QED research, E44)',
  observedAt: Date.parse('2026-11-18T07:30:00Z'),
  rates: { USD: '93.3558', GBP: '123.1363', EUR: '102.4994', JPY: '0.586' } as Record<'USD' | 'GBP' | 'EUR' | 'JPY', string>,
} as const
/** How long the recorded rates may price the paper desk: until replaced by newer recorded ones, at most a year. */
const RECORDED_FOR_MS = 365 * 86_400_000
/** How old a live ECB reference may be and still be used (the registry marks it stale after four days). */
const LIVE_FOR_MS = 4 * 86_400_000

/**
 * The Bahraini dinar, from its central bank. The Central Bank of Bahrain's page "Facilities & Interest Rates" (read 24 Nov 2026,
 * robots.txt allows it) lists exchange rates dated 24 Nov 2026 and states, under its Decree (48) of 2001, Article 1: "The BHD
 * against the USD shall be fixed at 1 BHD= 2.659 USD." The dinar's rupee reference is the US dollar's reference times 2.659.
 */
export const CBB_PEG = {
  usdPerBhd: '2.659',
  source: 'Central Bank of Bahrain, Facilities & Interest Rates page (https://www.cbb.gov.bh/facilities-interest-rates/), exchange rates dated 24 Nov 2026: Decree (48) of 2001, Article 1, fixes 1 BHD = 2.659 USD',
  read: 'read 24 Nov 2026',
  pageSha256: '28d66a683cf1ae6538fcb19d982f6e14ef97b6e3a50c54ebe52f9c946cdfe45c',
} as const

/**
 * The currencies whose central bank's own figure could not be read, made up from the US dollar's: synthetic, and labelled so.
 * The Central Bank of the UAE's site answered HTTP 403 to automated reading on 24 Nov 2026 (no bot wall was bypassed). The
 * Monetary Authority of Singapore's statistics page loads its figures by script, its data service needs a key, and the
 * eservices page was down for maintenance; the Singapore dollar floats, so no peg stands in for the figure either.
 */
export const SYNTHETIC_CROSSES: Readonly<Record<'AED' | 'SGD', { perUsd: string; words: string }>> = {
  AED: { perUsd: '3.6725', words: 'UAE dirhams to the US dollar, the peg as generally reported (NOT VERIFIED: the Central Bank of the UAE\'s site answered HTTP 403 to automated reading on 24 Nov 2026)' },
  SGD: { perUsd: '1.30', words: 'Singapore dollars to the US dollar, an illustrative figure (the Singapore dollar floats; NOT VERIFIED: the Monetary Authority of Singapore\'s published rates could not be read on 24 Nov 2026, its statistics page needing script and a key)' },
}

export const INR_ID = 'iso4217:INR'

// ------------------------------------------------------------------------------------------------ CNY, CNH and HKD (R15)

/** The three currencies R15 added. Each has its own record below; none is ever derived from another of the three. */
export const RECORDED_BY_HAND = ['CNY', 'CNH', 'HKD'] as const
export type RecordedByHand = (typeof RECORDED_BY_HAND)[number]

/**
 * One currency's rupee reference, as recorded. DIRECTION IS ALWAYS "1 <currency> = <mid> INR": rupees per one unit of the
 * currency, the same as every other reference rate in this file (a rate and its inverse are never confused). Four states:
 *   - 'recorded'      a published rupee rate, dated, with its source and provenance (the shape FBIL's is recorded in);
 *   - 'cross'         a published figure in units of the currency per US dollar, crossed at run time with whichever US-dollar
 *                     reference is in force, exactly as the dinar is built from its central bank's peg (CBB_PEG): label
 *                     'historical', observed at the OLDER of the two dates, and said to be QED's own calculation;
 *   - 'synthetic'     an illustrative figure per US dollar chosen by QED, labelled synthetic and NOT VERIFIED, as the dirham's
 *                     and the Singapore dollar's are (SYNTHETIC_CROSSES);
 *   - 'none-recorded' no rate at all: every conversion is refused with the reason, and nothing is invented. No currency ships
 *                     in this state today; it is kept, and tested, by removing a rate through useRecordedReferences.
 */
export type RecordedReference =
  | { state: 'none-recorded'; why: string }
  | { state: 'recorded'; mid: string; observedAt: string; label: 'historical' | 'observation'; source: string; provenance: { document: string; read: string; sha256?: string } }
  | { state: 'cross'; perUsd: string; observedAt: string; label: 'historical'; source: string }
  | { state: 'synthetic'; perUsd: string; words: string }

export const noneRecorded = (c: RecordedByHand): RecordedReference => ({ state: 'none-recorded', why: `No reference rate for ${c} has been recorded. QED does not make one up, derive it from another currency's, or route a conversion through a third currency.` })

/**
 * HKD, from the Hong Kong Monetary Authority. HKMA Open API, dataset "Exchange rates and the effective exchange rate indices -
 * Daily figures" (https://api.hkma.gov.hk/public/market-data-and-statistics/monthly-statistical-bulletin/er-ir/er-eeri-daily),
 * read 28 Nov 2026: the latest row is end_of_day 2026-10-31 with usd = 7.8455 (the API prints 7.8454999999999995; its
 * documentation gives the unit as "HKD per unit of foreign currency"). The rupee reference of one Hong Kong dollar is the
 * US dollar's reference divided by 7.8455, exact. The same row gives inr = 0.0825 Hong Kong dollars per rupee, published to four
 * places only: too coarse to price a rupee amount from (one part in 400 at least), so it is not used.
 * HKMA terms of use (https://www.hkma.gov.hk/eng/other-information/terms-and-conditions-of-use/, read 28 Nov 2026, "Additional
 * terms on use of APIs"): information obtained through its APIs may be displayed, for commercial or non-commercial purposes, if
 * it is reproduced accurately without modification, attributed to the HKMA with its ownership acknowledged, and use stops on
 * request. So the figure is shown as published and attributed wherever the reference is shown (the source text below), and QED's
 * cross of it is labelled QED's own calculation.
 */
export const HKMA_USD = { hkdPerUsd: '7.8455', endOfDay: '2026-10-31', read: '28 Nov 2026' } as const
const HKMA_SOURCE = `Hong Kong Monetary Authority, "Exchange rates and the effective exchange rate indices - Daily figures" (HKMA Open API, https://api.hkma.gov.hk/public/market-data-and-statistics/monthly-statistical-bulletin/er-ir/er-eeri-daily, read ${HKMA_USD.read}): ${HKMA_USD.hkdPerUsd} Hong Kong dollars to the US dollar, end of day 31 Oct 2026, reproduced as published. Source: Hong Kong Monetary Authority. QED's own calculation:`

/**
 * CNY and CNH: synthetic, each on its own, as the dirham and the Singapore dollar are. Not official because the People's Bank of
 * China's central parity is distributed by CFETS, whose market data needs a licence, and was not read; the offshore benchmark
 * (the Treasury Markets Association's USD/CNY(HK) spot rate) is licensed through LSEG and was not read; and the HKMA's row "cny"
 * ("Chinese renminbi") does not say in its documentation whether it is the onshore or the offshore rate, so it is used for neither.
 * The two figures are deliberately different and neither is derived from the other in code.
 */
const SYNTH_WORDS = (name: string): string => `${name} to the US dollar, an illustrative figure chosen by QED on 28 Nov 2026, not a published rate (NOT VERIFIED: the official sources were licensed or unreadable, see server/fx-rates.ts)`

export const RECORDED_REFERENCES: Record<RecordedByHand, RecordedReference> = {
  CNY: { state: 'synthetic', perUsd: '6.65', words: SYNTH_WORDS('onshore renminbi (CNY)') },
  CNH: { state: 'synthetic', perUsd: '6.66', words: SYNTH_WORDS('offshore renminbi (CNH)') },
  HKD: { state: 'cross', perUsd: HKMA_USD.hkdPerUsd, observedAt: `${HKMA_USD.endOfDay}T00:00:00Z`, label: 'historical', source: HKMA_SOURCE },
}
const SHIPPED_REFERENCES: Record<RecordedByHand, RecordedReference> = { ...RECORDED_REFERENCES }

/** Tests supply (or remove: noneRecorded) a rate here, and put what ships back with the function this returns. */
export function useRecordedReferences(records: Partial<Record<RecordedByHand, RecordedReference>>): () => void {
  Object.assign(RECORDED_REFERENCES, records)
  return () => { Object.assign(RECORDED_REFERENCES, SHIPPED_REFERENCES) } // always back to what ships
}
/** What ships, for a test that compares with it. */
export const shippedReferences = (): Readonly<Record<RecordedByHand, RecordedReference>> => SHIPPED_REFERENCES

/** "1 CNY = 12.91 INR": a rate with its direction written out. */
export const directionText = (r: Rate): string => `1 ${r.base.replace(/^(iso4217|convention):/, '')} = ${rateText(r.mid)} ${r.quote.replace(/^(iso4217|convention):/, '')}`

/** Why a currency cannot be converted now, or null when a reference rate is recorded for it (every currency but the three by hand always has one). */
export function noRateReason(c: Currency): string | null {
  if (!(RECORDED_BY_HAND as readonly string[]).includes(c)) return null
  const r = RECORDED_REFERENCES[c as RecordedByHand]
  return r.state !== 'none-recorded' ? null : `${r.why} Until it is, nothing is converted into or out of ${pluralName(c)}; the balance itself is held and shown as it is.`
}

/** Why a reference rate cannot value money in a currency at an instant: the outcomes of the one rule (rateProblem). */
export type RateProblem = 'missing' | 'another-currency' | 'observed-later' | 'synthetic' | 'lapsed'
/**
 * THE one rule for whether a reference rate may value money in currency `c` at instant `at` (R15-FA-09, FA-15). The rate
 * must be for this currency, observed at or before the instant (no look-ahead) and not past its validity; and, unless the
 * caller's rule allows it, not synthetic. The same time rule is what shared/instrument.ts convert() enforces by throwing.
 * Every caller decides by this function and only words the outcome for its own sentence: rateUnusable below (foreign-worst.ts
 * countedValue, valuation.ts foreignInNet) and us-money.ts rateUnusable (a dollar figure). Null when the rate is usable.
 */
export function rateProblem(r: Pick<Rate, 'base' | 'observedAt' | 'validUntil' | 'label'> | undefined, c: Currency, at: number, opts: { synthetic?: 'refuse' | 'allow' } = {}): RateProblem | null {
  if (!r) return 'missing'
  if (r.base !== instrumentIdOf(c)) return 'another-currency'
  if (at < r.observedAt) return 'observed-later'
  if ((opts.synthetic ?? 'refuse') === 'refuse' && r.label === 'synthetic') return 'synthetic'
  if (at > r.validUntil) return 'lapsed'
  return null
}
/** rateProblem in words for a sentence that has already named the currency ("Leaves out CNY held: its ..."). Null when the rate is usable. */
export function rateUnusable(r: Rate | undefined, c: Currency, at: number, opts: { synthetic?: 'refuse' | 'allow' } = {}): string | null {
  switch (rateProblem(r, c, at, opts)) {
    case null: return null
    case 'missing': return `no reference rate for ${c}`
    case 'another-currency': return `the rate filed for ${c} is for another currency (${r!.base})`
    case 'observed-later': return 'its reference rate was observed after the time asked about'
    case 'synthetic': return 'its rate is synthetic, not a published one'
    case 'lapsed': return 'its reference rate is out of date'
  }
}

/** Rupees per one unit of each foreign currency the paper bank holds, as reference rates, at a decision time. */
export function referenceRates(market: Market | null, at: number): Map<Foreign, Rate> {
  const out = new Map<Foreign, Rate>()
  for (const [c, v] of Object.entries(FX_RECORDED.rates) as [Foreign, string][]) {
    out.set(c, makeRate({ base: `iso4217:${c}`, quote: INR_ID, kind: 'reference', mid: v, source: FX_RECORDED.source, label: 'historical', observedAt: FX_RECORDED.observedAt, validUntil: FX_RECORDED.observedAt + RECORDED_FOR_MS }))
  }
  // A fresh ECB reference (via Frankfurter) or a test's, for the two currencies the market follows. Never the synthetic walk.
  for (const c of ['USD', 'EUR'] as const) {
    const t = market?.get(`ecb:${c}INR`, 'reference')
    if (!t || t.provider === 'synthetic' || t.sourceTs === null || t.sourceTs > at || at - t.sourceTs > LIVE_FOR_MS) continue
    let mid: Ratio
    try { mid = parseRatio(t.price) } catch { continue }
    if (mid.n <= 0n) continue
    const live = t.provider === 'frankfurter'
    out.set(c, makeRate({
      base: `iso4217:${c}`, quote: INR_ID, kind: 'reference', mid, label: live ? 'observation' : 'fixture', observedAt: t.sourceTs, validUntil: t.sourceTs + LIVE_FOR_MS,
      source: live ? `ECB euro reference rate of ${new Date(t.sourceTs).toISOString().slice(0, 10)} via Frankfurter` : `a test's reference rate (${t.provider})`,
    }))
  }
  for (const c of RECORDED_BY_HAND) {
    const rec = RECORDED_REFERENCES[c]
    if (rec.state !== 'recorded') continue
    const observedAt = Date.parse(rec.observedAt)
    out.set(c, makeRate({ base: instrumentIdOf(c), quote: INR_ID, kind: 'reference', mid: rec.mid, source: `${rec.source} (${rec.provenance.document}, ${rec.provenance.read}${rec.provenance.sha256 ? `, SHA-256 ${rec.provenance.sha256}` : ''})`, label: rec.label, observedAt, validUntil: observedAt + RECORDED_FOR_MS }))
  }
  const usd = out.get('USD')!
  const peg = parseRatio(CBB_PEG.usdPerBhd)
  out.set('BHD', makeRate({
    base: 'iso4217:BHD', quote: INR_ID, kind: 'reference', mid: ratio(usd.mid.n * peg.n, usd.mid.d * peg.d), label: 'historical', observedAt: usd.observedAt, validUntil: usd.validUntil,
    source: `${CBB_PEG.source} (page SHA-256 ${CBB_PEG.pageSha256}, ${CBB_PEG.read}), crossed with the US dollar's reference (${usd.source})`,
  }))
  for (const [c, x] of Object.entries(SYNTHETIC_CROSSES) as ['AED' | 'SGD', { perUsd: string; words: string }][]) {
    const per = parseRatio(x.perUsd)
    out.set(c, makeRate({
      base: `iso4217:${c}`, quote: INR_ID, kind: 'reference', mid: ratio(usd.mid.n * per.d, usd.mid.d * per.n), label: 'synthetic', observedAt: usd.observedAt, validUntil: usd.validUntil,
      source: `synthetic: the US dollar's reference (${usd.source}) divided by ${x.perUsd} ${x.words}`,
    }))
  }
  // CNY, CNH and HKD, each on its own from the US dollar's reference and its own figure (never from one another)
  for (const c of RECORDED_BY_HAND) {
    const rec = RECORDED_REFERENCES[c]
    if (rec.state !== 'cross' && rec.state !== 'synthetic') continue
    const per = parseRatio(rec.perUsd)
    const mid = ratio(usd.mid.n * per.d, usd.mid.d * per.n)
    if (rec.state === 'synthetic') {
      out.set(c, makeRate({ base: instrumentIdOf(c), quote: INR_ID, kind: 'reference', mid, label: 'synthetic', observedAt: usd.observedAt, validUntil: usd.validUntil, source: `synthetic: the US dollar's reference (${usd.source}) divided by ${rec.perUsd} ${rec.words}` }))
    } else {
      const observedAt = Math.min(usd.observedAt, Date.parse(rec.observedAt))
      out.set(c, makeRate({ base: instrumentIdOf(c), quote: INR_ID, kind: 'reference', mid, label: rec.label, observedAt, validUntil: Math.max(usd.validUntil, observedAt), source: `${rec.source} the US dollar's reference (${usd.source}, observed ${new Date(usd.observedAt).toISOString().slice(0, 10)}) divided by ${rec.perUsd}, a cross of two reference rates (crossed with the US dollar's reference), not a published rupee rate` }))
    }
  }
  return out
}

/** "93.3558", or six places for a rate that has no short decimal form. */
export function rateText(r: Ratio, places = 6): string {
  const scaled = divRound(r.n * pow10(places), r.d, 'halfExpand')
  const exact = scaled * r.d === r.n * pow10(places)
  const s = scaled.toString().padStart(places + 1, '0')
  let text = `${s.slice(0, s.length - places)}.${s.slice(s.length - places)}`
  if (exact) text = text.replace(/0+$/, '').replace(/\.$/, '')
  return text
}


/** The same state in one short line for a row of balances: the full reason (noRateReason) stays on the desk and in the refusal. */
export const noRateShort = (c: Currency): string | null => (noRateReason(c) === null ? null : `No reference rate recorded for ${c}: held and shown as it is, not converted or counted in a total.`)
