/**
 * The simulator of Plaid's documented subset that server/adapters/plaid uses (read 11 Dec 2026, the Markdown pages cited there). Every call is a POST with a JSON body; the
 * credential is in the headers `PLAID-CLIENT-ID` and `PLAID-SECRET`; errors are { error_type, error_code, error_message, request_id } with HTTP 400.
 *   /link/token/create          client_name, language, country_codes required; answers { link_token, expiration, hosted_link_url, request_id }
 *   /item/public_token/exchange { public_token } -> { access_token (`access-sandbox-...`), item_id, request_id }; a public token is used once
 *   /item/get                   { access_token } -> { item { item_id, institution_name, error, consent_expiration_time }, status { transactions { last_successful_update } } }
 *   /item/remove                { access_token } -> { request_id }; the token is then invalid (ITEM_NOT_FOUND)
 *   /accounts/get               { access_token, options { account_ids } } -> accounts [ { account_id, mask, name, balances { available, current, iso_currency_code } } ] (cached)
 *   /transactions/sync          { access_token, cursor, count } -> { added, modified, removed, next_cursor, has_more }; amounts are doubles, money OUT positive
 * No webhooks and no lookup, as the adapter's flags say. Controls: `completeLink` (the person finishes Link: gives a public token), `bank` (what the one simulated bank holds),
 * `pageSize` (how many sync entries a page holds).
 */
