/**
 * Upstox, behind the Broker port for India (R17, ADR-3; research docs/research/qed-fin-infra-compliance/20261210-r17-launch-requirements-india.md, rows IN-046,
 * IN-047, IN-051, IN-095 and the provider table: Upstox is the Indian broker API with a documented, free, self-serve sandbox; Zerodha's Kite Connect documents none).
 *
 * Pages read on 10 Dec 2026 (the provider's own; robots policy https://upstox.com/robots.txt allows these paths; no account, no key, nothing sent to Upstox):
 *   - sandbox: https://upstox.com/developer/api-documentation/sandbox/ (a sandbox app and a 30-day token; sandbox tokens work for sandbox orders only; place, modify
 *     and cancel are "Sandbox enabled") and https://upstox.com/developer/api-documentation/announcements/sandbox-mode-for-apis (orders stay active for a 24-hour cycle and can
 *     be modified, cancelled and read back; the validation is the live one)
 *   - place: https://upstox.com/developer/api-documentation/v3/place-order (POST /v3/order/place on api-hft.upstox.com; body quantity, product, validity, price, tag
 *     (at most 40 characters, UDAPI1119), instrument_token, order_type, transaction_type, disclosed_quantity, trigger_price, is_amo, slice, market_protection; answer
 *     data.order_ids; market orders need market protection, UDAPI1158; the order APIs share 10 requests a second)
 *   - cancel: https://upstox.com/developer/api-documentation/v3/cancel-order (DELETE /v3/order/cancel?order_id=; UDAPI100010 order not found; UDAPI100040 already final)
 *   - details: https://upstox.com/developer/api-documentation/get-order-details (GET /v2/order/details; "orders remain available for one trading day"; the error list
 *     says an order is fetched by order_id OR tag, UDAPI100059)
 *   - holdings: https://upstox.com/developer/api-documentation/get-holdings (GET /v2/portfolio/long-term-holdings)
 *   - states: https://upstox.com/developer/api-documentation/appendix/order-status; errors: https://upstox.com/developer/api-documentation/error-codes
 *   - the sandbox's host is not on those pages: it is in Upstox's own SDK, https://github.com/upstox/upstox-python (upstox_client/configuration.py): `sandbox=True`
 *     sets host and order_host to https://api-sandbox.upstox.com. Read the same day.
 *
 * One token serves the installation: Upstox's token belongs to one trading account and QED holds one per installation, so every household would trade in that one account. The
 * port's `account` is accepted and not used here, and the sandbox is NOT claimed for more than one household until the framework resolves a token per household (named in the lane's report).
 *
 * What it does NOT do (each one is a refusal with its reason, never a guess): no corporate actions, dividends or contract-note call is documented in the pages above, so
 * the port's methods for them refuse; a fraction of a share and a buy by amount are refused (quantity is an integer, int32); fills are the order's CUMULATIVE fill
 * (filled_quantity at average_price), not one per trade (the trades page was not readable on the day); a stop order is not offered (the port has market and limit).
 * The LIVE flavour is absent on purpose: orders go to api-hft.upstox.com and reads to api.upstox.com, and one transport reaches one origin. The egress door needs a
 * second allowed origin for it (named in the lane's report); until then Upstox is reachable in the simulator and the sandbox only.
 *
 * The order is found again by QED's own reference through its TAG: a QED key is 8 to 128 characters and a tag at most 40, so the tag is `q` and the first 32 hex
 * characters of the key's SHA-256. The details page says an order can be fetched by tag; the SHAPE of that answer is not shown on the page and is NOT VERIFIED
 * against the real sandbox (the simulator answers it as the order object, as the page's order_id form does).
 */
