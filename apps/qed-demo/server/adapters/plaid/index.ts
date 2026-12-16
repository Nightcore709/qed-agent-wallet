/**
 * Plaid (US) behind the Bank link port and the Statement port. Chosen because Plaid publishes its API reference as Markdown for programs (https://plaid.com/docs/llms.txt;
 * its robots.txt disallows only /api/, /link/, /sandbox/ and similar paths on plaid.com, not /docs), and has a self-serve Sandbox on its own host.
 *
 * Read 11 Dec 2026 (https://plaid.com/docs/..., Markdown form):
 *   api/index.html.md          JSON over HTTPS POST; `client_id` and `secret` in the body or in the headers `PLAID-CLIENT-ID` and `PLAID-SECRET`; errors are in the body as
 *                              `error_type` and `error_code` (prefer them to the HTTP status); hosts https://sandbox.plaid.com and https://production.plaid.com
 *   api/link/index.html.md     POST /link/token/create { client_name, language, country_codes (required), user { client_user_id }, products, transactions { days_requested (1 to 730,
 *                              default 90) }, hosted_link { completion_redirect_uri } } -> { link_token, expiration, hosted_link_url }
 *   api/items/index.html.md    POST /item/public_token/exchange { public_token } -> { access_token, item_id } (the public token lasts 30 minutes; the access token does not expire);
 *                              POST /item/get -> item { item_id, institution_name, error, consent_expiration_time }, status { transactions { last_successful_update } };
 *                              POST /item/remove { access_token } ("a recommended best practice when ... a user chooses to disconnect")
 *   api/accounts/index.html.md POST /accounts/get { access_token, options { account_ids } } -> accounts [ { account_id, mask, name, balances { available, current, iso_currency_code } } ],
 *                              CACHED: "the balance at the time of the last successful Item update"
 *   api/products/transactions  POST /transactions/sync { access_token, cursor, count } -> { added, modified, removed, next_cursor, has_more }; `amount` is a double, "positive
 *                              values when money moves out of the account"; `pending`, `date`, `transaction_id`, `name`, `iso_currency_code`
 *
 * The access token is a secret: it goes into the connection store (the CUSTODY lane's sealed store; banking-support.ts `connectionStore`) and nowhere else: not in a request,
 * an outbox row, a result, a log or an error. The `consentId` QED holds is the item id (a handle, not a secret). Plaid documents NO key format that tells sandbox from
 * production, so `proveCredential` says `unknown` and only the simulator runs until the money-mode lane has its proof. Webhooks are not used (the JWT scheme needs a key fetch):
 * status is read.
 *
 * The STATEMENT is the transactions, posted ones only (a pending one is not a line), read by cursor to the end; a balance is stated only as of NOW (the account's current balance,
 * which excludes pending): Plaid keeps no balance history, so a statement that does not run to today is refused, never given a guessed balance. Amounts are doubles:
 * converted exactly or refused (`exactMinor`).
 */
import { createHash } from 'node:crypto'
import { CallFailure, type Abilities } from '../../ports/common.ts'
import type { BankLinkPort, ConsentState, LinkedAccount } from '../../ports/bank-link.ts'
import type { Statement, StatementLine, StatementPort } from '../../ports/statement.ts'
import { connectionStore, fiatAmount, jsonCall, optStr, str, refOfResult } from '../banking-support.ts'
import type { AdapterContext, AdapterInstance, AdapterModule } from '../types.ts'

export const PLAID_SANDBOX = 'https://sandbox.plaid.com'
export const PLAID_PRODUCTION = 'https://production.plaid.com'
export const PLAID_SIM_KEY = 'simclientid000000000001:simsecret000000000000000001'
/** The most pages of /transactions/sync one statement reads. */
export const SYNC_PAGES = 50

export const abilities: Abilities = {
  lookupByReference: false, idempotency: { supported: false, windowMs: null }, refunds: false, partFills: false, webhooks: false, statements: true, retentionMs: null,
  source: [
    { url: 'https://plaid.com/docs/api/index.html.md', readOn: '2026-12-11' },
    { url: 'https://plaid.com/docs/api/link/index.html.md', readOn: '2026-12-11' },
    { url: 'https://plaid.com/docs/api/items/index.html.md', readOn: '2026-12-11' },
    { url: 'https://plaid.com/docs/api/accounts/index.html.md', readOn: '2026-12-11' },
    { url: 'https://plaid.com/docs/api/products/transactions/index.html.md', readOn: '2026-12-11' },
  ],
}
/** No documented key format separates Plaid's environments: nothing is proved, the hosted flavours stay closed (ADR-1 A1). */
export const proveCredential = (_secret: string): 'test' | 'live' | 'unknown' => 'unknown'

