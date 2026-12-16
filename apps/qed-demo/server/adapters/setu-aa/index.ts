/**
 * Setu's Account Aggregator gateway (India) behind the Bank link port and the Statement port. Chosen because Setu publishes the AA gateway's pages openly,
 * a sandbox host exists, and the gateway fronts several licensed Account Aggregators through one API (the FIU's consent object is configured on its Bridge).
 * QED is the technology provider under a regulated data user (IN-034, LQ-10: needs legal review); this adapter is that user's FIU client.
 *
 * Read 10 Dec 2026 (https://docs.setu.co):
 *   /data/account-aggregator/api-integration/consent-flow   POST /consents { consentDuration { unit, value }, vua, dataRange { from, to }, context, additionalParams { tags } }
 *       answers { id, url, status: PENDING, ... }; GET /consents/:id (status PENDING, ACTIVE, REJECTED, REVOKED, PAUSED, EXPIRED; `accountsLinked`); POST /consents/:id/revoke
 *       (no body; answers { status: REVOKED }; 404 NotFound, 400 InvalidRequest "not ready" or "has expired"). Base URLs: sandbox https://fiu-sandbox.setu.co, production
 *       https://fiu.setu.co, paths under /v2. Headers: Authorization: Bearer <token>, x-product-instance-id.
 *   /data/account-aggregator/api-integration/data-apis     POST /sessions { consentId, dataRange (within the consent's), format json } answers { id, status PENDING, ... };
 *       GET /sessions/:id answers a combined status (PENDING, PARTIAL, COMPLETED, EXPIRED, FAILED) and fips[].accounts[] each with an FI status and `data.account`
 *       { linkRefNumber, maskedAccNumber, summary { currentBalance (text), currency, balanceDateTime }, transactions { transaction[] { amount (text), currentBalance (text), narration,
 *       reference, transactionTimestamp, txnId, type CREDIT|DEBIT, valueDate } } }. Each successful fetch is charged by Setu.
 *   /data/account-aggregator/api-integration/notifications  webhooks exist but no signature scheme is on the pages read, so `webhooks` is false: status is polled.
 *   /dev-tools/bridge/v1/org-settings/api-keys/jwt-auth    the bearer is a self-signed JWT: HS256, claims aud (the scheme id), iat (a request older than 120 seconds is stale), jti
 *       (unique per request); secret shared with Setu. No token host is needed.
 *
 * The credential is "<scheme id>:<secret>:<product instance id>". Setu documents NO key format that tells sandbox from production, so `proveCredential` says `unknown`
 * and the framework refuses the hosted flavours until the money-mode lane's own proof exists; only the simulator runs. Statement balances are the account's
 * `currentBalance` after each transaction (opening is the first line's balance less its movement). Days are India Standard Time days.
 * NOT VERIFIED: the shape of `accountsLinked` entries (taken from the consent notification's `accounts`), and the document's two names for the approved status (ACTIVE
 * in its status table, APPROVED in one sentence: only ACTIVE is mapped, so APPROVED reads `unknown`).
 */
import { createHmac, randomUUID } from 'node:crypto'
import { CallFailure, type Abilities } from '../../ports/common.ts'
import type { BankLinkPort, Consent, ConsentState, LinkedAccount } from '../../ports/bank-link.ts'
import type { Statement, StatementLine, StatementPort } from '../../ports/statement.ts'
import { fetchMeter, fiatAmount, jsonCall, optStr, str, refOfResult } from '../banking-support.ts'
import type { AdapterContext, AdapterInstance, AdapterModule } from '../types.ts'

export const SETU_SANDBOX = 'https://fiu-sandbox.setu.co'
export const SETU_LIVE = 'https://fiu.setu.co'
export const SETU_SIM_KEY = '00000000-0000-4000-8000-000000000001:simulated-jwt-secret-0001:00000000-0000-4000-8000-000000000002'
export const SESSION_WAIT = 'The data is not ready: ask again later.'
/** A data session is paid for by Setu per successful fetch: at most this many are created per consent per India day. */
export const SETU_FETCHES_PER_DAY = 6
/** A session (and the data read from it) is reused this long; a pending one is polled this many times, then left for the next read to pick up. */
export const SESSION_REUSE_MS = 10 * 60_000
export const SESSION_POLLS = 5
const IST_OFFSET_MS = 330 * 60_000