import { createHash } from 'node:crypto'
import { CallFailure, type Abilities, type Amount } from '../../ports/common.ts'
import { mapProviderState } from '../../ports/states.ts'
import type { BrokerPort, Fill, Order, Position } from '../../ports/broker.ts'
import { currencyCode, decimalOf, isObject, jsonCall, jsonNumber, notOffered, plainDecimal, refusal, requireAmountMatches, requireBound, requireDayOrder, type Reply, str } from '../markets-util.ts'
import { moneyFromDecimal } from '../../../shared/currency.ts'
import type { AdapterContext, AdapterInstance, AdapterModule } from '../types.ts'

export const UPSTOX_SANDBOX = 'https://api-sandbox.upstox.com'
export const UPSTOX_TAG_MAX = 40
export const abilities: Abilities = {
  lookupByReference: true, idempotency: { supported: false, windowMs: null }, refunds: false, partFills: true, webhooks: false, statements: false, retentionMs: 86_400_000,
  source: [
    { url: 'https://upstox.com/developer/api-documentation/sandbox/', readOn: '2026-12-10' },
    { url: 'https://upstox.com/developer/api-documentation/announcements/sandbox-mode-for-apis', readOn: '2026-12-10' },
    { url: 'https://upstox.com/developer/api-documentation/v3/place-order', readOn: '2026-12-10' },
    { url: 'https://upstox.com/developer/api-documentation/v3/cancel-order', readOn: '2026-12-10' },
    { url: 'https://upstox.com/developer/api-documentation/get-order-details', readOn: '2026-12-10' },
    { url: 'https://upstox.com/developer/api-documentation/get-holdings', readOn: '2026-12-10' },
    { url: 'https://upstox.com/developer/api-documentation/appendix/order-status', readOn: '2026-12-10' },
    { url: 'https://github.com/upstox/upstox-python/blob/master/upstox_client/configuration.py', readOn: '2026-12-10' },
  ],
}

/** Upstox's order status (the appendix page) onto QED's order machine. A status not on the page is `unknown` with an alert (mapProviderState). */
export const STATUS: Readonly<Record<string, string>> = {
  'validation pending': 'created', 'put order req received': 'created',
  'after market order req received': 'accepted', 'open pending': 'accepted', 'trigger pending': 'accepted', open: 'accepted',
  'modify pending': 'accepted', 'modify validation pending': 'accepted', 'modify after market order req received': 'accepted', modified: 'accepted', 'not modified': 'accepted',
  'not cancelled': 'accepted', 'cancel pending': 'accepted',
  complete: 'filled', cancelled: 'cancelled', 'cancelled after market order': 'cancelled', rejected: 'rejected',
}
/** The tag QED's reference becomes (see the header). */
export const tagOf = (idempotencyKey: string): string => `q${createHash('sha256').update(idempotencyKey).digest('hex').slice(0, 32)}`

/** Upstox's `YYYY-MM-DD HH:mm:ss` (India time, as the page's examples show) as an instant. */
function istInstant(s: unknown, now: number): number {
  const m = typeof s === 'string' ? /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(s) : null
  return m ? Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!) - 330 * 60_000 : now
}

