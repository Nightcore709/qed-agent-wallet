/**
 * The simulator of Upstox's sandbox for the subset server/adapters/upstox uses: POST /v3/order/place, DELETE /v3/order/cancel, GET /v2/order/details (by order_id or by
 * tag), GET /v2/portfolio/long-term-holdings. The validation it applies is the documented one (a tag of more than 40 characters is UDAPI1119; a quantity of zero is
 * UDAPI1052; a market order without market protection is UDAPI1158; a missing or wrong token is 401 UDAPI100050; cancelling a final order is UDAPI100040; an unknown
 * order is UDAPI100010). It offers exactly the abilities its adapter declares: a lookup by tag, no idempotency (the same tag twice makes two orders), part fills.
 *
 * Order ids, prices and holdings are made up. Tests drive an order's life with `fill`, `reject` and `holdings`; the real sandbox has no such control.
 */
import type { Abilities } from '../../server/ports/common.ts'
import type { SimProvider, SimRequest, SimResponse } from '../host.ts'
import { bodyJson, header, reply } from '../markets-util.ts'

export const SIM_TOKEN = 'simulator-token'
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
export interface SimOrder { order_id: string; status: string; tag: string | null; instrument_token: string; transaction_type: string; order_type: string; quantity: number; price: number; filled_quantity: number; pending_quantity: number; average_price: number; market_protection?: number; status_message: string | null; order_timestamp: string; exchange_timestamp: string }
export interface UpstoxSim extends SimProvider {
  orders: SimOrder[]
  holdings: Record<string, unknown>[]
  /** What the provider does with each placed order by itself: 'open' leaves it resting. */
  fill(orderId: string, qty: number, price: number): void
  reject(orderId: string, why: string): void
}
const err = (status: number, code: string, message: string): SimResponse => reply(status, { status: 'error', errors: [{ errorCode: code, message, propertyPath: null, invalidValue: null }] })
const stamp = (): string => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 19).replace('T', ' ')

export function simulator(): UpstoxSim {
  let n = 0
  const s: UpstoxSim = {
    id: 'upstox', abilities, orders: [], holdings: [],
    fill(orderId, qty, price) {
      const o = s.orders.find((x) => x.order_id === orderId); if (!o) throw new Error('no such order')
      const total = o.average_price * o.filled_quantity + price * qty
      o.filled_quantity += qty; o.pending_quantity = o.quantity - o.filled_quantity; o.average_price = Number((total / o.filled_quantity).toFixed(4))
      o.status = o.pending_quantity === 0 ? 'complete' : 'open'; o.exchange_timestamp = stamp()
    },
    reject(orderId, why) { const o = s.orders.find((x) => x.order_id === orderId); if (!o) throw new Error('no such order'); o.status = 'rejected'; o.status_message = why },
    reset() { n = 0; s.orders.length = 0; s.holdings.length = 0 },
    handle(req: SimRequest): SimResponse {
      if (header(req, 'authorization') !== `Bearer ${SIM_TOKEN}`) return err(401, 'UDAPI100050', 'Invalid token used to access API')
      if (req.method === 'POST' && req.path === '/v3/order/place') {
        const b = bodyJson(req)
        if (!b) return err(400, 'UDAPI100036', 'Invalid Input')
        if (typeof b.instrument_token !== 'string' || b.instrument_token.length === 0) return err(400, 'UDAPI1026', 'Instrument key is required')
        if (!['MARKET', 'LIMIT', 'SL', 'SL-M'].includes(String(b.order_type))) return err(400, 'UDAPI1056', "The 'order_type' is invalid")
        if (!['BUY', 'SELL'].includes(String(b.transaction_type))) return err(400, 'UDAPI1057', "The 'transaction_type' is invalid")
        if (!Number.isInteger(b.quantity) || (b.quantity as number) === 0) return err(400, 'UDAPI1052', "The order 'quantity' cannot be zero")
        if (typeof b.tag === 'string' && b.tag.length > 40) return err(400, 'UDAPI1119', 'tag length exceeds limit')
        if (b.order_type === 'MARKET' && b.market_protection === 0) return err(400, 'UDAPI1158', 'Market orders are not allowed. Try placing a limit order.')
        if (b.order_type === 'LIMIT' && !(typeof b.price === 'number' && b.price > 0)) return err(400, 'UDAPI1043', "The 'price' is required")
        const id = `2612100${String(++n).padStart(8, '0')}`
        s.orders.push({ order_id: id, status: 'open', tag: typeof b.tag === 'string' ? b.tag : null, instrument_token: b.instrument_token, transaction_type: String(b.transaction_type), order_type: String(b.order_type), quantity: b.quantity as number, price: Number(b.price ?? 0), ...(typeof b.market_protection === 'number' ? { market_protection: b.market_protection } : {}), filled_quantity: 0, pending_quantity: b.quantity as number, average_price: 0, status_message: null, order_timestamp: stamp(), exchange_timestamp: stamp() })
        return reply(200, { status: 'success', data: { order_ids: [id] }, metadata: { latency: 30 } })
      }
      if (req.method === 'DELETE' && req.path === '/v3/order/cancel') {
        const o = s.orders.find((x) => x.order_id === req.query.get('order_id'))
        if (!o) return err(400, 'UDAPI100010', 'Order not found')
        if (['complete', 'cancelled', 'rejected'].includes(o.status)) return err(400, 'UDAPI100040', 'Cancel of already cancelled/rejected/completed order is not allowed')
        o.status = 'cancelled'; o.exchange_timestamp = stamp()
        return reply(200, { status: 'success', data: { order_id: o.order_id }, metadata: { latency: 30 } })
      }
      if (req.method === 'GET' && req.path === '/v2/order/details') {
        const id = req.query.get('order_id'), tag = req.query.get('tag')
        if (!id && !tag) return err(400, 'UDAPI100059', "At least one of 'order_id' or 'tag' is required to fetch order details.")
        const o = s.orders.find((x) => (id ? x.order_id === id : x.tag === tag))
        if (!o) return err(404, 'UDAPI100010', 'Order not found')
        return reply(200, { status: 'success', data: { exchange: 'NSE', product: 'D', price: o.price, quantity: o.quantity, status: o.status, tag: o.tag, instrument_token: o.instrument_token, order_type: o.order_type, validity: 'DAY', transaction_type: o.transaction_type, average_price: o.average_price, filled_quantity: o.filled_quantity, pending_quantity: o.pending_quantity, status_message: o.status_message, order_id: o.order_id, order_timestamp: o.order_timestamp, exchange_timestamp: o.exchange_timestamp, is_amo: false } })
      }
      if (req.method === 'GET' && req.path === '/v2/portfolio/long-term-holdings') return reply(200, { status: 'success', data: s.holdings })
      return err(404, 'UDAPI10000', 'This request is not supported by Upstox API')
    },
  }
  return s
}
