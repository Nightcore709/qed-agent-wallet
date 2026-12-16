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
 *   server/fx-rates.ts (2)         defines referenceRates; reads the market's ecb: lines only inside their live-for window, and only as
 *                                  ONE COMPLETE set (freshSet, R17 G-RATES2): all four currencies of one provider and one reference date, else none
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
 *                                  for AED and SGD); the sheet's "In rupees, about" line names the rate homeSize accepted; the floor before
 *                                  an order rests (floorBeforePlacing, R17 FIX-CNHK), the one figure blockerAt's floor checks and the sheet's
 *                                  knowing floor warnings (acceptedWarnings) read: countedValue -> rateProblem (synthetic refused)
 *   server/cn-hk-api.ts (1)        a holding's home value: rateUnusable -> rateProblem (synthetic refused); otherwise held and not counted
 *   server/cn-hk-returns.ts (1)    the rupee figures of returns: rateUnusable -> rateProblem (synthetic refused); otherwise no rupee figure
 *   server/exchange.ts (1)         the exchange for every home (R17 EXCHANGE): the references in use, the same the rupee desk prices from,
 *                                  handed to the pair table (one set per pair; a synthetic leg on paper only) and to usdCents
 *   server/protective-table.ts (2) recordedProtectiveSet: which currencies the code labels synthetic, read at the recorded references'
 *                                  own observation instant (as homeBasis is), for the protective table's rule; recordedDrift: the band
 *                                  test at the recorded references, for the readiness page (it has no market). protectiveDrift itself
 *                                  is handed its references by its caller (R17 EXCHANGE)
 *   server/rate-announcements.ts (2) the announcement of the measured haircuts (R17 G-RATES): each balance's count before and now, for a
 *                                  notice; rateUnusable -> rateProblem (synthetic refused), exactly as countedValue decides. The count
 *                                  before reads the set in force just before the European Central Bank's file (FBIL's, R17 G-WORDS)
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
 *
 * HISTORY ONLY since R17 G-RATES (the owner's decision of 14 Dec 2026; ADR-5 A12). This set priced every rupee figure until the
 * European Central Bank's set below was recorded. It prices and shows NOTHING at an instant from that set's observation on (recordedSetAt); it is
 * kept so that an instant before it reads what was in force then, and a record made under it stays readable (a record carries its
 * own rate and source text). FBIL's own terms ask for its authorisation and a paid licence to display or price with its rates
 * (needs legal review, docs/handoff/r17/ADR-5-currency-parity.md A12): nothing new is shown from it.
 */
export const FBIL_RECORDED = {
  publisher: 'FBIL',
  source: 'FBIL reference rate as at 1.00 pm IST on 18 Nov 2026, as displayed on the RBI home page (recorded by QED research, E44)',
  observedAt: Date.parse('2026-11-18T07:30:00Z'),
  rates: { USD: '93.3558', GBP: '123.1363', EUR: '102.4994', JPY: '0.586' } as Record<'USD' | 'GBP' | 'EUR' | 'JPY', string>,
} as const

/**
 * THE ONE PRICING SET (R17 G-RATES; ADR-5 A12, the owner's decision of 14 Dec 2026): the European Central Bank's euro foreign
 * exchange reference rates, ONE file of ONE date. Recorded as the set before it was: typed here from the file, with where and when
 * it was read and its hashes; nothing is fetched to make it.
 *   The file: https://www.euro-ref.europa.eu/stats/eurofxref/eurofxref-hist.zip, read on 10 Dec 2026 at 03:22:51 IST by the quantitative
 *   research (docs/research/qed-quant-finance/20261210-r17-haircut-by-pair.md, section 2: the server's own last-modified was
 *   9 Dec 2026 14:56:32 GMT), 644,801 bytes; inside, eurofxref-hist.csv. Its row dated 2026-12-09 gives, in units of each currency
 *   for ONE euro: USD 1.088, JPY 175.38, GBP 0.8339, INR 100.6385 (the daily file read by the compliance research the same night
 *   agrees: docs/research/qed-fin-infra-compliance/20261210-r17-reference-rate-sets.md, S1 and S2). Verified again on 14 Dec 2026
 *   against the kept copy of the zip, both hashes.
 *   The European Central Bank's terms (its disclaimer and copyright page, read 10 Dec 2026): free reuse if the figures appear accurately, the European Central Bank is
 *   cited and any modification is stated. So the euro's rupee figure is the published one, and every other rupee figure is said to
 *   be QED's own calculation from two entries of the one file (the source text below). The European Central Bank publishes its rates "for information
 *   purposes only" and discourages their use for transactions: on paper a conversion priced from them is a simulation; in `live` they
 *   are shown beside a partner's quote and price nothing (A12; needs legal review).
 * Rupees for ONE unit are kept as exact fractions (shared/instrument.ts parseRatio reads "n/d"): the rupee's entry over the
 * currency's, never a rounded decimal. 100.6385 / 1.088 = 1006385/10880; / 0.8339 = 1006385/8339; / 175.38 = 1006385/1753800.
 */
export const EURO_REF_RECORDED = {
  publisher: 'European Central Bank',
  fileDate: '2026-12-09',
  perEur: { USD: '1.088', JPY: '175.38', GBP: '0.8339', INR: '100.6385' },
  address: 'https://www.euro-ref.europa.eu/stats/eurofxref/eurofxref-hist.zip',
  read: 'read 10 Dec 2026',
  zipSha256: 'f2369ec0c2d1c44bc8196161123a43e313bfffddf22c9947e44bf3780df512aa',
  csvSha256: 'e2a34792eabfa897d6024e36a3ce796d8910c5685ae7a6a7233947fac74a91f0',
  /** ONE text for every entry: it is the set's identity (server/pair-table.ts refuses a pair whose two roots name two sets). It cites the European Central Bank and states QED's modification, as the European Central Bank's terms ask. It names no currency but the euro: every home reads it (a pound household's sheet must not speak of rupees). */
  source: 'European Central Bank euro foreign exchange reference rates of 9 Dec 2026 (the European Central Bank\'s published file, read 10 Dec 2026; a rate that is not against the euro is QED\'s own calculation from two figures of that one file)',
  /** The file's own last-modified instant: nothing is priced from it before then (no look-ahead). */
  observedAt: Date.parse('2026-12-09T14:56:32Z'),
  rates: { USD: '1006385/10880', GBP: '1006385/8339', EUR: '100.6385', JPY: '1006385/1753800' } as Record<'USD' | 'GBP' | 'EUR' | 'JPY', string>,
} as const
/** The day the change of reference set was announced to every household (its notice carries this date). */
export const REFERENCE_SET_SINCE = '2026-12-14'

/** The set in force: every reader that names "the recorded set" means this one. */
export const FX_RECORDED = EURO_REF_RECORDED
/** Every set ever recorded, oldest first. Exactly one is in force at an instant (recordedSetAt): the newest observed at or before it. */
export const RECORDED_SETS = [FBIL_RECORDED, EURO_REF_RECORDED] as const
export type RecordedSet = (typeof RECORDED_SETS)[number]
/**
 * A12's one-set rule, in time: the set in force at `at` is the newest one observed at or before it; before the first, the first
 * (whose own observation instant then refuses it: rateProblem 'observed-later', as always). A superseded set never prices again,
 * and a lapsed set never falls back to an older one.
 */
export function recordedSetAt(at: number): RecordedSet {
  let set: RecordedSet = RECORDED_SETS[0]
  for (const s of RECORDED_SETS) if (s.observedAt <= at) set = s
  return set
}
/** The currencies one reference set carries against the rupee: every entry of the recorded set. */
export const SET_CURRENCIES = ['USD', 'EUR', 'GBP', 'JPY'] as const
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
  AED: { perUsd: '3.6725', words: 'UAE dirhams to the US dollar, the middle of the Central Bank of the UAE\'s peg (it buys dirhams at 3.673 and sells them at 3.672 per US dollar, read on its own page on 10 Dec 2026)' },
  SGD: { perUsd: '1.30', words: 'Singapore dollars to the US dollar, an illustrative figure chosen by QED, not the Monetary Authority of Singapore\'s published rate (the Singapore dollar floats)' },
}