export function createUpstoxBroker(ctx: AdapterContext): { port: BrokerPort; lookup: NonNullable<AdapterInstance['lookup']> } {
  const who = 'Upstox'
  const token = ctx.secret ?? 'simulator-token'
  const auth = { Authorization: `Bearer ${token}` }
  const base = ctx.baseUrl
  const codeOf = (j: unknown): string | undefined => (isObject(j) && Array.isArray(j.errors) && isObject(j.errors[0]) ? str(j.errors[0].errorCode) ?? undefined : undefined)

  function orderOf(d: Record<string, unknown>): Order {
    const id = str(d.order_id)
    const status = str(d.status)
    if (!id || !status) throw new CallFailure('in-doubt', `${who} answered with an order that has no id or no status: it may have acted.`)
    let { state } = mapProviderState('order', STATUS, status)
    const filled = Number(d.filled_quantity ?? 0), pending = Number(d.pending_quantity ?? 0)
    if (state === 'accepted' && filled > 0 && pending > 0) state = 'partly-filled'
    const fills: Fill[] = []
    if (filled > 0) {
      const price = plainDecimal(d.average_price, who, 'its average price')
      fills.push({ fillId: `${id}:cum:${filled}`, quantity: String(filled), price, amount: null, fee: null, cumulative: true, at: istInstant(d.exchange_timestamp ?? d.order_timestamp, ctx.now()) })
    }
    return { orderId: id, state: state as Order['state'], fills, reason: str(d.status_message) ?? str(d.status_message_raw) }
  }
  function data(r: Reply, o: { definite?: readonly string[] } = {}): Record<string, unknown> {
    if (r.status !== 200 || !isObject(r.json) || r.json.status !== 'success') throw refusal(who, r, codeOf(r.json), o)
    if (!isObject(r.json.data)) throw new CallFailure('in-doubt', `${who} answered without the documented data: it may have acted.`)
    return r.json.data
  }

  const port: BrokerPort = {
    async placeOrder(req) {
      if (req.notional) throw new CallFailure('refused', 'Upstox takes an order by quantity only: a buy by amount is not offered.')
      if (!req.quantity || !/^[1-9]\d{0,8}$/.test(req.quantity)) throw new CallFailure('refused', 'Upstox takes a whole number of shares (an integer quantity).')
      if (req.type === 'limit' && (!req.limit || req.limit.minor <= 0n)) throw new CallFailure('refused', 'A limit order needs a limit price above zero.')
      if (req.type === 'market' && req.limit) throw new CallFailure('refused', 'A market order states no limit price: its bound is the household\'s tolerance.')
      if (req.limit && currencyCode(req.limit) !== 'INR') throw new CallFailure('refused', 'Upstox prices in rupees.') // rupee-ok: the Indian broker's own currency, said to an operator
      requireAmountMatches(req); requireBound(req)
      // The tolerance is the provider's market protection, a whole percent from 1 to 25 (the place-order page); a tolerance it cannot state exactly is refused, never loosened.
      let protection: number | null = null
      if (req.type === 'market') {
        const pct = req.maxSlippageBps! / 100
        if (!Number.isInteger(pct) || pct < 1 || pct > 25) throw new CallFailure('refused', 'Upstox\'s market protection is a whole percent from 1 to 25: this tolerance cannot be stated to it exactly.')
        protection = pct
      }
      // A repeat of an order already made is that order: ask by tag first (Upstox has no idempotency of its own, so a blind resend would make a second order).
      const have = await jsonCall(ctx.transport, who, 'GET', `${base}/v2/order/details?tag=${encodeURIComponent(tagOf(req.idempotencyKey))}`, { headers: auth })
      if (have.status === 200) return orderOf(data(have))
      // Only the documented "Order not found" code (UDAPI100010) lets the placing go on: the shape of an answer to a tag lookup is not on the page, so a bare 404, a 401 or a 403
      // is in doubt, never "not there". The clock is consulted AFTER this (a late resend must find its order, not be refused unasked).
      // The framework resends a call only inside a documented idempotency window and Upstox has none (idempotency.supported is false), so the worker never sends this placing twice;
      // after a lost answer it only ASKS (the lookup, which never answers "no record"). The framework passes no resend flag.
      if (codeOf(have.json) !== 'UDAPI100010') throw refusal(who, have, codeOf(have.json), { definite: [] })
      requireDayOrder(req.expiresAt, ctx.now())
      const body = {
        quantity: Number(req.quantity), product: 'D', validity: 'DAY', price: req.limit ? jsonNumber(decimalOf(req.limit), who) : 0, tag: tagOf(req.idempotencyKey), instrument_token: req.instrument,
        order_type: req.type === 'limit' ? 'LIMIT' : 'MARKET', transaction_type: req.side === 'buy' ? 'BUY' : 'SELL', disclosed_quantity: 0, trigger_price: 0, is_amo: false, slice: false,
        ...(protection !== null ? { market_protection: protection } : {}),
      }
      const r = await jsonCall(ctx.transport, who, 'POST', `${base}/v3/order/place`, { headers: auth, body })
      const d = data(r)
      const ids = Array.isArray(d.order_ids) ? d.order_ids : []
      if (ids.length !== 1 || !str(ids[0])) throw new CallFailure('in-doubt', `${who} answered with ${ids.length} order ids for one order: it may have acted.`)
      return { orderId: String(ids[0]), state: 'accepted', fills: [], reason: null }
    },
    async cancelOrder(req) {
      const r = await jsonCall(ctx.transport, who, 'DELETE', `${base}/v3/order/cancel?order_id=${encodeURIComponent(req.orderId)}`, { headers: auth })
      const d = data(r, { definite: [] }) // a resent cancel finds the order already cancelled: that is in doubt, never final
      return { orderId: str(d.order_id) ?? req.orderId, state: 'accepted', fills: [], reason: 'The cancel was accepted; read the order for its final state.' }
    },
    async getOrder(orderId, _account) {
      const r = await jsonCall(ctx.transport, who, 'GET', `${base}/v2/order/details?order_id=${encodeURIComponent(orderId)}`, { headers: auth })
      return orderOf(data(r))
    },
    async positions(_account): Promise<readonly Position[]> {
      const r = await jsonCall(ctx.transport, who, 'GET', `${base}/v2/portfolio/long-term-holdings`, { headers: auth })
      if (r.status !== 200 || !isObject(r.json) || r.json.status !== 'success' || !Array.isArray(r.json.data)) throw refusal(who, r, codeOf(r.json))
      return r.json.data.map((h): Position => {
        if (!isObject(h) || !str(h.instrument_token)) throw new CallFailure('in-doubt', `${who} answered with a holding with no instrument.`)
        const qty = Number(h.quantity)
        if (!Number.isInteger(qty) || qty < 0) throw new CallFailure('in-doubt', `${who} answered with a holding whose quantity is not a whole number.`)
        let costBasis: Amount | null = null
        try { const unit = moneyFromDecimal('INR', plainDecimal(h.average_price, who, 'an average price')); costBasis = { ...unit, minor: unit.minor * BigInt(qty) } } catch { costBasis = null } // a price finer than the paisa states no exact cost
        return { instrument: String(h.instrument_token), quantity: String(qty), costBasis }
      })
    },
    corporateActions: notOffered(who, 'corporate actions (no call for them is in the documentation read)'),
    dividends: notOffered(who, 'dividends (no call for them is in the documentation read)'),
    contractNote: notOffered(who, 'contract notes (the broker sends them; no call for them is in the documentation read)'),
  }

  async function lookup(portId: string, operation: string, key: string, _request?: unknown) {
    if (portId !== 'broker' || operation !== 'placeOrder') throw new CallFailure('refused', 'Upstox can be asked about a placed order by its tag; nothing else is found by QED\'s reference.')
    const r = await jsonCall(ctx.transport, who, 'GET', `${base}/v2/order/details?tag=${encodeURIComponent(tagOf(key))}`, { headers: auth })
    // "Not found" is never "no record": the tag lookup is not verified and an order is kept one trading day only, so it is in doubt (never a null that would release the money)
    if (r.status !== 200) throw refusal(who, r, codeOf(r.json), { definite: [] })
    const o = orderOf(data(r))
    return { providerRef: o.orderId, outcome: { orderId: o.orderId, state: o.state } }
  }
  return { port, lookup }
}

export const adapter: AdapterModule = {
  id: 'upstox', name: 'Upstox (India broker API)', ports: ['broker'], abilities,
  flavours: { simulator: { path: '/upstox' }, 'test-environment': { baseUrl: UPSTOX_SANDBOX, hosts: ['api-sandbox.upstox.com'], credential: 'required' }, live: null },
  create: (ctx): AdapterInstance => { const b = createUpstoxBroker(ctx); return { ports: { broker: b.port }, lookup: b.lookup } },
}
