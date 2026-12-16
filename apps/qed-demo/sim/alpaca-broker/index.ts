/**
 * The simulator of Alpaca's Broker API sandbox for the subset server/adapters/alpaca-broker uses: orders for an account (create, get, get by client_order_id, cancel),
 * positions, and the FILL and DIV account activities. It applies the documented rules: HTTP Basic is required (401); an order states `qty` or `notional`, never both
 * (422); a limit order needs a limit_price (422); a client_order_id already used is refused with 422 (the documented "unique"); a cancel of an order that is no longer
 * cancelable is 422 and an accepted cancel is 204; an unknown order is 404. It offers exactly the abilities its adapter declares.
 *
 * Ids, prices and quantities are made up. Tests drive an order's life with `fill`, `setStatus` and the `positions` and `dividends` lists.
 */
import type { Abilities } from '../../server/ports/common.ts'
import type { SimProvider, SimRequest, SimResponse } from '../host.ts'
import { bodyJson, header, reply } from '../markets-util.ts'

export const SIM_ACCOUNT = '11111111-2222-4333-8444-555555555555'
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
export interface AlpacaOrder { id: string; client_order_id: string; symbol: string; side: string; type: string; status: string; qty: string | null; notional: string | null; limit_price: string | null; filled_qty: string; filled_avg_price: string | null; broker_reason: string | null }
export interface AlpacaFill { id: string; activity_type: 'FILL'; order_id: string; qty: string; price: string; transaction_time: string; type: 'fill' | 'partial_fill' }
export interface AlpacaBrokerSim extends SimProvider {
  /** The body of the last order request received. */
  lastBody: Record<string, unknown> | null
  orders: AlpacaOrder[]
  fills: AlpacaFill[]
  positions: Record<string, unknown>[]
  dividends: Record<string, unknown>[]
  fill(orderId: string, qty: string, price: string): void
  setStatus(orderId: string, status: string): void
}
const err = (status: number, message: string): SimResponse => reply(status, { code: status * 100, message })

export function simulator(): AlpacaBrokerSim {
  let n = 0
  const s: AlpacaBrokerSim = {
    id: 'alpaca-broker', abilities, lastBody: null, orders: [], fills: [], positions: [], dividends: [],
    fill(orderId, qty, price) {
      const o = s.orders.find((x) => x.id === orderId); if (!o) throw new Error('no such order')
      const total = Number(o.filled_qty) + Number(qty)
      o.filled_avg_price = String(((Number(o.filled_avg_price ?? 0) * Number(o.filled_qty) + Number(price) * Number(qty)) / total).toFixed(4)).replace(/\.?0+$/, '')
      o.filled_qty = String(total)
      const done = o.qty !== null && total >= Number(o.qty)
      o.status = done ? 'filled' : 'partially_filled'
      s.fills.push({ id: `20261210093000${String(++n).padStart(6, '0')}::aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`, activity_type: 'FILL', order_id: orderId, qty, price, transaction_time: '2026-12-10T15:00:00.123456Z', type: done ? 'fill' : 'partial_fill' })
    },
    setStatus(orderId, status) { const o = s.orders.find((x) => x.id === orderId); if (!o) throw new Error('no such order'); o.status = status },
    reset() { s.lastBody = null; n = 0; s.orders.length = 0; s.fills.length = 0; s.positions.length = 0; s.dividends.length = 0 },
    handle(req: SimRequest): SimResponse {
      if (!/^Basic [A-Za-z0-9+/=]+$/.test(header(req, 'authorization') ?? '')) return err(401, 'unauthorized')
      const base = `/v1/trading/accounts/${SIM_ACCOUNT}`
      if (req.method === 'POST' && req.path === `${base}/orders`) {
        const b = bodyJson(req)
        s.lastBody = b
        if (!b || typeof b.symbol !== 'string' || !['buy', 'sell'].includes(String(b.side)) || !['market', 'limit'].includes(String(b.type)) || b.time_in_force !== 'day') return err(422, 'Some parameters are not valid')
        if ((b.qty === undefined) === (b.notional === undefined)) return err(422, 'qty and notional are mutually exclusive, and one is required')
        if (b.type === 'limit' && typeof b.limit_price !== 'string') return err(422, 'limit_price is required for limit orders')
        if (typeof b.client_order_id !== 'string' || b.client_order_id.length > 128) return err(422, 'client_order_id must be at most 128 characters')
        if (s.orders.some((o) => o.client_order_id === b.client_order_id)) return err(422, 'client_order_id must be unique')
        const o: AlpacaOrder = { id: `0f0c${String(s.orders.length + 1).padStart(4, '0')}-8549-4bfd-b9c3-01e75843f47d`, client_order_id: b.client_order_id, symbol: b.symbol, side: String(b.side), type: String(b.type), status: 'new', qty: typeof b.qty === 'string' ? b.qty : null, notional: typeof b.notional === 'string' ? b.notional : null, limit_price: typeof b.limit_price === 'string' ? b.limit_price : null, filled_qty: '0', filled_avg_price: null, broker_reason: null }
        s.orders.push(o)
        return reply(200, o)
      }
      if (req.method === 'GET' && req.path === `${base}/orders:by_client_order_id`) {
        const o = s.orders.find((x) => x.client_order_id === req.query.get('client_order_id'))
        return o ? reply(200, o) : err(404, 'order not found')
      }
      const one = new RegExp(`^${base}/orders/([^/]+)$`).exec(req.path)
      if (one && req.method === 'GET') { const o = s.orders.find((x) => x.id === one[1]); return o ? reply(200, o) : err(404, 'order not found') }
      if (one && req.method === 'DELETE') {
        const o = s.orders.find((x) => x.id === one[1]); if (!o) return err(404, 'order not found')
        if (['filled', 'canceled', 'expired', 'rejected'].includes(o.status)) return err(422, 'order is not cancelable')
        o.status = 'canceled'; return { status: 204 }
      }
      if (req.method === 'GET' && req.path === `${base}/positions`) return reply(200, s.positions)
      const act = /^\/v1\/accounts\/activities\/(FILL|DIV)$/.exec(req.path)
      if (act && req.method === 'GET') {
        if (req.query.get('account_id') !== SIM_ACCOUNT) return err(404, 'account not found')
        if (act[1] === 'FILL') return reply(200, s.fills.filter((f) => f.order_id === req.query.get('order_id')))
        return reply(200, s.dividends.filter((d) => String(d.date) > String(req.query.get('after') ?? '')))
      }
      return err(404, 'not found')
    },
  }
  return s
}