/** A double to exact cents: refused when it is not a finite number, is out of range, or has more than two decimal places (a float's own error, under 1e-6 of a cent, is not one). */
export function exactMinor(x: unknown, exponent = 2): bigint {
  if (typeof x !== 'number' || !Number.isFinite(x) || Math.abs(x) >= 1e13) throw new CallFailure('in-doubt', 'A Plaid amount is not a finite number of a size QED holds exactly.')
  const scaled = x * 10 ** exponent, m = Math.round(scaled)
  if (Math.abs(scaled - m) > 1e-6) throw new CallFailure('in-doubt', 'A Plaid amount has more places than the currency: it is not rounded.')
  return BigInt(m)
}
const DAY = /^\d{4}-\d{2}-\d{2}$/
const ITEM = /^item-[A-Za-z0-9-]{4,64}$/
const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

export function createPlaid(ctx: AdapterContext): AdapterInstance {
  const [clientId, secret] = (ctx.secret ?? PLAID_SIM_KEY).split(':')
  if (!clientId || !secret) throw new CallFailure('refused', 'A Plaid credential is "<client id>:<secret>".')
  const call = (path: string, body: Record<string, unknown>) => jsonCall(ctx.transport, 'Plaid', `${ctx.baseUrl}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', 'plaid-client-id': clientId, 'plaid-secret': secret }, body: JSON.stringify(body) })
  /** The access token of a connection, from the store only; never kept here. */
  const rawToken = (handle: string): string | null => (ITEM.test(handle) ? connectionStore().get(handle) : null)
  /** The connection ENDS at the `validUntil` it was made with: the first touch after it removes Plaid's item and deletes the token, and nothing is read through it. */
  async function endIfDue(handle: string): Promise<boolean> {
    const tok = rawToken(handle); if (!tok) return false
    // No readable end is NOT "never ends": a connection whose end is missing, empty or unreadable is ended (the safe reading), as one whose end has passed
    const raw = connectionStore().get(`${handle}#until`)
    const until = raw !== null && /^\d{10,15}$/.test(raw) ? Number(raw) : NaN
    if (Number.isFinite(until) && ctx.now() < until) return false
    try { await call('/item/remove', { access_token: tok }) } catch { return true }   // not removed: the token stays so that the removal is tried again; the connection is read through by nothing
    connectionStore().delete(handle); connectionStore().delete(`${handle}#until`)
    return true
  }
  const live = async (handle: string): Promise<string | null> => ((await endIfDue(handle)) ? null : rawToken(handle))
  const need = async (handle: string): Promise<string> => { const t = await live(handle); if (!t) throw new CallFailure('refused', 'QED holds no live connection for that bank link.'); return t }

  async function accountsOf(handle: string, ids?: string[]): Promise<Record<string, unknown>[]> {
    const b = (await call('/accounts/get', { access_token: await need(handle), ...(ids ? { options: { account_ids: ids } } : {}) })).body
    if (!Array.isArray(b.accounts)) throw new CallFailure('in-doubt', 'Plaid\'s accounts were not the documented shape.')
    return b.accounts as Record<string, unknown>[]
  }
  const usd = (a: Record<string, unknown>): void => { const c = (a.balances as { iso_currency_code?: unknown } | undefined)?.iso_currency_code; if (c !== 'USD') throw new CallFailure('refused', 'This account is not in US dollars.') }

  const bankLink: BankLinkPort = {
    async createConsent(req) {
      if (!req.personRef || !req.personRef.name) throw new CallFailure('refused', 'A person is named by QED\'s own party record.')
      const t = ctx.now()
      if (!Number.isFinite(req.validUntil) || req.validUntil <= t) throw new CallFailure('refused', 'The end of the consent is in the past.')
      // Link needs a product, and the smallest that gives accounts, balances and transactions is `transactions`: only a request for transactions may ask for it. Accounts or balances alone
      // would need a product that is wider than asked, so they are refused rather than widened.
      if (!req.scopes.includes('transactions')) throw new CallFailure('refused', 'Plaid\'s Link would ask for a wider product than accounts and balances alone: only a request that includes transactions is made.')
      if (!DAY.test(req.dataFrom) || Date.parse(`${req.dataFrom}T00:00:00Z`) > t) throw new CallFailure('refused', 'The history asked for starts on a real date, not in the future.')
      const days = Math.max(1, Math.ceil((t - Date.parse(`${req.dataFrom}T00:00:00Z`)) / 86_400_000))
      if (days > 730) throw new CallFailure('refused', 'Plaid keeps at most 730 days of history.')
      const body = {
        client_name: 'QED', language: 'en', country_codes: ['US'], products: ['transactions'], transactions: { days_requested: days },
        user: { client_user_id: createHash('sha256').update(`${req.personRef.name}|${req.personRef.email ?? ''}|${req.personRef.phone ?? ''}`, 'utf8').digest('hex').slice(0, 32) },   // a digest, stable for the person (Plaid wants one): no name, address or number goes
        hosted_link: { completion_redirect_uri: req.returnUrl },
      }
      const o = (await call('/link/token/create', body)).body
      return { consentId: str(o, 'link_token', 'Plaid'), redirectUrl: str(o, 'hosted_link_url', 'Plaid') }
    },
    async completeConsent(req, callback) {
      const pt = callback.public_token
      if (typeof pt !== 'string' || !/^public-[A-Za-z0-9-]{8,80}$/.test(pt)) throw new CallFailure('refused', 'The callback has no public token.')
      if (!Number.isFinite(req.validUntil) || req.validUntil <= ctx.now()) throw new CallFailure('refused', 'The end of the consent is in the past.')
      // BEFORE the public token is exchanged (it lasts 30 minutes and is spent by the exchange): there must be a store to keep the secret in, or the access token would be lost
      if (!connectionStore().canKeep()) throw new CallFailure('refused', 'No connection store can keep the access token: the public token is not exchanged.')
      const o = (await call('/item/public_token/exchange', { public_token: pt })).body
      const item = str(o, 'item_id', 'Plaid'), access = str(o, 'access_token', 'Plaid')
      const handle = `item-${item.replace(/[^A-Za-z0-9-]/g, '')}`
      try { connectionStore().put(handle, access); connectionStore().put(`${handle}#until`, String(req.validUntil)) }   // the secret goes to the sealed store and nowhere else
      catch (e) { try { await call('/item/remove', { access_token: access }) } catch { /* the item stays at Plaid, to be removed by hand: said below */ } connectionStore().delete(handle); throw new CallFailure('refused', `The connection could not be kept, so it was removed again (${(e as Error).message.slice(0, 80)}).`) }
      return { consentId: handle, state: 'active' } satisfies ConsentState
    },
    async getConsent(handle) {
      const had = rawToken(handle)
      if (!had) return { consentId: handle, state: 'unknown' }
      if (await endIfDue(handle)) return { consentId: handle, state: 'expired' }
      const tok = had
      const it = ((await call('/item/get', { access_token: tok })).body.item ?? null) as Record<string, unknown> | null
      if (!it) throw new CallFailure('in-doubt', 'Plaid\'s item was not the documented shape.')
      const exp = typeof it.consent_expiration_time === 'string' ? Date.parse(it.consent_expiration_time) : null
      if (exp !== null && Number.isFinite(exp) && exp <= ctx.now()) return { consentId: handle, state: 'expired' }
      const err = it.error as { error_code?: unknown } | null
      if (err === null || err === undefined) return { consentId: handle, state: 'active' }
      return { consentId: handle, state: err.error_code === 'ITEM_LOGIN_REQUIRED' ? 'expired' : 'unknown' }
    },
    async listAccounts(handle) {
      const accts = await accountsOf(handle)
      const inst = optStr(((await call('/item/get', { access_token: await need(handle) })).body.item ?? {}) as Record<string, unknown>, 'institution_name') ?? 'unknown'
      return accts.map((a): LinkedAccount => ({ accountRef: `${handle}/${str(a, 'account_id', 'Plaid')}`, institution: inst, maskedNumber: `••••${optStr(a, 'mask') ?? ''}`, currency: String((a.balances as { iso_currency_code?: unknown } | undefined)?.iso_currency_code ?? 'USD') }))
    },
    async balance(handle, accountRef) {
      const [h, id, ...more] = accountRef.split('/')
      if (h !== handle || !id || more.length) throw new CallFailure('refused', 'That account is not under this connection.')
      const a = (await accountsOf(handle, [id])).find((x) => x.account_id === id)
      if (!a) throw new CallFailure('refused', 'That account is not under this connection.')
      usd(a)
      const bal = a.balances as { available?: unknown; current?: unknown }
      const v = bal.available ?? bal.current
      const st = (((await call('/item/get', { access_token: await need(handle) })).body.status ?? {}) as { transactions?: { last_successful_update?: unknown } }).transactions?.last_successful_update
      const at = typeof st === 'string' ? Date.parse(st) : NaN
      if (!Number.isFinite(at)) throw new CallFailure('in-doubt', 'Plaid gave no date for this cached balance.')
      return { available: fiatAmount('USD', exactMinor(v)), asOf: at }
    },
    async sweep(req) {
      if (!Number.isInteger(req.batch) || req.batch < 1 || req.batch > 500) throw new CallFailure('refused', 'A sweep takes between 1 and 500 connections a pass.')
      let ended = 0
      for (const h of connectionStore().list('item-')) {
        if (ended >= req.batch) break
        if (!ITEM.test(h)) continue
        const had = rawToken(h)
        if (had && (await endIfDue(h)) && rawToken(h) === null) ended++   // counted only when the item was removed AND the token deleted; a failed removal keeps the token for the next pass
      }
      return { ended }
    },
    async revokeConsent(req) {
      const tok = rawToken(req.consentId)
      if (!tok) throw new CallFailure('refused', 'QED holds no connection for that bank link.')
      await call('/item/remove', { access_token: tok })
      connectionStore().delete(req.consentId); connectionStore().delete(`${req.consentId}#until`)   // deleted when consent is withdrawn
      return { consentId: req.consentId, state: 'revoked' }
    },
  }

  const statement: StatementPort = {
    async fetchStatement(q) {
      if (!DAY.test(q.from) || !DAY.test(q.to) || q.from > q.to) throw new CallFailure('refused', 'A statement is two dates, from not after to.')
      const [handle, account, ...rest] = q.account.split('/')
      if (rest.length || !handle || !account) throw new CallFailure('refused', 'A Plaid account is "<item handle>/<account id>".')
      if (q.to < dayOf(ctx.now())) throw new CallFailure('refused', 'Plaid keeps no balance history: a statement must run to today, so that its balance is the account\'s balance now.')
      const acct = (await accountsOf(handle, [account])).find((x) => x.account_id === account)
      if (!acct) throw new CallFailure('refused', 'That account is not under this connection.')
      usd(acct)
      const current = (acct.balances as { current?: unknown }).current
      type Tx = { id: string; amount: bigint; date: string; name: string; pending: boolean; seq: number }
      const byId = new Map<string, Tx>()
      let cursor: string | null = null
      let seq = 0
      for (let page = 0; ; page++) {
        const b: Record<string, unknown> = (await call('/transactions/sync', { access_token: await need(handle), ...(cursor ? { cursor } : {}), count: 100, options: { account_ids: [account] } })).body
        const toTx = (x: unknown): Tx => { const o = x as Record<string, unknown>; return { id: str(o, 'transaction_id', 'Plaid'), amount: exactMinor(o.amount), date: str(o, 'date', 'Plaid'), name: optStr(o, 'name') ?? '', pending: o.pending === true, seq: seq++ } }
        if (!Array.isArray(b.added) || !Array.isArray(b.modified) || !Array.isArray(b.removed) || typeof b.has_more !== 'boolean') throw new CallFailure('in-doubt', 'Plaid\'s sync was not the documented shape.')
        for (const x of b.added) { const t = toTx(x); if ((x as Record<string, unknown>).account_id === account || (x as Record<string, unknown>).account_id === undefined) byId.set(t.id, t) }
        for (const x of b.modified) { const t = toTx(x); const old = byId.get(t.id); byId.set(t.id, { ...t, seq: old?.seq ?? t.seq }) }
        for (const x of b.removed) byId.delete(str(x as Record<string, unknown>, 'transaction_id', 'Plaid'))
        cursor = str(b, 'next_cursor', 'Plaid')
        if (!b.has_more) break
        if (page + 1 >= SYNC_PAGES) throw new CallFailure('in-doubt', 'The statement has more pages than one read takes: it is not given short.')
      }
      const posted = [...byId.values()].filter((t) => !t.pending && t.date >= q.from && t.date <= q.to).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.seq - b.seq))
      const lines: StatementLine[] = posted.filter((t) => t.amount !== 0n).map((t) => ({ reference: t.id, qedReference: null, batchId: null, postedOn: t.date, valueDate: t.date, direction: t.amount < 0n ? 'in' : 'out', amount: fiatAmount('USD', t.amount < 0n ? -t.amount : t.amount), fee: null, description: t.name.slice(0, 200) }))
      const closing = exactMinor(current)
      const net = posted.reduce((n, t) => n + (-t.amount), 0n)   // money in is negative in Plaid's sign: net movement into the account
      return { providerStatementId: `plaid:${handle}:${account}:${q.from}:${q.to}`, account: q.account, from: q.from, to: q.to, opening: fiatAmount('USD', closing - net), closing: fiatAmount('USD', closing), lines } satisfies Statement
    },
  }
  return { ports: { 'bank-link': bankLink, statement }, refOf: refOfResult }
}

export const adapter: AdapterModule = {
  id: 'plaid', name: 'Plaid (US bank linking and transactions)', ports: ['bank-link', 'statement'], abilities, proveCredential,
  flavours: {
    simulator: { path: '/plaid' },
    'test-environment': { baseUrl: PLAID_SANDBOX, hosts: ['sandbox.plaid.com'], credential: 'required' },
    live: { baseUrl: PLAID_PRODUCTION, hosts: ['production.plaid.com'], credential: 'required' },
  },
  create: createPlaid,
}