import type { Abilities } from '../../server/ports/common.ts'
import type { SimProvider, SimRequest, SimResponse } from '../host.ts'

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
export const SIM_CLIENT = 'simclientid000000000001', SIM_SECRET = 'simsecret000000000000000001'
type Obj = Record<string, unknown>
export interface SimTxn { transaction_id: string; amount: number; date: string; name: string; pending: boolean }
export interface SimAccount { account_id: string; mask: string; name: string; currency: string; available: number | null; current: number; transactions: SimTxn[]; removedIds?: string[]; modified?: SimTxn[] }
export interface PlaidSim extends SimProvider {
  linkTokens: Obj[]; now: () => number; pageSize: number
  bank: { accounts: SimAccount[]; error: { error_code: string; error_type: string } | null; consentExpiration: string | null; removed: boolean; lastUpdate: string }
  completeLink(linkToken: string): string
}
const json = (status: number, o: unknown): SimResponse => ({ status, headers: { 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify(o) })
const err = (type: string, code: string, msg: string, status = 400): SimResponse => json(status, { error_type: type, error_code: code, error_message: msg, display_message: null, request_id: 'sim-req' })

export function simulator(o: { now?: () => number } = {}): PlaidSim {
  let n = 0
  const publicTokens = new Map<string, string>()
  const access = new Map<string, string>()   // access token -> item id
  const gone = new Set<string>()   // access tokens whose item was removed
  const fresh = () => ({ accounts: [] as SimAccount[], error: null as { error_code: string; error_type: string } | null, consentExpiration: null as string | null, removed: false, lastUpdate: '2026-12-10T05:00:00Z' })
  const s: PlaidSim = {
    id: 'plaid', abilities, linkTokens: [], now: o.now ?? Date.now, pageSize: 100, bank: fresh(),
    reset() { s.linkTokens.length = 0; publicTokens.clear(); access.clear(); gone.clear(); n = 0; s.pageSize = 100; s.bank = fresh() },
    completeLink(linkToken) { if (!s.linkTokens.some((x) => x.link_token === linkToken)) throw new Error('no such link token'); const pt = `public-sandbox-${(++n).toString(16).padStart(8, '0')}-aaaa`; publicTokens.set(pt, linkToken); return pt },
    handle(req: SimRequest): SimResponse {
      if (req.method !== 'POST') return err('INVALID_REQUEST', 'INVALID_REQUEST', 'Requests are POST.', 405)
      if (req.headers['plaid-client-id'] !== SIM_CLIENT || req.headers['plaid-secret'] !== SIM_SECRET) return err('INVALID_INPUT', 'INVALID_API_KEYS', 'invalid client_id or secret provided')
      let b: Obj
      try { b = JSON.parse(req.body.toString('utf8')) as Obj } catch { return err('INVALID_REQUEST', 'INVALID_BODY', 'body is not valid JSON') }
      const withItem = (): { item: string } | SimResponse => {
        const tok = typeof b.access_token === 'string' ? b.access_token : ''
        const item = access.get(tok)
        if (!item || gone.has(tok)) return err('ITEM_ERROR', 'ITEM_NOT_FOUND', 'the requested item could not be found')
        return { item }
      }
      const itemObj = (item: string): Obj => ({ item_id: item, institution_name: 'First Platypus Bank', error: s.bank.error, consent_expiration_time: s.bank.consentExpiration })
      if (req.path === '/link/token/create') {
        if (typeof b.client_name !== 'string' || typeof b.language !== 'string' || !Array.isArray(b.country_codes)) return err('INVALID_REQUEST', 'MISSING_FIELDS', 'client_name, language and country_codes are required')
        const u = b.user as { client_user_id?: unknown } | undefined
        if (!u || typeof u.client_user_id !== 'string') return err('INVALID_REQUEST', 'MISSING_FIELDS', 'user.client_user_id is required')
        const tok = `link-sandbox-${(++n).toString(16).padStart(8, '0')}-bbbb`
        const rec: Obj = { link_token: tok, user: u, products: b.products, transactions: b.transactions ?? null, hosted_link: b.hosted_link ?? null }
        s.linkTokens.push(rec)
        return json(200, { link_token: tok, expiration: new Date(s.now() + 4 * 3_600_000).toISOString(), hosted_link_url: `https://secure.plaid.example/link/${tok}`, request_id: 'sim-req' })
      }
      if (req.path === '/item/public_token/exchange') {
        const pt = String(b.public_token ?? '')
        if (!publicTokens.has(pt)) return err('INVALID_INPUT', 'INVALID_PUBLIC_TOKEN', 'provided public token is invalid')
        publicTokens.delete(pt)
        const item = `item-${(++n).toString(16).padStart(8, '0')}-cccc`, at = `access-sandbox-${(++n).toString(16).padStart(8, '0')}-dddd-eeee`
        access.set(at, item); return json(200, { access_token: at, item_id: item, request_id: 'sim-req' })
      }
      const w = withItem(); if ('status' in w) return w
      if (req.path === '/item/get') return json(200, { item: itemObj(w.item), status: { transactions: { last_successful_update: s.bank.lastUpdate } }, request_id: 'sim-req' })
      if (req.path === '/item/remove') { gone.add(String(b.access_token)); s.bank.removed = true; return json(200, { request_id: 'sim-req' }) }
      if (req.path === '/accounts/get') {
        const ids = (b.options as { account_ids?: unknown } | undefined)?.account_ids
        const list = s.bank.accounts.filter((a) => !Array.isArray(ids) || ids.includes(a.account_id))
        return json(200, { accounts: list.map((a) => ({ account_id: a.account_id, mask: a.mask, name: a.name, type: 'depository', balances: { available: a.available, current: a.current, iso_currency_code: a.currency, limit: null } })), item: itemObj(w.item), request_id: 'sim-req' })
      }
      if (req.path === '/transactions/sync') {
        const ids = (b.options as { account_ids?: unknown } | undefined)?.account_ids
        const accts = s.bank.accounts.filter((a) => !Array.isArray(ids) || ids.includes(a.account_id))
        const events: { k: 'added' | 'modified' | 'removed'; v: Obj }[] = []
        for (const a of accts) { for (const t of a.transactions) events.push({ k: 'added', v: { ...t, account_id: a.account_id, iso_currency_code: a.currency } }); for (const t of a.modified ?? []) events.push({ k: 'modified', v: { ...t, account_id: a.account_id, iso_currency_code: a.currency } }); for (const r of a.removedIds ?? []) events.push({ k: 'removed', v: { transaction_id: r } }) }
        const from = b.cursor === undefined ? 0 : Number(b.cursor)
        if (!Number.isInteger(from) || from < 0 || from > events.length) return err('TRANSACTIONS_ERROR', 'INVALID_CURSOR', 'cursor is invalid')
        const page = events.slice(from, from + s.pageSize), end = from + page.length
        return json(200, { added: page.filter((e) => e.k === 'added').map((e) => e.v), modified: page.filter((e) => e.k === 'modified').map((e) => e.v), removed: page.filter((e) => e.k === 'removed').map((e) => e.v), next_cursor: String(end), has_more: end < events.length, request_id: 'sim-req' })
      }
      return err('INVALID_REQUEST', 'UNKNOWN_ENDPOINT', 'not found', 404)
    },
  }
  return s
}
