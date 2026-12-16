/**
 * What the banking adapters share (R17 BANKING lane): exact money in and out of a provider's integer units, and one way to make a JSON call and classify
 * what comes back (ADR-3 section 3 and amendment A2). Pure: no provider's name, no address, nothing that reads configuration.
 *
 *   a refused connection before any byte           not-sent   (http.ts)
 *   a timeout or a cut connection                  in-doubt   (http.ts)
 *   HTTP 408, 409, 425, 429, 5xx                   in-doubt   the provider may have acted (lead's rule, 10 Dec: ONLY the shared transport says "not sent")
 *   HTTP 400, 401, 402, 403, 404, 422 and other 4xx refused    a documented refusal: final
 *   a 2xx that is not the documented JSON          in-doubt   never trusted, never guessed
 */
import { CallFailure, type Amount } from '../ports/common.ts'
import { transportFailure } from './http.ts'
import type { FetchMeter } from '../fetch-meter.ts'
export type { FetchMeter }

/** An exact amount of a currency counted at `exponent` (2 for the dollar and the rupee). */
export function fiatAmount(code: string, minor: bigint | number, exponent = 2): Amount {
  if (!/^[A-Z]{3}$/.test(code)) throw new Error('A currency code is three capital letters.')
  if (typeof minor === 'number' && !Number.isSafeInteger(minor)) throw new Error('A provider\'s amount is a whole number of minor units.')
  return Object.freeze({ instrument: `iso4217:${code}`, exponent, minor: BigInt(minor) })
}

/** The provider's integer count for an amount that must be in `code` at `exponent` and positive; anything else is refused before a byte is sent. */
export function minorFor(a: Amount, code: string, exponent = 2): number {
  if (a.instrument !== `iso4217:${code}` || a.exponent !== exponent) throw new CallFailure('refused', `This provider takes ${code} counted at ${exponent} decimal places only.`)
  if (a.minor <= 0n) throw new CallFailure('refused', 'An amount to move is more than zero.')
  if (a.minor > BigInt(Number.MAX_SAFE_INTEGER)) throw new CallFailure('refused', 'The amount is too large for this provider.')
  return Number(a.minor)
}

export interface JsonReply { readonly status: number; readonly body: Record<string, unknown> }
export interface CallOptions {
  /** A bound on the size of a reply that is read. */
  readonly maxBytes?: number
  /** Statuses outside 2xx that the provider documents as a normal answer carrying a body (GoCardless's 409 for a repeated idempotency key): returned, not thrown. */
  readonly accept?: readonly number[]
}

/** One JSON call: returns a 2xx reply; throws a classified `CallFailure` for everything else. `ok` lists the 2xx statuses the provider documents. */
export async function jsonCall(transport: typeof fetch, who: string, url: string, init: RequestInit, o: CallOptions = {}): Promise<JsonReply> {
  let res: Response
  try { res = await transport(url, init) } catch (e) { throw transportFailure(e, who) }
  let text: string
  try { text = (await res.text()).slice(0, o.maxBytes ?? 1_000_000) } catch (e) { throw transportFailure(e, who) }
  if ((res.status >= 200 && res.status < 300) || o.accept?.includes(res.status)) {
    let b: unknown
    try { b = text === '' ? {} : JSON.parse(text) } catch { throw new CallFailure('in-doubt', `${who}'s answer was not JSON: it may have acted.`, { status: res.status }) }
    if (typeof b !== 'object' || b === null || Array.isArray(b)) throw new CallFailure('in-doubt', `${who}'s answer was not an object: it may have acted.`, { status: res.status })
    return { status: res.status, body: b as Record<string, unknown> }
  }
  let code: string | undefined
  try { const j = JSON.parse(text) as { code?: unknown; error?: unknown }; const c = j.code ?? (typeof j.error === 'object' && j.error !== null ? (j.error as { code?: unknown }).code : undefined); if (typeof c === 'string') code = c.slice(0, 80) } catch { /* not JSON: no code */ }
  const detail = { status: res.status, ...(code ? { code } : {}) }
  if (res.status === 408 || res.status === 409 || res.status === 425 || res.status === 429 || res.status >= 500) throw new CallFailure('in-doubt', `${who} answered HTTP ${res.status}: it may have acted.`, detail)
  throw new CallFailure('refused', `${who} refused the request (HTTP ${res.status}${code ? `, ${code}` : ''}).`, detail)
}

/** A string field of a provider's object, or `fail`'s reading. */
export function str(o: Record<string, unknown>, k: string, who: string): string {
  const v = o[k]
  if (typeof v !== 'string' || v === '') throw new CallFailure('in-doubt', `${who}'s answer has no "${k}": it may have acted.`)
  return v
}
export const optStr = (o: Record<string, unknown>, k: string): string | null => (typeof o[k] === 'string' && o[k] !== '' ? (o[k] as string) : null)
/** The unsafe-to-log credential header for Basic auth with an empty user name (Column) or `user:password`. */
export const basic = (user: string, password: string): string => `Basic ${Buffer.from(`${user}:${password}`, 'utf8').toString('base64')}`

/**
 * The sealed store of connection secrets (an access token, a refresh token): the CUSTODY lane builds the real one, bound to household, provider and connection, written
 * before the old value is dropped, deleted when consent is withdrawn. Until it lands this seam is all an adapter knows: a secret goes here and nowhere else (never into
 * a request, an outbox row, a result, a log or an error). `handle` is NOT a secret.
 */
export interface ConnectionStore { /** Whether a secret can be kept now: checked BEFORE the provider is asked for one, so it is never made and then lost. */ canKeep(): boolean; get(handle: string): string | null; /** The handles held for a provider (a prefix), so a sweep can find them. */ list(prefix: string): string[]; put(handle: string, secret: string): void; delete(handle: string): void }
let connections: ConnectionStore = { canKeep: () => false, get: () => null, list: () => [], put: () => { throw new Error('No connection store is set: a connection secret cannot be kept.') }, delete: () => undefined }
export const setConnectionStore = (c: ConnectionStore): ConnectionStore => { const was = connections; connections = c; return was }
export const connectionStore = (): ConnectionStore => connections

let meter: FetchMeter = { take: () => false }
export const setFetchMeter = (m: FetchMeter): FetchMeter => { const was = meter; meter = m; return was }
export const fetchMeter = (): FetchMeter => meter

/** The provider's own id for what a call did, read from the answer the adapter built (a payment, a debit, a mandate or a consent): never guessed, null when the answer holds none. */
export const refOfResult = (_port: string, _operation: string, r: unknown): string | null => {
  if (typeof r !== 'object' || r === null) return null
  const o = r as Record<string, unknown>
  for (const k of ['paymentId', 'debitId', 'mandateId', 'consentId', 'noticeId', 'accountRef']) if (typeof o[k] === 'string' && (o[k] as string).length > 0) return o[k] as string
  return null
}
