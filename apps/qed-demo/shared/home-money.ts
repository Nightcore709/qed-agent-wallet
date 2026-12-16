/**
 * Money text in the household's home currency (R13 stage S8, with S7).
 *
 * One formatter writes every figure a household reads: an amount in minor units of one currency, and that currency. The
 * currency defaults to the household's home currency, which is held in context: the interface sets it once from the
 * session (setHomeCurrencySource), the server sets it for the household a request or a tick is working for
 * (server/home-context.ts). With nothing set the home currency is the rupee, so an Indian household, and every caller that has
 * no household, read exactly what `inr` and `inrExact` wrote before: for the rupee these functions ARE those functions.
 *
 * Another currency is written at its own ISO 4217 minor unit (JPY 0 places, USD 2, BHD 3), with its own sign where one is
 * unambiguous (pound, euro) and its code otherwise (CNY, CNH, HKD, JPY: the yen or yuan sign is never written, so "¥" is never
 * read for two currencies; CNH is a market convention, not an ISO code), so "$" is never read for two dollars. Grouping is the locale's: the
 * lakh and crore grouping is the rupee's alone.
 */
import { currencyInstrument, type Currency, isPaperCurrency } from './currency.ts'
import { amount, formatAmount } from './instrument.ts'
import { type FormatOptions, inr, inrCompact, inrExact, inrWords, type Paise } from './money.ts'

export const DEFAULT_HOME: Currency = 'INR'
let source: () => Currency = () => DEFAULT_HOME
/** Where "the household's home currency" is read from: the interface's session, or the server's request context. */
export function setHomeCurrencySource(fn: () => Currency): void { source = fn }
export const homeCurrency = (): Currency => { const c = source(); return isPaperCurrency(c) ? c : DEFAULT_HOME }

const SYMBOL_OK: ReadonlySet<Currency> = new Set(['GBP', 'EUR'])
const wholeMinor = (p: number): bigint => BigInt(Math.sign(p) * Math.round(Math.abs(p)))

/** An amount of a currency, whole units unless `paise` (the currency's own decimals) is set: £1,234; JPY 1,235; BHD 1.234. */
export function formatMoney(minor: Paise, currency: Currency = homeCurrency(), opts: FormatOptions = {}): string {
  if (currency === 'INR') return inr(minor, opts)
  if (!Number.isFinite(minor)) return `${currency} —`
  const inst = currencyInstrument(currency)
  const sign = opts.sign ?? 'auto'
  return formatAmount(amount(inst, wholeMinor(minor)), inst, {
    locale: 'en-GB', typographicMinus: true, display: SYMBOL_OK.has(currency) ? 'symbol' : 'code', sign: sign === 'always' ? 'exceptZero' : sign,
    ...(opts.paise ? {} : { fractionDigits: 0, rounding: 'halfExpand' as const }),
  }).replace(/[\u00a0\u202f]/g, ' ')
}

/** A sum in running text that may carry minor units: whole units when it is whole, the currency's own decimals when it is not. */
export function formatMoneyExact(minor: Paise | bigint, currency: Currency = homeCurrency()): string {
  if (currency === 'INR') return inrExact(minor)
  if (typeof minor === 'number' && !Number.isFinite(minor)) return `${currency} —`
  const inst = currencyInstrument(currency)
  const v = typeof minor === 'bigint' ? minor : wholeMinor(minor)
  const whole = v % 10n ** BigInt(inst.exponent) === 0n
  return formatAmount(amount(inst, v), inst, {
    locale: 'en-GB', typographicMinus: true, display: SYMBOL_OK.has(currency) ? 'symbol' : 'code',
    ...(whole ? { fractionDigits: 0, rounding: 'trunc' as const } : {}),
  }).replace(/[\u00a0\u202f]/g, ' ')
}

/** The same figures under the names the call sites use: the household's home currency unless one is named. */
export const homeMoney = formatMoney
/** Always the currency's own decimals, for a check's text and a signed document. */
export const homeMoneyMinor = (minor: Paise | bigint, currency: Currency = homeCurrency()): string => formatMoney(Number(minor), currency, { paise: true })
export const homeMoneyExact = formatMoneyExact

/** Compact form for tight spaces: the rupee's lakh and crore, otherwise thousands and millions (£48k, £1.25m). */
export function homeMoneyCompact(minor: Paise, currency: Currency = homeCurrency()): string {
  if (currency === 'INR') return inrCompact(minor)
  const unit = 10 ** currencyInstrument(currency).exponent
  const v = Math.abs(minor) / unit
  const s = minor < 0 ? '−' : ''
  const sym = SYMBOL_OK.has(currency) ? (currency === 'GBP' ? '£' : '€') : `${currency} `
  const trim = (x: number, dp: number) => x.toFixed(dp).replace(/\.?0+$/, '')
  if (v >= 1e6) return `${s}${sym}${trim(v / 1e6, 2)}m`
  if (v >= 1e3) return `${s}${sym}${trim(v / 1e3, 1)}k`
  return `${s}${sym}${Math.round(v)}`
}

/** The currency's own minor units per whole unit (100 for pounds, 1 for yen, 1000 for dinars). */
export const minorPerUnit = (currency: Currency = homeCurrency()): number => 10 ** currencyInstrument(currency).exponent