export const abilities: Abilities = {
  lookupByReference: false, idempotency: { supported: false, windowMs: null }, refunds: false, partFills: false, webhooks: false, statements: true, retentionMs: null,
  source: [
    { url: 'https://docs.setu.co/data/account-aggregator/api-integration/consent-flow', readOn: '2026-12-10' },
    { url: 'https://docs.setu.co/data/account-aggregator/api-integration/data-apis', readOn: '2026-12-10' },
    { url: 'https://docs.setu.co/data/account-aggregator/api-integration/notifications', readOn: '2026-12-10' },
    { url: 'https://docs.setu.co/dev-tools/bridge/v1/org-settings/api-keys/jwt-auth', readOn: '2026-12-10' },
  ],
}

/** Setu documents no format that separates sandbox from production keys: nothing is proved, so the hosted flavours stay closed (ADR-1 A1). */
export const proveCredential = (_secret: string): 'test' | 'live' | 'unknown' => 'unknown'

export const CONSENT_STATES: Readonly<Record<string, string>> = { PENDING: 'pending', ACTIVE: 'active', REJECTED: 'rejected', REVOKED: 'revoked', EXPIRED: 'expired' }
const b64u = (b: Buffer | string): string => Buffer.from(b).toString('base64url')
/** The self-signed bearer the documentation describes: HS256 over header.payload with the shared secret. */
export function signJwt(scheme: string, secret: string, nowMs: number): string {
  const h = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' })), p = b64u(JSON.stringify({ aud: scheme, iat: Math.floor(nowMs / 1000), jti: randomUUID() }))
  return `${h}.${p}.${b64u(createHmac('sha256', secret).update(`${h}.${p}`).digest())}`
}
/** An exact decimal text to minor units: refuses more places than the exponent, a sign mid-text, or anything that is not a plain decimal. */
export function decimalMinor(text: unknown, exponent = 2): bigint {
  if (typeof text !== 'string' || !/^-?\d{1,15}(\.\d+)?$/.test(text.trim())) throw new CallFailure('in-doubt', 'A Setu amount is not a plain decimal.')
  const [w, f = ''] = text.trim().replace(/^-/, '').split('.')
  if (f.length > exponent && /[1-9]/.test(f.slice(exponent))) throw new CallFailure('in-doubt', 'A Setu amount has more places than the currency.')
  const v = BigInt(w! + f.slice(0, exponent).padEnd(exponent, '0'))
  return text.trim().startsWith('-') ? -v : v
}
const MONTH_MS = 30 * 86_400_000
interface CachedSession { id: string; from: string; to: string; at: number; data: Record<string, unknown>[] | null }
const sessions = new Map<string, CachedSession>()
/** For tests: forget the sessions and counts this module keeps. */
export function resetSetuSessions(): void { sessions.clear() }

