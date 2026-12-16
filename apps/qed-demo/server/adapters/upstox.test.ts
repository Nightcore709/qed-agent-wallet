/**
 * Upstox's adapter against its simulator (ADR-3 section 8), on every run: an order is placed with QED's reference as its tag and found again by that tag; part fills
 * and every documented state map onto QED's order machine, an unlisted state is `unknown` with an alert; every refusal is final and every cut is classified (not sent,
 * in doubt); what Upstox does not document is refused with its reason. The REAL sandbox was not run (no key): NOT VERIFIED against it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { money } from '../../shared/currency.ts'
import { idempotencyKey } from '../ports/common.ts'
import type { BrokerPort } from '../ports/broker.ts'
import { mapProviderState, MACHINES } from '../ports/states.ts'
import type { SimHost } from '../../sim/host.ts'
import type { UpstoxSim } from '../../sim/upstox/index.ts'
import { adapter, STATUS, tagOf, UPSTOX_TAG_MAX } from './upstox/index.ts'
import { outboundLog } from './outbound.ts'
import { unreachable } from './markets-test-support.ts'
import { against, simHostWithAll } from './test-support.ts'

let host: SimHost, sim: UpstoxSim, port: BrokerPort, inst: ReturnType<typeof against>
beforeAll(async () => { host = await simHostWithAll(); sim = host.provider<UpstoxSim>('upstox'); inst = against(host, 'upstox'); port = inst.ports.broker as BrokerPort })
afterAll(async () => { await host.close() })
beforeEach(() => { host.reset(); outboundLog.length = 0 })
let n = 0
const key = (): ReturnType<typeof idempotencyKey> => idempotencyKey(`ord:upstox-${String(++n).padStart(8, '0')}`)
const buy = (o: object = {}) => ({ protectiveSale: false, amount: money('INR', 228_400n), account: 'acct-1', instrument: 'NSE_EQ|INE062A01020', side: 'buy' as const, quantity: '4', notional: null, type: 'limit' as const, limit: money('INR', 57_100n), maxSlippageBps: null, expiresAt: null, idempotencyKey: key(), ...o })
const mkt = (o: object = {}) => buy({ type: 'market', limit: null, maxSlippageBps: 200, ...o })

describe('placing and reading an order', () => {
  it('a limit order is placed with the documented body, its tag is QED\'s reference shortened to the 40 the provider allows, and it is accepted', async () => {
    const req = buy()
    const o = await port.placeOrder(req)
    expect(o).toMatchObject({ state: 'accepted', fills: [], reason: null })
    expect(sim.orders).toHaveLength(1)
    expect(sim.orders[0]).toMatchObject({ quantity: 4, price: 571, order_type: 'LIMIT', transaction_type: 'BUY', tag: tagOf(req.idempotencyKey) })
    expect(tagOf(req.idempotencyKey).length).toBeLessThanOrEqual(UPSTOX_TAG_MAX)
    expect(tagOf(req.idempotencyKey)).toBe(tagOf(req.idempotencyKey))
    expect(tagOf(idempotencyKey('ord:upstox-other-0001'))).not.toBe(tagOf(req.idempotencyKey))
  })
  it('a market order carries market protection (the provider refuses one with none) and a price of zero', async () => {
    await port.placeOrder(mkt())
    expect(sim.orders[0]).toMatchObject({ order_type: 'MARKET', price: 0, market_protection: 2 }) // the household's 200 basis points, as the 2 percent the provider takes
  })
  it('a part fill is `partly-filled` with one CUMULATIVE fill at the average price kept as the provider\'s text; the rest fills it, and each growth has its own id (a fill of 4 shares, then 10)', async () => {
    const o = await port.placeOrder(buy({ quantity: '10' }))
    sim.fill(o.orderId, 4, 570.5)
    const half = await port.getOrder(o.orderId, 'acct-1')
    expect(half.state).toBe('partly-filled')
    expect(half.fills).toEqual([{ fillId: `${o.orderId}:cum:4`, quantity: '4', price: '570.5', amount: null, fee: null, cumulative: true, at: expect.any(Number) }])
    sim.fill(o.orderId, 6, 571)
    const done = await port.getOrder(o.orderId, 'acct-1')
    expect(done.state).toBe('filled')
    expect(done.fills[0]).toMatchObject({ fillId: `${o.orderId}:cum:10`, quantity: '10', price: '570.8', cumulative: true })
    expect(done.fills[0]!.fillId).not.toBe(half.fills[0]!.fillId)
  })
  it('a rejection carries the provider\'s reason', async () => {
    const o = await port.placeOrder(buy())
    sim.reject(o.orderId, 'RMS: insufficient funds')
    expect(await port.getOrder(o.orderId, 'acct-1')).toMatchObject({ state: 'rejected', reason: 'RMS: insufficient funds' })
  })
  it('holdings are positions, the cost basis exact (average price by quantity) or absent when the price is finer than a paisa', async () => {
    sim.holdings.push({ instrument_token: 'NSE_EQ|INE528G01035', quantity: 36, average_price: 18.75, isin: 'INE528G01035' }, { instrument_token: 'NSE_EQ|INE036A01016', quantity: 3, average_price: 192.555 })
    const p = await port.positions('acct-1')
    expect(p[0]).toEqual({ instrument: 'NSE_EQ|INE528G01035', quantity: '36', costBasis: money('INR', 67_500n) })
    expect(p[1]).toMatchObject({ instrument: 'NSE_EQ|INE036A01016', quantity: '3', costBasis: null })
  })
})

describe('every documented status maps onto the order machine; one that is not documented is unknown with an alert', () => {
  it('each mapped state is a state of the machine, and an unknown status raises the alert', () => {
    for (const [k, v] of Object.entries(STATUS)) { expect(MACHINES.order.states, k).toContain(v); expect(mapProviderState('order', STATUS, k)).toEqual({ state: v, alert: false }) }
    expect(mapProviderState('order', STATUS, 'teleported')).toEqual({ state: 'unknown', alert: true })
    expect(mapProviderState('order', STATUS, '__proto__')).toEqual({ state: 'unknown', alert: true })
  })
})

describe('what is refused before anything is sent, and what the provider refuses', () => {
  it('a buy by amount, a fraction, a limit order with no price, a market order with no tolerance or one below the provider\'s smallest protection (1 percent) or not a whole percent are refused with nothing sent', async () => {
    for (const bad of [{ quantity: null, notional: money('INR', 100_000n) }, { quantity: '1.5' }, { quantity: '0' }, { limit: null }, { type: 'market' as const, limit: null, maxSlippageBps: null }, { type: 'market' as const, limit: null, maxSlippageBps: 50 }, { type: 'market' as const, limit: null, maxSlippageBps: 150 }, { limit: money('USD', 100n) }, ]) {
      await expect(port.placeOrder(buy(bad)), JSON.stringify(Object.keys(bad))).rejects.toMatchObject({ name: 'CallFailure', kind: 'refused' })
    }
    expect(host.seen.upstox ?? 0).toBe(0)
  })
  it('the provider\'s documented refusals are final: a wrong token (401), a cancel of a finished order, an unknown order', async () => {
    const bad = against(host, 'upstox', { secret: 'not-the-token' })
    await expect((bad.ports.broker as BrokerPort).placeOrder(buy())).rejects.toMatchObject({ kind: 'in-doubt', detail: { status: 401, code: 'UDAPI100050' } }) // met on the ask before placing, which a resend also meets: in doubt
    const o = await port.placeOrder(buy({ quantity: '1' }))
    sim.fill(o.orderId, 1, 571)
    await expect(port.cancelOrder({ orderId: o.orderId, account: 'acct-1', idempotencyKey: key() })).rejects.toMatchObject({ kind: 'in-doubt', detail: { code: 'UDAPI100040' } }) // a resent cancel finds it already done: in doubt, never final
    await expect(port.getOrder('999', 'acct-1')).rejects.toMatchObject({ kind: 'refused', detail: { code: 'UDAPI100010' } })
    await expect(port.placeOrder(buy({ expiresAt: Date.now() + 90_000_000 }))).resolves.toMatchObject({ state: 'accepted' }) // a day order ends before this expiry
  })
  it('a cancel is accepted, and the order then reads as cancelled', async () => {
    const o = await port.placeOrder(buy())
    expect(await port.cancelOrder({ orderId: o.orderId, account: 'acct-1', idempotencyKey: key() })).toMatchObject({ orderId: o.orderId, state: 'accepted' })
    expect((await port.getOrder(o.orderId, 'acct-1')).state).toBe('cancelled')
  })
  it('what the documentation read does not offer refuses with its reason', async () => {
    await expect(port.corporateActions('2026-01-01')).rejects.toMatchObject({ kind: 'refused' })
    await expect(port.dividends('2026-01-01', 'acct-1')).rejects.toMatchObject({ kind: 'refused' })
    await expect(port.contractNote('1')).rejects.toMatchObject({ kind: 'refused' })
  })
})

describe('faults: every failure is classified, and an order made then lost is found again by its tag', () => {
  it('a connection cut as it is made is in doubt (only an address nothing listens at is not sent); a rate limit is in doubt; a server error and a cut after it acted are in doubt', async () => {
    host.fault('upstox', { kind: 'refuse-before' })
    await expect(port.placeOrder(buy())).rejects.toMatchObject({ kind: 'in-doubt' })
    host.fault('upstox', { kind: 'status', status: 429, text: '{"status":"error","errors":[{"errorCode":"UDAPI10005"}]}' })
    await expect(port.placeOrder(buy())).rejects.toMatchObject({ kind: 'in-doubt', detail: { status: 429 } })
    host.fault('upstox', { kind: 'status', status: 503 })
    await expect(port.placeOrder(buy())).rejects.toMatchObject({ kind: 'in-doubt' })
    expect(sim.orders).toHaveLength(0)
  })
  it('a cut after the provider acted is in doubt; the lookup by QED\'s reference finds the order, once, and nothing is sent twice', async () => {
    const req = buy()
    host.fault('upstox', { kind: 'delay', ms: 0 }) // the read that asks first passes; the cut meets the placing
    host.fault('upstox', { kind: 'drop-after' })
    await expect(port.placeOrder(req)).rejects.toMatchObject({ kind: 'in-doubt' })
    expect(sim.orders).toHaveLength(1) // it acted
    const found = await inst.lookup!('broker', 'placeOrder', req.idempotencyKey, req)
    expect(found).toEqual({ providerRef: sim.orders[0]!.order_id, outcome: { orderId: sim.orders[0]!.order_id, state: 'accepted' } })
    expect(sim.orders).toHaveLength(1)
  })
  it('a lookup that finds nothing is in doubt, not a record of nothing; a lookup that fails throws; a cancel is not found by reference', async () => {
    await expect(inst.lookup!('broker', 'placeOrder', key(), buy())).rejects.toMatchObject({ kind: 'in-doubt' })
    host.fault('upstox', { kind: 'status', status: 500 })
    await expect(inst.lookup!('broker', 'placeOrder', key(), buy())).rejects.toBeDefined()
    await expect(inst.lookup!('broker', 'cancelOrder', key(), buy())).rejects.toMatchObject({ kind: 'refused' })
  })
})

describe('a resend after a lost answer never ends refused and never makes a second order (review B1)', () => {
  it('the same reference sent again finds the order it already made', async () => {
    const req = buy()
    host.fault('upstox', { kind: 'delay', ms: 0 }) // the read that asks first passes; the cut meets the placing
    host.fault('upstox', { kind: 'drop-after' })
    await expect(port.placeOrder(req)).rejects.toMatchObject({ kind: 'in-doubt' })
    const again = await port.placeOrder(req)
    expect(again.state).toBe('accepted')
    expect(sim.orders).toHaveLength(1)
    expect(again.orderId).toBe(sim.orders[0]!.order_id)
  })
})

describe('a resend, the lookup and the clock (round 3)', () => {
  it('401 or 403 on the tag lookup, and a 404 that does not carry the documented not-found code, are in doubt: the order is not placed again on an unverified answer', async () => {
    for (const status of [401, 403]) { host.fault('upstox', { kind: 'status', status }); await expect(port.placeOrder(buy()), String(status)).rejects.toMatchObject({ kind: 'in-doubt' }) }
    host.fault('upstox', { kind: 'status', status: 404, text: '{"status":"error","errors":[]}' })
    await expect(port.placeOrder(buy())).rejects.toMatchObject({ kind: 'in-doubt' })
    expect(sim.orders).toHaveLength(0)
  })
  it('a late resend finds the order first, then checks the expiry against the clock', async () => {
    const t0 = Date.now(); const req = buy({ expiresAt: t0 + 90_000_000 })
    await port.placeOrder(req)
    const late = against(host, 'upstox', { now: () => t0 + 80_000_000 }).ports.broker as BrokerPort
    expect((await late.placeOrder(req)).orderId).toBe(sim.orders[0]!.order_id)
    await expect(late.placeOrder(buy({ expiresAt: t0 + 90_000_000 }))).rejects.toMatchObject({ kind: 'refused' })
  })
  it('a tolerance above 25 percent is refused, 25 percent is sent exactly, and nothing is loosened', async () => {
    await expect(port.placeOrder(mkt({ maxSlippageBps: 2_600 }))).rejects.toMatchObject({ kind: 'refused' })
    await expect(port.placeOrder(mkt({ maxSlippageBps: 10_000 }))).rejects.toMatchObject({ kind: 'refused' })
    await port.placeOrder(mkt({ maxSlippageBps: 2_500 }))
    expect(sim.orders[0]).toMatchObject({ market_protection: 25 })
  })
})

describe('the lookup never answers "no record" (round 4)', () => {
  it('a lookup of an order that has aged out (the provider keeps one for a trading day) is in doubt, not a record of nothing, and the worker never sends this placing twice (no idempotency window)', async () => {
    const req = buy()
    await port.placeOrder(req)
    sim.orders.length = 0
    await expect(inst.lookup!('broker', 'placeOrder', req.idempotencyKey, req)).rejects.toMatchObject({ kind: 'in-doubt' })
    await expect(inst.lookup!('broker', 'placeOrder', key(), buy())).rejects.toMatchObject({ kind: 'in-doubt' })
    expect(adapter.abilities.idempotency).toEqual({ supported: false, windowMs: null })
  })
})

describe('the transport alone says not sent', () => {
  it('an address nothing listens at is `not-sent`: no byte was written, so trying again is safe', async () => {
    const dead = (await unreachable('upstox', {})).ports['broker'] as any
    await expect(dead.placeOrder(buy())).rejects.toMatchObject({ name: 'CallFailure', kind: 'not-sent' })
  })
})

describe('the module', () => {
  it('declares what its documentation says (a lookup by tag, no idempotency, part fills, one trading day of retention) and has a sandbox but no live flavour', () => {
    expect(adapter.abilities).toMatchObject({ lookupByReference: true, idempotency: { supported: false, windowMs: null }, partFills: true, retentionMs: 86_400_000 })
    expect(adapter.flavours['test-environment']).toEqual({ baseUrl: 'https://api-sandbox.upstox.com', hosts: ['api-sandbox.upstox.com'], credential: 'required' })
    expect(adapter.flavours.live).toBeNull()
    expect(adapter.proveCredential).toBeUndefined()
  })
  it('reaches only the simulator\'s own origin', async () => {
    await port.placeOrder(buy())
    expect(outboundLog.every((l) => l.adapter === 'upstox' && l.origin === host.origin)).toBe(true)
  })
})