/**
 * R17 EXCHANGE (ADR-5 decision 3, A3): the dirham's peg, read on the Central Bank of the UAE's own page by the lead in a browser
 * (docs/research/qed-fin-infra-compliance/20261210-r17-reference-rate-sets.md, section 9): "How the Monetary System Works"
 * (https://centralbank.ae/en/our-operations/monetary-policy-and-domestic-markets/how-the-monetary-system-works/, last updated
 * 24 Feb 2026), read at 03:25 IST on 10 Dec 2026. The central bank commits to BUY dirhams against US dollars at 3.673 and to SELL them
 * at 3.672 (dirhams per US dollar): a fixed legal peg stated as two official rates, whose middle is 3.6725.
 * Read ONLY by the pair table (server/pair-table.ts), which labels the dirham's rates as chaining this peg and prices each use at the
 * end against the household. It changes a LABEL only (A4): referenceRates below still builds the dirham from SYNTHETIC_CROSSES and labels
 * it synthetic, so a dirham balance still counts for nothing toward any worst case, and the rupee desk prices it as before.
 */
export const CBUAE_PEG = {
  buys: '3.673',
  sells: '3.672',
  source: 'Central Bank of the UAE, "How the Monetary System Works" (centralbank.ae, last updated 24 Feb 2026, read 10 Dec 2026): it buys dirhams at 3.673 and sells them at 3.672 per US dollar',
} as const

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
 *   - 'synthetic'     an illustrative figure per US dollar chosen by QED, labelled synthetic, as the dirham's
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
const SYNTH_WORDS = (name: string): string => `${name} to the US dollar, an illustrative figure chosen by QED on 28 Nov 2026, not a published rate`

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

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const
/** "11 Dec 2026" for an ISO date, as the recorded set's own source text writes its date. */
const dayText = (iso: string): string => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`

/**
 * ONE COMPLETE SET AT A TIME (R17 G-RATES2; the owner's decision of 14 Dec 2026, ADR-5 A12). The market's fresh reference day is a set only
 * when EVERY currency the set carries (SET_CURRENCIES) has a line that is: from one provider, never the synthetic walk; of one reference
 * date; observed at or before the instant (no look-ahead) and under four days old; and a positive figure. If any one fails, this is
 * null and every entry comes from the recorded set: a fresh dollar is never priced beside a recorded pound. One observation instant,
 * one label and one source text for all four, so the pair table (which refuses a cross of two sets, unchanged) reads them as one set.
 * The source text names the set in force and, like the recorded set's, no currency but the euro: every home reads it on its sheet.
 */
function freshSet(market: Market | null, at: number): { mids: Record<(typeof SET_CURRENCIES)[number], Ratio>; observedAt: number; label: 'observation' | 'fixture'; source: string } | null {
  if (!market) return null
  const mids = {} as Record<(typeof SET_CURRENCIES)[number], Ratio>
  let provider: string | null = null, observedAt: number | null = null
  for (const c of SET_CURRENCIES) {
    const t = market.get(`ecb:${c}INR`, 'reference')
    if (!t || t.provider === 'synthetic' || t.sourceTs === null || t.sourceTs > at || at - t.sourceTs > LIVE_FOR_MS) return null
    if (provider !== null && t.provider !== provider) return null
    if (observedAt !== null && new Date(t.sourceTs).toISOString().slice(0, 10) !== new Date(observedAt).toISOString().slice(0, 10)) return null
    let mid: Ratio
    try { mid = parseRatio(t.price) } catch { return null }
    if (mid.n <= 0n || mid.d <= 0n) return null
    mids[c] = mid
    provider = t.provider
    // one instant for the whole set: the latest of its lines (the poller writes one instant per reference date, so they are equal there)
    observedAt = observedAt === null ? t.sourceTs : Math.max(observedAt, t.sourceTs)
  }
  if (provider === null || observedAt === null) return null
  const live = provider === 'frankfurter'
  return {
    mids, observedAt, label: live ? 'observation' : 'fixture',
    source: live
      ? `European Central Bank euro foreign exchange reference rates of ${dayText(new Date(observedAt).toISOString().slice(0, 10))}, via Frankfurter (each figure as Frankfurter states it for that day; a rate that is not one of those figures is QED's own calculation from that one day's figures)`
      : `a test's reference rates (${provider})`,
  }
}

