/**
 * Lithic behind the Card port (R17, ADR-3 section 2; the CARDS lane). Lithic is an issuer-processor: with a sponsor bank and a card network it
 * issues the cards; QED would be its program manager's partner. Chosen from the US, UK and EU study's card providers (Stripe Issuing, Marqeta,
 * Lithic, Adyen Issuing) because its specification is public, its Sandbox is free and immediate on sign-up, its Sandbox is a SEPARATE HOST from
 * production, and every part of the port has a documented sandbox simulation, 3-D Secure included (Stripe documents that Issuing's 3-D Secure
 * can be tested only in live mode, and its challenge is a code Stripe sends; Lithic lets the program answer a challenge in its own app, which is
 * where QED's passkey can be asked). US only: Lithic issues US cards in US dollars. No account was created and no key used; nothing was sent.
 *
 * Read 10 Dec 2026 (each page fetched as Lithic's own Markdown and OpenAPI definition):
 *   Environments and authentication: https://docs.lithic.com/docs/api-basics (Sandbox https://sandbox.lithic.com/v1, Production
 *     https://api.lithic.com/v1, "completely separate": keys, data and configuration do not carry over; the key is the raw Authorization header;
 *     amounts are integers in the currency's smallest unit)
 *   Sandbox: https://docs.lithic.com/docs/get-api-key ("Each account comes with a Sandbox API key"; "Our Sandbox environment is free to use")
 *   Idempotency: https://docs.lithic.com/docs/idempotent-requests (`Idempotency-Key`, ASCII, 255 at most; keys kept 30 days; supported on POST
 *     /v1/cards (and financial accounts); a replay with another body 422, after the card changed 409; PATCH is declarative, so naturally idempotent)
 *   Errors and limits: https://docs.lithic.com/docs/errors, https://docs.lithic.com/docs/rate-limits (429 "will not be processed"; Sandbox writes
 *     1 a second, cards 2)
 *   Cardholders: https://docs.lithic.com/reference/postaccountholders (KYC_EXEMPT: first_name, last_name, email, phone_number (E.164), address,
 *     kyc_exemption_type, external_id), https://docs.lithic.com/reference/getaccountholders (`external_id` filter)
 *   Cards: https://docs.lithic.com/reference/postcards, .../getcards (`memo`: "partial or full memo text"), .../getcardbytoken,
 *     .../patchcardbytoken (state OPEN, PAUSED, CLOSED; "setting a card to a CLOSED state is a final action")
 *   Authorisations: https://docs.lithic.com/reference/gettransactions, .../gettransactionbytoken, https://docs.lithic.com/docs/transactions
 *     (statuses, results, amounts negative for a debit), https://docs.lithic.com/docs/simulating-transactions and .../postsimulateauthorize
 *   3-D Secure: https://docs.lithic.com/docs/3ds-challenge-flow (Customer Orchestration: the `three_ds_authentication.challenge` event, about ten
 *     minutes to answer), .../postthreedschallengeresponse (APPROVE, DECLINE_BY_CUSTOMER; 404; 422 once answered),
 *     .../getthreedsauthenticationbytoken, .../postsimulateauthentication ("If CHALLENGE keyword is included, Lithic will trigger a challenge")
 *   Disputes: https://docs.lithic.com/reference/postdisputes, .../getdisputes (`transaction_tokens`), .../getdisputebytoken ("A transaction can
 *     only be disputed once")
 *   Tokenisation: https://docs.lithic.com/reference/gettokenizations, .../gettokenization, .../deactivatetokenization,
 *     .../postsimulatetokenizations; push provisioning (.../postcardwebprovision) "requires some additional setup": not built
 *   Webhooks: https://docs.lithic.com/docs/events-api (see ./hook.ts)
 *
 * Credentials (ADR-1 A1): Lithic documents NO key format, so `proveCredential` proves nothing ('unknown'). Its test environment is proved by
 * the second and third steps instead, which the money-mode lane's credential proof runs: the fixed separate host (sandbox.lithic.com), then
 * Lithic's own answer on a read-only endpoint of that host (a key that reads `GET /v1/card_programs` there is a Sandbox key; keys do not carry
 * over). Until that proof is joined to `select.ts`, a Lithic key is refused in sandbox mode and the simulator stands in (said).
 *
 * Idempotency (review M1): Lithic honours `Idempotency-Key` on card issue only (and a PATCH is declarative), so the adapter as a whole declares
 * none: a lookup's definite not-found then sends the row to an operator, never again to Lithic. `IDEMPOTENCY_BY_OPERATION` keeps each
 * operation's own case, cited, for the framework's per-operation rule when it comes. A call of several steps is bounded by one deadline under
 * the worker's own (`CALL_BUDGET_MS`): its last request is never sent once that deadline has passed.
 *
 * What never leaves this file: the card number (`pan`), security code (`cvv`), expiry and the token's device number (`dpan`). Lithic's Sandbox
 * returns `pan` and `cvv`; a test simulation needs them for its request, and they are read into a local and passed on, never returned, logged
 * or stored. Production returns them only to a PCI-compliant customer, and every test simulation is refused in live before any call.
 */
import { createHash } from 'node:crypto'
import { CallFailure, NotFound, type Abilities, type Amount, type ProviderRef } from '../../ports/common.ts'
import { targetOfCardKey, TEST_ONLY, type Card, type CardAuthorisation, type CardChallenge, type CardDispute, type Cardholder, type CardPort, type CardToken, type DeclineReason, type DisputeReason, type LimitPeriod } from '../../ports/card.ts'
import { mapProviderState } from '../../ports/states.ts'
import { codeOf, money } from '../../../shared/currency.ts'
import { contentHash } from '../../../shared/sha256.ts'
import { transportFailure } from '../http.ts'
import type { AdapterContext, AdapterInstance, AdapterModule, LookupResult } from '../types.ts'

