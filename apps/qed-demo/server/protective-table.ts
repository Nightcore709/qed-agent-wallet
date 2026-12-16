/**
 * THE PROTECTIVE TABLE (R17 EXCHANGE, the brief's step 2; ADR-5 decision 9 and amendment A5, which overrides it).
 *
 * Every protective amount a household is held to, for each of the eleven currencies, in ONE table, reviewed like code: the figures
 * are literals below, not worked out when the module loads. Three things hold each figure to its rule:
 *   - protective-table.r17-exchange.test.ts recomputes every row from the table's own SET by the rule (ruleFigure, exact ratios),
 *     and from an independent oracle (protective-table.r17-exchange.py, Python fractions, inputs typed, nothing of the application
 *     read), and holds the set equal to the one in server/fx-rates.ts;
 *   - the same test holds each rupee figure equal to the constant at its site today (passkeys.ts, owner.ts, approvals.ts, ...);
 *   - protectiveDrift says which rows a moved reference would carry outside one rounding step (the band test, decision 9).
 *
 * THE RULE (A5), for a rupee figure R and a currency c, at the table's set:
 *   1. R in smallest units of c, exactly (shared/currency.ts exactMinor: both exponents read from ISO 4217 there).
 *   2. A LIMIT bounds what may be done (lower is tighter); a MINIMUM is what a figure must reach (higher is tighter). A FEE is a PRICE,
 *      not a protection (the lead's decision of 10 Dec, review m6): it rounds UP to the currency's smallest unit (O-28, the quantitative
 *      review's F5: BHD 0.202, HKD 4.21, AED 1.97, CNY and CNH 3.57; not two significant figures), and it takes NO synthetic tenth, so a dirham household pays about 102% of the rupee fee, not 111%. Rounding a fee up is a pricing
 *      decision the owner may revisit; the desk's "more than the fee" refusal uses the same figure.
 *   3. A currency whose rate is synthetic moves a further tenth TOWARD THE TIGHTER SIDE before rounding: off a limit (x 9/10), ON a
 *      minimum (A5; "a further tenth off", as first written, loosened every minimum); never a fee (2). "A tenth ON" is applied as x 10/9,
 *      the tighter reading (confirmed by the lead, 10 Dec): x 11/10 would give three figures lower: the least goal in CNY and in CNH
 *      7.90 (the table: 8.00) and the default floor in SGD 7,700.00 (7,800.00).
 *   4. The Hong Kong dollar is a band, 7.75 to 7.85 per US dollar, not a fixed peg (A3): a new use takes the edge that is tighter for
 *      it, 7.75 for a limit and 7.85 for a minimum or a fee. The recorded HKMA figure (7.8455) lies inside it and prices nothing here.
 *   5. Two significant figures toward the tighter side: down for a limit, up for a minimum, which is never below one smallest
 *      unit; a fee is rounded up to one smallest unit (2). The rupee's figure is the rupee figure itself (each has at most two significant figures).
 *
 * THE SET. Version 2 (R17 G-RATES, 14 Dec 2026) is at the European Central Bank's euro reference rates of 9 Dec 2026, the one pricing set since the owner's
 * decision on ADR-5 A12; it is never looser than version 1 (TABLE_2). Version 1 was computed at the set recorded before it (A3):
 * FBIL's rates of 18 Nov 2026, the dinar's peg, the Hong Kong dollar's band, and the four synthetic figures per US dollar. The
 * dirham is synthetic in the code today (3.6725); its peg as read (3.672 and 3.673, research file section 9) moves no row of this
 * table at either end (the oracle shows it), so recording the peg in step 3 changes its label only, and no row rises on it. A change
 * of set is a new table version; a row never rises from one version to the next (A12, its accepted part), and old versions are kept
 * for as long as a document names them.
 *
 * USE. A MINIMUM (and a fee) is the table's figure only (A5). A LIMIT is fixed when its document is made (fixedLimit): the smaller of
 * the table's figure and the set's conversion by the same rule, so it never rises within a version (the set of a version is its own;
 * a set that would give more is held to the row). With no reference recorded for the currency a limit is not stated and closes safe
 * (zero), as today. From document format 3 the limits a document was made under are carried in it with the table's version
 * (server/document-format3.ts) and the proof reads them there.
 * WHAT THIS CHANGES FOR WHAT EXISTS (review m3; tighter only): a request of format 1 or 2 that is not yet signed is held, WHEN IT IS
 * SIGNED, to the table: a passkey in its first day approves at most AED 350.00 (390.00 before), SGD 120.00 (130.00), CNY and CNH 640.00
 * (710.00) and HKD 830.00 (840.00); a signature already given keeps the limit recorded with it. A goal of AED 4.00 to 4.39, valid
 * before, can no longer be signed again (the least goal is AED 4.40): intended.
 *
 * ON-CHAIN CAPS. Each cap the wallet service carries from a rupee figure is a row; the figure a token carries is the smaller of its
 * row (in the token's own base units) and what the service carries from genesis today (chainCapRaw). Wiring them into the wallet
 * service (chain/rail) is the on-chain step's; nothing there reads this table yet.
 *
 * NOT ROWS YET, each named once (not looser: each keeps today's figure where it is): the routes' fees of payments abroad
 * (server/abroad.ts: paid from rupees only; for another home a route is built per deep market, A8); the China and Hong Kong desk's
 * order cap (shared/cnhk/rules.ts orderCapMinor, a count of each trade currency's minor units; A8 makes it a row per currency, which
 * waits for the floor lane's lines in server/cn-hk-desk.ts); the wallet's tranche MINIMUM (a shape bound, not a cap, carried rounded
 * DOWN today: chain/rail/policy.ts trancheBounds, for the on-chain step).
 */