/** Rupees per one unit of each foreign currency the paper bank holds, as reference rates, at a decision time. */
export function referenceRates(market: Market | null, at: number): Map<Foreign, Rate> {
  const out = new Map<Foreign, Rate>()
  // R17 G-RATES (A12): the ONE recorded set in force at this instant; a superseded set prices nothing
  const set = recordedSetAt(at)
  for (const [c, v] of Object.entries(set.rates) as ['USD' | 'GBP' | 'EUR' | 'JPY', string][]) {
    out.set(c, makeRate({ base: `iso4217:${c}`, quote: INR_ID, kind: 'reference', mid: parseRatio(v), source: set.source, label: 'historical', observedAt: set.observedAt, validUntil: set.observedAt + RECORDED_FOR_MS }))
  }
  // R17 G-RATES2: a fresh reference day (via Frankfurter), or a test's, replaces the recorded set only WHOLE. Never a mix.
  const fresh = freshSet(market, at)
  if (fresh) for (const c of SET_CURRENCIES) {
    out.set(c, makeRate({ base: `iso4217:${c}`, quote: INR_ID, kind: 'reference', mid: fresh.mids[c], label: fresh.label, observedAt: fresh.observedAt, validUntil: fresh.observedAt + LIVE_FOR_MS, source: fresh.source }))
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