export const LITHIC_SANDBOX = 'https://sandbox.lithic.com'
export const LITHIC_LIVE = 'https://api.lithic.com'
/** The key the local simulator accepts. Lithic documents no key format; this one is sent only to the simulator (a hosted flavour needs a real key). */
export const SIMULATOR_KEY = 'qed-lithic-simulator-key'
export const IDEMPOTENCY_WINDOW_MS = 30 * 86_400_000
/** One deadline for a call of several steps, under the worker's own (20 s, server/outbox-worker.ts): no request of the call is sent after it. */
export const CALL_BUDGET_MS = 15_000
/** The least time a request is started with: with less left before the deadline, it is not sent. */
const LEAST_FOR_A_REQUEST_MS = 50
const PAGE_SIZE = 100
const MAX_PAGES = 5
/** The program's currency: Lithic issues US cards in US dollars, and a limit or a dispute is in it. */
export const PROGRAM_CURRENCY = 'USD'
/** Lithic's documented example acceptor id, used for a simulated merchant. */
export const TEST_ACCEPTOR_ID = 'OODKZAPJVN4YS7O'
const MAX_ANSWER = 2_000_000

/**
 * Each change's idempotency at Lithic, as its pages say (read 10 Dec 2026): `key`, an `Idempotency-Key` honoured for its window; `declarative`, a PATCH
 * that states the end state, so sending it twice is sending it once; `none`, neither (sending it again could act twice). The adapter as a whole is
 * therefore `none`, and the worker never sends again after a not-found; this table is for the framework's per-operation rule.
 */
const IDEM_PAGE = 'https://docs.lithic.com/docs/idempotent-requests'
export const IDEMPOTENCY_BY_OPERATION: Readonly<Record<string, { kind: 'key' | 'declarative' | 'none'; windowMs: number | null; source: string }>> = {
  createCardholder: { kind: 'none', windowMs: null, source: IDEM_PAGE }, issueCard: { kind: 'key', windowMs: IDEMPOTENCY_WINDOW_MS, source: IDEM_PAGE },
  freeze: { kind: 'declarative', windowMs: null, source: IDEM_PAGE }, unfreeze: { kind: 'declarative', windowMs: null, source: IDEM_PAGE },
  approveChallenge: { kind: 'none', windowMs: null, source: 'https://docs.lithic.com/reference/postthreedschallengeresponse' }, declineChallenge: { kind: 'none', windowMs: null, source: 'https://docs.lithic.com/reference/postthreedschallengeresponse' },
  openDispute: { kind: 'none', windowMs: null, source: IDEM_PAGE }, removeToken: { kind: 'none', windowMs: null, source: IDEM_PAGE },
  testPurchase: { kind: 'none', windowMs: null, source: IDEM_PAGE }, testChallenge: { kind: 'none', windowMs: null, source: IDEM_PAGE }, testWalletToken: { kind: 'none', windowMs: null, source: IDEM_PAGE },
}
/**
 * How a Lithic key's environment is proved (ADR-1 A1, the lead's decision of 10 Dec): no documented key format; then the flavour's FIXED host
 * (Sandbox and Production are separate hosts, and keys do not carry over: docs/api-basics); then Lithic's own answer on a read-only endpoint of
 * that host, `GET /v1/card_programs` (reference/getcardprograms): a key that host answers belongs to its environment. For the money-mode lane's
 * credential proof and the framework's fixed-host proof.
 */
export const CREDENTIAL_PROOF = {
  formats: { test: [] as RegExp[], live: [] as RegExp[] },
  hosts: { test: 'sandbox.lithic.com', live: 'api.lithic.com' },
  lookup: { method: 'GET', path: '/v1/card_programs', source: 'https://docs.lithic.com/reference/getcardprograms', readOn: '2026-12-10' },
} as const
/** The third proof: read `GET /v1/card_programs?page_size=1` on the flavour's host. 200: the key is of `environment`; 401: it proves nothing (null). */
export async function proveByLookup(o: { key: string; baseUrl: string; environment: 'test' | 'live'; transport: typeof fetch }): Promise<'test' | 'live' | null> {
  let res: Response
  try { res = await o.transport(`${o.baseUrl}${CREDENTIAL_PROOF.lookup.path}?page_size=1`, { method: 'GET', headers: { Authorization: o.key, Accept: 'application/json' } }) } catch { return null }
  return res.status === 200 ? o.environment : null
}

export const abilities: Abilities = {
  lookupByReference: true, idempotency: { supported: false, windowMs: null }, refunds: false, partFills: false, webhooks: true, statements: false, retentionMs: null,
  source: [
    { url: 'https://docs.lithic.com/docs/api-basics', readOn: '2026-12-10' },
    { url: 'https://docs.lithic.com/docs/idempotent-requests', readOn: '2026-12-10' },
    { url: 'https://docs.lithic.com/reference/getaccountholders', readOn: '2026-12-10' },
    { url: 'https://docs.lithic.com/reference/getcards', readOn: '2026-12-10' },
    { url: 'https://docs.lithic.com/reference/getdisputes', readOn: '2026-12-10' },
    { url: 'https://docs.lithic.com/docs/events-api', readOn: '2026-12-10' },
  ],
}

/** Lithic documents no key format, so a key proves no environment by its form (ADR-1 A1, first step); see the header for the other two steps. */
export function proveCredential(_secret: string): 'test' | 'live' | 'unknown' { return 'unknown' }

// ------------------------------------------------------------------------------------------------ QED's words for Lithic's values