import { AppError } from './core.ts'
import { CBB_PEG, FX_RECORDED, noRateReason, RECORDED_REFERENCES, referenceRates, SYNTHETIC_CROSSES } from './fx-rates.ts'
import { CHAIN_TOKENS, fromInr } from '../shared/chain-assets.ts'
import { type Currency, exactMinor, minorUnit, PAPER_CURRENCIES } from '../shared/currency.ts'
import { cmpRatio, invRatio, mulRatio, parseRatio, pow10, type Rate, type Ratio, ratio, roundRatio, showRatio } from '../shared/instrument.ts'

type Foreign = Exclude<Currency, 'INR'>
/** The words thresholdIn refused with when no reference is recorded: the same refusal, the same sentence. */
const noRateWords = (c: Currency): string => noRateReason(c) ?? `No recorded rate for ${c}.`
export type ProtectiveSide = 'limit' | 'minimum' | 'fee'

export const PROTECTIVE_ROWS = ['new-passkey-limit', 'step-up', 'password-free-day', 'new-payee-hold-above', 'chain-daily-cap', 'chain-earned-per-window', 'chain-earned-per-payer', 'chain-authority-base', 'chain-tranche-max', 'least-goal', 'least-bills-cap', 'default-floor', 'desk-fee'] as const
export type ProtectiveRowId = (typeof PROTECTIVE_ROWS)[number]
export const CHAIN_ROWS = ['chain-daily-cap', 'chain-earned-per-window', 'chain-earned-per-payer', 'chain-authority-base', 'chain-tranche-max'] as const
export type ChainRowId = (typeof CHAIN_ROWS)[number]
export type LimitRowId = 'new-passkey-limit' | 'step-up' | 'password-free-day' | 'new-payee-hold-above' | ChainRowId
export type MinimumRowId = 'least-goal' | 'least-bills-cap' | 'default-floor' | 'desk-fee'

/** The set a version's figures were computed at, entry by entry as server/fx-rates.ts holds it (strings, exactly as typed there). */
export interface ProtectiveSet {
  readonly name: string
  /**
   * Rupees for ONE unit of the set's four root entries (FX_RECORDED.rates, as typed there: a decimal, or an exact fraction "n/d" for the
   * European Central Bank's set). The field is named for the first set's publisher; the name is part of version 1's pinned text (tableText), so it stays.
   */
  readonly fbilRupeesPerUnit: Readonly<Record<'USD' | 'GBP' | 'EUR' | 'JPY', string>>
  /** US dollars for ONE dinar: the Central Bank of Bahrain's fixed peg (CBB_PEG). */
  readonly usdPerBhd: string
  /** Units of each currency crossed through the US dollar, per dollar; a currency with no reference recorded is absent. */
  readonly perUsd: Readonly<Partial<Record<'AED' | 'SGD' | 'CNY' | 'CNH' | 'HKD', string>>>
  /**
   * Rupees for ONE unit of a currency recorded directly as a rupee rate (fx-rates.ts RecordedReference state 'recorded', the shape
   * FBIL's is in); it takes the place of the cross. None ships today: a test records one, and the record of a later one goes here.
   */
  readonly rupeesPerUnit?: Readonly<Partial<Record<'CNY' | 'CNH' | 'HKD', string>>>
  /** The currencies whose rate the code labels synthetic. */
  readonly synthetic: readonly Currency[]
  /** The Hong Kong dollar's band (ADR-5 A3), Hong Kong dollars per US dollar: the edge a limit takes and the edge a minimum takes. */
  readonly hkdBand: Readonly<{ limit: string; minimum: string }>
}

