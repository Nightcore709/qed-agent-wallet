/**
 * One JSON call over the adapter's single transport, with every failure classified the same way (ADR-3 section 3, amendment A2). Used by the
 * identity, screening and travel-rule adapters. It adds nothing a provider does not document: the caller says which statuses mean "the provider
 * definitely did not do it" (`refused`), and everything else that is not a
 * clean documented answer is in doubt. ONLY the shared transport says "not sent" (no connection was made); 408, 409, 425 and 429 are in doubt. It never puts a request or an answer in a message: they can hold a person's name or tax number.
 */
import { CallFailure } from '../ports/common.ts'
import { transportFailure } from './http.ts'

export const MAX_ANSWER_BYTES = 1_000_000
export const CALL_TIMEOUT_MS = 12_000

export interface JsonAnswer { readonly status: number; readonly body: unknown }

export async function jsonCall(
  transport: typeof fetch, who: string, url: string,
  init: { method: 'GET' | 'POST'; headers?: Record<string, string>; body?: unknown | string; rawBody?: string },
  ok: readonly number[],
  o: { /** statuses where the provider documents it did not act (never 408, 409, 425 or 429: those are in doubt) */ refused?: readonly number[]; /** a documented answer the caller reads itself (not-found, say) */ pass?: readonly number[] } = {},
): Promise<JsonAnswer> {
  const body = init.rawBody ?? (init.body === undefined ? undefined : JSON.stringify(init.body))
  let res: Response
  try {
    res = await transport(url, { method: init.method, headers: { Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...init.headers }, ...(body !== undefined ? { body } : {}), signal: AbortSignal.timeout(CALL_TIMEOUT_MS) })
  } catch (e) { throw transportFailure(e, who) }
  let text: string
  try { text = (await res.text()).slice(0, MAX_ANSWER_BYTES) } catch { throw new CallFailure('in-doubt', `${who} answered ${res.status} and the answer could not be read: it may have acted.`, { status: res.status }) }
  let parsed: unknown = null
  if (text.length > 0) { try { parsed = JSON.parse(text) } catch { parsed = undefined } }
  if (ok.includes(res.status) || o.pass?.includes(res.status)) {
    if (parsed === undefined) throw new CallFailure('in-doubt', `${who} answered ${res.status} with something that is not JSON: it may have acted.`, { status: res.status })
    return { status: res.status, body: parsed }
  }
  // only a status the caller lists as a documented refusal is one (and never 408, 409, 425 or 429); any other 4xx is not understood, so it is in doubt
  if (o.refused?.includes(res.status) && res.status >= 400 && res.status < 500 && ![408, 409, 425, 429].includes(res.status)) throw new CallFailure('refused', `${who} refused the request (HTTP ${res.status}).`, { status: res.status })
  throw new CallFailure('in-doubt', `${who} answered HTTP ${res.status}: it may have acted.`, { status: res.status })
}

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
export const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null)
