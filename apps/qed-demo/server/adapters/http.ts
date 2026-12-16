/**
 * What a failed HTTP call means (ADR-3 section 3, amendment A2, review M2). The SHARED transport (outbound.ts) alone decides "not sent": no connection was
 * made, the failure came on the address lookup or on connect (the operating system's refusal, before any request byte was written). Every other failure
 * without a clean answer (a timeout, a connection cut after the request went out, an unreadable answer) leaves the provider possibly having acted: `in-doubt`.
 * An adapter cannot say `not-sent` (CallFailure refuses it without the transport's proof, and a test holds that no adapter file names the proof).
 *
 * A status the provider answered is classified by `statusFailure`: 408, 409, 425, 429 and every 5xx leave it unknown whether the provider acted or will
 * (in doubt); any other 4xx is a documented refusal (final).
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { CallFailure, TRANSPORT_SAW_NO_CONNECTION } from '../ports/common.ts'

/** One scope per OPERATION (the worker opens it): once any request of the operation connected, a later "not sent" is in doubt, not retried. */
export const callScope = new AsyncLocalStorage<{ connected: boolean }>()

const NEVER_WRITTEN = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ERR_INVALID_URL'])
const codeOf = (e: unknown): string | undefined => {
  const c = (e as { cause?: { code?: unknown; errors?: { code?: unknown }[] } } | undefined)?.cause
  const code = c?.code ?? c?.errors?.[0]?.code ?? (e as { code?: unknown } | undefined)?.code
  return typeof code === 'string' ? code : undefined
}
/** Used by outbound.ts only. */
export function transportFailure(e: unknown, who: string): CallFailure {
  if (e instanceof CallFailure) return e
  const code = codeOf(e)
  const scope = callScope.getStore()
  if (code && NEVER_WRITTEN.has(code) && !scope?.connected) return new CallFailure('not-sent', `${who} could not be reached: nothing was sent.`, {}, TRANSPORT_SAW_NO_CONNECTION)
  if (scope) scope.connected = true
  const timedOut = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError')
  return new CallFailure('in-doubt', timedOut ? `${who} did not answer in time: it may have acted.` : `The connection to ${who} was lost after the request went out: it may have acted.`)
}

export const IN_DOUBT_STATUSES: ReadonlySet<number> = new Set([408, 409, 425, 429])
/** The failure for an HTTP status that is not a success. */
export function statusFailure(status: number, who: string): CallFailure {
  if (status >= 500 || IN_DOUBT_STATUSES.has(status)) return new CallFailure('in-doubt', `${who} answered HTTP ${status}: it may have acted or may yet act.`, { status })
  return new CallFailure('refused', `${who} refused the request (HTTP ${status}).`, { status })
}