export interface ProtectiveRow {
  readonly id: ProtectiveRowId
  readonly side: ProtectiveSide
  /** The rupee household's figure, in paise. */
  readonly inr: bigint
  /** Where that figure lives in the code today. */
  readonly where: string
  /** Each currency's figure, in its own smallest units (whole yen, cents, thousandths of a dinar). */
  readonly figures: Readonly<Record<Currency, bigint>>
}
export interface ProtectiveTable { readonly version: number; readonly madeOn: string; readonly set: ProtectiveSet; readonly rows: Readonly<Record<ProtectiveRowId, ProtectiveRow>> }

/**
 * ADR-5 A3 (accepted 10 Dec 2026): the Hong Kong dollar is held in a band of 7.75 to 7.85 per US dollar. VERIFIED (read by the lead on
 * 10 Dec 2026): the HKMA's page "How Does the LERS Work?" (https://www.hkma.gov.hk/eng/key-functions/money/linked-exchange-rate-system/
 * how-does-the-lers-work/, last revised 22 Oct 2025) states the strong-side convertibility undertaking at HK$7.75 and the weak-side at
 * HK$7.85 per US dollar.
 */
export const HKD_BAND = { limit: '7.75', minimum: '7.85' } as const

const RECORDED_18_NOV: ProtectiveSet = {
  name: 'the recorded set of server/fx-rates.ts: FBIL\'s reference rates of 18 Nov 2026, the Central Bank of Bahrain\'s peg, the Hong Kong dollar\'s band (ADR-5 A3) and the synthetic figures per US dollar for AED, SGD, CNY and CNH',
  fbilRupeesPerUnit: { USD: '93.3558', GBP: '123.1363', EUR: '102.4994', JPY: '0.586' },
  usdPerBhd: '2.659',
  perUsd: { AED: '3.6725', SGD: '1.30', CNY: '6.65', CNH: '6.66', HKD: '7.8455' },
  synthetic: ['AED', 'SGD', 'CNY', 'CNH'],
  hkdBand: HKD_BAND,
}

type Figures = Record<Currency, bigint>
const row = (id: ProtectiveRowId, side: ProtectiveSide, where: string, figures: Figures): ProtectiveRow => Object.freeze({ id, side, inr: figures.INR, where, figures: Object.freeze(figures) })

/**
 * R17 G-RATES (ADR-5 A12; the owner's decision of 14 Dec 2026): the European Central Bank's euro reference rates of 9 Dec 2026 are the one pricing set.
 * Rupees per unit are exact fractions of two entries of the one file (server/fx-rates.ts EURO_REF_RECORDED). Everything else is as before.
 */
const RECORDED_9_DEC: ProtectiveSet = {
  name: 'the recorded set of server/fx-rates.ts: the European Central Bank\'s euro reference rates of 9 Dec 2026 (each figure an exact fraction of two entries of the one file), the Central Bank of Bahrain\'s peg, the Hong Kong dollar\'s band (ADR-5 A3) and the synthetic figures per US dollar for AED, SGD, CNY and CNH',
  fbilRupeesPerUnit: { USD: '1006385/10880', GBP: '1006385/8339', EUR: '100.6385', JPY: '1006385/1753800' },
  usdPerBhd: '2.659',
  perUsd: { AED: '3.6725', SGD: '1.30', CNY: '6.65', CNH: '6.66', HKD: '7.8455' },
  synthetic: ['AED', 'SGD', 'CNY', 'CNH'],
  hkdBand: HKD_BAND,
}

