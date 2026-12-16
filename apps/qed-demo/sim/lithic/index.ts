/**
 * The simulator of Lithic's documented subset that server/adapters/lithic uses (read 10 Dec 2026, the pages cited there). Lithic's sandbox
 * (sandbox.lithic.com) is the real test environment; this is QED's local stand-in for it, on loopback, with no account and no key of Lithic's.
 *
 *   POST /v1/account_holders            KYC_EXEMPT enrolment only (the one workflow the adapter uses): status ACCEPTED, `external_id` kept
 *   GET  /v1/account_holders            `external_id` filter; GET /v1/account_holders/{token}
 *   GET  /v1/card_programs              the read-only request the credential's third proof makes (reference/getcardprograms)
 *   Lists                               `page_size` (1 to 100, 50 by default), `starting_after` and `has_more`, as documented for every list
 *   Card numbers                        Lithic's own documented test numbers: 4111111289144142 (the OpenAPI's card examples), 4111111187423657
 *                                       (docs/simulate-auth) and 4111111503827704 (docs/simulating-transactions); a token's device number is the
 *                                       documented 5489123487251234 (the OpenAPI's tokenization example). A simulator that needs more makes numbers
 *                                       that FAIL Luhn's check, so that none can be a real card's.
 *   POST /v1/cards                      `Idempotency-Key` honoured for 30 days: the same body again returns the same card (201), another body
 *                                       422, a replay after the card was changed 409 with `conflicts_with`; a new card answers 200 (the OpenAPI)
 *   GET  /v1/cards, GET/PATCH /v1/cards/{token}   `memo` filter (partial text), `account_token`; PATCH state OPEN, PAUSED or CLOSED (CLOSED
 *                                       is final); the card carries `pan` and `cvv`, as Lithic's sandbox returns them (QED's adapter never keeps them)
 *   GET  /v1/transactions, GET /v1/transactions/{token}   `card_token` filter; statuses PENDING, SETTLED, VOIDED, DECLINED, EXPIRED
 *   POST /v1/simulate/authorize         declined for the documented reasons: CARD_PAUSED, CARD_CLOSED, USER_TRANSACTION_LIMIT (422 with the token)
 *   POST /v1/three_ds_authentication/simulate, GET /v1/three_ds_authentication/{token}
 *                                       the documented test value: a merchant name containing CHALLENGE triggers a challenge; this program is
 *                                       set up for Customer Orchestration (the program answers out of band), so the challenge is an event
 *   POST /v1/three_ds_decisioning/challenge_response   APPROVE or DECLINE_BY_CUSTOMER; 404 unknown; 422 once answered or expired (ten minutes)
 *   POST /v1/disputes, GET /v1/disputes, GET /v1/disputes/{token}   a transaction is disputed once (a second request 422)
 *   GET  /v1/tokenizations, GET /v1/tokenizations/{token}, POST /v1/tokenizations/{token}/deactivate, POST /v1/simulate/tokenizations
 *   Errors: 400 (a parameter), 401 (no or wrong key), 404, 409, 422, and 429 or 5xx as the host's faults.
 *
 * What the real sandbox does that this does not, said wherever conformance is claimed: no rate limits (a fault stands for them), no
 * authorization rules, ASA, balances or funding, no clearing, voids or dispute progress through HTTP (tests drive those with `clear`, `void`
 * and `advanceDispute`, as the network or Lithic's operations team would), no physical cards, no event subscriptions (webhooks are built by
 * `webhookRequest` for a test to deliver). The merchant side (`/v1/simulate/*`) is reached only through the adapter's test-only methods.
 */
import { createHash, createHmac } from 'node:crypto'
import type { Abilities } from '../../server/ports/common.ts'
import type { SimProvider, SimRequest, SimResponse } from '../host.ts'

/** The key this simulator accepts in the Authorization header (Lithic documents no key format; the adapter sends this only to the simulator). */
export const SIMULATOR_KEY = 'qed-lithic-simulator-key'
export const IDEMPOTENCY_WINDOW_MS = 30 * 86_400_000
export const CHALLENGE_WINDOW_MS = 10 * 60_000
/** Lithic's documented test card numbers (cited above), then the token device number of its tokenization example. */
export const DOCUMENTED_PANS: readonly string[] = ['4111111289144142', '4111111187423657', '4111111503827704']
export const DOCUMENTED_DPANS: readonly string[] = ['5489123487251234']
/** The adapter's own flags: honoured by Lithic on card issue alone (see server/adapters/lithic IDEMPOTENCY_BY_OPERATION), so not by the adapter as a whole. */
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

