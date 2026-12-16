/**
 * Alpaca's Broker API, behind the Broker port for the United States (R17, ADR-3; research docs/research/qed-fin-infra-compliance/20261210-r17-launch-requirements-us-uk-eu.md,
 * rows US-025 (introducing through a carrying broker: Alpaca is the FINRA broker of record, QED takes no transaction-based pay) and US-027 (T+1, confirmations,
 * dividends from the broker's events); chosen because it publishes a full OpenAPI specification and a self-serve sandbox).
 *
 * Pages read on 10 Dec 2026 (the provider's own, as OpenAPI definitions at the `.md` address of each reference page; robots policy
 * https://docs.alpaca.markets/robots.txt allows /us/; no account, no key, nothing sent to Alpaca):
 *   - https://docs.alpaca.markets/us/reference/createorderforaccount  POST /v1/trading/accounts/{account_id}/orders (symbol, qty OR notional as decimal strings, side, type,
 *     time_in_force, limit_price, client_order_id "a unique identifier for the order ... <= 128 characters"); servers https://broker-api.sandbox.alpaca.markets and
 *     https://broker-api.alpaca.markets; security: HTTP Basic
 *   - https://docs.alpaca.markets/us/reference/getorderforaccount  GET .../orders/{order_id}
 *   - https://docs.alpaca.markets/us/reference/getorderbyclientorderidforaccount  GET .../orders:by_client_order_id?client_order_id= (404 when there is none)
 *   - https://docs.alpaca.markets/us/reference/deleteorderforaccount  DELETE .../orders/{order_id}: 204 on acceptance; 422 when the order is no longer cancelable
 *   - https://docs.alpaca.markets/us/reference/getpositionsforaccount  GET /v1/trading/accounts/{account_id}/positions (qty, cost_basis as decimal strings)
 *   - https://docs.alpaca.markets/us/reference/getaccountactivitiesbytype  GET /v1/accounts/activities/{activity_type}?account_id=&order_id=&after= (FILL: id, qty, price,
 *     transaction_time, order_id; DIV: symbol, date, net_amount)
 *   - https://docs.alpaca.markets/us/docs/orders-at-alpaca  the order statuses; https://docs.alpaca.markets/us/docs/authentication  Basic authentication (key id as the user,
 *     secret as the password); the sandbox and live are separate hosts with separate credentials
 *
 * Idempotency. Alpaca's client_order_id is "unique": it is a name for the order, not a documented replay of the same answer, so `idempotency.supported` is false. QED
 * sends its own key as the client_order_id; when Alpaca refuses a second order with a name already used (422), the adapter ASKS for that order by name and returns it,
 * so a re-send after a lost answer never makes a second order (the worker asks first anyway: lookupByReference is true).
 *
 * What it does NOT do: corporate actions are served from Alpaca's data host (https://data.alpaca.markets, a second origin the one transport cannot reach), so that
 * method refuses; a trade confirmation is a document listed by date, not by order, so the contract note refuses; the dividend's withheld tax (the DIVNRA activity) is not
 * read, so `withheld` is null. The sandbox key's format is not documented, so there is no credential proof: a key given in sandbox mode is refused until one is (the
 * money-mode lane's rule), and the simulator stands in.
 */
import { CallFailure, type Abilities } from '../../ports/common.ts'
import { mapProviderState } from '../../ports/states.ts'
import type { BrokerPort, Fill, Order, Position } from '../../ports/broker.ts'
import { moneyFromDecimal } from '../../../shared/currency.ts'
import { currencyCode, decimalOf, isObject, jsonCall, notOffered, plainDecimal, type Reply, refusal, requireAmountMatches, requireBound, requireDayOrder, str } from '../markets-util.ts'
import type { AdapterContext, AdapterInstance, AdapterModule } from '../types.ts'