/** Version 1, made 10 Dec 2026 at the recorded set of 18 Nov 2026. Each figure is the oracle's (protective-table.r17-exchange.20261210.json). */
const TABLE_1: ProtectiveTable = Object.freeze({
  version: 1,
  madeOn: '2026-12-10',
  set: RECORDED_18_NOV,
  rows: Object.freeze({
    'new-passkey-limit': row('new-passkey-limit', 'limit', 'server/passkeys.ts NEW_PASSKEY_LIMIT_PAISE: the most a passkey in its first 24 hours may approve', { INR: 1_000_000n, USD: 10_000n, EUR: 9_700n, GBP: 8_100n, AED: 35_000n, SGD: 12_000n, JPY: 17_000n, BHD: 40_000n, CNY: 64_000n, CNH: 64_000n, HKD: 83_000n }),
    'step-up': row('step-up', 'limit', 'server/owner.ts STEP_UP_PAISE: an order or payment of this size or more asks for the password', { INR: 1_000_000n, USD: 10_000n, EUR: 9_700n, GBP: 8_100n, AED: 35_000n, SGD: 12_000n, JPY: 17_000n, BHD: 40_000n, CNY: 64_000n, CNH: 64_000n, HKD: 83_000n }),
    'password-free-day': row('password-free-day', 'limit', 'server/approvals.ts PASSWORD_FREE_PAISE_PER_DAY: what a session may approve without the password in any 24 hours', { INR: 1_000_000n, USD: 10_000n, EUR: 9_700n, GBP: 8_100n, AED: 35_000n, SGD: 12_000n, JPY: 17_000n, BHD: 40_000n, CNY: 64_000n, CNH: 64_000n, HKD: 83_000n }),
    'new-payee-hold-above': row('new-payee-hold-above', 'limit', 'server/new-payee.ts DEFAULT_HOLD_ABOVE: a payment to a new payee above this waits (the opening figure)', { INR: 1_000_000n, USD: 10_000n, EUR: 9_700n, GBP: 8_100n, AED: 35_000n, SGD: 12_000n, JPY: 17_000n, BHD: 40_000n, CNY: 64_000n, CNH: 64_000n, HKD: 83_000n }),
    'chain-daily-cap': row('chain-daily-cap', 'limit', 'chain/rail/config.ts workspaceDailyCapINR (its default): the vault\'s daily cap', { INR: 1_000_000n, USD: 10_000n, EUR: 9_700n, GBP: 8_100n, AED: 35_000n, SGD: 12_000n, JPY: 17_000n, BHD: 40_000n, CNY: 64_000n, CNH: 64_000n, HKD: 83_000n }),
    'chain-earned-per-window': row('chain-earned-per-window', 'limit', 'chain/rail/config.ts authorityEarnedCap.perWindow (its default): earned authority in one window', { INR: 100_000n, USD: 1_000n, EUR: 970n, GBP: 810n, AED: 3_500n, SGD: 1_200n, JPY: 1_700n, BHD: 4_000n, CNY: 6_400n, CNH: 6_400n, HKD: 8_300n }),
    'chain-earned-per-payer': row('chain-earned-per-payer', 'limit', 'chain/rail/config.ts authorityEarnedCap.perPayer (its default): earned authority from one payer', { INR: 25_000n, USD: 260n, EUR: 240n, GBP: 200n, AED: 880n, SGD: 310n, JPY: 420n, BHD: 1_000n, CNY: 1_600n, CNH: 1_600n, HKD: 2_000n }),
    'chain-authority-base': row('chain-authority-base', 'limit', 'chain/rail/host.ts the authority budget\'s base (10.00 tINR)', { INR: 1_000n, USD: 10n, EUR: 9n, GBP: 8n, AED: 35n, SGD: 12n, JPY: 17n, BHD: 40n, CNY: 64n, CNH: 64n, HKD: 83n }),
    'chain-tranche-max': row('chain-tranche-max', 'limit', 'chain/rail/policy.ts trancheBounds max: the largest tranche of the treasury policy', { INR: 200_000n, USD: 2_100n, EUR: 1_900n, GBP: 1_600n, AED: 7_000n, SGD: 2_500n, JPY: 3_400n, BHD: 8_000n, CNY: 12_000n, CNH: 12_000n, HKD: 16_000n }),
    'least-goal': row('least-goal', 'minimum', 'server/goals.ts parseGoal: the least amount a goal may be for', { INR: 10_000n, USD: 110n, EUR: 98n, GBP: 82n, AED: 440n, SGD: 160n, JPY: 180n, BHD: 410n, CNY: 800n, CNH: 800n, HKD: 850n }),
    'least-bills-cap': row('least-bills-cap', 'minimum', 'server/programs.ts the bills instruction: the least cap for one bill', { INR: 100n, USD: 2n, EUR: 1n, GBP: 1n, AED: 5n, SGD: 2n, JPY: 2n, BHD: 5n, CNY: 8n, CNH: 8n, HKD: 9n }),
    'default-floor': row('default-floor', 'minimum', 'server/household.ts DEFAULT_PROFILE.line: the floor a new household starts with (rounded UP: the lead\'s finding of 10 Dec)', { INR: 50_000_000n, USD: 540_000n, EUR: 490_000n, GBP: 410_000n, AED: 2_200_000n, SGD: 780_000n, JPY: 860_000n, BHD: 2_100_000n, CNY: 4_000_000n, CNH: 4_000_000n, HKD: 4_300_000n }),
    'desk-fee': row('desk-fee', 'fee', 'server/fx.ts DESK.feeMinor: the paper desk\'s fee for one conversion, and its "more than the fee" refusal', { INR: 5_000n, USD: 54n, EUR: 49n, GBP: 41n, AED: 197n, SGD: 70n, JPY: 86n, BHD: 202n, CNY: 357n, CNH: 357n, HKD: 421n }),
  }),
})

