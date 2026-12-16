/**
 * The markets lane's port changes, each held by a test (the types are checked by tsc: a request that omits a field below does not compile):
 *  - broker: `amount` (the money committed), `notional` (a buy by amount), the household's `maxSlippageBps` and `expiresAt`, the provider account the request names, exact
 *    fill prices as text and `cumulative` fills; reads take the account;
 *  - exchange: a fill states the sell `amount` and the quoted `buy` amount beside the quote id;
 *  - cross-border: every change names the provider account, and `send` carries the quote's `amount`.
 */
import { describe, expect, it } from 'vitest'
import { money } from '../../shared/currency.ts'
import { idempotencyKey } from './common.ts'
import { PORT as broker, type BrokerPort, type Fill, type OrderRequest } from './broker.ts'
import { PORT as exchange, type ExchangePort } from './exchange.ts'
import { PORT as crossBorder, type CrossBorderPort } from './cross-border.ts'

const k = idempotencyKey('ports:markets-0001')
describe('the markets ports', () => {
  it('a broker order carries the money, the tolerance, the expiry and the account; a market order is bounded by the tolerance, a limit one by its price', () => {
    const market: OrderRequest = { protectiveSale: false, amount: money('USD', 10_000n), instrument: 'AAPL', side: 'buy', quantity: null, notional: money('USD', 10_000n), type: 'market', limit: null, maxSlippageBps: 100, expiresAt: null, account: 'a' }
    const limit: OrderRequest = { ...market, type: 'limit', limit: money('USD', 17_000n), maxSlippageBps: null }
    expect([market.maxSlippageBps, limit.limit?.minor]).toEqual([100, 17_000n])
  })
  it('a fill keeps its price as exact text, may state its amount and fee, and says when it is a cumulative figure', () => {
    const f: Fill = { fillId: 'f', quantity: '1', price: '0.1234', amount: null, fee: null, cumulative: true, at: 0 }
    expect(f.price).toBe('0.1234')
  })
  it('the reads that need an account take it; the changes are queued, and only the moving ones carry money', () => {
    const fns: (keyof BrokerPort)[] = ['getOrder', 'positions', 'dividends']
    for (const f of fns) expect(broker.reads).toContain(f)
    expect(broker.changes).toEqual(['placeOrder', 'cancelOrder']); expect(broker.moving).toEqual(['placeOrder'])
  })
  it('an exchange fill states the sell amount and the quoted buy amount; a cross-border send states the quote\'s amount and the account', () => {
    const req: Parameters<ExchangePort['fill']>[0] = { quoteId: 'q', amount: money('USD', 100n), buy: money('EUR', 90n), idempotencyKey: k }
    const send: Parameters<CrossBorderPort['send']>[0] = { account: 'p', quoteId: 'q', amount: money('GBP', 100n), beneficiary: { name: 'A', accountRef: '1', country: 'US', institution: null, email: null, phone: null, dateOfBirth: null }, purposeCode: 'FAMILY', idempotencyKey: k }
    expect([req.buy.minor, send.amount.minor]).toEqual([90n, 100n])
    expect(exchange.moving).toEqual(['fill']); expect(crossBorder.moving).toEqual(['send'])
  })
})
