/**
 * The currencies the paper bank holds (R13: "every amount carries its currency and that currency's ISO 4217 minor-unit
 * precision"), as amounts of shared/instrument.ts: an integer count of the currency's minor unit with the exponent it was
 * counted at. Each minor unit is read from ISO 4217 List One (published 2026-09-17, embedded in instrument.ts), never
 * typed here: INR 2, USD 2, JPY 0, BHD 3. Two currencies are never added; a conversion is always explicit (server/fx.ts).
 *
 * The chain's test tokens keep their own decimals (tINR 2, tUSD 6, tEUR 6, tETH 18, from instrument.ts's fixtures): they
 * are labelled fixtures on a local chain, not currencies and not money.
 *
 * Text for a reader is written here, on the server's side, in the household's locale (en-IN by default): rupees with
 * their sign, every other currency with its ISO code so that "$" is never ambiguous, and the minus sign as U+2212 as the
 * wallet's own copy writes it.
 */
import { type Amount, addAmounts, amount, amountFromDecimal, CONVENTION_CURRENCIES, exactWorth, type FiatInstrument, formatAmount, invRatio, iso4217Entries, MoneyError, type Rate, type Ratio, roundRatio, type RoundingMode, testTokenFixtures, toDecimalString } from './instrument.ts'

/**
 * Rupees first, then the foreign currencies the paper bank holds beside them. R15 adds the onshore renminbi (CNY), the
 * offshore renminbi (CNH) and the Hong Kong dollar (HKD). CNY and HKD are ISO 4217 currencies. CNH is not: it is the market
 * convention for renminbi deliverable offshore, held as its own money (instrument id `convention:CNH`, instrument.ts
 * CONVENTION_CURRENCIES), never added to, converted into or priced from CNY.
 */
export const PAPER_CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'JPY', 'BHD', 'CNY', 'CNH', 'HKD'] as const
export type Currency = (typeof PAPER_CURRENCIES)[number]
export const FOREIGN_CURRENCIES: readonly Currency[] = PAPER_CURRENCIES.filter((c) => c !== 'INR')

export const CURRENCY_NAMES: Readonly<Record<Currency, string>> = {
  INR: 'Indian rupee', USD: 'US dollar', EUR: 'Euro', GBP: 'Pound sterling', AED: 'UAE dirham', SGD: 'Singapore dollar', JPY: 'Japanese yen', BHD: 'Bahraini dinar',
  CNY: 'Chinese renminbi, onshore (CNY)', CNH: 'Chinese renminbi, offshore (CNH)', HKD: 'Hong Kong dollar',
}

/** The name with its code, once: "US dollar (USD)", "Chinese renminbi, offshore (CNH)". */
export const nameWithCode = (c: Currency): string => (CURRENCY_NAMES[c].endsWith(`(${c})`) ? CURRENCY_NAMES[c] : `${CURRENCY_NAMES[c]} (${c})`)
/** The name without its code, for a screen that writes the code after it: "Chinese renminbi, offshore", "US dollar". */
export const plainName = (c: Currency): string => CURRENCY_NAMES[c].replace(new RegExp(` \\(${c}\\)$`), '')
/** The name in the plural, for an account's label: "US dollars"; a name that ends in its code is left as it is. */
export const pluralName = (c: Currency): string => (CURRENCY_NAMES[c].endsWith(')') ? CURRENCY_NAMES[c] : `${CURRENCY_NAMES[c]}s`)

export const isPaperCurrency = (c: unknown): c is Currency => typeof c === 'string' && (PAPER_CURRENCIES as readonly string[]).includes(c)

const LIST_ONE = new Map(iso4217Entries().map((e) => [e.code, e]))

/** The currency's minor unit from ISO 4217 List One (CNH: that of CNY, by reference); refused for an unknown code and for one with no minor unit (gold, XAU). */
export function minorUnit(code: string): number {
  if (Object.hasOwn(CONVENTION_CURRENCIES, code)) return minorUnit(CONVENTION_CURRENCIES[code]!.minorUnitFrom)
  const e = LIST_ONE.get(code)
  if (!e) throw new MoneyError('unknown-instrument', `${code} is not in ISO 4217 List One`)
  if (e.minorUnit === null) throw new MoneyError('no-minor-unit', `${code} has no minor unit in ISO 4217 List One, so no amount of it is booked`)
  return e.minorUnit
}