/**
 * Version 2, made 14 Dec 2026 at the European Central Bank's set of 9 Dec 2026 (R17 G-RATES). NEVER LOOSER THAN VERSION 1 (A12: "no row of the protective
 * table rises on a change of set"): a LIMIT is the smaller of version 1's figure and the rule at the new set; a MINIMUM is the larger; the
 * FEE, a price, is the rule at the new set, which is higher than version 1's in every currency (the rupee is dearer in this set).
 *   What moved, all toward the tighter side: the least goal (EUR 0.98 to 1.00, GBP 0.82 to 0.83, AED 4.40 to 4.50, CNH 8.00 to 8.10), the
 *   least cap for one bill (CNH 0.08 to 0.09), the floor a NEW household starts with (USD 5,400 to 5,500, EUR 4,900 to 5,000, GBP 4,100
 *   to 4,200, AED 22,000 to 23,000, SGD 7,800 to 7,900, JPY 8,600 to 8,800, CNH 40,000 to 41,000) and the desk's fee in every currency
 *   but the rupee (USD 0.54 to 0.55, EUR 0.49 to 0.50, GBP 0.41 to 0.42, AED 1.97 to 1.99, SGD 0.70 to 0.71, JPY 86 to 88, BHD 0.202 to
 *   0.204, CNY 3.57 to 3.60, CNH 3.57 to 3.61, HKD 4.21 to 4.25).
 *   What the rule would have RAISED and is HELD at version 1's figure: the five 10,000-rupee limits and earned-per-window in EUR (97.00,
 *   not 99.00) and GBP (81.00, not 82.00); earned-per-payer in USD, AED and JPY; the largest tranche in AED and BHD. protectiveDrift
 *   does not call a limit held this way "too tight".
 * No rupee figure moves. protective-table-v2.r17-grates.test.ts recomputes every figure by this rule and from its own oracle.
 */
const TABLE_2: ProtectiveTable = Object.freeze({
  version: 2,
  madeOn: '2026-12-14',
  set: RECORDED_9_DEC,
  rows: Object.freeze({
    ...TABLE_1.rows,
    'least-goal': row('least-goal', 'minimum', TABLE_1.rows['least-goal'].where, { INR: 10_000n, USD: 110n, EUR: 100n, GBP: 83n, AED: 450n, SGD: 160n, JPY: 180n, BHD: 410n, CNY: 800n, CNH: 810n, HKD: 850n }),
    'least-bills-cap': row('least-bills-cap', 'minimum', TABLE_1.rows['least-bills-cap'].where, { INR: 100n, USD: 2n, EUR: 1n, GBP: 1n, AED: 5n, SGD: 2n, JPY: 2n, BHD: 5n, CNY: 8n, CNH: 9n, HKD: 9n }),
    'default-floor': row('default-floor', 'minimum', TABLE_1.rows['default-floor'].where, { INR: 50_000_000n, USD: 550_000n, EUR: 500_000n, GBP: 420_000n, AED: 2_300_000n, SGD: 790_000n, JPY: 880_000n, BHD: 2_100_000n, CNY: 4_000_000n, CNH: 4_100_000n, HKD: 4_300_000n }),
    'desk-fee': row('desk-fee', 'fee', TABLE_1.rows['desk-fee'].where, { INR: 5_000n, USD: 55n, EUR: 50n, GBP: 42n, AED: 199n, SGD: 71n, JPY: 88n, BHD: 204n, CNY: 360n, CNH: 361n, HKD: 425n }),
  }),
})

/**
 * The canonical text of a table: its version, date, set and every row's side, rupee figure and figures, in a fixed order. The test pins
 * each version's SHA-256 (review m5), so a version cannot be edited in place: a change of any figure is a new version.
 */