const CARD_STATE: Readonly<Record<string, Card['state']>> = { OPEN: 'active', PAUSED: 'frozen', CLOSED: 'cancelled', PENDING_ACTIVATION: 'pending', PENDING_FULFILLMENT: 'pending' }
const PERIOD_IN: Readonly<Record<string, LimitPeriod>> = { TRANSACTION: 'transaction', MONTHLY: 'month', ANNUALLY: 'year', FOREVER: 'ever' }
const PERIOD_OUT: Readonly<Record<LimitPeriod, string>> = { transaction: 'TRANSACTION', month: 'MONTHLY', year: 'ANNUALLY', ever: 'FOREVER' }
/** Lithic's transaction status onto the card-authorisation machine: a PENDING transaction is an approved hold waiting to be cleared. */
export const AUTH_STATE: Readonly<Record<string, string>> = { PENDING: 'approved', SETTLED: 'captured', VOIDED: 'reversed', DECLINED: 'declined', EXPIRED: 'expired' }
const DECLINE: Readonly<Record<string, DeclineReason>> = {
  CARD_PAUSED: 'card-frozen', CARD_CLOSED: 'card-cancelled', USER_TRANSACTION_LIMIT: 'over-limit', INSUFFICIENT_FUNDS: 'insufficient-funds', INSUFFICIENT_FUNDS_PRELOAD: 'insufficient-funds',
  SUSPECTED_FRAUD: 'suspected-fraud', FRAUD_ADVICE: 'suspected-fraud', ACCOUNT_PAUSED: 'account-paused', ACCOUNT_STATE_TRANSACTION_FAIL: 'account-paused',
}
const REASON_OUT: Readonly<Record<DisputeReason, string>> = {
  'not-recognised': 'FRAUD_OTHER', 'not-received': 'GOODS_SERVICES_NOT_RECEIVED', 'not-as-described': 'GOODS_SERVICES_NOT_AS_DESCRIBED', duplicate: 'DUPLICATED',
  'wrong-amount': 'INCORRECT_AMOUNT', cancelled: 'CANCELLED', 'refund-not-processed': 'REFUND_NOT_PROCESSED', other: 'OTHER',
}
const REASON_IN: Readonly<Record<string, DisputeReason>> = {
  FRAUD_CARD_NOT_PRESENT: 'not-recognised', FRAUD_CARD_PRESENT: 'not-recognised', FRAUD_OTHER: 'not-recognised', MISSING_AUTH: 'not-recognised',
  GOODS_SERVICES_NOT_RECEIVED: 'not-received', GOODS_SERVICES_NOT_AS_DESCRIBED: 'not-as-described', DUPLICATED: 'duplicate', INCORRECT_AMOUNT: 'wrong-amount',
  CANCELLED: 'cancelled', RECURRING_TRANSACTION_NOT_CANCELLED: 'cancelled', REFUND_NOT_PROCESSED: 'refund-not-processed', OTHER: 'other', ATM_CASH_MISDISPENSE: 'other', PROCESSING_ERROR: 'other',
}
const DISPUTE_STATE: Readonly<Record<string, CardDispute['state']>> = {
  NEW: 'opened', PENDING_CUSTOMER: 'needs-information', SUBMITTED: 'submitted', REPRESENTMENT: 'contested', PREARBITRATION: 'contested', ARBITRATION: 'contested', CASE_WON: 'won', CASE_CLOSED: 'closed',
}
const RESOLUTION: Readonly<Record<string, string>> = {
  REFUNDED: 'refunded', REFUNDED_AFTER_CHARGEBACK: 'refunded', WITHDRAWN: 'withdrawn', WON_ARBITRATION: 'won', WON_FIRST_CHARGEBACK: 'won', WON_PREARBITRATION: 'won',
  CASE_LOST: 'lost', NETWORK_REJECTED: 'lost', PREARBITRATION_REJECTED: 'lost', PROCESSOR_REJECTED_OTHER: 'lost', PAST_FILING_DATE: 'filed too late',
  NO_DISPUTE_RIGHTS_3DS: 'no dispute rights', NO_DISPUTE_RIGHTS_BELOW_THRESHOLD: 'no dispute rights', NO_DISPUTE_RIGHTS_CONTACTLESS: 'no dispute rights',
  NO_DISPUTE_RIGHTS_HYBRID: 'no dispute rights', NO_DISPUTE_RIGHTS_MAX_CHARGEBACKS: 'no dispute rights', NO_DISPUTE_RIGHTS_OTHER: 'no dispute rights',
}
const TOKEN_STATE: Readonly<Record<string, CardToken['state']>> = { ACTIVE: 'active', PAUSED: 'paused', DEACTIVATED: 'removed', PENDING_2FA: 'pending', PENDING_ACTIVATION: 'pending' }
const WALLET_IN: Readonly<Record<string, string>> = { APPLE_PAY: 'apple-pay', GOOGLE_PAY: 'google-pay', ANDROID_PAY: 'google-pay', SAMSUNG_PAY: 'samsung-pay' }
const WALLET_OUT: Readonly<Record<string, string>> = { 'apple-pay': 'APPLE_PAY', 'google-pay': 'GOOGLE', 'samsung-pay': 'SAMSUNG_PAY' }

