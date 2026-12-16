/**
 * The US broker adapter against its simulator (ADR-3 section 8), on every run: an order carries QED's reference as its client_order_id and is found again by it; a name
 * already used (which the provider refuses, "unique") returns the SAME order, never a second; part fills come from the FILL activities; every refusal and cut is classified;
 * what the adapter cannot reach is refused with its reason. The REAL sandbox was not run (no key): NOT VERIFIED against it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { money } from '../../shared/currency.ts'
import { idempotencyKey } from '../ports/common.ts'
import type { BrokerPort } from '../ports/broker.ts'
import { MACHINES, mapProviderState } from '../ports/states.ts'
import type { SimHost } from '../../sim/host.ts'
import { type AlpacaBrokerSim, SIM_ACCOUNT } from '../../sim/alpaca-broker/index.ts'
import { adapter, STATUS } from './alpaca-broker/index.ts'
import { outboundLog } from './outbound.ts'
import { unreachable } from './markets-test-support.ts'
import { against, simHostWithAll } from './test-support.ts'

let host: SimHost, sim: AlpacaBrokerSim, port: BrokerPort, inst: ReturnType<typeof against>
beforeAll(async () => { host = await simHostWithAll(); sim = host.provider<AlpacaBrokerSim>('alpaca-broker'); inst = against(host, 'alpaca-broker'); port = inst.ports.broker as BrokerPort })
afterAll(async () => { await host.close() })
beforeEach(() => { host.reset(); outboundLog.length = 0 })
let n = 0
const key = (): ReturnType<typeof idempotencyKey> => idempotencyKey(`ord:alpaca-${String(++n).padStart(8, '0')}`)
const A = SIM_ACCOUNT
const buy = (o: object = {}) => ({ protectiveSale: false, amount: money('USD', 70_000n), account: A, instrument: 'AAPL', side: 'buy' as const, quantity: '4', notional: null, type: 'market' as const, limit: money('USD', 17_500n), maxSlippageBps: 100, expiresAt: null, idempotencyKey: key(), ...o })
const lim = (o: object = {}) => buy({ type: 'limit', maxSlippageBps: null, ...o })

describe('placing and reading an order', () => {
  it('an order carries its QED reference as client_order_id, quantity as exact decimal text, and is created', async () => {
    const req = buy({ quantity: '4.124' })
    const o = await port.placeOrder(req)
    expect(o.state).toBe('accepted') // the provider's `new`
    expect(sim.orders[0]).toMatchObject({ client_order_id: req.idempotencyKey, symbol: 'AAPL', qty: '4.124', notional: null, type: 'limit', limit_price: '175.00' }) // a market order is sent as a limit order at the household's tolerance
  })
  it('a buy by amount sends `notional`, a limit order sends its limit price as text', async () => {
    await port.placeOrder(lim({ quantity: null, notional: money('USD', 10_050n), amount: money('USD', 10_050n) }))
    expect(sim.orders[0]).toMatchObject({ notional: '100.50', qty: null, type: 'limit' })
    await port.placeOrder(lim({ limit: money('USD', 17_260n) }))
    expect(sim.orders[1]).toMatchObject({ type: 'limit', limit_price: '172.60' })
  })
  it('a part fill is `partly-filled` and its fills are the FILL activities, prices kept as the text the provider sent (a share can trade at four places)', async () => {
    const o = await port.placeOrder(buy({ quantity: '10' }))
    sim.fill(o.orderId, '4', '0.1234')
    const half = await port.getOrder(o.orderId, A)
    expect(half.state).toBe('partly-filled')
    expect(half.fills).toEqual([{ fillId: expect.stringContaining('::'), quantity: '4', price: '0.1234', amount: null, fee: null, at: Date.parse('2026-12-10T15:00:00.123456Z') }])
    sim.fill(o.orderId, '6', '0.1236')
    const done = await port.getOrder(o.orderId, A)
    expect(done.state).toBe('filled')
    expect(done.fills.map((f) => f.quantity)).toEqual(['4', '6'])
  })
  it('positions keep the quantity as text and the cost basis exact; dividends are the DIV activities after a date', async () => {
    sim.positions.push({ symbol: 'AAPL', qty: '4', cost_basis: '688.32', avg_entry_price: '172.08' })
    expect(await port.positions(A)).toEqual([{ instrument: 'AAPL', quantity: '4', costBasis: money('USD', 68_832n) }])
    sim.dividends.push({ symbol: 'AAPL', date: '2026-11-14', net_amount: '1.04', activity_type: 'DIV', account_id: A }, { symbol: 'KO', date: '2026-01-02', net_amount: '9.00', account_id: A }, { symbol: 'MSFT', date: '2026-11-15', net_amount: '2.00', account_id: 'someone-elses' })
    expect(await port.dividends('2026-06-01', A)).toEqual([{ instrument: 'AAPL', paidOn: '2026-11-14', amount: money('USD', 104n), withheld: null }])
  })
  it('every mapped status is a state of the machine; an unlisted one is unknown with an alert', () => {
    for (const [k, v] of Object.entries(STATUS)) expect(MACHINES.order.states, k).toContain(v)
    expect(mapProviderState('order', STATUS, 'replaced')).toEqual({ state: 'unknown', alert: true })
    expect(mapProviderState('order', STATUS, 'calculated').alert).toBe(true)
  })
})

describe('a name already used returns the same order; refusals are final; cuts are classified', () => {
  it('sending the same reference again does not make a second order: the provider\'s refusal is answered by asking for that order', async () => {
    const req = buy()
    const a = await port.placeOrder(req)
    const b = await port.placeOrder(req)
    expect(b.orderId).toBe(a.orderId)
    expect(sim.orders).toHaveLength(1)
  })
  it('bad requests are refused with nothing sent: both a quantity and an amount, neither, an amount in rupees, a limit order with no price, an amount on a limit order', async () => {
    for (const bad of [{ notional: money('USD', 100n) }, { quantity: null }, { quantity: null, notional: money('INR', 100n), amount: money('INR', 100n) }, { quantity: null, notional: money('USD', 100n) }, { type: 'limit' as const, limit: null }, { maxSlippageBps: null }, { limit: null }, { account: 'not a uuid/../x' }]) {
      await expect(port.placeOrder(buy(bad))).rejects.toMatchObject({ name: 'CallFailure', kind: 'refused' })
    }
    expect(host.seen['alpaca-broker'] ?? 0).toBe(0)
  })
  it('the provider\'s refusals are final (wrong credentials 401; an order that cannot be cancelled 422; an unknown order 404), and a missing account is refused before any call', async () => {
    const o = await port.placeOrder(buy({ quantity: '1' }))
    sim.fill(o.orderId, '1', '172')
    await expect(port.cancelOrder({ orderId: o.orderId, account: A, idempotencyKey: key() })).rejects.toMatchObject({ kind: 'in-doubt', detail: { status: 422 } }) // a resent cancel meets 422: in doubt
    await expect(port.getOrder('nope', A)).rejects.toMatchObject({ kind: 'refused', detail: { status: 404 } })
    await expect(port.placeOrder(buy({ account: 'nope' }))).rejects.toMatchObject({ kind: 'refused' })
  })
  it('a cancel is accepted with 204; what the adapter cannot reach is refused with its reason', async () => {
    const o = await port.placeOrder(buy())
    expect(await port.cancelOrder({ orderId: o.orderId, account: A, idempotencyKey: key() })).toMatchObject({ orderId: o.orderId, state: 'accepted' })
    expect((await port.getOrder(o.orderId, A)).state).toBe('cancelled')
    await expect(port.corporateActions('2026-01-01')).rejects.toMatchObject({ kind: 'refused' })
    await expect(port.contractNote(o.orderId)).rejects.toMatchObject({ kind: 'refused' })
  })
  it('a connection cut as it is made is in doubt (only an address nothing listens at is not sent); a rate limit is in doubt; a server error is in doubt; a cut after the provider acted is in doubt and the lookup finds the order', async () => {
    host.fault('alpaca-broker', { kind: 'refuse-before' })
    await expect(port.placeOrder(buy())).rejects.toMatchObject({ kind: 'in-doubt' })
    host.fault('alpaca-broker', { kind: 'status', status: 429 })
    await expect(port.placeOrder(buy())).rejects.toMatchObject({ kind: 'in-doubt' })
    host.fault('alpaca-broker', { kind: 'status', status: 500 })
    await expect(port.placeOrder(buy())).rejects.toMatchObject({ kind: 'in-doubt' })
    expect(sim.orders).toHaveLength(0)
    const req = buy()
    host.fault('alpaca-broker', { kind: 'delay', ms: 0 }) // the ask passes; the cut meets the placing
    host.fault('alpaca-broker', { kind: 'drop-after' })
    await expect(port.placeOrder(req)).rejects.toMatchObject({ kind: 'in-doubt' })
    expect(sim.orders).toHaveLength(1)
    const found = await inst.lookup!('broker', 'placeOrder', req.idempotencyKey, req)
    expect(found).toMatchObject({ providerRef: sim.orders[0]!.id })
    expect(await inst.lookup!('broker', 'placeOrder', key(), buy())).toBeNull() // the request names the household's account and the provider has no order by that name
    expect(sim.orders).toHaveLength(1)
  })
})

describe('a resend after a lost answer, and the account of the household (review B1, M3)', () => {
  it('a resend never ends refused: the order is found by name, and when it cannot be found the answer is in doubt, not final', async () => {
    const req = buy()
    host.fault('alpaca-broker', { kind: 'delay', ms: 0 }) // the ask passes; the cut meets the placing
    host.fault('alpaca-broker', { kind: 'drop-after' })
    await expect(port.placeOrder(req)).rejects.toMatchObject({ kind: 'in-doubt' })
    expect((await port.placeOrder(req)).orderId).toBe(sim.orders[0]!.id)
    expect(sim.orders).toHaveLength(1)
    for (const status of [401, 403, 404]) { // the second ask, after the provider refused the POST with 422
      host.fault('alpaca-broker', { kind: 'status', status: 404 }) // the first ask: no such order
      host.fault('alpaca-broker', { kind: 'status', status: 422, text: '{"message":"client_order_id must be unique"}' })
      host.fault('alpaca-broker', { kind: 'status', status })
      await expect(port.placeOrder(buy()), String(status)).rejects.toMatchObject({ kind: 'in-doubt' })
    }
  })
  it('a 401 on the ask, a 401 or 403 on the POST (a 403 can be the first order having used the buying power), and a lookup that cannot connect after a 422 are all in doubt, never final and never "not sent"', async () => {
    host.fault('alpaca-broker', { kind: 'status', status: 401 })
    await expect(port.placeOrder(buy())).rejects.toMatchObject({ kind: 'in-doubt' })
    for (const status of [401, 403]) {
      host.fault('alpaca-broker', { kind: 'status', status: 404 }) // the ask
      host.fault('alpaca-broker', { kind: 'status', status })
      await expect(port.placeOrder(buy()), String(status)).rejects.toMatchObject({ kind: 'in-doubt' })
    }
    host.fault('alpaca-broker', { kind: 'status', status: 404 })
    host.fault('alpaca-broker', { kind: 'status', status: 422, text: '{}' })
    host.fault('alpaca-broker', { kind: 'refuse-before' }) // the lookup after the 422 is cut: the POST WAS answered
    await expect(port.placeOrder(buy())).rejects.toMatchObject({ kind: 'in-doubt' })
  })
  it('a late resend finds the order first and only then checks the day order\'s expiry against the clock: it is never refused unasked', async () => {
    const t0 = Date.now()
    const req = buy({ expiresAt: t0 + 90_000_000 })
    await port.placeOrder(req) // placed while the expiry was a day away
    const late = against(host, 'alpaca-broker', { now: () => t0 + 80_000_000 }).ports.broker as BrokerPort // the clock has moved: the expiry is now sooner than a day order ends
    expect((await late.placeOrder(req)).orderId).toBe(sim.orders[0]!.id)
    expect(sim.orders).toHaveLength(1)
    await expect(late.placeOrder(buy({ expiresAt: t0 + 90_000_000 }))).rejects.toMatchObject({ kind: 'refused' }) // a NEW order is refused by the clock
  })
  it('a buy by amount is a limit order with a notional, which the provider\'s order page allows ("Only market and limit orders supported with time_in_force = day")', async () => {
    await port.placeOrder(buy({ quantity: null, notional: money('USD', 10_050n), amount: money('USD', 10_050n) }))
    expect(sim.orders[0]).toMatchObject({ type: 'limit', notional: '100.50', limit_price: '175.00' })
    expect(sim.lastBody).toMatchObject({ time_in_force: 'day', type: 'limit' })
  })
  it('each order goes to the account the request names, never to one fixed per installation; the account is encoded; the lookup asks the account the order was sent to', async () => {
    const other = '99999999-2222-4333-8444-555555555555'
    await expect(port.placeOrder(buy({ account: other }))).rejects.toMatchObject({ kind: 'in-doubt' }) // the simulator knows one account: the request's account decides, there is no fallback; a resend could meet this, so it is not final
    const req = buy(); await port.placeOrder(req)
    expect((await inst.lookup!('broker', 'placeOrder', req.idempotencyKey, req))?.providerRef).toBe(sim.orders[0]!.id)
    const fresh = against(host, 'alpaca-broker') // a restarted worker has not seen the request: it takes the account from the request it is handed, and never guesses one
    expect((await fresh.lookup!('broker', 'placeOrder', req.idempotencyKey, req))?.providerRef).toBe(sim.orders[0]!.id)
    await expect(fresh.lookup!('broker', 'placeOrder', req.idempotencyKey, {})).rejects.toMatchObject({ kind: 'in-doubt' })
  })
})

describe('the transport alone says not sent', () => {
  it('an address nothing listens at is `not-sent`: no byte was written, so trying again is safe', async () => {
    const dead = (await unreachable('alpaca-broker', { accountId: SIM_ACCOUNT })).ports['broker'] as any
    await expect(dead.placeOrder(buy())).rejects.toMatchObject({ name: 'CallFailure', kind: 'not-sent' })
  })
})

describe('the module', () => {
  it('declares its documentation\'s abilities and constant https addresses for the sandbox and the live service', () => {
    expect(adapter.abilities).toMatchObject({ lookupByReference: true, idempotency: { supported: false }, partFills: true })
    expect(adapter.flavours['test-environment']!.baseUrl).toBe('https://broker-api.sandbox.alpaca.markets')
    expect(adapter.flavours.live!.baseUrl).toBe('https://broker-api.alpaca.markets')
  })
  it('reaches only the simulator\'s own origin', async () => {
    await port.placeOrder(buy())
    expect(outboundLog.every((l) => l.adapter === 'alpaca-broker' && l.origin === host.origin)).toBe(true)
  })
})