export function tableText(t: ProtectiveTable): string {
  return JSON.stringify({ version: t.version, madeOn: t.madeOn, set: t.set, rows: PROTECTIVE_ROWS.map((id) => [id, t.rows[id].side, t.rows[id].inr.toString(), PAPER_CURRENCIES.map((c) => t.rows[id].figures[c].toString())]) })
}

/** THE closed list of table versions this build reads. A document names its version; one not listed is refused by name. */
export const PROTECTIVE_TABLES: Readonly<Record<number, ProtectiveTable>> = Object.freeze({ 1: TABLE_1, 2: TABLE_2 })
/** The version every document made by this build is made under. A document made under version 1 keeps the limits it carries (document-format3.ts). */
export const PROTECTIVE_TABLE_VERSION = 2

/** A table by version, or a refusal naming the version. */
export function protectiveTable(version: number): ProtectiveTable {
  const t = typeof version === 'number' && Number.isSafeInteger(version) && Object.hasOwn(PROTECTIVE_TABLES, version) ? PROTECTIVE_TABLES[version] : undefined
  if (!t) throw new AppError(422, 'protective_table_unknown', `This build has no protective table of version ${JSON.stringify(version) ?? String(version)} (it has ${Object.keys(PROTECTIVE_TABLES).join(', ')}).`)
  return t
}
/** A row's figure in the table, in smallest units of `c`: a minimum's and a fee's figure is this (A5: "a minimum uses the table only"). */
export const protectiveMinor = (id: ProtectiveRowId, c: Currency, version = PROTECTIVE_TABLE_VERSION): bigint => protectiveTable(version).rows[id].figures[c]
/** The same as a number, for the sites that count in numbers. */
export const protectiveFigure = (id: ProtectiveRowId, c: Currency, version = PROTECTIVE_TABLE_VERSION): number => Number(protectiveMinor(id, c, version))

// ------------------------------------------------------------------------------------------------ the rule

/** Two significant figures of a count of smallest units, toward `toward`, and the step there (a minimum is never below one unit). */
function twoSf(x: Ratio, toward: 'down' | 'up'): { figure: bigint; step: bigint } {
  const whole = roundRatio(x, 'floor')
  const step = pow10(Math.max(0, (whole > 0n ? whole : 1n).toString().length - 2))
  if (whole < 1n) return { figure: toward === 'up' ? 1n : 0n, step }
  return { figure: roundRatio(mulRatio(x, ratio(1n, step)), toward === 'down' ? 'floor' : 'ceil') * step, step }
}

/** Rupees for ONE unit of `c` in a set, at the edge a use takes (the Hong Kong dollar's band); null when the set records none for it. */
function rupeesPerInSet(set: ProtectiveSet, c: Currency, use: 'limit' | 'minimum'): Ratio | null {
  if (c === 'INR') return ratio(1n)
  if (c === 'USD' || c === 'EUR' || c === 'GBP' || c === 'JPY') return parseRatio(set.fbilRupeesPerUnit[c])
  const usd = parseRatio(set.fbilRupeesPerUnit.USD)
  if (c === 'BHD') return mulRatio(usd, parseRatio(set.usdPerBhd))
  // a rate recorded directly in rupees is used as it is (never crossed with the dollar's, so two sets never mix); a limit made from it
  // is still no higher than the row (fixedLimit), and a minimum is the table's only
  const direct = c === 'CNY' || c === 'CNH' || c === 'HKD' ? set.rupeesPerUnit?.[c] : undefined
  if (direct !== undefined) return parseRatio(direct)
  const per = set.perUsd[c]
  if (per === undefined) return null
  return mulRatio(usd, invRatio(parseRatio(c === 'HKD' ? set.hkdBand[use] : per)))
}