export const ALPACA_BROKER_SANDBOX = 'https://broker-api.sandbox.alpaca.markets'
export const ALPACA_BROKER_LIVE = 'https://broker-api.alpaca.markets'
export const abilities: Abilities = {
  lookupByReference: true, idempotency: { supported: false, windowMs: null }, refunds: false, partFills: true, webhooks: false, statements: false, retentionMs: null,
  source: [
    { url: 'https://docs.alpaca.markets/us/reference/createorderforaccount', readOn: '2026-12-10' },
    { url: 'https://docs.alpaca.markets/us/reference/getorderforaccount', readOn: '2026-12-10' },
    { url: 'https://docs.alpaca.markets/us/reference/getorderbyclientorderidforaccount', readOn: '2026-12-10' },
    { url: 'https://docs.alpaca.markets/us/reference/deleteorderforaccount', readOn: '2026-12-10' },
    { url: 'https://docs.alpaca.markets/us/reference/getpositionsforaccount', readOn: '2026-12-10' },
    { url: 'https://docs.alpaca.markets/us/reference/getaccountactivitiesbytype', readOn: '2026-12-10' },
    { url: 'https://docs.alpaca.markets/us/docs/orders-at-alpaca', readOn: '2026-12-10' },
    { url: 'https://docs.alpaca.markets/us/docs/authentication', readOn: '2026-12-10' },
  ],
}

/** Alpaca's order statuses (the "orders-at-alpaca" page) onto QED's order machine. One the page does not map cleanly is left out, so it is `unknown` with an alert. */
export const STATUS: Readonly<Record<string, string>> = {
  accepted: 'created', pending_new: 'created', new: 'accepted', accepted_for_bidding: 'accepted', stopped: 'accepted', done_for_day: 'accepted', pending_cancel: 'accepted', pending_replace: 'accepted',
  partially_filled: 'partly-filled', filled: 'filled', canceled: 'cancelled', expired: 'expired', rejected: 'rejected',
}
/** The sandbox keys: key id and secret joined by a colon, as HTTP Basic carries them. */
const basic = (secret: string): string => `Basic ${Buffer.from(secret).toString('base64')}`

