/**
 * What the four markets adapters (Upstox, Alpaca's Broker API and Market Data API, Airwallex, Wise) share: one JSON call over the one transport with every
 * failure classified, and exact conversion between a provider's JSON numbers and QED's `Amount`. Nothing here names a provider.
 *
 * Failure classes (ADR-3 section 3, A2). A refusal that documents "nothing was done" (400, 401, 403, 404, 422) is `refused`. Only the shared transport decides `not-sent`
 * (no connection was made), so 408, 409, 425, 429 and every 5xx are `in-doubt`, as is an answer that lacks the reference needed. A 4xx other than those or an answer that is not the documented shape leaves the
 * provider possibly having acted: `in-doubt`. A connection that never opened is `not-sent`; a timeout or a cut connection is `in-doubt` (`transportFailure`).
 */
import { amountFromDecimal, toDecimalString, type Amount } from '../../shared/instrument.ts'
import { currencyInstrument } from '../../shared/currency.ts'
import { CallFailure } from '../ports/common.ts'
import { transportFailure } from './http.ts'

/** The currency code of an amount: `iso4217:USD` and `convention:CNH` are read as USD and CNH; a bare code is itself. */
export function currencyCode(a: Amount): string { const i = a.instrument.indexOf(':'); return i < 0 ? a.instrument : a.instrument.slice(i + 1) }
export const decimalOf = (a: Amount): string => toDecimalString(a)

/** A provider's JSON number or decimal string as plain decimal text. Refuses exponent notation, signs it does not expect, and anything that is not a number. */
export function plainDecimal(v: unknown, who: string, what: string, o: { signed?: boolean } = {}): string {
  const text = typeof v === 'number' && Number.isFinite(v) ? String(v) : typeof v === 'string' ? v.trim() : ''
  const re = o.signed ? /^-?\d{1,18}(\.\d{1,12})?$/ : /^\d{1,18}(\.\d{1,12})?$/
  if (!re.test(text)) throw new CallFailure('in-doubt', `${who} answered with ${what} that is not a plain decimal: it may have acted.`)
  return text
}
/** Exact money from the provider's figure: more places than the currency has are refused, never rounded. */
export function moneyFrom(code: string, v: unknown, who: string, what: string): Amount {
  const text = plainDecimal(v, who, what)
  try { return amountFromDecimal(currencyInstrument(code), text) } catch { throw new CallFailure('in-doubt', `${who} answered with ${what} that ${code} cannot hold exactly (${text}): it may have acted.`) }
}
/** Money, or null when the figure has finer places than the currency holds (a price of a share at four places is a price, not an amount). */
export function moneyOrNull(code: string, v: unknown): Amount | null {
  const text = typeof v === 'number' && Number.isFinite(v) ? String(v) : typeof v === 'string' ? v.trim() : ''
  if (!/^\d{1,18}(\.\d{1,12})?$/.test(text)) return null
  try { return amountFromDecimal(currencyInstrument(code), text) } catch { return null }
}
/** The number a provider's request carries for an exact decimal text (a documented JSON number field): it must survive the round trip exactly. */
export function jsonNumber(text: string, who: string): number {
  const n = Number(text)
  if (!Number.isFinite(n) || String(n) !== text.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')) throw new CallFailure('refused', `${who} takes this figure as a JSON number, and ${text} would not survive as one exactly.`)
  return n
}

export interface Reply { status: number; json: unknown; headers: Headers }
/** One JSON call. A failure to answer is classified here; an HTTP status is handed back for the adapter to read (see `refusal`). */
export async function jsonCall(transport: typeof fetch, who: string, method: string, url: string, o: { headers?: Record<string, string>; body?: unknown; rawBody?: string } = {}): Promise<Reply> {
  let res: Response
  try {
    res = await transport(url, { method, headers: { Accept: 'application/json', ...(o.body === undefined && o.rawBody === undefined ? {} : { 'Content-Type': 'application/json' }), ...(o.headers ?? {}) }, ...(o.rawBody !== undefined ? { body: o.rawBody } : o.body === undefined ? {} : { body: JSON.stringify(o.body) }) })
  } catch (e) { throw transportFailure(e, who) }
  const text = await res.text().catch(() => '')
  let json: unknown = null
  if (text.length > 0) { try { json = JSON.parse(text) } catch { json = null } }
  return { status: res.status, json, headers: res.headers }
}
/** The failure a non-success status means (see the header). `detail.code` carries the provider's own error code when the body gives one. */
export function refusal(who: string, r: Reply, code?: string, o: { definite?: readonly string[] } = {}): CallFailure {
  const detail = { status: r.status, ...(code ? { code } : {}) }
  // A change that may have been sent before (a resend after a lost answer) is refused for good only on a code that cannot be the answer to a repeat of something that worked
  // (review B1): `definite` lists them; any other answer to such a change is in doubt.
  if ([400, 401, 403, 404, 422].includes(r.status) && (o.definite === undefined || (code !== undefined && o.definite.includes(code)))) return new CallFailure('refused', `${who} refused it (HTTP ${r.status}${code ? `, ${code}` : ''}): nothing was done.`, detail)
  return new CallFailure('in-doubt', `${who} answered HTTP ${r.status}: it may have acted.`, detail)
}
export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
export const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null)
/** A claim that a read provider offers no such thing: a refusal with its reason, in plain words. */
export const notOffered = (who: string, what: string) => async (): Promise<never> => { throw new CallFailure('refused', `${who} is not used for ${what} here.`) }

/** The household's tolerance must bound a market order (review M1): an unbounded one is refused before anything is sent. */
export function requireBound(req: { type: string; maxSlippageBps: number | null }): void {
  if (req.type === 'market' && (req.maxSlippageBps === null || !Number.isInteger(req.maxSlippageBps) || req.maxSlippageBps <= 0)) throw new CallFailure('refused', 'A market order carries the household\'s price tolerance: an unbounded market order is refused.')
}
/**
 * Both brokers here take day orders. A day order ends no later than 24 hours from now, so it honours an expiry only when the expiry is at least that far off; an earlier
 * one cannot be sent and is refused (the order would outlive what the household signed).
 */
export function requireDayOrder(expiresAt: number | null, now: number): void {
  if (expiresAt !== null && expiresAt - now < 86_400_000) throw new CallFailure('refused', 'This broker takes day orders only: an expiry sooner than a day order ends cannot be honoured.')
}
/** `amount` is the money the order commits; when a notional is stated it is that amount (review minor). */
export function requireAmountMatches(req: { amount: { instrument: string; minor: bigint }; notional?: { instrument: string; minor: bigint } | null }): void {
  if (req.notional && (req.notional.instrument !== req.amount.instrument || req.notional.minor !== req.amount.minor)) throw new CallFailure('refused', 'The order\'s amount is not its notional.')
}