/** The rule at one rupee figure, given rupees per unit of `c` (at the edge the side takes) and whether its rate is synthetic. */
function ruleAt(rupeesPer: Ratio, synthetic: boolean, side: ProtectiveSide, inr: bigint, c: Currency): { figure: bigint; step: bigint } {
  if (c === 'INR') return { figure: inr, step: twoSf(ratio(inr), 'down').step }
  let x = exactMinor(inr, 'INR', c, invRatio(rupeesPer))
  // a tenth toward the tighter side for a synthetic rate: off a limit, ON a minimum; never on a fee, which is a price (the lead's m6)
  if (side === 'fee') { const up = roundRatio(x, 'ceil'); return { figure: up < 1n ? 1n : up, step: 1n } } // O-28 (F5): a price, up to the smallest unit and no further
  if (synthetic) x = mulRatio(x, side === 'limit' ? ratio(9n, 10n) : ratio(10n, 9n))
  return twoSf(x, side === 'limit' ? 'down' : 'up')
}
const useOf = (side: ProtectiveSide): 'limit' | 'minimum' => (side === 'limit' ? 'limit' : 'minimum')
function ruleOrNull(set: ProtectiveSet, side: ProtectiveSide, inr: bigint, c: Currency): { figure: bigint; step: bigint } | null {
  const per = rupeesPerInSet(set, c, useOf(side))
  return per === null ? null : ruleAt(per, set.synthetic.includes(c), side, inr, c)
}
/** A5's rule for one rupee figure in one currency, at a set: the figure, and the rounding step it was rounded to. */
export function ruleFigure(set: ProtectiveSet, side: ProtectiveSide, inr: bigint, c: Currency): { figure: bigint; step: bigint } {
  const r = ruleOrNull(set, side, inr, c)
  if (r === null) throw new AppError(409, 'no_rate', noRateWords(c))
  return r
}

// ------------------------------------------------------------------------------------------------ the set in force

/** The recorded set as server/fx-rates.ts holds it NOW (a test may have removed a currency's record), with the band of ADR-5 A3. */
export function recordedProtectiveSet(): ProtectiveSet {
  const perUsd: Partial<Record<'AED' | 'SGD' | 'CNY' | 'CNH' | 'HKD', string>> = { AED: SYNTHETIC_CROSSES.AED.perUsd, SGD: SYNTHETIC_CROSSES.SGD.perUsd }
  const rupeesPerUnit: Partial<Record<'CNY' | 'CNH' | 'HKD', string>> = {}
  for (const c of ['CNY', 'CNH', 'HKD'] as const) {
    const r = RECORDED_REFERENCES[c]
    if (r.state === 'cross' || r.state === 'synthetic') perUsd[c] = r.perUsd
    else if (r.state === 'recorded') rupeesPerUnit[c] = r.mid
  }
  const synthetic = [...referenceRates(null, FX_RECORDED.observedAt).entries()].filter(([, r]) => r.label === 'synthetic').map(([c]) => c as Currency)
  return { name: 'the recorded set in force', fbilRupeesPerUnit: { ...FX_RECORDED.rates }, usdPerBhd: CBB_PEG.usdPerBhd, perUsd, rupeesPerUnit, synthetic, hkdBand: HKD_BAND }
}
/** Whether two sets are the same entries (their names aside). */
export function sameSet(a: ProtectiveSet, b: ProtectiveSet): boolean {
  const key = (s: ProtectiveSet): string => JSON.stringify([s.fbilRupeesPerUnit.USD, s.fbilRupeesPerUnit.GBP, s.fbilRupeesPerUnit.EUR, s.fbilRupeesPerUnit.JPY, s.usdPerBhd, (['AED', 'SGD', 'CNY', 'CNH', 'HKD'] as const).map((c) => s.perUsd[c] ?? null), (['CNY', 'CNH', 'HKD'] as const).map((c) => s.rupeesPerUnit?.[c] ?? null), [...s.synthetic].sort(), s.hkdBand.limit, s.hkdBand.minimum])
  return key(a) === key(b)
}

/**
 * A5: the LIMIT a document is made under, fixed at that moment: the smaller of the table's figure and the set's conversion by the same
 * rule (two significant figures down, the synthetic tenth, the band's edge), so it is never above the row and cannot rise within a
 * version. Not stated (zero: it closes safe, as newPasskeyLimit did) when the set records no reference for the currency.
 */
export function fixedLimit(id: LimitRowId, c: Currency, set: ProtectiveSet = recordedProtectiveSet(), version = PROTECTIVE_TABLE_VERSION): { minor: bigint; stated: boolean } {
  const r = protectiveTable(version).rows[id]
  if (c === 'INR') return { minor: r.inr, stated: true }
  const conv = ruleOrNull(set, 'limit', r.inr, c)
  if (conv === null) return { minor: 0n, stated: false }
  return { minor: conv.figure < r.figures[c] ? conv.figure : r.figures[c], stated: true }
}
/**
 * The same as a number, for a site that refused before when no reference was recorded (thresholdIn threw): it still refuses, in the
 * same words, rather than going ahead under a limit that cannot be stated.
 */
export function limitIn(id: LimitRowId, c: Currency): number {
  const l = fixedLimit(id, c)
  if (!l.stated) throw new AppError(409, 'no_rate', noRateWords(c))
  return Number(l.minor)
}

// ------------------------------------------------------------------------------------------------ the band test (drift)