export function createSetuAa(ctx: AdapterContext): AdapterInstance {
  const [scheme, secret, instance] = (ctx.secret ?? SETU_SIM_KEY).split(':')
  if (!scheme || !secret || !instance) throw new CallFailure('refused', 'A Setu credential is "<scheme id>:<secret>:<product instance id>".')
  const call = (method: string, path: string, body?: unknown) => jsonCall(ctx.transport, 'Setu', `${ctx.baseUrl}/v2${path}`, { method, headers: { authorization: `Bearer ${signJwt(scheme, secret, ctx.now())}`, 'x-product-instance-id': instance, accept: 'application/json', 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const ID = /^[0-9a-f-]{36}$/
  const state = (o: Record<string, unknown>, id: string): ConsentState => { const st = str(o, 'status', 'Setu'); return { consentId: id, state: (Object.hasOwn(CONSENT_STATES, st) ? CONSENT_STATES[st] : 'unknown') as ConsentState['state'] } }

  async function accountsOf(id: string): Promise<{ ref: string; fip: string; masked: string }[]> {
    const o = (await call('GET', `/consents/${id}`)).body
    const list = Array.isArray(o.accountsLinked) ? (o.accountsLinked as Record<string, unknown>[]) : []
    return list.map((a) => ({ ref: str(a, 'linkRefNumber', 'Setu'), fip: optStr(a, 'fipId') ?? 'unknown', masked: optStr(a, 'maskedAccNumber') ?? '' }))
  }
  const pollMs = Number(ctx.settings.pollMs ?? 1500)
  /**
   * One data session over a range, PAID FOR by Setu per fetch: a fresh session (or the data already read from it) is reused within SESSION_REUSE_MS when it covers the range
   * (a balance wants only the latest); a pending one is polled a bounded number of times and, if still pending, kept for the next read to pick up (never abandoned for a new
   * one); creating a session is counted per consent per India day and refused past SETU_FETCHES_PER_DAY.
   */
  async function session(consentId: string, from: string, to: string, latest = false): Promise<Record<string, unknown>[]> {
    const t = ctx.now()
    let c = sessions.get(consentId)
    const covers = c && t - c.at < SESSION_REUSE_MS && (latest || (Date.parse(c.from) <= Date.parse(from) && Date.parse(c.to) >= Date.parse(to)))
    if (!covers) {
      // counted in the database BEFORE the call (a call that then fails or is cut is counted too: Setu may have charged for it), so a restart cannot reset it
      if (!fetchMeter().take(`setu-aa:${consentId}`, new Date(t + IST_OFFSET_MS).toISOString().slice(0, 10), SETU_FETCHES_PER_DAY)) throw new CallFailure('refused', `The limit of ${SETU_FETCHES_PER_DAY} paid data fetches a day for this consent is reached (or no meter is set): read again tomorrow.`)
      const made = (await call('POST', '/sessions', { consentId, dataRange: { from, to }, format: 'json' })).body
      c = { id: str(made, 'id', 'Setu'), from, to, at: t, data: null }
      sessions.set(consentId, c)
    }
    if (c!.data) return c!.data
    for (let i = 0; i < SESSION_POLLS; i++) {
      const got = (await call('GET', `/sessions/${c!.id}`)).body
      const st = str(got, 'status', 'Setu')
      if (st === 'COMPLETED' || st === 'PARTIAL') {
        const out: Record<string, unknown>[] = []
        for (const fip of (Array.isArray(got.fips) ? got.fips : []) as Record<string, unknown>[]) for (const a of (Array.isArray(fip.accounts) ? fip.accounts : []) as Record<string, unknown>[]) out.push(a)
        c!.data = out; return out
      }
      if (st !== 'PENDING') { sessions.delete(consentId); throw new CallFailure('in-doubt', `Setu's data session is ${st.toLowerCase()}.`) }
      if (i + 1 < SESSION_POLLS) await new Promise((r) => setTimeout(r, pollMs))
    }
    throw new CallFailure('in-doubt', SESSION_WAIT)
  }

  const bankLink: BankLinkPort = {
    async createConsent(req) {
      const phone = req.personRef?.phone?.replace(/^\+91/, '') ?? ''   // the party the framework resolved at send time: the request held only a `party:` reference
      if (!/^\d{10}$/.test(phone)) throw new CallFailure('refused', 'An Indian Account Aggregator consent is addressed to the person\'s 10-digit mobile number, and QED holds one for this person.')
      const t = ctx.now()
      if (!Number.isFinite(req.validUntil) || req.validUntil <= t) throw new CallFailure('refused', 'The consent\'s end is in the past or has expired already.')
      const months = Math.floor((req.validUntil - t) / MONTH_MS)   // DOWN, never up: the consent never outlasts validUntil
      if (months < 1 || months > 60) throw new CallFailure('refused', 'Setu takes a consent length in whole 30-day months (1 to 60), rounded down: under one month, or over sixty, cannot be asked for.')
      if (!Number.isInteger(req.fetchesPerMonth) || req.fetchesPerMonth < 1 || !Number.isInteger(req.dataLifeMonths) || req.dataLifeMonths < 1) throw new CallFailure('refused', 'A consent states how many fetches a month and how many months the data may be kept.')
      const from = Date.parse(`${req.dataFrom}T00:00:00Z`)
      if (!/^\d{4}-\d{2}-\d{2}$/.test(req.dataFrom) || !Number.isFinite(from) || from > t || from < t - 2 * 365 * 86_400_000) throw new CallFailure('refused', 'The history asked for starts on a real date, not in the future and not more than two years back.')
      const wants = new Set<string>(); for (const sc of req.scopes) wants.add(sc === 'accounts' ? 'PROFILE' : sc === 'balances' ? 'SUMMARY' : 'TRANSACTIONS')
      const body = { consentDuration: { unit: 'MONTH', value: String(months) }, vua: phone, dataRange: { from: new Date(from).toISOString(), to: new Date(req.validUntil).toISOString() }, context: [], additionalParams: { tags: ['qed'] } }
      const o = (await call('POST', '/consents', body)).body
      // What the consent asks for is set in Setu's Bridge product, not in this request: the answer says which types it covers, and the address is returned only when they
      // are all within what was asked for. A wider consent is never shown to the person.
      const types = (o.detail as { consentTypes?: unknown } | undefined)?.consentTypes
      if (!Array.isArray(types) || types.some((x) => typeof x !== 'string' || !wants.has(x))) throw new CallFailure('refused', 'Setu\'s product would ask for more than was asked: this consent is not shown to the person (its Bridge configuration must be narrowed).')
      // The fetch frequency and the data life are also set by the Bridge product, and Setu's defaults are NOT VERIFIED (the Bridge pages were not read): the answer's own words are compared.
      const det = o.detail as { frequency?: { value?: unknown; unit?: unknown }; dataLife?: { value?: unknown; unit?: unknown } } | undefined
      const perMonth = (f: { value?: unknown; unit?: unknown } | undefined): number => { const v = Number(f?.value); const k = ({ HOUR: 720, DAY: 30, MONTH: 1, YEAR: 1 / 12 } as Record<string, number>)[String(f?.unit)]; return Number.isFinite(v) && v >= 0 && k !== undefined ? v * k : Infinity }
      if (perMonth(det?.frequency) > req.fetchesPerMonth) throw new CallFailure('refused', 'The consent\'s fetch frequency is more than was asked (or not stated): it is not shown to the person.')
      const lifeDays = (f: { value?: unknown; unit?: unknown } | undefined): number => { const v = Number(f?.value); const k = ({ DAY: 1, MONTH: 30, YEAR: 365 } as Record<string, number>)[String(f?.unit)]; return Number.isFinite(v) && v >= 0 && k !== undefined ? v * k : Infinity }
      if (lifeDays(det?.dataLife) > req.dataLifeMonths * 30) throw new CallFailure('refused', 'The consent\'s data life is longer than was asked (or not stated): it is not shown to the person.')
      return { consentId: str(o, 'id', 'Setu'), redirectUrl: str(o, 'url', 'Setu') } satisfies Consent
    },
    async completeConsent(req, callback) {
      if (!ID.test(req.consentId)) throw new CallFailure('refused', 'That is not a Setu consent id.')
      return state((await call('GET', `/consents/${req.consentId}`)).body, req.consentId)   // the person acts on Setu's own screens: there is nothing to exchange, only the state to read
    },
    async getConsent(id) { if (!ID.test(id)) throw new CallFailure('refused', 'That is not a Setu consent id.'); return state((await call('GET', `/consents/${id}`)).body, id) },
    async listAccounts(id) {
      if (!ID.test(id)) throw new CallFailure('refused', 'That is not a Setu consent id.')
      return (await accountsOf(id)).map((a): LinkedAccount => ({ accountRef: `${id}/${a.ref}`, institution: a.fip, maskedNumber: a.masked, currency: 'INR' }))
    },
    async balance(id, accountRef) {
      const [cid, link] = accountRef.split('/')
      if (cid !== id || !link) throw new CallFailure('refused', 'The account is not under that consent.')
      const accts = await session(id, new Date(ctx.now() - 86_400_000).toISOString(), new Date(ctx.now()).toISOString(), true)
      const a = accts.find((x) => x.linkRefNumber === link)
      const sum = ((a?.data as { account?: { summary?: Record<string, unknown> } } | null | undefined)?.account?.summary)
      if (!a || !sum) throw new CallFailure('in-doubt', 'Setu has no balance for that account yet.')
      if (sum.currency !== 'INR') throw new CallFailure('refused', 'This account is not in rupees.')   // rupee-ok: an Indian rail, in rupees and paise
      const at = typeof sum.balanceDateTime === 'string' ? Date.parse(sum.balanceDateTime) : NaN
      if (!Number.isFinite(at)) throw new CallFailure('in-doubt', 'Setu\'s balance has no date.')
      return { available: fiatAmount('INR', decimalMinor(sum.currentBalance)), asOf: at }
    },
    async sweep(req) {
      if (!Number.isInteger(req.batch) || req.batch < 1 || req.batch > 500) throw new CallFailure('refused', 'A sweep takes between 1 and 500 connections a pass.')
      return { ended: 0 }   // a Setu consent ends at Setu on its own expiry (its answer says EXPIRED): there is no connection of QED's to remove
    },
    async revokeConsent(req) {
      if (!ID.test(req.consentId)) throw new CallFailure('refused', 'That is not a Setu consent id.')
      const o = (await call('POST', `/consents/${req.consentId}/revoke`)).body
      return state(o, req.consentId)
    },
  }

  const DAY = /^\d{4}-\d{2}-\d{2}$/
  const istDay = (iso: string): string => new Date(Date.parse(iso) + IST_OFFSET_MS).toISOString().slice(0, 10)
  const statement: StatementPort = {
    async fetchStatement(q) {
      if (!DAY.test(q.from) || !DAY.test(q.to) || q.from > q.to) throw new CallFailure('refused', 'A statement is two dates, from not after to.')
      const [cid, link, ...rest] = q.account.split('/')
      if (!cid || !link || rest.length || !ID.test(cid)) throw new CallFailure('refused', 'A Setu account is "<consent id>/<link reference>".')
      const fromMs = Date.parse(`${q.from}T00:00:00Z`) - IST_OFFSET_MS, toMs = Date.parse(`${q.to}T00:00:00Z`) + 86_400_000 - IST_OFFSET_MS
      const accts = await session(cid, new Date(fromMs).toISOString(), new Date(toMs - 1).toISOString())
      const a = accts.find((x) => x.linkRefNumber === link)
      if (!a) throw new CallFailure('refused', 'That account is not under the consent.')
      const acc = (a.data as { account?: { summary?: Record<string, unknown>; transactions?: { transaction?: Record<string, unknown>[] } } } | null)?.account
      if (!acc) throw new CallFailure('in-doubt', 'Setu has not delivered that account\'s data.')
      if (acc.summary?.currency !== 'INR') throw new CallFailure('refused', 'This account is not in rupees.')   // rupee-ok: an Indian rail, in rupees and paise
      const txs = (acc.transactions?.transaction ?? []).map((t, i) => ({ t, i, at: Date.parse(str(t, 'transactionTimestamp', 'Setu')) }))
      if (txs.some((x) => !Number.isFinite(x.at))) throw new CallFailure('in-doubt', 'A Setu transaction has no date.')
      txs.sort((x, y) => x.at - y.at || x.i - y.i)
      const inRange = txs.filter((x) => x.at >= fromMs && x.at < toMs)
      const signed = (t: Record<string, unknown>): bigint => { const m = decimalMinor(t.amount); if (m < 0n) throw new CallFailure('in-doubt', 'A Setu amount is signed: its type says the direction.'); return t.type === 'CREDIT' ? m : t.type === 'DEBIT' ? -m : (() => { throw new CallFailure('in-doubt', 'A Setu transaction has no CREDIT or DEBIT type.') })() }
      const lines: StatementLine[] = []
      for (const { t } of inRange) {
        const m = signed(t); if (m === 0n) continue
        const post = istDay(str(t, 'transactionTimestamp', 'Setu')), val = typeof t.valueDate === 'string' ? istDay(t.valueDate) : post
        lines.push({ reference: str(t, 'txnId', 'Setu'), qedReference: null, batchId: null, postedOn: post, valueDate: val, direction: m > 0n ? 'in' : 'out', amount: fiatAmount('INR', m < 0n ? -m : m), fee: null, description: (optStr(t, 'narration') ?? '').slice(0, 200) })
      }
      let opening: bigint, closing: bigint
      if (inRange.length) { opening = decimalMinor(inRange[0]!.t.currentBalance) - signed(inRange[0]!.t); closing = decimalMinor(inRange[inRange.length - 1]!.t.currentBalance) }
      else {
        // no line in the range: the account's balance AS OF a moment before the range (Setu's summary carries the balance and its time), or none can be stated
        const sum = acc.summary as Record<string, unknown> | undefined
        const at = typeof sum?.balanceDateTime === 'string' ? Date.parse(sum.balanceDateTime) : NaN
        if (!sum || !Number.isFinite(at) || at >= fromMs) throw new CallFailure('in-doubt', 'Setu gave no balance from before the range, so none can be stated.')
        opening = closing = decimalMinor(sum.currentBalance)
      }
      return { providerStatementId: `setu-aa:${cid}:${q.from}:${q.to}`, account: q.account, from: q.from, to: q.to, opening: fiatAmount('INR', opening), closing: fiatAmount('INR', closing), lines } satisfies Statement
    },
  }
  return { ports: { 'bank-link': bankLink, statement }, refOf: refOfResult }
}

export const adapter: AdapterModule = {
  id: 'setu-aa', name: 'Setu Account Aggregator gateway (India)', ports: ['bank-link', 'statement'], abilities, proveCredential,
  flavours: {
    simulator: { path: '/setu-aa' },
    'test-environment': { baseUrl: SETU_SANDBOX, hosts: ['fiu-sandbox.setu.co'], credential: 'required' },
    live: { baseUrl: SETU_LIVE, hosts: ['fiu.setu.co'], credential: 'required' },
  },
  create: createSetuAa,
}