/** True for a currency the paper bank holds that is a market convention, not an ISO 4217 code (CNH). */
export const isConvention = (code: string): boolean => Object.hasOwn(CONVENTION_CURRENCIES, code)
/** The instrument id of a currency: "iso4217:USD", and "convention:CNH" for the offshore renminbi, which is not ISO. */
export const instrumentIdOf = (code: Currency): string => (isConvention(code) ? `convention:${code}` : `iso4217:${code}`)
/** The paper-bank currency an instrument id names, or null: the reverse of instrumentIdOf, never a slice of the text. */
export function currencyOfInstrumentId(id: string): Currency | null {
  const m = /^(iso4217|convention):([A-Z]{3})$/.exec(id)
  if (!m || !isPaperCurrency(m[2]) || instrumentIdOf(m[2]) !== id) return null
  return m[2]
}

const instruments = new Map<string, FiatInstrument>()
/** The instrument of a currency the paper bank holds: ISO 4217's for CNY and the rest, CNH's own convention record. */
export function currencyInstrument(code: string): FiatInstrument {
  if (!isPaperCurrency(code)) throw new MoneyError('unknown-instrument', `${code} is not a currency the paper bank holds`)
  let i = instruments.get(code)
  if (!i && isConvention(code)) {
    i = Object.freeze({ kind: 'fiat', id: instrumentIdOf(code), code, numeric: '', fund: false, exponent: minorUnit(code), name: CURRENCY_NAMES[code], source: `Market convention, not ISO 4217: ${CONVENTION_CURRENCIES[code]!.note}` }) as FiatInstrument
    instruments.set(code, i)
  }
  if (!i) {
    const e = LIST_ONE.get(code)!
    i = Object.freeze({ kind: 'fiat', id: `iso4217:${code}`, code, numeric: e.numeric, fund: e.fund, exponent: minorUnit(code), name: CURRENCY_NAMES[code], source: 'ISO 4217 List One (SIX), published 2026-09-17' }) as FiatInstrument
    instruments.set(code, i)
  }
  return i
}

/** An amount of a paper-bank currency: minor units as a bigint, a safe integer, or canonical integer text. */
export function money(code: string, minor: bigint | number | string): Amount {
  const inst = currencyInstrument(code)
  if (typeof minor === 'string') {
    if (!/^-?(0|[1-9]\d{0,77})$/.test(minor)) throw new MoneyError('not-an-integer', `minor units must be integer text: ${JSON.stringify(minor)}`)
    return amount(inst, BigInt(minor))
  }
  return amount(inst, minor)
}

/** Read machine text ("1234.56", "1.234"); more decimal places than the currency has are refused unless a rounding rule is named. */
export const moneyFromDecimal = (code: string, text: string, rounding?: RoundingMode): Amount => amountFromDecimal(currencyInstrument(code), text, rounding)

/** "USD" for an amount of iso4217:USD, "CNH" for one of convention:CNH. */
export function codeOf(a: Amount): Currency {
  const code = currencyOfInstrumentId(a.instrument)
  if (!code) throw new MoneyError('unknown-instrument', `${a.instrument} is not a currency the paper bank holds`)
  return code
}

/** a + b in one currency; two currencies are refused, as instrument.ts refuses them. */
export const addMoney = (a: Amount, b: Amount): Amount => addAmounts(a, b)

/** Canonical machine text at the currency's own precision ("1.234" for BHD, "1500" for JPY). */
export const plainMoney = (a: Amount): string => toDecimalString(a)

// ------------------------------------------------------------------------------------------------ one currency's money in another's

/**
 * What stands between two currencies: a bare ratio (whole units of the target for ONE whole unit of the source: a desk's stated
 * rate, a cross of two references), or a dated rate between the two, quoted either way round (its own base and quote decide
 * the direction, and its mid is used).
 */
export type Between = Ratio | Pick<Rate, 'base' | 'quote' | 'mid'>
function perUnit(from: string, to: string, rate: Between): Ratio {
  if (!('mid' in rate)) return rate
  const f = currencyInstrument(from).id, t = currencyInstrument(to).id
  if (rate.base === f && rate.quote === t) return rate.mid
  if (rate.base === t && rate.quote === f) return invRatio(rate.mid)
  throw new MoneyError('instrument-mismatch', `a ${rate.base}/${rate.quote} rate cannot convert ${from} into ${to}`)
}
/**
 * THE ONE TRANSLATION of money between two currencies of the paper bank (R17, ADR-5 decision 1), for a caller that holds a rate it
 * may use (it has asked server/fx-rates.ts rateProblem, or the figure is a desk's own stated rate): `minor` smallest units of
 * `from`, in smallest units of `to`, exactly. Both currencies' decimal places are read HERE, from ISO 4217 (minorUnit, through
 * the currency's instrument): a caller never states an exponent, so none can assume hundredths. The arithmetic is
 * shared/instrument.ts exactWorth, the same line convert() runs. A dated rate for another pair is refused, never applied.
 */