/** `below`: a minimum or a fee is now worth less than its rupee figure (`exact`: its exact value at `refs`, in smallest units, as a fraction); `band`: outside one step of the rule. */
export interface Drift { row: ProtectiveRowId; currency: Currency; figure: bigint; rule: bigint; step: bigint; why: 'band' | 'below'; exact?: string }
/**
 * Decision 9's band test, for the readiness page and the test, at `refs` (the references in use now). ASYMMETRIC (the lead's decision
 * on the quantitative review, 10 Dec):
 *   - a LIMIT is flagged when its figure lies more than ONE rounding step from what the rule gives, in either direction. One step is
 *     tolerated because a limit is never used as it stands: fixedLimit takes the smaller of the row and the conversion at use;
 *   - a MINIMUM or a FEE uses the table only, so it is flagged as soon as its figure falls BELOW its exact value (the rupee figure
 *     converted exactly at `refs`, at the band's edge for the Hong Kong dollar, without the synthetic tenth), and also when it lies more
 *     than one step ABOVE the rule (too tight).
 * At the table's own set nothing drifts; a reference that moves far enough (a new set, or a live dollar) carries rows out, and the table
 * then needs a new version. A currency with no usable reference in `refs` is not judged here.
 */
export function protectiveDrift(refs: ReadonlyMap<Foreign, Rate>, version = PROTECTIVE_TABLE_VERSION): Drift[] {
  const t = protectiveTable(version), out: Drift[] = []
  const usd = refs.get('USD')
  for (const id of PROTECTIVE_ROWS) {
    const r = t.rows[id]
    for (const c of PAPER_CURRENCIES) {
      if (c === 'INR') continue
      const ref = refs.get(c as Foreign)
      if (!ref) continue
      const per = c === 'HKD' ? (usd ? mulRatio(usd.mid, invRatio(parseRatio(t.set.hkdBand[useOf(r.side)]))) : null) : ref.mid
      if (per === null) continue
      const { figure: rule, step } = ruleAt(per, ref.label === 'synthetic', r.side, r.inr, c)
      const f = r.figures[c]
      // a limit the rule would have raised, held at the earlier version's figure (A12: no row rises on a change of set), is not "too tight": it is held on purpose
      const held = version > 1 && Object.hasOwn(PROTECTIVE_TABLES, version - 1) && PROTECTIVE_TABLES[version - 1]!.rows[id].figures[c] === f
      if (r.side === 'limit') { if (f > rule + step || (f + step < rule && !held)) out.push({ row: id, currency: c, figure: f, rule, step, why: 'band' }); continue }
      const exact = exactMinor(r.inr, 'INR', c, invRatio(per))
      if (cmpRatio(ratio(f), exact) < 0) out.push({ row: id, currency: c, figure: f, rule, step, why: 'below', exact: showRatio(exact) })
      else if (f > rule + step) out.push({ row: id, currency: c, figure: f, rule, step, why: 'band' })
    }
  }
  return out
}

/** The band test at the recorded references of server/fx-rates.ts at `at` (the readiness page: it has no market). */
export const recordedDrift = (at: number): Drift[] => protectiveDrift(referenceRates(null, at))
/** The readiness page's line (decision 9), in plain words: no provider, host or tool is named. */
export function driftWords(drift: readonly Drift[], version = PROTECTIVE_TABLE_VERSION): string {
  const t = protectiveTable(version)
  if (!drift.length) return `Every protective amount (table version ${version}, worked out on ${t.madeOn} at the recorded reference rates) is within its band at today's reference rates.`
  const names = [...new Set(drift.map((d) => `${d.row.replace(/-/g, ' ')} in ${d.currency}`))]
  return `${drift.length === 1 ? 'One protective amount has' : `${drift.length} protective amounts have`} drifted outside its band at today's reference rates (${names.slice(0, 6).join('; ')}${names.length > 6 ? '; and more' : ''}): a new version of the table is needed before it is used again.`
}

// ------------------------------------------------------------------------------------------------ on-chain caps

/** A5: the figure a token carries for a cap, in the token's own base units: the smaller of its row and today's carry from genesis. */
export function chainCapRaw(id: ChainRowId, c: Currency, version = PROTECTIVE_TABLE_VERSION): bigint {
  const r = protectiveTable(version).rows[id]
  const rowRaw = r.figures[c] * pow10(CHAIN_TOKENS[c].decimals - minorUnit(c))
  const carry = fromInr(r.inr, c)
  return rowRaw < carry ? rowRaw : carry
}