/** The plural a person reads for whole units of the currency ("rupees", "pounds"). */
export const UNITS_WORD: Readonly<Record<Currency, string>> = { INR: 'rupees', USD: 'dollars', EUR: 'euros', GBP: 'pounds', AED: 'dirhams', SGD: 'dollars', JPY: 'yen', BHD: 'dinars', CNY: 'yuan', CNH: 'offshore yuan', HKD: 'Hong Kong dollars' }
/** One unit of the currency in words, for a sentence ("a fixed amount in pounds", "rounded up to the dollar"). */
export const UNIT_ONE: Readonly<Record<Currency, string>> = { INR: 'rupee', USD: 'dollar', EUR: 'euro', GBP: 'pound', AED: 'dirham', SGD: 'dollar', JPY: 'yen', BHD: 'dinar', CNY: 'yuan', CNH: 'offshore yuan', HKD: 'Hong Kong dollar' }
/** The currency's smallest unit in words (paise, cents, pence, fils, fen); the yen, which has none, is counted in yen. */
export const MINOR_WORD: Readonly<Record<Currency, string>> = { INR: 'paise', USD: 'cents', EUR: 'cents', GBP: 'pence', AED: 'fils', SGD: 'cents', JPY: 'yen', BHD: 'fils', CNY: 'fen', CNH: 'fen', HKD: 'cents' }
/** The household's own currency in words: a sentence names this, never another currency's name (the rupee-only parts excepted). */
export const homeUnits = (currency: Currency = homeCurrency()): string => UNITS_WORD[currency]
export const homeUnit = (currency: Currency = homeCurrency()): string => UNIT_ONE[currency]
export const homeMinor = (currency: Currency = homeCurrency()): string => MINOR_WORD[currency]
/** The sign that stands in an empty amount field: the rupee's, the pound's, the euro's, otherwise the ISO code. */
export const homeSign = (currency: Currency = homeCurrency()): string => (currency === 'INR' ? '₹' : currency === 'GBP' ? '£' : currency === 'EUR' ? '€' : currency)

/** One of the currency's smallest unit, where the word differs from the plural (a cent, a penny); fils, fen and yen read the same for one and for many. */
const MINOR_ONE: Readonly<Record<Currency, string>> = { INR: 'paisa', USD: 'cent', EUR: 'cent', GBP: 'penny', AED: 'fils', SGD: 'cent', JPY: 'yen', BHD: 'fils', CNY: 'fen', CNH: 'fen', HKD: 'cent' }
const ONES = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen']
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']
const GROUPS = ['', ' thousand', ' million', ' billion', ' trillion', ' quadrillion', ' quintillion']
const below1000 = (n: number): string => {
  const h = Math.floor(n / 100), r = n % 100
  const tens = r < 20 ? ONES[r]! : `${TENS[Math.floor(r / 10)]}${r % 10 ? `-${ONES[r % 10]}` : ''}`
  return [h ? `${ONES[h]} hundred` : '', tens].filter(Boolean).join(' ')
}
/** A whole number above zero in words, in thousands and millions (the lakh and the crore are the rupee's alone); null past the names it has. */
function countWords(n: bigint): string | null {
  const parts: string[] = []
  for (let g = 0; n > 0n; g++, n /= 1000n) {
    if (g >= GROUPS.length) return null
    const three = Number(n % 1000n)
    if (three) parts.unshift(`${below1000(three)}${GROUPS[g]}`)
  }
  return parts.join(' ')
}

/**
 * A sum in words, in its own currency's name and smallest unit (R17 DF-2: a signed instruction's amount read "rupees" to a
 * household in dollars). For the rupee it IS `inrWords` (whole rupees, lakh and crore), unchanged. Every other currency is
 * written exactly, at its own ISO 4217 minor unit, never rounded: "five hundred dollars", "one pound and five pence",
 * "one thousand five hundred yen" (no smaller unit), "one dinar and two hundred thirty-four fils" (three places). Empty
 * for a sum that is not a number or is past the names of the numbers here: a caller then writes no words, never wrong ones.
 */
export function homeMoneyWords(minor: Paise, currency: Currency = homeCurrency()): string {
  if (!Number.isFinite(minor)) return ''
  if (currency === 'INR') {
    // R17 review: the whole rupees as inrWords says them (lakh and crore), and the paise said too, never rounded away
    // (inrWords rounds to the rupee: ₹2,500.50 read "two thousand five hundred one rupees")
    const v = wholeMinor(minor), a = v < 0n ? -v : v
    const rupees = a / 100n, paise = Number(a % 100n)
    if (rupees >= 10_000_000_000n) return '' // a thousand crore and above: past the names inrWords has (its crore count stops at 999)
    const r = rupees === 1n ? 'one rupee' : rupees > 0n ? inrWords(Number(rupees) * 100) : ''
    const p = paise > 0 ? `${countWords(BigInt(paise))} ${paise === 1 ? MINOR_ONE.INR : MINOR_WORD.INR}` : ''
    const said = r && p ? `${r} and ${p}` : r || p || 'zero rupees'
    return `${v < 0n ? 'minus ' : ''}${said}`
  }
  const v = wholeMinor(minor), a = v < 0n ? -v : v
  if (a === 0n) return `zero ${UNITS_WORD[currency]}`
  const unit = 10n ** BigInt(currencyInstrument(currency).exponent)
  const whole = a / unit, part = a % unit
  const w = whole > 0n ? countWords(whole) : '', p = part > 0n ? countWords(part) : ''
  if (w === null || p === null) return ''
  const said = [w ? `${w} ${whole === 1n ? UNIT_ONE[currency] : UNITS_WORD[currency]}` : '', p ? `${p} ${part === 1n ? MINOR_ONE[currency] : MINOR_WORD[currency]}` : ''].filter(Boolean).join(' and ')
  return `${v < 0n ? 'minus ' : ''}${said}`
}
