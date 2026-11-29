/**
 * Amount entry in a named currency (R14): what a money field shows and what it takes, from the currency itself.
 *
 * One field (kit.tsx MoneyInput) serves every amount a person types. Its sign, its grouping and how many decimal places
 * it takes come from here, and here they come from the currency: the household's home currency unless the field names
 * another (a balance held in yen, a payee paid in dinars). The decimal places are ISO 4217's (shared/currency.ts
 * minorUnit: the rupee, dollar, euro, pound, dirham, Singapore dollar, CNY, CNH and Hong Kong dollar 2, the yen 0, the Bahraini dinar 3), so an
 * amount is always a whole number of the currency's own minor unit and is never multiplied by a fixed 100.
 *
 * The sign that stands in the field is the one the figures beside it carry (shared/home-money.ts homeSign): the rupee's,
 * the pound's and the euro's own sign, otherwise the code, because "$" is three of the eleven currencies' signs and "¥" is three's
 * (CNH is a market convention, not an ISO code: shared/currency.ts).
 */
import { type Currency, isPaperCurrency, leadingSign, minorUnit, signCanMean } from '../../shared/currency.ts'
import { homeCurrency, homeSign } from '../../shared/home-money.ts'

export interface EntryFormat {
  currency: Currency
  /** What stands before the digits: "₹", "£", "€", or the ISO code. */
  sign: string
  /** Decimal places the currency has: 0, 2 or 3. */
  places: number
  /** The currency's minor units in one whole unit: 1, 100 or 1000. */
  unit: number
}

export function entryFormat(currency: string = homeCurrency()): EntryFormat {
  const c: Currency = isPaperCurrency(currency) ? currency : homeCurrency()
  const places = minorUnit(c)
  return { currency: c, sign: homeSign(c), places, unit: 10 ** places }
}

/** Whole units grouped as the currency's readers group them: lakh and crore for the rupee, thousands otherwise. */
function groupWhole(whole: string, currency: Currency): string {
  if (currency !== 'INR') return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return whole.length > 3 ? `${whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${whole.slice(-3)}` : whole
}

/**
 * Minor units as the text of a field the person may edit: grouped, no sign, and decimals only when the amount has
 * them, then all of the currency's places (2,450.50 and never 2,450.5; 1.250 dinars; 1,500 yen).
 */
export function entryText(minor: number, currency: string = homeCurrency()): string {
  const f = entryFormat(currency)
  if (!Number.isSafeInteger(minor)) return ''
  const neg = minor < 0, abs = Math.abs(minor)
  const whole = groupWhole(String(Math.floor(abs / f.unit)), f.currency)
  const frac = abs % f.unit
  return `${neg ? '−' : ''}${frac === 0 || f.places === 0 ? whole : `${whole}.${String(frac).padStart(f.places, '0')}`}`
}

export type EntryReading =
  | { ok: true; minor: number }
  | { ok: false; reason: 'other-currency' | 'not-an-amount' | 'too-many-decimals' }

/**
 * What a person typed, read in detail. The field names its currency, so a sign that can mean it is taken as it: "$20" in a
 * US-dollar field, "¥500" in a yen, CNY or CNH field (shared/currency.ts signCanMean). A sign that cannot mean the field's
 * currency is refused as another currency's, never converted ("¥500" in a dollar field, "CNY 500" in a CNH field); what
 * QED writes back always carries the code, so the currency read is the one shown before anything is approved.
 */
export function readEntry(text: string, currency: string = homeCurrency()): EntryReading {
  const f = entryFormat(currency)
  const sign = leadingSign(text)
  let s = text.normalize('NFKC').replace(/[\s\u00a0\u202f,]/g, '')
  if (sign) {
    const own = [f.sign, f.currency].find((l) => sign.toUpperCase() === l.toUpperCase())
    const can = own ? true : signCanMean(sign, f.currency)
    if (can === null) return { ok: false, reason: 'not-an-amount' }
    if (!can) return { ok: false, reason: 'other-currency' }
    s = s.slice(sign.length)
  }
  const m = /^(\d+)(?:\.(\d*))?$/.exec(s)
  if (!m) return { ok: false, reason: 'not-an-amount' }
  const frac = m[2] ?? ''
  if (frac.length > f.places) return { ok: false, reason: 'too-many-decimals' }
  const v = Number(m[1]) * f.unit + Number(frac.padEnd(f.places, '0') || '0')
  return Number.isSafeInteger(v) ? { ok: true, minor: v } : { ok: false, reason: 'not-an-amount' }
}

/**
 * What a person typed, as minor units of the currency, or null when it is not an amount of it. Grouping commas and
 * spaces are ignored, as is the currency's own sign or code typed or pasted with the digits. More decimal places than
 * the currency has are refused, never rounded (1.5 yen is not an amount of yen), and so is a sign that cannot mean the
 * field's currency (readEntry says which).
 */
export function parseEntry(text: string, currency: string = homeCurrency()): number | null {
  const r = readEntry(text, currency)
  return r.ok ? r.minor : null
}