export interface SimHolder { token: string; account_token: string; external_id: string | null; status: 'ACCEPTED'; created: string; first_name: string; last_name: string; email: string; phone_number: string }
export interface SimCard { token: string; account_token: string; type: 'VIRTUAL'; state: 'OPEN' | 'PAUSED' | 'CLOSED' | 'PENDING_ACTIVATION' | 'PENDING_FULFILLMENT'; last_four: string; pan: string; cvv: string; exp_month: string; exp_year: string; memo: string; spend_limit: number; spend_limit_duration: 'ANNUALLY' | 'FOREVER' | 'MONTHLY' | 'TRANSACTION'; created: string; modified: boolean }
export interface SimTransaction { token: string; card_token: string; account_token: string; status: 'PENDING' | 'SETTLED' | 'VOIDED' | 'DECLINED' | 'EXPIRED'; result: string; amount: number; descriptor: string; mcc: string; created: string; updated: string }
export interface SimAuthentication { token: string; card_token: string; merchant: { country: string; id: string; mcc: string; name: string }; transaction: { amount: number; currency: string }; authentication_result: 'DECLINE' | 'SUCCESS' | 'PENDING_CHALLENGE'; challenge: { start: number; expiry: number } | null; answered: 'APPROVE' | 'DECLINE_BY_CUSTOMER' | null; created: string; updated: string }
export interface SimDispute { token: string; transaction_token: string; amount: number; reason: string; status: 'NEW' | 'PENDING_CUSTOMER' | 'SUBMITTED' | 'REPRESENTMENT' | 'PREARBITRATION' | 'ARBITRATION' | 'CASE_WON' | 'CASE_CLOSED'; resolution_reason: string | null; customer_note: string | null; created: string; dates: Record<string, string> }
export interface SimTokenization { token: string; card_token: string; account_token: string; status: 'ACTIVE' | 'DEACTIVATED' | 'INACTIVE' | 'PAUSED' | 'PENDING_2FA' | 'PENDING_ACTIVATION' | 'UNKNOWN'; token_requestor_name: string; created_at: string; updated_at: string; dpan: string; token_unique_reference: string }
export interface SimEvent { token: string; event_type: string; payload: Record<string, unknown>; created: string }

export interface LithicSim extends SimProvider {
  key: string
  now: () => number
  holders: SimHolder[]; cards: SimCard[]; transactions: SimTransaction[]; authentications: SimAuthentication[]; disputes: SimDispute[]; tokenizations: SimTokenization[]
  /** Every event Lithic would have sent to a subscribed endpoint, in order. */
  events: SimEvent[]
  /** The merchant clears a pending purchase (the network's clearing record): SETTLED. */
  clear(transactionToken: string): void
  /** The merchant reverses a pending purchase: VOIDED. */
  void(transactionToken: string): void
  /** Lithic's operations or the network move a dispute on (statuses and resolution reasons are Lithic's documented values). */
  advanceDispute(token: string, status: SimDispute['status'], resolution?: string | null): void
  /** The headers and body Lithic would POST to an event subscription whose secret is `secret` (`whsec_` and base64), signed at `at`. */
  webhookRequest(event: SimEvent, secret: string, at?: number): { headers: Record<string, string>; body: string }
}

const json = (status: number, o: unknown): SimResponse => ({ status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(o) })
const iso = (ms: number): string => new Date(ms).toISOString()

/** Luhn's check digit of a number's body. A number past the documented ones takes any OTHER digit, so that it fails the check and is no real card's. */
function luhn(body: string): string {
  let sum = 0
  for (let i = 0; i < body.length; i++) { let d = Number(body[body.length - 1 - i]); if (i % 2 === 0) { d *= 2; if (d > 9) d -= 9 }; sum += d }
  return String((10 - (sum % 10)) % 10)
}
const notLuhn = (body: string): string => body + String((Number(luhn(body)) + 1) % 10)