export function exactMinor(minor: bigint, from: string, to: string, rate: Between): Ratio {
  return exactWorth(minor, perUnit(from, to, rate), currencyInstrument(from), currencyInstrument(to))
}
/**
 * exactMinor rounded to a whole smallest unit of `to`, the rounding NAMED at every site: 'floor' for what something is worth or
 * counts for and for a limit, 'ceil' for what a payment may cost and for a minimum. A half mode is for a figure that only
 * describes (an estimate, a derived cost), never where money is decided.
 */
export function convertMinor(minor: bigint, from: string, to: string, rate: Between, rounding: RoundingMode): bigint {
  return roundRatio(exactMinor(minor, from, to, rate), rounding)
}

/**
 * Text for a reader: "₹1,23,456.78", "USD 123,456.78", "JPY 123,456", "BHD 1.234". Each figure is grouped by its own currency's
 * convention (R17 G-FX, walk fault W-10): the lakh and crore grouping is the rupee's alone, every other currency is grouped in
 * thousands, as shared/home-money.ts formatMoney and the money field (src/lib/money-entry.ts) group it.
 */
export function moneyText(a: Amount, opts: { locale?: string; sign?: 'auto' | 'always' | 'exceptZero' } = {}): string {
  const code = codeOf(a)
  return formatAmount(a, currencyInstrument(code), { locale: opts.locale ?? (code === 'INR' ? 'en-IN' : 'en-GB'), display: code === 'INR' ? 'symbol' : 'code', sign: opts.sign ?? 'auto', typographicMinus: true })
    .replace(/ /g, ' ')
}

/** The test tokens' own decimals on the local chain, from instrument.ts's labelled fixtures (any addresses give the same). */
export const TEST_TOKEN_DECIMALS: Readonly<Record<'tINR' | 'tUSD' | 'tEUR' | 'tETH', number>> = (() => {
  const zero = '0x0000000000000000000000000000000000000001'
  const out: Record<string, number> = {}
  for (const t of testTokenFixtures('eip155:31337', { tINR: zero, tUSD: zero, tEUR: zero, tETH: zero })) out[t.symbol] = t.exponent
  return Object.freeze(out) as Record<'tINR' | 'tUSD' | 'tEUR' | 'tETH', number>
})()

// ------------------------------------------------------------------------------------------------ what a typed sign can mean

/**
 * QED never writes a yen or yuan sign (its own text writes "CNY 1,234.56", "CNH 1,234.56", "JPY 1,235"), but a person types
 * one. "¥" is the yen's and the yuan's; "$" is the US, Hong Kong and Singapore dollar's. Each written sign or word below
 * lists every paper-bank currency it can mean. A sign that names exactly one is that currency; a sign with several is
 * narrowed only by the currencies the household actually holds or uses, and is otherwise ambiguous and never guessed.
 */
const SIGN_MEANS: Readonly<Record<string, readonly Currency[]>> = {
  '¥': ['JPY', 'CNY', 'CNH'], '￥': ['JPY', 'CNY', 'CNH'], '元': ['CNY', 'CNH'], '圆': ['CNY', 'CNH'], '圓': ['CNY', 'CNH'],
  'rmb': ['CNY', 'CNH'], 'yuan': ['CNY', 'CNH'], 'renminbi': ['CNY', 'CNH'], 'kuai': ['CNY', 'CNH'],
  'cn¥': ['CNY'], 'cny': ['CNY'], 'cnh': ['CNH'], 'jp¥': ['JPY'], '円': ['JPY'], 'yen': ['JPY'], 'jpy': ['JPY'],
  '$': ['USD', 'HKD', 'SGD'], 'dollar': ['USD', 'HKD', 'SGD'], 'dollars': ['USD', 'HKD', 'SGD'], 'us$': ['USD'], 'usd': ['USD'], 'hk$': ['HKD'], 'hkd': ['HKD'], 's$': ['SGD'], 'sg$': ['SGD'], 'sgd': ['SGD'],
  '₹': ['INR'], 'rs': ['INR'], 'rs.': ['INR'], 'inr': ['INR'], 'rupee': ['INR'], 'rupees': ['INR'],
  '£': ['GBP'], 'gbp': ['GBP'], '€': ['EUR'], 'eur': ['EUR'], 'aed': ['AED'], 'bhd': ['BHD'],
}

