/**
 * What every port shares (R17, ADR-3, section 1): QED's own words for a provider, never the provider's. A port is a TypeScript
 * interface in QED's terms, designed from how real providers behave (a payment settles, fails, returns or reverses after the call
 * that sent it), not from how today's paper desks behave. Three rules hold for every port, and server/ports/ports.test.ts holds them:
 *
 *   1. Money is QED's exact `Amount` (shared/instrument.ts): integer minor units, never a number.
 *   2. Every method that changes anything takes `Keyed<...>`: a required `idempotencyKey`. The type refuses a call without one.
 *   3. A port module's `PORT` lists every method of its interface as a read or a change; a method in neither fails the test.
 *
 * A provider's abilities (what it can look up, whether it honours an idempotency key and for how long, refunds, part fills) are
 * FLAGS in its adapter, taken from its documentation and cited there (amendment A2). Its simulator offers exactly those and no more.
 */
import type { Amount, AmountJSON } from '../../shared/instrument.ts'

export type { Amount, AmountJSON }

declare const keyBrand: unique symbol
/** QED's own reference for one intended change, stable across retries: what a provider's idempotency and QED's lookup both use. */
export type IdempotencyKey = string & { readonly [keyBrand]: 'idempotency-key' }
const KEY = /^[A-Za-z0-9][A-Za-z0-9_.:-]{7,127}$/
/** The only way to make a key: 8 to 128 characters of letters, digits and `_ . : -`; refuses anything else. */
export function idempotencyKey(s: string): IdempotencyKey {
  if (!KEY.test(s)) throw new Error('An idempotency key is 8 to 128 characters: letters, digits and _ . : -')
  return s as IdempotencyKey
}
export const isIdempotencyKey = (s: unknown): s is IdempotencyKey => typeof s === 'string' && KEY.test(s)

/** A request that changes something: the request itself and the key that makes sending it twice the same as sending it once. */
export type Keyed<T extends object = object> = T & {
  readonly idempotencyKey: IdempotencyKey
  /** True when this call is a RESEND of one that may have reached the provider (the row was in doubt and came back). A provider with no idempotency must never place on a resend: it may only look up. */
  readonly resend?: boolean
  /** Which attempt this is (1 for the first). */
  readonly attempt?: number
}

/** The provider's own identifier of an object it holds. Stored by QED when it creates the object; an event reaches a household only through it. */
export type ProviderRef = string
/**
 * A reference to a deletable record of a person or an account (server/party-records.ts): `party:<id>`. An outbox row is kept for good, so it never carries a
 * name, an address, an e-mail, a phone or an account number: it carries this, and the worker resolves it at send time (and never logs what it finds).
 * A port's request types use `PartyRef` where a provider needs a person; the adapter is handed the resolved `Party` (`Resolved<T>`).
 */
export type PartyRef = `party:${string}`
export const isPartyRef = (v: unknown): v is PartyRef => typeof v === 'string' && /^party:prt_[A-Za-z0-9]{8,64}$/.test(v)
/** What a `PartyRef` resolves to, at send time. */
export interface Party { readonly name: string; readonly accountRef: string; readonly institution: string | null; readonly country: string | null; readonly email: string | null; readonly phone: string | null; readonly dateOfBirth: string | null }
/** A request as the adapter receives it: each `PartyRef` replaced by its `Party`. */
export type Resolved<T> = T extends PartyRef ? Party : T extends Amount ? T : T extends readonly (infer U)[] ? readonly Resolved<U>[] : T extends object ? { [K in keyof T]: Resolved<T[K]> } : T
/** A calendar date, `YYYY-MM-DD`, in the zone the port's documentation states. */
export type DateText = string

/** What an adapter declares about its provider, from the provider's documentation (cited in `source`). The simulator offers exactly these. */
export interface Abilities {
  /** The provider can look an operation up by QED's own reference (so an in-doubt call is settled by asking). */
  readonly lookupByReference: boolean
  /** The provider honours an idempotency key, and for how long (null: no window is documented, or none exists). */
  readonly idempotency: { readonly supported: boolean; readonly windowMs: number | null }
  readonly refunds: boolean
  readonly partFills: boolean
  /** The provider sends webhooks (events QED treats as hints and confirms by fetching). */
  readonly webhooks: boolean
  /** The provider can give a dated statement of an account (the Statement port). */
  readonly statements: boolean
  /** How long the provider keeps what it was sent, so that a lookup can still find it (null: not documented). */
  readonly retentionMs: number | null
  /** The page and the day it was read, for each claim above. */
  readonly source: { readonly url: string; readonly readOn: DateText }[]
}

/** Which methods of a port's interface only read and which change something (and so take a `Keyed`). */
export interface PortDef {
  readonly id: string; readonly reads: readonly string[]; readonly changes: readonly string[]; readonly opensSession?: readonly string[]
  /** The changes that MOVE MONEY. Each takes an `amount: Amount` in its request, and an outbox row for one needs a ledger entry of that amount (server/outbox.ts writeOutbox). */
  readonly moving?: readonly string[]
  /** The changes that can ONLY REDUCE what can move (a freeze, a revoke, a cancel): they go ahead of the queue and need an approver, not a signed approval. Every other change can raise what can move. */
  readonly protective?: readonly string[]
  /**
   * For a protective operation that is protective only SOMETIMES: cancelling a protective SALE raises exposure, so it is not a protective call. The answer is read from
   * QED's OWN record of the order, never from the request that asks for the cancel: the call that PLACED the order (`placedBy`, the operation that recorded it, found by
   * the provider's reference in `refField`) carries a `sale_flag` taken from its `flagField` when it was written and signed. An order QED has no record of is not protective.
   */
  readonly protectiveLookup?: Readonly<Record<string, { readonly placedBy: string; readonly refField: string; readonly flagField: string }>>
  /** False for a port whose calls are not queued in the outbox (Message: the mail queue owns it). Default true. */
  readonly queued?: boolean
}
export const definePort = <const R extends readonly string[], const C extends readonly string[]>(d: { id: string; reads: R; changes: C; opensSession?: readonly string[]; moving?: readonly string[]; protective?: readonly string[]; protectiveLookup?: PortDef['protectiveLookup']; queued?: boolean }): PortDef => d

/** Held by the shared transport alone (a test holds that no adapter file names it). */
export const TRANSPORT_SAW_NO_CONNECTION: unique symbol = Symbol('transport saw no connection')
/** Thrown by an adapter. `kind` decides what the worker does next (ADR-3 section 3 and amendment A2). */
export type CallFailureKind =
  | 'not-sent'   // no request byte was written (connection refused before sending): may be tried again
  | 'refused'    // the provider definitely did not do it (a validation or authorisation failure): final
  | 'in-doubt'   // the provider may have acted and QED does not know: settled by asking, never by sending again
export class CallFailure extends Error {
  readonly kind: CallFailureKind
  readonly detail: { status?: number; code?: string }
  constructor(kind: CallFailureKind, message: string, detail: { status?: number; code?: string } = {}, notSentProof?: symbol) {
    super(message)
    // Only the shared transport (server/adapters/http.ts), which saw the connection fail, may say `not-sent`: an adapter cannot (amendment A2, review M2).
    if (kind === 'not-sent' && notSentProof !== TRANSPORT_SAW_NO_CONNECTION) throw new Error('Only the shared transport may decide that nothing was sent.')
    this.name = 'CallFailure'; this.kind = kind; this.detail = detail
  }
}
/** A lookup that found nothing at the provider, definitely (not a failed lookup). */
export class NotFound extends Error { constructor(what: string) { super(`The provider has no ${what}.`); this.name = 'NotFound' } }