export function simulator(o: { key?: string; now?: () => number } = {}): LithicSim {
  let n = 0
  // a token is a UUID, as Lithic's are; made from a counter so that a run is repeatable
  const uuid = (kind: string): string => { const h = createHash('sha256').update(`${kind}:${++n}`).digest('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}` }
  const debug = (): string => uuid('debug')
  const err = (status: number, message: string, extra: Record<string, unknown> = {}): SimResponse => json(status, { debugging_request_id: debug(), message, ...extra })
  const idem = new Map<string, { bodyHash: string; card: string; at: number }>()

  const s: LithicSim = {
    id: 'lithic', abilities, key: o.key ?? SIMULATOR_KEY, now: o.now ?? Date.now,
    holders: [], cards: [], transactions: [], authentications: [], disputes: [], tokenizations: [], events: [],
    reset() { for (const l of [s.holders, s.cards, s.transactions, s.authentications, s.disputes, s.tokenizations, s.events]) l.length = 0; idem.clear(); n = 0 },
    clear(t) { const x = s.transactions.find((y) => y.token === t); if (x && x.status === 'PENDING') { x.status = 'SETTLED'; x.updated = iso(s.now()); emit('card_transaction.updated', txOut(x)) } },
    void(t) { const x = s.transactions.find((y) => y.token === t); if (x && x.status === 'PENDING') { x.status = 'VOIDED'; x.updated = iso(s.now()); emit('card_transaction.updated', txOut(x)) } },
    advanceDispute(t, status, resolution = null) {
      const d = s.disputes.find((y) => y.token === t); if (!d) return
      d.status = status; d.resolution_reason = resolution
      // the documented date of each step (the dispute object's network_filed_date, representment_date, prearbitration_date, arbitration_date, resolution_date)
      const at = iso(s.now()), step = { SUBMITTED: 'network_filed_date', REPRESENTMENT: 'representment_date', PREARBITRATION: 'prearbitration_date', ARBITRATION: 'arbitration_date', CASE_WON: 'resolution_date', CASE_CLOSED: 'resolution_date' }[status as string]
      if (step) d.dates[step] = at
      emit('dispute.updated', disputeOut(d))
    },
    webhookRequest(event, secret, at = s.now()) {
      const body = JSON.stringify({ event_type: event.event_type, ...event.payload })
      const ts = String(Math.floor(at / 1000))
      const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64')
      const sig = createHmac('sha256', key).update(`${event.token}.${ts}.${body}`).digest('base64')
      return { headers: { 'webhook-id': event.token, 'webhook-timestamp': ts, 'webhook-signature': `v1,${sig}`, 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) }, body }
    },
    handle(req: SimRequest): SimResponse { return route(req) },
  }

  function emit(event_type: string, payload: Record<string, unknown>): void { s.events.push({ token: `msg_${uuid('event').replace(/-/g, '').slice(0, 27)}`, event_type, payload, created: iso(s.now()) }) }

  const cardOut = (c: SimCard): Record<string, unknown> => ({
    token: c.token, account_token: c.account_token, card_program_token: '5e9483eb-8103-4e16-9794-2106111b2eca', cardholder_currency: 'USD', created: c.created,
    funding: null, last_four: c.last_four, pan: c.pan, cvv: c.cvv, exp_month: c.exp_month, exp_year: c.exp_year, hostname: '', memo: c.memo, pin_status: 'NOT_SET',
    spend_limit: c.spend_limit, spend_limit_duration: c.spend_limit_duration, state: c.state, substatus: null, tags: {}, type: c.type, replacement_for: null,
  })
  const txOut = (t: SimTransaction): Record<string, unknown> => {
    // negative for a debit (the transactions guide); the estimated settled amount is the hold while pending, nothing once declined, voided or expired
    const hold = t.status === 'PENDING' ? -t.amount : 0
    const settled = t.status === 'SETTLED' ? -t.amount : 0
    const usd = (amount: number) => ({ amount, currency: 'USD' })
    return {
      token: t.token, card_token: t.card_token, account_token: t.account_token, status: t.status, result: t.result, created: t.created, updated: t.updated,
      amount: t.amount, authorization_amount: t.amount, settled_amount: -settled, merchant_amount: t.amount, merchant_authorization_amount: t.amount, merchant_currency: 'USD',
      amounts: { cardholder: { ...usd(hold + settled), conversion_rate: '1.000000' }, hold: usd(hold), merchant: usd(settled), settlement: usd(settled) },
      merchant: { acceptor_id: '333301802529120', acquiring_institution_id: '191231', city: 'NEW YORK', country: 'USA', descriptor: t.descriptor, mcc: t.mcc, state: 'NY', postal_code: null, street_address: null, phone_number: null },
      network: 'VISA', events: [{ token: uuid('txevent'), type: 'AUTHORIZATION', result: t.result, created: t.created, amounts: { cardholder: { ...usd(-t.amount), conversion_rate: '1.000000' }, merchant: usd(-t.amount), settlement: null } }],
      acquirer_fee: 0, acquirer_reference_number: null, authorization_code: '123456', avs: null, cardholder_authentication: null, financial_account_token: null, network_risk_score: null, pos: null, service_location: null, token_info: null, tags: {},
    }
  }
  const authOut = (a: SimAuthentication): Record<string, unknown> => {
    const expired = a.challenge !== null && a.answered === null && s.now() > a.challenge.expiry
    const result = expired ? 'DECLINE' : a.authentication_result
    return {
      token: a.token, card_token: a.card_token, account_type: 'DEBIT', authentication_result: result, card_expiry_check: 'MATCH', channel: 'BROWSER', message_category: 'PAYMENT_AUTHENTICATION',
      three_ds_requestor_challenge_indicator: 'NO_PREFERENCE', cardholder: {}, created: a.created, updated: a.updated, decision_made_by: a.challenge ? (a.answered ? 'CUSTOMER_ENDPOINT' : null) : 'LITHIC_DEFAULT',
      merchant: { ...a.merchant, risk_indicator: {} }, transaction: { amount: a.transaction.amount, cardholder_amount: a.transaction.amount, currency: a.transaction.currency, currency_exponent: 2, date_time: a.created, type: 'GOODS_SERVICE_PURCHASE' },
      challenge_metadata: a.challenge ? { method_type: 'OUT_OF_BAND', phone_number: null, status: a.answered === 'APPROVE' ? 'SUCCESS' : a.answered === 'DECLINE_BY_CUSTOMER' ? 'CANCELED_OOB' : expired ? 'CARDHOLDER_TIMEOUT' : 'PENDING' } : null,
      challenge_orchestrated_by: a.challenge ? 'CUSTOMER' : null,
    }
  }
  const disputeOut = (d: SimDispute): Record<string, unknown> => ({
    token: d.token, transaction_token: d.transaction_token, amount: d.amount, reason: d.reason, status: d.status, resolution_reason: d.resolution_reason, customer_note: d.customer_note,
    created: d.created, customer_filed_date: d.created, arbitration_date: d.dates.arbitration_date ?? null, network_claim_ids: null, network_filed_date: d.dates.network_filed_date ?? null, network_reason_code: null, prearbitration_date: d.dates.prearbitration_date ?? null,
    primary_claim_id: null, representment_date: d.dates.representment_date ?? null, resolution_date: d.dates.resolution_date ?? null, resolution_note: null,
  })
  const tokOut = (t: SimTokenization): Record<string, unknown> => ({ token: t.token, card_token: t.card_token, account_token: t.account_token, status: t.status, token_requestor_name: t.token_requestor_name, tokenization_channel: 'DIGITAL_WALLET', created_at: t.created_at, updated_at: t.updated_at, dpan: t.dpan, token_unique_reference: t.token_unique_reference, payment_account_reference_id: null, device_id: null, digital_card_art_token: null, events: [] })
  /** A page of a list as Lithic documents its lists: `page_size` (1 to 100, 50 by default), after the `starting_after` token, with `has_more`. */
  const list = (data: Record<string, unknown>[], q?: URLSearchParams): SimResponse => {
    const size = q?.get('page_size') ? Number(q.get('page_size')) : 50
    if (!Number.isInteger(size) || size < 1 || size > 100) return err(400, 'page_size must be 1 to 100')
    const after = q?.get('starting_after')
    const from = after ? data.findIndex((x) => x.token === after) + 1 : 0
    if (after && from === 0) return err(400, 'starting_after names no item of this list')
    return json(200, { data: data.slice(from, from + size), has_more: from + size < data.length })
  }

  function body(req: SimRequest): Record<string, unknown> | null {
    try { const j = JSON.parse(req.body.toString('utf8') || '{}') as unknown; return j && typeof j === 'object' && !Array.isArray(j) ? j as Record<string, unknown> : null } catch { return null }
  }
  const str = (v: unknown): string => (typeof v === 'string' ? v : '')
  const int = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) ? v : null)

  function route(req: SimRequest): SimResponse {
    // Authentication: the raw key, no prefix (docs: api-basics)
    const auth = req.headers.authorization
    if (!auth) return err(401, 'Please provide API key in Authorization header')
    if (auth !== s.key) return err(401, 'Could not find API key')
    const p = req.path, m = req.method
    const seg = /^\/v1\/(.+)$/.exec(p)?.[1]
    if (!seg) return err(404, 'Not found')
    if ((m === 'POST' || m === 'PATCH') && req.headers['content-type'] && !String(req.headers['content-type']).startsWith('application/json')) return err(400, 'Content-Type must be application/json')

    if (m === 'GET' && seg === 'card_programs') {
      return list([{ token: '5e9483eb-8103-4e16-9794-2106111b2eca', name: 'QED simulated program', pan_range_start: '41111110', pan_range_end: '41111119', cardholder_currency: 'USD', settlement_currencies: ['USD'], account_level_management_enabled: false, created: '2026-12-10T00:00:00Z' }], req.query)
    }
    if (m === 'POST' && seg === 'account_holders') {
      const b = body(req); if (!b) return err(400, 'Request body is not valid JSON')
      if (b.workflow !== 'KYC_EXEMPT') return err(400, 'This program enrols cardholders with the KYC_EXEMPT workflow only')
      const a = (b.address ?? {}) as Record<string, unknown>
      if (!['AUTHORIZED_USER', 'PREPAID_CARD_USER'].includes(str(b.kyc_exemption_type))) return err(400, 'kyc_exemption_type is not valid')
      if (!str(b.first_name) || !str(b.last_name) || !/^[^@\s]+@[^@\s]+$/.test(str(b.email))) return err(400, 'first_name, last_name and email are required')
      if (!/^\+[1-9]\d{6,14}$/.test(str(b.phone_number))) return err(400, 'phone_number must be in E.164 format')
      if (!str(a.address1) || !str(a.city) || !/^[A-Z]{3}$/.test(str(a.country))) return err(400, 'address requires address1, city and an ISO 3166-1 alpha-3 country')
      if (['BLR', 'CUB', 'IRN', 'PRK', 'RUS', 'SDN', 'SYR', 'UKR'].includes(str(a.country))) return err(400, 'The KYC_EXEMPT workflow does not support this country')
      const h: SimHolder = { token: uuid('holder'), account_token: uuid('account'), external_id: str(b.external_id) || null, status: 'ACCEPTED', created: iso(s.now()), first_name: str(b.first_name), last_name: str(b.last_name), email: str(b.email), phone_number: str(b.phone_number) }
      s.holders.push(h)
      return json(200, { token: h.token, account_token: h.account_token, status: h.status, status_reasons: [], external_id: h.external_id, created: h.created, required_documents: [] })
    }
    if (m === 'GET' && seg.startsWith('account_holders/')) {
      const h = s.holders.find((x) => x.token === seg.slice('account_holders/'.length))
      return h ? json(200, { token: h.token, account_token: h.account_token, status: h.status, status_reasons: [], external_id: h.external_id, created: h.created, required_documents: [] }) : err(404, 'cardholder not found')
    }
    if (m === 'GET' && seg === 'account_holders') {
      const ext = req.query.get('external_id')
      return list(s.holders.filter((h) => !ext || h.external_id === ext).map((h) => ({ token: h.token, account_token: h.account_token, status: h.status, status_reasons: [], external_id: h.external_id, created: h.created })), req.query)
    }

    if (m === 'POST' && seg === 'cards') {
      const raw = req.body.toString('utf8')
      const b = body(req); if (!b) return err(400, 'Request body is not valid JSON')
      const key = req.headers['idempotency-key'] ? String(req.headers['idempotency-key']) : null
      if (key !== null && (key.length > 255 || !/^[\x20-\x7e]+$/.test(key))) return err(400, 'Idempotency-Key must be ASCII, 255 characters at most')
      const bodyHash = createHash('sha256').update(raw).digest('hex')
      if (key) {
        const have = idem.get(key)
        if (have && s.now() - have.at <= IDEMPOTENCY_WINDOW_MS) {
          if (have.bodyHash !== bodyHash) return err(422, 'The request body differs from the original request')
          const c = s.cards.find((x) => x.token === have.card)!
          if (c.modified) return err(409, 'The resource has been modified after the original creation', { conflicts_with: c.token })
          return json(201, cardOut(c))
        }
      }
      if (b.type !== 'VIRTUAL') return err(400, b.type === 'PHYSICAL' ? 'product_id must be configured with Lithic before a physical card is made' : 'type is not valid')
      const account = str(b.account_token)
      if (!account || !s.holders.some((h) => h.account_token === account)) return err(400, 'account_token is required for programs enrolling users and must name an enrolled account')
      const limit = b.spend_limit === undefined ? 0 : int(b.spend_limit)
      if (limit === null || limit < 0) return err(400, 'spend_limit must be a whole number of cents, 0 or more')
      const dur = b.spend_limit_duration === undefined ? 'TRANSACTION' : str(b.spend_limit_duration)
      if (!['ANNUALLY', 'FOREVER', 'MONTHLY', 'TRANSACTION'].includes(dur)) return err(400, 'spend_limit_duration is not valid')
      const st = b.state === undefined ? 'OPEN' : str(b.state)
      if (st !== 'OPEN' && st !== 'PAUSED') return err(400, 'state must be OPEN or PAUSED')
      const pan = DOCUMENTED_PANS[s.cards.length] ?? notLuhn(`4111111${String(90_000_000 + s.cards.length).padStart(8, '0')}`)
      const at = s.now()
      const c: SimCard = { token: uuid('card'), account_token: account, type: 'VIRTUAL', state: st as SimCard['state'], last_four: pan.slice(-4), pan, cvv: String(100 + (s.cards.length * 37) % 900), exp_month: '06', exp_year: String(new Date(at).getUTCFullYear() + 5), memo: str(b.memo), spend_limit: limit, spend_limit_duration: dur as SimCard['spend_limit_duration'], created: iso(at), modified: false }
      s.cards.push(c)
      if (key) idem.set(key, { bodyHash, card: c.token, at })
      return json(200, cardOut(c))
    }
    if (m === 'GET' && seg === 'cards') {
      const memo = req.query.get('memo'), acct = req.query.get('account_token')
      return list(s.cards.filter((c) => (!memo || c.memo.includes(memo)) && (!acct || c.account_token === acct)).map(cardOut), req.query)
    }
    let mm = /^cards\/([0-9a-f-]{36})$/.exec(seg)
    if (mm) {
      const c = s.cards.find((x) => x.token === mm![1])
      if (!c) return err(404, 'Card not found')
      if (m === 'GET') return json(200, cardOut(c))
      if (m === 'PATCH') {
        const b = body(req); if (!b) return err(400, 'Request body is not valid JSON')
        if (b.state !== undefined && !['OPEN', 'PAUSED', 'CLOSED'].includes(str(b.state))) return err(400, 'state must be OPEN, PAUSED or CLOSED')
        if (c.state === 'CLOSED' && b.state !== undefined && b.state !== 'CLOSED') return err(422, 'A closed card cannot be changed')
        const before = c.state
        if (b.state !== undefined) c.state = str(b.state) as SimCard['state']
        if (b.memo !== undefined) c.memo = str(b.memo)
        c.modified = true
        if (before !== c.state) emit('card.updated', { card_token: c.token, state: c.state, previous_fields: { state: before } })
        return json(200, cardOut(c))
      }
    }

    if (m === 'GET' && seg === 'transactions') {
      const card = req.query.get('card_token')
      return list(s.transactions.filter((t) => !card || t.card_token === card).slice().reverse().map(txOut), req.query)
    }
    mm = /^transactions\/([0-9a-f-]{36})$/.exec(seg)
    if (m === 'GET' && mm) { const t = s.transactions.find((x) => x.token === mm![1]); return t ? json(200, txOut(t)) : err(404, 'Transaction not found') }

    if (m === 'POST' && seg === 'simulate/authorize') {
      const b = body(req); if (!b) return err(400, 'Request body is not valid JSON')
      const amount = int(b.amount), pan = str(b.pan), descriptor = str(b.descriptor)
      if (amount === null || amount < 0 || !descriptor || !/^\d{16}$/.test(pan)) return err(400, 'amount, descriptor and a sixteen digit pan are required')
      const c = s.cards.find((x) => x.pan === pan)
      if (!c) return err(422, 'Authorization failed (in simulation)')
      const result = c.state === 'PAUSED' ? 'CARD_PAUSED' : c.state === 'CLOSED' ? 'CARD_CLOSED' : c.spend_limit > 0 && c.spend_limit_duration === 'TRANSACTION' && amount > c.spend_limit ? 'USER_TRANSACTION_LIMIT' : 'APPROVED'
      const at = iso(s.now())
      const t: SimTransaction = { token: uuid('tx'), card_token: c.token, account_token: c.account_token, status: result === 'APPROVED' ? 'PENDING' : 'DECLINED', result, amount, descriptor: descriptor.slice(0, 25), mcc: str(b.mcc) || '5812', created: at, updated: at }
      s.transactions.push(t)
      emit('card_transaction.updated', txOut(t))
      if (result !== 'APPROVED') return err(422, result === 'USER_TRANSACTION_LIMIT' ? 'Transaction exceeds user-set transaction limit' : result === 'CARD_PAUSED' ? 'Card is paused' : 'Card is closed', { token: t.token })
      return json(201, { debugging_request_id: debug(), token: t.token })
    }

    if (m === 'POST' && seg === 'three_ds_authentication/simulate') {
      const b = body(req); if (!b) return err(400, 'Request body is not valid JSON')
      const me = (b.merchant ?? {}) as Record<string, unknown>, tr = (b.transaction ?? {}) as Record<string, unknown>
      const amount = int(tr.amount), pan = str(b.pan)
      if (!str(me.country) || !str(me.id) || !str(me.mcc) || !str(me.name) || str(me.name).length > 25 || amount === null || amount < 0 || !/^[A-Z]{3}$/.test(str(tr.currency)) || !/^\d{16}$/.test(pan)) return err(400, 'merchant (country, id, mcc, name), pan and transaction (amount, currency) are required')
      const c = s.cards.find((x) => x.pan === pan)
      if (!c) return err(422, 'Card not found')
      const at = s.now()
      // the documented test value: "If CHALLENGE keyword is included, Lithic will trigger a challenge"
      const challenge = str(me.name).toUpperCase().includes('CHALLENGE')
      const a: SimAuthentication = { token: uuid('3ds'), card_token: c.token, merchant: { country: str(me.country), id: str(me.id), mcc: str(me.mcc), name: str(me.name) }, transaction: { amount, currency: str(tr.currency) }, authentication_result: challenge ? 'PENDING_CHALLENGE' : c.state === 'OPEN' ? 'SUCCESS' : 'DECLINE', challenge: challenge ? { start: at, expiry: at + CHALLENGE_WINDOW_MS } : null, answered: null, created: iso(at), updated: iso(at) }
      s.authentications.push(a)
      emit('three_ds_authentication.created', authOut(a))
      if (challenge) emit('three_ds_authentication.challenge', { authentication_object: authOut(a), challenge: { challenge_method_type: 'OUT_OF_BAND', start_time: iso(a.challenge!.start), expiry_time: iso(a.challenge!.expiry), app_requestor_url: null }, created: iso(at) })
      return json(201, { token: a.token })
    }
    mm = /^three_ds_authentication\/([0-9a-f-]{36})$/.exec(seg)
    if (m === 'GET' && mm) { const a = s.authentications.find((x) => x.token === mm![1]); return a ? json(200, authOut(a)) : err(404, '3DS authentication not found') }
    if (m === 'POST' && seg === 'three_ds_decisioning/challenge_response') {
      const b = body(req); if (!b) return { status: 400 }
      const a = s.authentications.find((x) => x.token === str(b.token))
      if (!['APPROVE', 'DECLINE_BY_CUSTOMER'].includes(str(b.challenge_response)) || !str(b.token)) return { status: 400 }
      if (!a) return { status: 404 }
      if (a.authentication_result !== 'PENDING_CHALLENGE' || a.answered !== null) return json(422, { message: 'A challenge response was already set' })
      if (a.challenge && s.now() > a.challenge.expiry) return json(422, { message: 'The challenge timed out' })
      a.answered = str(b.challenge_response) as SimAuthentication['answered']
      a.authentication_result = a.answered === 'APPROVE' ? 'SUCCESS' : 'DECLINE'
      a.updated = iso(s.now())
      emit('three_ds_authentication.updated', authOut(a))
      return { status: 200 }
    }

    if (m === 'POST' && seg === 'disputes') {
      const b = body(req); if (!b) return err(400, 'Request body is not valid JSON')
      const amount = int(b.amount), tx = str(b.transaction_token), reason = str(b.reason)
      const REASONS = ['ATM_CASH_MISDISPENSE', 'CANCELLED', 'DUPLICATED', 'FRAUD_CARD_NOT_PRESENT', 'FRAUD_CARD_PRESENT', 'FRAUD_OTHER', 'GOODS_SERVICES_NOT_AS_DESCRIBED', 'GOODS_SERVICES_NOT_RECEIVED', 'INCORRECT_AMOUNT', 'MISSING_AUTH', 'OTHER', 'PROCESSING_ERROR', 'RECURRING_TRANSACTION_NOT_CANCELLED', 'REFUND_NOT_PROCESSED']
      if (amount === null || amount <= 0 || !tx || !REASONS.includes(reason)) return err(400, 'amount, reason and transaction_token are required')
      const t = s.transactions.find((x) => x.token === tx)
      if (!t || t.status === 'DECLINED') return err(422, 'The transaction cannot be disputed')
      if (amount > t.amount) return err(422, 'The amount disputed is more than the transaction')
      if (s.disputes.some((d) => d.transaction_token === tx)) return err(422, 'A transaction can only be disputed once')
      const d: SimDispute = { token: uuid('dispute'), transaction_token: tx, amount, reason, status: 'NEW', resolution_reason: null, customer_note: typeof b.customer_note === 'string' ? b.customer_note.slice(0, 10_000) : null, created: iso(s.now()), dates: {} }
      s.disputes.push(d)
      return json(201, disputeOut(d))
    }
    if (m === 'GET' && seg === 'disputes') {
      const want = (req.query.get('transaction_tokens') ?? '').split(',').filter(Boolean)
      if (want.length > 50) return err(400, 'transaction_tokens takes at most 50')
      return list(s.disputes.filter((d) => !want.length || want.includes(d.transaction_token)).map(disputeOut), req.query)
    }
    mm = /^disputes\/([0-9a-f-]{36})$/.exec(seg)
    if (m === 'GET' && mm) { const d = s.disputes.find((x) => x.token === mm![1]); return d ? json(200, disputeOut(d)) : err(404, 'Dispute not found') }

    if (m === 'GET' && seg === 'tokenizations') {
      const card = req.query.get('card_token')
      return list(s.tokenizations.filter((t) => !card || t.card_token === card).map(tokOut), req.query)
    }
    mm = /^tokenizations\/([0-9a-f-]{36})(\/deactivate)?$/.exec(seg)
    if (mm) {
      const t = s.tokenizations.find((x) => x.token === mm![1])
      if (!t) return err(404, 'Tokenization not found')
      if (m === 'GET' && !mm[2]) return json(200, tokOut(t))
      if (m === 'POST' && mm[2]) {
        if (t.status === 'DEACTIVATED') return err(409, 'The tokenization is already deactivated')
        t.status = 'DEACTIVATED'; t.updated_at = iso(s.now())
        emit('tokenization.updated', { account_token: t.account_token, card_token: t.card_token, created: t.updated_at, tokenization: tokOut(t) })
        return { status: 200 }
      }
    }
    if (m === 'POST' && seg === 'simulate/tokenizations') {
      const b = body(req); if (!b) return err(400, 'Request body is not valid JSON')
      const source = str(b.tokenization_source), pan = str(b.pan)
      if (!['APPLE_PAY', 'GOOGLE', 'SAMSUNG_PAY', 'MERCHANT'].includes(source) || !/^\d{16}$/.test(pan) || !/^\d{3,4}$/.test(str(b.cvv)) || !/^\d{2}\/\d{2}$/.test(str(b.expiration_date))) return err(400, 'cvv, expiration_date (MM/YY), pan and tokenization_source are required')
      const c = s.cards.find((x) => x.pan === pan)
      if (!c || c.cvv !== str(b.cvv) || `${c.exp_month}/${c.exp_year.slice(2)}` !== str(b.expiration_date)) return err(422, 'The card details do not match a card')
      const at = iso(s.now())
      const dpan = DOCUMENTED_DPANS[s.tokenizations.length] ?? notLuhn(`5489${String(90_000_000_000 + s.tokenizations.length).slice(-11)}`)
      const t: SimTokenization = { token: uuid('tokenization'), card_token: c.token, account_token: c.account_token, status: c.state === 'OPEN' ? 'ACTIVE' : 'INACTIVE', token_requestor_name: source === 'GOOGLE' ? 'GOOGLE_PAY' : source, created_at: at, updated_at: at, dpan, token_unique_reference: `DM4MMC${uuid('tur').replace(/-/g, '').slice(0, 20).toUpperCase()}` }
      s.tokenizations.push(t)
      emit('tokenization.updated', { account_token: t.account_token, card_token: t.card_token, created: at, tokenization: tokOut(t) })
      return json(201, tokOut(t))
    }
    return err(404, 'Not found')
  }
  return s
}