export type CurrencyReading =
  | { status: 'one'; currency: Currency; via: 'unambiguous' | 'held' }
  | { status: 'ambiguous'; candidates: readonly Currency[]; question: string }
  | { status: 'unknown' }

/**
 * What a written currency sign or word can mean. `used` is the household's own currencies: those it holds and its home currency.
 *  - a sign with one meaning ("£", "HK$", "CNH") is that currency, whatever the household holds;
 *  - a sign with several ("¥", "$", "RMB") that exactly one held currency can mean is that currency (via 'held');
 *  - otherwise ambiguous, with the candidates (those among `used` when two or more are held, else every meaning): the caller
 *    asks which currency, and never guesses. "unknown" is a sign QED does not know.
 * Width and case are ignored ("￥" is "¥", "rmb" is "RMB").
 */
export function resolveWrittenCurrency(written: string, used: { held?: readonly string[]; home?: string } = {}): CurrencyReading {
  const key = written.normalize('NFKC').trim().toLowerCase()
  const meanings = SIGN_MEANS[key] ?? SIGN_MEANS[written.trim()]
  if (!meanings) return { status: 'unknown' }
  if (meanings.length === 1) return { status: 'one', currency: meanings[0]!, via: 'unambiguous' }
  const mine = new Set<string>([...(used.held ?? []), ...(used.home ? [used.home] : [])])
  const among = meanings.filter((c) => mine.has(c))
  if (among.length === 1) return { status: 'one', currency: among[0]!, via: 'held' }
  const candidates = among.length >= 2 ? among : meanings
  return { status: 'ambiguous', candidates, question: `"${written.trim()}" can mean ${candidates.join(', ').replace(/, ([A-Z]{3})$/, ' or $1')}. Which currency do you mean?` }
}

/**
 * Whether a written sign or word can mean this currency: true, false, or null for a sign QED does not know. A field that
 * already names its currency takes every sign that can mean it ("$20" in a US-dollar field, "¥500" in a yen or a CNH field):
 * the field has said which currency, and what QED writes back carries the code. "Which currency do you mean?" is asked only
 * where the text itself has to supply the currency (resolveWrittenCurrency: a question to Ask, a free line of text).
 */
export function signCanMean(written: string, currency: string): boolean | null {
  const meanings = SIGN_MEANS[written.normalize('NFKC').trim().toLowerCase()] ?? SIGN_MEANS[written.trim()]
  return meanings ? (meanings as readonly string[]).includes(currency) : null
}

/** The leading currency sign or word of typed money ("¥500", "HK$ 20", "RMB 5"), or null when it starts with a digit or has no sign. */
export function leadingSign(text: string): string | null {
  const m = /^\s*([^\d\s.,+\-−()][^\d\s]*)\s*[\d.,]/.exec(text.normalize('NFKC'))
  return m ? m[1]! : null
}

// ------------------------------------------------------------------------------------------------ a balance is not market access

/** The currencies R15 added: held, shown, received, paid and (once a rate is recorded) converted; no securities market is offered in them. */
export const NO_MARKET_CURRENCIES: readonly Currency[] = ['CNY', 'CNH', 'HKD']

/**
 * Why an order quoted or settled in a currency is refused, or null. Holding CNY, CNH or HKD confers no market access: an
 * instrument is tradable only because the registry lists it and its venue is offered in the household's jurisdiction
 * (server/eligibility.ts), never because the household holds the currency it is quoted in. This is a floor for any desk
 * built later, not an allow-list: a desk must still be offered on its own terms.
 */
export function marketAccessRefusal(currency: string): string | null {
  if (!(NO_MARKET_CURRENCIES as readonly string[]).includes(currency)) return null
  const c = currency as Currency
  return `No securities market is offered in ${nameWithCode(c)}, and holding a balance in it gives no access to one. Your ${c} balance can be held, received, paid and (once a reference rate is recorded) changed at the paper desk; it cannot place an order.`
}