/** A Lithic token is a UUID; anything else in a reference position is not an answer Lithic documents. */
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
/** The external id of a cardholder enrolled under this key: a UUID made from QED's reference (the list filter takes a UUID). */
export function externalIdOf(key: string): string {
  const h = createHash('sha256').update(`qed-cardholder:${key}`).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`
}
/** The memo of a card issued under this key, so that it can be found again by QED's reference (the list filter matches memo text). */
export const memoOf = (key: string): string => `QED ${createHash('sha256').update(`qed-card:${key}`).digest('hex').slice(0, 24)}`
/** An exact time from a field, as ISO text, or null: never a time the answer does not state. */
const isoTime = (v: unknown): string | null => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null)
/** Only printable text of a merchant's name, at most 40 characters: a descriptor is shown, never interpreted. */
const cleanText = (v: unknown, max = 40): string => (typeof v === 'string' ? v.replace(/[^\x20-\x7e]/g, '').trim().slice(0, max) : '')

// ------------------------------------------------------------------------------------------------ the adapter

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

export interface LithicOptions { budgetMs?: number; pageSize?: number }
export function createLithic(ctx: AdapterContext): AdapterInstance { return createLithicWith(ctx, {}) }
export function createLithicWith(ctx: AdapterContext, opts: LithicOptions): AdapterInstance {
  const budgetMs = opts.budgetMs ?? CALL_BUDGET_MS, pageSize = opts.pageSize ?? PAGE_SIZE
  const hosted = ctx.baseUrl === LITHIC_SANDBOX || ctx.baseUrl === LITHIC_LIVE
  const live = ctx.baseUrl === LITHIC_LIVE
  const key = ctx.secret ?? (hosted ? null : SIMULATOR_KEY)
  const doubt = (what: string): CallFailure => new CallFailure('in-doubt', `Lithic's answer ${what}: it may have acted.`)

  /**
   * One request. A failure before the request reached Lithic is decided by the shared transport alone (`transportFailure`: no connection, or an
   * error on connecting or looking up the address, is "not sent"; anything later is in doubt). An answer is classified here: 2xx is read; 400, 401,
   * 403, 404, 405, 413, 415 and 422 are Lithic's documented refusals (it did not act); every other status, 408, 409, 425, 429 and 5xx included, is
   * in doubt and is settled by asking, never by sending again.
   */
  async function call(method: 'GET' | 'POST' | 'PATCH', path: string, o: { body?: Obj; idempotencyKey?: string; deadline?: number } = {}): Promise<{ status: number; json: unknown }> {
    if (key === null) throw new CallFailure('refused', 'Lithic needs its API key and none is set: nothing was sent.')
    const headers: Record<string, string> = { Authorization: key, Accept: 'application/json' }
    if (o.body) headers['Content-Type'] = 'application/json'
    if (o.idempotencyKey) headers['Idempotency-Key'] = o.idempotencyKey
    // a call of several steps: no request starts after its deadline, and none outlives it (the worker treats the call as in doubt from then on)
    const left = o.deadline === undefined ? null : o.deadline - ctx.now()
    if (left !== null && left < LEAST_FOR_A_REQUEST_MS) throw new CallFailure('in-doubt', 'The call\'s deadline passed before its next request: that request was not made, and the call as a whole is in doubt.')
    let res: Response
    try { res = await ctx.transport(`${ctx.baseUrl}/v1${path}`, { method, headers, ...(o.body ? { body: JSON.stringify(o.body) } : {}), ...(left !== null ? { signal: AbortSignal.timeout(left) } : {}) }) } catch (e) { throw transportFailure(e, 'Lithic') }
    let text: string
    try { text = await res.text() } catch { throw doubt('was cut off before it was read') }
    if (text.length > MAX_ANSWER) throw doubt('was larger than any it documents')
    let json: unknown = null
    if (text.trim()) { try { json = JSON.parse(text) as unknown } catch { json = undefined } }
    return { status: res.status, json }
  }
  const REFUSALS = new Set([400, 401, 403, 404, 405, 413, 415, 422])
  /** The fixed reading of a refusal (never Lithic's own text, which is not shown to anyone). */
  function refusal(status: number, what: string): CallFailure {
    const why = status === 401 || status === 403 ? 'Lithic did not accept the API key' : status === 404 ? `Lithic has no such ${what}` : status === 422 ? `Lithic could not ${what === 'card' ? 'do this to the card' : `accept this ${what}`}` : `Lithic refused the request for the ${what} as malformed`
    return new CallFailure('refused', `${why} (HTTP ${status}). Nothing was done.`, { status })
  }
  /** A change's answer: the object Lithic returned, or the failure it means. */
  async function change(method: 'POST' | 'PATCH', path: string, what: string, o: { body?: Obj; idempotencyKey?: string; deadline?: number }): Promise<{ status: number; json: unknown }> {
    const r = await call(method, path, o)
    if (r.status >= 200 && r.status < 300) return r
    if (REFUSALS.has(r.status)) throw refusal(r.status, what)
    throw new CallFailure('in-doubt', `Lithic answered HTTP ${r.status} to the request for the ${what}: it may have acted.`, { status: r.status })
  }
  /** A read: the object, a definite not-found, or a failure (a read is never "in doubt" about money, but its failure is reported as one). */
  async function read(path: string, what: string, deadline?: number): Promise<Obj> {
    const r = await call('GET', path, deadline === undefined ? {} : { deadline })
    if (r.status === 404) throw new NotFound(what)
    if (r.status !== 200) { if (REFUSALS.has(r.status)) throw refusal(r.status, what); throw new CallFailure('in-doubt', `Lithic answered HTTP ${r.status} when asked for the ${what}.`, { status: r.status }) }
    if (!isObj(r.json)) throw doubt(`about the ${what} was not the object it documents`)
    return r.json
  }
  /** Every page of a list, up to five; a list longer than that is in doubt (a list cut short could be read as a not-found), never cut in silence. */
  async function readList(path: string, what: string): Promise<Obj[]> {
    const out: Obj[] = []
    const first = `${path}${path.includes('?') ? '&' : '?'}page_size=${pageSize}`
    let next: string | null = null
    for (let page = 0; page < MAX_PAGES; page++) {
      const j = await read(next === null ? first : `${first}&starting_after=${encodeURIComponent(next)}`, what)
      if (!Array.isArray(j.data)) throw doubt(`listing ${what} had no list`)
      const items = j.data.filter(isObj)
      out.push(...items)
      if (j.has_more !== true) return out
      next = items.length && typeof items[items.length - 1]!.token === 'string' ? items[items.length - 1]!.token as string : null
      if (next === null) throw doubt(`listing ${what} said there was more and gave no place to continue from`)
    }
    throw new CallFailure('in-doubt', `Lithic's list of ${what} is longer than ${MAX_PAGES} pages: it was not read to its end, so nothing is concluded from it.`)
  }

  const cents = (a: Amount, what: string): number => {
    let code: string
    try { code = codeOf(a) } catch { throw new CallFailure('refused', `The ${what} is not in a currency QED holds. Nothing was sent.`) }
    if (code !== PROGRAM_CURRENCY || a.exponent !== 2) throw new CallFailure('refused', `This card program is in US dollars: the ${what} must be too. Nothing was sent.`)
    if (a.minor < 0n || a.minor > 1_000_000_000_00n) throw new CallFailure('refused', `The ${what} is out of range. Nothing was sent.`)
    return Number(a.minor)
  }
  const usd = (minor: number): Amount => money(PROGRAM_CURRENCY, minor)
  const amountIn = (code: unknown, minor: unknown, exponent: unknown = 2): Amount => {
    if (typeof minor !== 'number' || !Number.isSafeInteger(minor)) throw doubt('carried an amount that is not whole minor units')
    const c = typeof code === 'string' && /^[A-Z]{3}$/.test(code) ? code : PROGRAM_CURRENCY
    let a: Amount
    try { a = money(c, Math.abs(minor)) } catch { throw doubt(`carried an amount in ${c}, a currency QED does not hold`) }
    if (a.exponent !== exponent) throw doubt(`counted ${c} at an exponent QED does not`)
    return a
  }

  function toCard(j: Obj): Card {
    if (typeof j.token !== 'string' || !UUID.test(j.token) || typeof j.last_four !== 'string' || !/^\d{4}$/.test(j.last_four)) throw doubt('lacks the card\'s reference or its last four digits')
    const limit = typeof j.spend_limit === 'number' && Number.isSafeInteger(j.spend_limit) && j.spend_limit > 0 ? j.spend_limit : 0
    const code = typeof j.cardholder_currency === 'string' ? j.cardholder_currency : PROGRAM_CURRENCY
    return {
      // an allow-list: nothing else of Lithic's card is copied (never pan, cvv, exp_month, exp_year)
      cardId: j.token, last4: j.last_four, state: CARD_STATE[String(j.state)] ?? 'unknown',
      kind: j.type === 'VIRTUAL' ? 'virtual' : j.type === 'PHYSICAL' ? 'physical' : 'unknown',
      spendLimit: limit > 0 ? amountIn(code, limit) : null, spendLimitPeriod: limit > 0 ? PERIOD_IN[String(j.spend_limit_duration)] ?? null : null,
    }
  }
  function toCardholder(j: Obj): Cardholder {
    if (typeof j.token !== 'string' || !UUID.test(j.token) || typeof j.account_token !== 'string' || !UUID.test(j.account_token)) throw doubt('lacks the cardholder\'s or the account\'s reference')
    const st = String(j.status)
    return { cardholderId: j.token, accountRef: j.account_token, state: st === 'ACCEPTED' ? 'accepted' : st === 'REJECTED' ? 'rejected' : /^PENDING_/.test(st) ? 'pending' : 'unknown' }
  }
  function toAuthorisation(j: Obj): CardAuthorisation {
    if (typeof j.token !== 'string' || !UUID.test(j.token) || typeof j.card_token !== 'string' || !UUID.test(j.card_token)) throw doubt('lacks the purchase\'s or the card\'s reference')
    // the amount the merchant asked for, whatever became of it: the first event's cardholder amount (negative for a debit), else the authorisation amount
    const ev = Array.isArray(j.events) && isObj(j.events[0]) ? j.events[0] : null
    const ch = ev && isObj(ev.amounts) && isObj(ev.amounts.cardholder) ? ev.amounts.cardholder : null
    const amount = ch ? amountIn(ch.currency, ch.amount) : amountIn(j.merchant_currency, j.amount)
    const m = mapProviderState('card-authorisation', AUTH_STATE, String(j.status))
    const result = String(j.result)
    return {
      authorisationId: j.token, cardId: j.card_token, amount, merchant: cleanText(isObj(j.merchant) ? j.merchant.descriptor : '') || 'Unnamed merchant',
      state: m.state as CardAuthorisation['state'], declineReason: m.state === 'declined' ? DECLINE[result] ?? 'other' : null,
      at: typeof j.created === 'string' && !Number.isNaN(Date.parse(j.created)) ? new Date(j.created).toISOString() : new Date(0).toISOString(),
    }
  }
  function toChallenge(j: Obj): CardChallenge {
    if (typeof j.token !== 'string' || !UUID.test(j.token) || typeof j.card_token !== 'string' || !UUID.test(j.card_token)) throw doubt('lacks the 3-D Secure check\'s or the card\'s reference')
    const t = isObj(j.transaction) ? j.transaction : null
    const meta = isObj(j.challenge_metadata) ? j.challenge_metadata : null
    const result = String(j.authentication_result)
    const timedOut = meta?.status === 'CARDHOLDER_TIMEOUT'
    const state: CardChallenge['state'] = result === 'PENDING_CHALLENGE' ? 'awaiting-cardholder' : result === 'SUCCESS' ? 'approved' : result === 'DECLINE' ? (timedOut ? 'expired' : 'declined') : 'unknown'
    return {
      challengeId: j.token, cardId: j.card_token, amount: t && typeof t.amount === 'number' ? amountIn(t.currency, t.amount, typeof t.currency_exponent === 'number' ? t.currency_exponent : 2) : null,
      merchant: cleanText(isObj(j.merchant) ? j.merchant.name : '') || 'Unnamed merchant', state, expiresAt: null,
    }
  }
  function toDispute(j: Obj): CardDispute {
    if (typeof j.token !== 'string' || !UUID.test(j.token) || typeof j.transaction_token !== 'string' || !UUID.test(j.transaction_token)) throw doubt('lacks the dispute\'s or the purchase\'s reference')
    const res = j.resolution_reason === null || j.resolution_reason === undefined ? null : RESOLUTION[String(j.resolution_reason)] ?? 'other'
    // `created`: "Timestamp of when first Dispute was reported" (reference/getdisputes): when the issuer-processor received it
    return { disputeId: j.token, authorisationId: j.transaction_token, amount: amountIn(PROGRAM_CURRENCY, j.amount), reason: REASON_IN[String(j.reason)] ?? 'other', state: DISPUTE_STATE[String(j.status)] ?? 'unknown', filedAt: isoTime(j.created), resolution: res }
  }
  function toToken(j: Obj): CardToken {
    if (typeof j.token !== 'string' || !UUID.test(j.token) || typeof j.card_token !== 'string' || !UUID.test(j.card_token)) throw doubt('lacks the token\'s or the card\'s reference')
    const name = String(j.token_requestor_name ?? '')
    // never dpan or token_unique_reference: a device number is a card number
    return { tokenId: j.token, cardId: j.card_token, wallet: WALLET_IN[name] ?? (cleanText(name, 40).toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'unknown'), state: TOKEN_STATE[String(j.status)] ?? 'unknown' }
  }

  /** The card's own numbers for a test simulation: read into a local, passed to the simulation, never returned or kept. Refused in live. */
  async function testDetails(cardId: ProviderRef, what: string, deadline: number): Promise<{ pan: string; cvv: string; expiry: string }> {
    if (live) throw new CallFailure('refused', `A ${what} exists only in a test environment: none is made in live. Nothing was sent.`)
    if (!UUID.test(cardId)) throw new CallFailure('refused', 'That is not a card reference Lithic gave. Nothing was sent.')
    const c = await read(`/cards/${cardId}`, 'card', deadline)
    const pan = typeof c.pan === 'string' && /^\d{16}$/.test(c.pan) ? c.pan : null
    if (!pan) throw new CallFailure('refused', `Lithic did not give this card's number to QED, so no ${what} can be simulated. Nothing was sent.`)
    return { pan, cvv: typeof c.cvv === 'string' ? c.cvv : '', expiry: typeof c.exp_month === 'string' && typeof c.exp_year === 'string' ? `${c.exp_month}/${c.exp_year.slice(-2)}` : '' }
  }
  const merchantName = (m: string): string => { const t = cleanText(m, 25); if (!t) throw new CallFailure('refused', 'A merchant needs a name. Nothing was sent.'); return t }
  const ref = (v: string, what: string): string => { if (!UUID.test(v)) throw new CallFailure('refused', `That is not a ${what} reference Lithic gave. Nothing was sent.`); return v }

  /** Approve or decline a waiting 3-D Secure check: read it (the fetch is the fact), then answer it, both before the call's deadline. */
  async function answer(challengeId: ProviderRef, approve: boolean, idempotencyKey: string): Promise<CardChallenge> {
    const deadline = ctx.now() + budgetMs
    const before = toChallenge(await read(`/three_ds_authentication/${ref(challengeId, '3-D Secure check')}`, '3-D Secure check', deadline))
    if (before.state !== 'awaiting-cardholder') throw new CallFailure('refused', 'This 3-D Secure check is no longer waiting for an answer. Nothing was sent.')
    const r = await call('POST', '/three_ds_decisioning/challenge_response', { body: { token: challengeId, challenge_response: approve ? 'APPROVE' : 'DECLINE_BY_CUSTOMER' }, idempotencyKey, deadline })
    if (r.status >= 200 && r.status < 300) return { ...before, state: approve ? 'approved' : 'declined' }
    // "a response was already set": by an earlier attempt of this very request, perhaps, so it is in doubt and looked up, never read as a refusal
    if (r.status === 422) throw new CallFailure('in-doubt', 'Lithic says the check already has an answer: an earlier attempt of this request may have given it.', { status: 422 })
    if (REFUSALS.has(r.status)) throw refusal(r.status, '3-D Secure answer')
    throw new CallFailure('in-doubt', `Lithic answered HTTP ${r.status} to the 3-D Secure answer: it may have taken it.`, { status: r.status })
  }

  const port: CardPort = {
    async createCardholder(req) {
      // the details are resolved from their reference only now, at send time (they are never in the outbox row)
      const d = req.details as typeof req.details | null
      if (!d || typeof d !== 'object' || typeof d.address !== 'object' || d.address === null) throw new CallFailure('refused', 'The cardholder\'s details were not resolved for this request. Nothing was sent.')
      // the approval bound the details by their hash: details that differ (a record changed after it was approved) are never sent
      if (typeof req.detailsHash !== 'string' || contentHash(d) !== req.detailsHash) throw new CallFailure('refused', 'The cardholder\'s details are not the ones approved. Nothing was sent.')
      const a = d.address
      const body: Obj = {
        workflow: 'KYC_EXEMPT', kyc_exemption_type: 'PREPAID_CARD_USER', first_name: d.givenName, last_name: d.familyName, email: d.email, phone_number: d.phone,
        address: { address1: a.line1, ...(a.line2 ? { address2: a.line2 } : {}), city: a.city, ...(a.region ? { state: a.region } : {}), ...(a.postalCode ? { postal_code: a.postalCode } : {}), country: a.country },
        external_id: externalIdOf(req.idempotencyKey),
      }
      const r = await change('POST', '/account_holders', 'cardholder', { body, idempotencyKey: req.idempotencyKey })
      if (!isObj(r.json)) throw doubt('to the enrolment was not the object it documents')
      return toCardholder(r.json)
    },
    async issueCard(req) {
      if (req.kind !== 'virtual') throw new CallFailure('refused', 'A physical card needs a product configured with Lithic first: only virtual cards are issued here. Nothing was sent.')
      const limit = req.spendLimit === null ? 0 : cents(req.spendLimit, 'spending limit')
      if (limit > 0 && req.spendLimitPeriod === null) throw new CallFailure('refused', 'A spending limit needs its period. Nothing was sent.')
      // the request names the cardholder QED enrolled; the account is read from Lithic now, never carried in the row
      const holder = await read(`/account_holders/${ref(req.cardholderId, 'cardholder')}`, 'cardholder')
      const account = typeof holder.account_token === 'string' ? ref(holder.account_token, 'account') : (() => { throw doubt('lacks the cardholder\'s account reference') })()
      const body: Obj = { type: 'VIRTUAL', account_token: account, memo: memoOf(req.idempotencyKey), state: 'OPEN', ...(limit > 0 ? { spend_limit: limit, spend_limit_duration: PERIOD_OUT[req.spendLimitPeriod!] } : {}) }
      const r = await change('POST', '/cards', 'card', { body, idempotencyKey: req.idempotencyKey })
      if (!isObj(r.json)) throw doubt('to the new card was not the object it documents')
      return toCard(r.json)
    },
    async freeze(req) { const r = await change('PATCH', `/cards/${ref(req.cardId, 'card')}`, 'card', { body: { state: 'PAUSED' } }); if (!isObj(r.json)) throw doubt('to the freeze was not the card'); return toCard(r.json) },
    async unfreeze(req) { const r = await change('PATCH', `/cards/${ref(req.cardId, 'card')}`, 'card', { body: { state: 'OPEN' } }); if (!isObj(r.json)) throw doubt('to the unfreeze was not the card'); return toCard(r.json) },
    async getCard(cardId) { return toCard(await read(`/cards/${ref(cardId, 'card')}`, 'card')) },
    async listAuthorisations(cardId) { return (await readList(`/transactions?card_token=${ref(cardId, 'card')}`, 'purchases')).map(toAuthorisation) },
    async getChallenge(challengeId) { return toChallenge(await read(`/three_ds_authentication/${ref(challengeId, '3-D Secure check')}`, '3-D Secure check')) },
    async approveChallenge(req) { return answer(req.challengeId, true, req.idempotencyKey) },
    async declineChallenge(req) { return answer(req.challengeId, false, req.idempotencyKey) },
    async openDispute(req) {
      const deadline = ctx.now() + budgetMs
      const tx = ref(req.authorisationId, 'purchase')
      const amount = cents(req.amount, 'amount disputed')
      if (amount <= 0) throw new CallFailure('refused', 'A dispute is for more than nothing. Nothing was sent.')
      // the fetch is the fact: the purchase exists at Lithic. (`learnedOn` is QED's record for the household's own clock; Lithic takes no such field.)
      await read(`/transactions/${tx}`, 'purchase', deadline)
      const body: Obj = { transaction_token: tx, amount, reason: REASON_OUT[req.reason], customer_filed_date: new Date(ctx.now()).toISOString() }
      try {
        const r = await change('POST', '/disputes', 'dispute', { body, idempotencyKey: req.idempotencyKey, deadline })
        if (!isObj(r.json)) throw doubt('to the dispute was not the object it documents')
        return toDispute(r.json)
      } catch (e) {
        // "A transaction can only be disputed once": a refusal because one exists is the one asked for, so it is found and returned
        if (!(e instanceof CallFailure) || e.kind !== 'refused' || e.detail.status !== 422) throw e
        const found = await disputeFor(tx)
        if (found) return found
        throw e
      }
    },
    async getDispute(disputeId) { return toDispute(await read(`/disputes/${ref(disputeId, 'dispute')}`, 'dispute')) },
    async listTokens(cardId) { return (await readList(`/tokenizations?card_token=${ref(cardId, 'card')}`, 'wallet tokens')).map(toToken) },
    async removeToken(req) {
      const id = ref(req.tokenId, 'wallet token')
      await change('POST', `/tokenizations/${id}/deactivate`, 'wallet token', { idempotencyKey: req.idempotencyKey })
      return toToken(await read(`/tokenizations/${id}`, 'wallet token'))
    },
    async testPurchase(req) {
      const deadline = ctx.now() + budgetMs
      const amount = cents(req.amount, 'test purchase')
      const d = await testDetails(req.cardId, 'test purchase', deadline)
      const r = await call('POST', '/simulate/authorize', { body: { amount, descriptor: merchantName(req.merchant), pan: d.pan, mcc: '5812', merchant_acceptor_id: TEST_ACCEPTOR_ID }, idempotencyKey: req.idempotencyKey, deadline })
      // a declined simulation is an answer, not a failure: Lithic answers 422 with the transaction's token
      const token = isObj(r.json) && typeof r.json.token === 'string' ? r.json.token : null
      if (r.status === 201 || r.status === 200 || (r.status === 422 && token)) {
        if (!token || !UUID.test(token)) throw doubt('to the test purchase lacks the purchase\'s reference')
        return toAuthorisation(await read(`/transactions/${token}`, 'purchase'))
      }
      if (REFUSALS.has(r.status)) throw refusal(r.status, 'test purchase')
      throw new CallFailure('in-doubt', `Lithic answered HTTP ${r.status} to the test purchase: it may have made it.`, { status: r.status })
    },
    async testChallenge(req) {
      const deadline = ctx.now() + budgetMs
      const amount = cents(req.amount, 'test check')
      const d = await testDetails(req.cardId, 'test 3-D Secure check', deadline)
      const r = await change('POST', '/three_ds_authentication/simulate', '3-D Secure check', { body: { merchant: { country: 'USA', id: TEST_ACCEPTOR_ID, mcc: '5812', name: merchantName(req.merchant) }, pan: d.pan, transaction: { amount, currency: PROGRAM_CURRENCY } }, idempotencyKey: req.idempotencyKey, deadline })
      const token = isObj(r.json) && typeof r.json.token === 'string' && UUID.test(r.json.token) ? r.json.token : null
      if (!token) throw doubt('to the test check lacks its reference')
      return toChallenge(await read(`/three_ds_authentication/${token}`, '3-D Secure check'))
    },
    async testWalletToken(req) {
      const deadline = ctx.now() + budgetMs
      const source = WALLET_OUT[req.wallet]
      if (!source) throw new CallFailure('refused', 'That is not a wallet this card program offers. Nothing was sent.')
      const d = await testDetails(req.cardId, 'test wallet token', deadline)
      const r = await change('POST', '/simulate/tokenizations', 'wallet token', { body: { pan: d.pan, cvv: d.cvv, expiration_date: d.expiry, tokenization_source: source }, idempotencyKey: req.idempotencyKey, deadline })
      if (!isObj(r.json)) throw doubt('to the test wallet token was not the object it documents')
      return toToken(r.json)
    },
  }

  async function disputeFor(tx: string): Promise<CardDispute | null> {
    const list = await readList(`/disputes?transaction_tokens=${tx}`, 'disputes')
    const d = list.find((x) => x.transaction_token === tx)
    return d ? toDispute(d) : null
  }
  const found = <T extends object>(providerRef: string, outcome: T): LookupResult => ({ providerRef, outcome })
  const cannotAsk = (why: string): CallFailure => new CallFailure('in-doubt', `${why}: it cannot be looked up by QED's reference, so it waits for an operator.`)
  const changedMeanwhile = (what: string): CallFailure => new CallFailure('in-doubt', `${what} is not in the state this request asked for: it may never have been done, or been done and changed again since, so nothing is concluded and nothing is sent again.`)
  /** The object a change acted on: from the original request when the worker passes it (the framework's round 3), else from the key that names it. */
  const targetOf = (operation: string, key: string, request: unknown, field: string): string | null => {
    const v = isObj(request) ? request[field] : undefined
    return typeof v === 'string' ? v : targetOfCardKey(key, operation)
  }

  return {
    ports: { card: port },
    /**
     * Ask Lithic whether it did what an in-doubt row asked (a DEFINITE not-found is null; a failed lookup throws). A new object is found by what QED
     * wrote on it (a cardholder's external id, a card's memo); a change to an existing one by the state it asked for, and a state that differs is in
     * doubt, never a not-found (it may have been done and changed since, and sending it again could undo a later change). A check that lapsed is not
     * an answer. A test simulation cannot be found. The adapter declares no idempotency, so a not-found goes to an operator and is never sent again.
     */
    async lookup(portId: string, operation: string, idempotencyKey: string, request?: unknown) {
      if (portId !== 'card') return null
      if (TEST_ONLY.includes(operation)) throw cannotAsk('A test simulation')
      if (operation === 'createCardholder') {
        const ext = externalIdOf(idempotencyKey)
        const h = (await readList(`/account_holders?external_id=${ext}`, 'cardholders')).find((x) => x.external_id === ext)
        if (!h) return null
        const c = toCardholder(h)
        return found(c.cardholderId, c)
      }
      if (operation === 'issueCard') {
        const memo = memoOf(idempotencyKey)
        const c = (await readList(`/cards?memo=${encodeURIComponent(memo)}`, 'cards')).find((x) => x.memo === memo)
        if (!c) return null
        const card = toCard(c)
        return found(card.cardId, card)
      }
      const field = operation === 'freeze' || operation === 'unfreeze' ? 'cardId' : operation === 'openDispute' ? 'authorisationId' : operation === 'removeToken' ? 'tokenId' : 'challengeId'
      const target = targetOf(operation, idempotencyKey, request, field)
      if (!target || !UUID.test(target)) throw cannotAsk(`This ${operation} names no object`)
      if (operation === 'freeze' || operation === 'unfreeze') {
        let card: Card
        try { card = toCard(await read(`/cards/${target}`, 'card')) } catch (e) { if (e instanceof NotFound) return null; throw e }
        if (card.state === (operation === 'freeze' ? 'frozen' : 'active')) return found(card.cardId, card)
        throw changedMeanwhile('The card')
      }
      if (operation === 'approveChallenge' || operation === 'declineChallenge') {
        let ch: CardChallenge
        try { ch = toChallenge(await read(`/three_ds_authentication/${target}`, '3-D Secure check')) } catch (e) { if (e instanceof NotFound) return null; throw e }
        if (ch.state === 'awaiting-cardholder') return null // definitely not answered yet
        if (ch.state === (operation === 'approveChallenge' ? 'approved' : 'declined')) return found(ch.challengeId, ch)
        throw changedMeanwhile(ch.state === 'expired' ? 'The check lapsed without an answer: it' : 'The check')
      }
      if (operation === 'openDispute') { const d = await disputeFor(target); return d ? found(d.disputeId, d) : null }
      if (operation === 'removeToken') {
        let t: CardToken
        try { t = toToken(await read(`/tokenizations/${target}`, 'wallet token')) } catch (e) { if (e instanceof NotFound) return null; throw e }
        if (t.state === 'removed') return found(t.tokenId, t)
        throw changedMeanwhile('The wallet token')
      }
      throw cannotAsk(`"${operation}" is not a card change`)
    },
  }
}

export const adapter: AdapterModule = {
  id: 'lithic', name: 'Lithic (card issuing, US)', ports: ['card'], abilities, proveCredential,
  flavours: {
    simulator: { path: '/lithic' },
    'test-environment': { baseUrl: LITHIC_SANDBOX, hosts: ['sandbox.lithic.com'], credential: 'required' },
    live: { baseUrl: LITHIC_LIVE, hosts: ['api.lithic.com'], credential: 'required' },
  },
  create: createLithic,
}