export function createAlpacaBroker(ctx: AdapterContext): { port: BrokerPort; lookup: NonNullable<AdapterInstance['lookup']> } {
  const who = 'Alpaca'
  const headers = { Authorization: basic(ctx.secret ?? 'simulator-key:simulator-secret') }
  /** The account each order was sent to, by QED's reference: the lookup asks THAT account (a restarted worker takes the account from the request the framework hands it, and otherwise refuses to guess). */
  const sentTo = new Map<string, string>()
  // The household's own account, from the request: a UUID, encoded into the path. There is no account fixed per installation to fall back on (review M3).
  const acct = (account: string): string => {
    if (!/^[0-9a-f-]{36}$/i.test(account)) throw new CallFailure('refused', 'Alpaca\'s account id (a UUID, kept in QED\'s register when the account was opened) is missing or not one.')
    return `${ctx.baseUrl}/v1/trading/accounts/${encodeURIComponent(account)}`
  }
  const codeOf = (j: unknown): string | undefined => (isObject(j) && typeof j.code === 'number' ? String(j.code) : undefined)

  async function fillsOf(account: string, orderId: string): Promise<Fill[]> {
    const r = await jsonCall(ctx.transport, who, 'GET', `${ctx.baseUrl}/v1/accounts/activities/FILL?account_id=${encodeURIComponent(account)}&order_id=${encodeURIComponent(orderId)}`, { headers })
    if (r.status !== 200 || !Array.isArray(r.json)) throw refusal(who, r, codeOf(r.json))
    return r.json.map((a): Fill => {
      if (!isObject(a) || !str(a.id)) throw new CallFailure('in-doubt', `${who} answered with a fill that has no id.`)
      const at = typeof a.transaction_time === 'string' ? Date.parse(a.transaction_time) : NaN
      return { fillId: String(a.id), quantity: plainDecimal(a.qty, who, 'a fill quantity'), price: plainDecimal(a.price, who, 'a fill price'), amount: null, fee: null, at: Number.isFinite(at) ? at : ctx.now() }
    })
  }
  async function orderOf(o: unknown, account: string | null): Promise<Order> {
    if (!isObject(o) || !str(o.id) || !str(o.status)) throw new CallFailure('in-doubt', `${who} answered with an order that has no id or no status: it may have acted.`)
    const { state } = mapProviderState('order', STATUS, String(o.status))
    const filledQty = Number(o.filled_qty ?? 0)
    const fills = account && filledQty > 0 ? await fillsOf(account, String(o.id)) : []
    return { orderId: String(o.id), state: state as Order['state'], fills, reason: str(o.broker_reason) }
  }
  /** The order by the name QED gave it; null only when the provider says there is none. */
  async function byName(account: string, key: string): Promise<Reply> {
    return jsonCall(ctx.transport, who, 'GET', `${acct(account)}/orders:by_client_order_id?client_order_id=${encodeURIComponent(key)}`, { headers })
  }
  const need = (r: Reply, o: { definite?: readonly string[] } = {}): unknown => { if (r.status !== 200) throw refusal(who, r, codeOf(r.json), o); return r.json }

  const port: BrokerPort = {
    async placeOrder(req) {
      const byAmount = req.notional !== null && req.notional !== undefined
      if (byAmount === (req.quantity !== null)) throw new CallFailure('refused', 'An order states a quantity or an amount, never both and never neither.')
      if (req.type === 'limit' && (!req.limit || req.limit.minor <= 0n)) throw new CallFailure('refused', 'A limit order needs a limit price above zero.')
      for (const a of [req.limit, req.notional, req.amount]) if (a && currencyCode(a) !== 'USD') throw new CallFailure('refused', 'Alpaca prices US shares in dollars.')
      requireAmountMatches(req); requireBound(req)
      // Alpaca has no market protection: a market order is sent as a LIMIT order at the worst price the household's tolerance allows (`limit`), never as an unbounded market order.
      // A buy by amount is a limit order with `notional`: the order page says "notional ... Only market and limit orders supported with time_in_force = day" (read 10 Dec 2026).
      if (req.type === 'market' && (!req.limit || req.limit.minor <= 0n)) throw new CallFailure('refused', 'Alpaca has no market protection: a market order must carry the worst price its tolerance allows, and is sent as a limit order at it.')
      const url = `${acct(req.account)}/orders`
      sentTo.set(req.idempotencyKey, req.account)
      // ASK FIRST: this may be a resend, so the order is looked for by name before anything else, and before the clock is consulted (a late resend must find its order, not be
      // refused unasked). Only a definite "no such order" lets the placing go on; every other answer, 401 and 403 included, is in doubt.
      const first = await byName(req.account, req.idempotencyKey)
      if (first.status === 200) return orderOf(first.json, null)
      if (first.status !== 404) throw refusal(who, first, codeOf(first.json), { definite: [] })
      requireDayOrder(req.expiresAt, ctx.now())
      const body = {
        symbol: req.instrument, side: req.side, type: 'limit', time_in_force: 'day', client_order_id: req.idempotencyKey,
        ...(req.quantity !== null ? { qty: plainDecimal(req.quantity, who, 'the quantity') } : { notional: decimalOf(req.notional!) }),
        limit_price: decimalOf(req.limit!),
      }
      const r = await jsonCall(ctx.transport, who, 'POST', url, { headers, body })
      if (r.status === 422 || r.status === 409) {
        // "unique" name already used, or a refusal: ask again by name. Found: it is this order. Anything else, a failed ask included, is in doubt: the POST was answered (review B1).
        let asked: Reply
        try { asked = await byName(req.account, req.idempotencyKey) } catch { throw new CallFailure('in-doubt', `${who} answered HTTP ${r.status} and could not then be asked for the order: it may have acted.`, { status: r.status }) }
        if (asked.status === 200) return orderOf(asked.json, null)
        throw new CallFailure('in-doubt', `${who} answered HTTP ${r.status} and does not have the order by its name (HTTP ${asked.status}): it may have acted.`, { status: r.status })
      }
      return orderOf(need(r, { definite: [] }), null) // a 401 or a 403 on a resent POST may be the first order's own doing (its buying power): in doubt
    },
    async cancelOrder(req) {
      const r = await jsonCall(ctx.transport, who, 'DELETE', `${acct(req.account)}/orders/${encodeURIComponent(req.orderId)}`, { headers })
      if (r.status !== 204) throw refusal(who, r, codeOf(r.json), { definite: [] }) // a resent cancel meets 422 (no longer cancelable): in doubt
      return { orderId: req.orderId, state: 'accepted', fills: [], reason: 'The cancel was accepted; read the order for its final state.' }
    },
    async getOrder(orderId, account) { return orderOf(need(await jsonCall(ctx.transport, who, 'GET', `${acct(account)}/orders/${encodeURIComponent(orderId)}`, { headers })), account) },
    async positions(account): Promise<readonly Position[]> {
      const j = need(await jsonCall(ctx.transport, who, 'GET', `${acct(account)}/positions`, { headers }))
      if (!Array.isArray(j)) throw new CallFailure('in-doubt', `${who} answered with positions that are not a list.`)
      return j.map((p): Position => {
        if (!isObject(p) || !str(p.symbol)) throw new CallFailure('in-doubt', `${who} answered with a position with no symbol.`)
        let costBasis = null
        try { costBasis = moneyFromDecimal('USD', plainDecimal(p.cost_basis, who, 'a cost basis')) } catch { costBasis = null }
        return { instrument: String(p.symbol), quantity: plainDecimal(p.qty, who, 'a position quantity'), costBasis }
      })
    },
    corporateActions: notOffered(who, 'corporate actions (they come from its data host, which this adapter cannot reach)'),
    async dividends(since, account) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) throw new CallFailure('refused', 'A date is YYYY-MM-DD.')
      acct(account)
      const j = need(await jsonCall(ctx.transport, who, 'GET', `${ctx.baseUrl}/v1/accounts/activities/DIV?account_id=${encodeURIComponent(account)}&after=${since}`, { headers }))
      if (!Array.isArray(j)) throw new CallFailure('in-doubt', `${who} answered with activities that are not a list.`)
      return j.filter((a) => !isObject(a) || a.account_id === undefined || a.account_id === account).map((a) => { // another account's activity is never this household's
        if (!isObject(a) || !str(a.symbol) || !str(a.date)) throw new CallFailure('in-doubt', `${who} answered with a dividend that has no symbol or date.`)
        return { instrument: String(a.symbol), paidOn: String(a.date), amount: moneyFromDecimal('USD', plainDecimal(a.net_amount, who, 'a dividend amount')), withheld: null }
      })
    },
    contractNote: notOffered(who, 'contract notes (a confirmation is a document listed by date, not by order)'),
  }

  async function lookup(portId: string, operation: string, key: string, request?: unknown) {
    if (portId !== 'broker' || operation !== 'placeOrder') throw new CallFailure('refused', 'Alpaca can be asked about an order by the name QED gave it; nothing else is found by QED\'s reference.')
    // The account this process sent it to, else the account the household's own recorded request names (a restarted worker has the request from the row): never a fixed or guessed one.
    const named = (request as { account?: unknown } | null | undefined)?.account
    const account = sentTo.get(key) ?? (typeof named === 'string' && named !== '' ? named : undefined)
    if (!account) throw new CallFailure('in-doubt', 'The account this order was sent to is not known to this process and the request does not name one: not guessed.')
    const r = await byName(account, key)
    if (r.status === 404) return null
    if (r.status !== 200) throw refusal(who, r, codeOf(r.json), { definite: [] })
    const o = await orderOf(r.json, null)
    return { providerRef: o.orderId, outcome: { orderId: o.orderId, state: o.state } }
  }
  return { port, lookup }
}

export const adapter: AdapterModule = {
  id: 'alpaca-broker', name: 'Alpaca Broker API (US broker)', ports: ['broker'], abilities,
  flavours: {
    simulator: { path: '/alpaca-broker' },
    'test-environment': { baseUrl: ALPACA_BROKER_SANDBOX, hosts: ['broker-api.sandbox.alpaca.markets'], credential: 'required' },
    live: { baseUrl: ALPACA_BROKER_LIVE, hosts: ['broker-api.alpaca.markets'], credential: 'required' },
  },
  create: (ctx): AdapterInstance => { const b = createAlpacaBroker(ctx); return { ports: { broker: b.port }, lookup: b.lookup } },
}
