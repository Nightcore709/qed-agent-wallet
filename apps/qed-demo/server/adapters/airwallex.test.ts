/**
 * The exchange adapter against its simulator (ADR-3 section 8), on every run: a firm quote with its provider's rate, the mid-market reference, its spread and its
 * expiry; a fill that books against that quote only; the documented idempotency (a repeated request_id is REJECTED, not replayed); an expired quote; the sign-in is
 * reused until it ends; every refusal and cut is classified. The REAL sandbox was not run (no key): NOT VERIFIED against it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { money } from '../../shared/currency.ts'
import { idempotencyKey } from '../ports/common.ts'
import type { ExchangePort } from '../ports/exchange.ts'
import type { SimHost } from '../../sim/host.ts'
import type { AirwallexSim } from '../../sim/airwallex/index.ts'
import { adapter, requestIdOf } from './airwallex/index.ts'
import { outboundLog } from './outbound.ts'
import { unreachable } from './markets-test-support.ts'
import { against, simHostWithAll } from './test-support.ts'

let host: SimHost, sim: AirwallexSim, port: ExchangePort
let clock = 0
beforeAll(async () => { host = await simHostWithAll(); sim = host.provider<AirwallexSim>('airwallex'); port = against(host, 'airwallex', { now: () => clock }).ports.exchange as ExchangePort })
afterAll(async () => { await host.close() })
beforeEach(() => { host.reset(); outboundLog.length = 0; clock = sim.now })
let n = 0
const key = (): ReturnType<typeof idempotencyKey> => idempotencyKey(`fx:airwallex-${String(++n).padStart(8, '0')}`)

describe('a firm quote and its fill', () => {
  it('a quote has its id, the rate the client gets, the reference (mid) rate, the spread in basis points between them, no separate fee, and its expiry', async () => {
    const q = await port.quote({ sell: money('USD', 100_000n), buyCurrency: 'EUR', idempotencyKey: key() })
    expect(q).toMatchObject({ sell: money('USD', 100_000n), buy: money('EUR', 89_550n), rate: '0.8955', referenceRate: '0.9', spreadBps: 50, fee: null })
    expect(q.quoteId).toMatch(/^q-1-/)
    expect(q.expiresAt).toBe(sim.now + 60_000)
  })
  it('a fill books at the quote\'s own terms and names the quote; the fill can be read again by its id', async () => {
    const q = await port.quote({ sell: money('USD', 100_000n), buyCurrency: 'EUR', idempotencyKey: key() })
    const f = await port.fill({ quoteId: q.quoteId, amount: q.sell, buy: q.buy, idempotencyKey: key() })
    expect(f).toMatchObject({ quoteId: q.quoteId, sold: q.sell, bought: q.buy })
    expect(await port.getFill(f.fillId)).toMatchObject({ fillId: f.fillId, sold: q.sell, bought: q.buy, quoteId: q.quoteId })
    expect(await port.getFill('cv-nope')).toBeNull()
  })
  it('the sign-in is reused while it lasts (the provider says to), and made again after it ends', async () => {
    const fresh = against(host, 'airwallex', { now: () => clock }).ports.exchange as ExchangePort
    await fresh.quote({ sell: money('USD', 100n), buyCurrency: 'EUR', idempotencyKey: key() })
    await fresh.quote({ sell: money('USD', 200n), buyCurrency: 'EUR', idempotencyKey: key() })
    expect(sim.logins).toBe(1)
    clock += 31 * 60_000
    await fresh.quote({ sell: money('USD', 300n), buyCurrency: 'EUR', idempotencyKey: key() })
    expect(sim.logins).toBe(2)
  })
})

describe('what the provider refuses, and what QED refuses first', () => {
  it('a repeated request id is REJECTED (documented), so booking again cannot book twice; the same quote cannot be used twice', async () => {
    const q = await port.quote({ sell: money('USD', 100_000n), buyCurrency: 'EUR', idempotencyKey: key() })
    const k = key()
    await port.fill({ quoteId: q.quoteId, amount: q.sell, buy: q.buy, idempotencyKey: k })
    await expect(port.fill({ quoteId: q.quoteId, amount: q.sell, buy: q.buy, idempotencyKey: k })).rejects.toMatchObject({ kind: 'in-doubt', detail: { status: 400, code: 'duplicate_request' } }) // a resend the provider rejects is in doubt, never final (review B1)
    await expect(port.fill({ quoteId: q.quoteId, amount: q.sell, buy: q.buy, idempotencyKey: key() })).rejects.toMatchObject({ kind: 'in-doubt', detail: { code: 'invalid_quote_id' } })
    expect(sim.conversions).toHaveLength(1)
  })
  it('an expired quote and a fill that does not match its quote are answered with the provider\'s own codes, in doubt because a resend meets the same codes; a pair the provider does not support is refused outright', async () => {
    const q = await port.quote({ sell: money('USD', 100_000n), buyCurrency: 'EUR', idempotencyKey: key() })
    await expect(port.fill({ quoteId: q.quoteId, amount: money('USD', 100_001n), buy: q.buy, idempotencyKey: key() })).rejects.toMatchObject({ kind: 'in-doubt', detail: { code: 'invalid_argument' } })
    sim.now += 61_000
    await expect(port.fill({ quoteId: q.quoteId, amount: q.sell, buy: q.buy, idempotencyKey: key() })).rejects.toMatchObject({ kind: 'in-doubt', detail: { code: 'expired_quote' } })
    await expect(port.quote({ sell: money('USD', 100n), buyCurrency: 'JPY', idempotencyKey: key() })).rejects.toMatchObject({ kind: 'refused', detail: { code: 'unsupported_currency' } })
  })
  it('a zero amount and a currency sold for itself are refused with nothing sent; wrong credentials are the provider\'s 401', async () => {
    await expect(port.quote({ sell: money('USD', 0n), buyCurrency: 'EUR', idempotencyKey: key() })).rejects.toMatchObject({ kind: 'refused' })
    await expect(port.quote({ sell: money('USD', 100n), buyCurrency: 'USD', idempotencyKey: key() })).rejects.toMatchObject({ kind: 'refused' })
    expect(host.seen.airwallex ?? 0).toBe(0)
    const bad = against(host, 'airwallex', { secret: 'a:b' }).ports.exchange as ExchangePort
    await expect(bad.quote({ sell: money('USD', 100n), buyCurrency: 'EUR', idempotencyKey: key() })).rejects.toMatchObject({ kind: 'refused', detail: { status: 401, code: 'credentials_invalid' } })
  })
  it('a request id over 64 characters is shortened by hash, the same key to the same id, different keys to different ids', () => {
    const long = idempotencyKey(`fx:${'a'.repeat(100)}`)
    expect(requestIdOf(long).length).toBeLessThanOrEqual(64)
    expect(requestIdOf(long)).toBe(requestIdOf(long))
    expect(requestIdOf(idempotencyKey(`fx:${'a'.repeat(99)}b`))).not.toBe(requestIdOf(long))
    expect(requestIdOf(idempotencyKey('fx:short-0000001'))).toBe('fx:short-0000001')
  })
  it('a refused connection is not sent, a server error and a cut after the provider acted are in doubt (and the duplicate is then refused, so no second conversion)', async () => {
    const q = await port.quote({ sell: money('USD', 100_000n), buyCurrency: 'EUR', idempotencyKey: key() })
    host.fault('airwallex', { kind: 'refuse-before' })
    await expect(port.fill({ quoteId: q.quoteId, amount: q.sell, buy: q.buy, idempotencyKey: key() })).rejects.toMatchObject({ kind: 'in-doubt' })
    host.fault('airwallex', { kind: 'status', status: 500 })
    await expect(port.fill({ quoteId: q.quoteId, amount: q.sell, buy: q.buy, idempotencyKey: key() })).rejects.toMatchObject({ kind: 'in-doubt' })
    const k = key()
    host.fault('airwallex', { kind: 'drop-after' })
    await expect(port.fill({ quoteId: q.quoteId, amount: q.sell, buy: q.buy, idempotencyKey: k })).rejects.toMatchObject({ kind: 'in-doubt' })
    expect(sim.conversions).toHaveLength(1)
    await expect(port.fill({ quoteId: q.quoteId, amount: q.sell, buy: q.buy, idempotencyKey: k })).rejects.toMatchObject({ kind: 'in-doubt' })
    expect(sim.conversions).toHaveLength(1)
  })
})

describe('the transport alone says not sent', () => {
  it('an address nothing listens at is `not-sent`: no byte was written, so trying again is safe', async () => {
    const dead = (await unreachable('airwallex', {})).ports['exchange'] as any
    await expect(dead.quote({ sell: money('USD', 100n), buyCurrency: 'EUR', idempotencyKey: key() })).rejects.toMatchObject({ name: 'CallFailure', kind: 'not-sent' })
  })
})

describe('terms: the reply is compared with the request, a quote is single use, a negative spread stays negative (review M4)', () => {
  it('a fill whose reply differs from the request in the amount sold, the amount bought or the currencies is in doubt, not accepted', async () => {
    const q = await port.quote({ sell: money('USD', 100_000n), buyCurrency: 'EUR', idempotencyKey: key() })
    sim.skew = { buy_amount: 1 }
    await expect(port.fill({ quoteId: q.quoteId, amount: q.sell, buy: q.buy, idempotencyKey: key() })).rejects.toMatchObject({ kind: 'in-doubt', message: expect.stringMatching(/differs/) })
    sim.skew = null
    const q2 = await port.quote({ sell: money('USD', 100_000n), buyCurrency: 'EUR', idempotencyKey: key() })
    await expect(port.fill({ quoteId: q2.quoteId, amount: q2.sell, buy: money('EUR', q2.buy.minor + 1n), idempotencyKey: key() })).rejects.toMatchObject({ kind: 'in-doubt' })
  })
  it('the fill carries the quoted buy amount (the amount the household was shown), and a reply that matches it is accepted', async () => {
    const q = await port.quote({ sell: money('USD', 100_000n), buyCurrency: 'EUR', idempotencyKey: key() })
    const f = await port.fill({ quoteId: q.quoteId, amount: q.sell, buy: q.buy, idempotencyKey: key() })
    expect(f.bought).toEqual(q.buy)
  })
  it('a quote that is not single use is refused (the page shows `usage` in the reply only: it cannot be requested, so it is checked)', async () => {
    sim.usage = 'MULTI_USE'
    await expect(port.quote({ sell: money('USD', 100_000n), buyCurrency: 'EUR', idempotencyKey: key() })).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/single use/) })
  })
  it('a quote whose reply sells another amount than asked is refused', async () => {
    sim.skew = { sell_amount: 7 }
    await expect(port.quote({ sell: money('USD', 100_000n), buyCurrency: 'EUR', idempotencyKey: key() })).rejects.toMatchObject({ kind: 'refused' })
  })
  it('a rate better than the reference is a negative spread, shown negative and never as zero', async () => {
    sim.markup = 1.01
    const q = await port.quote({ sell: money('USD', 100_000n), buyCurrency: 'EUR', idempotencyKey: key() })
    expect(q.spreadBps).toBeLessThan(0)
  })
})

describe('a resend after a lost answer never ends refused (review B1)', () => {
  it('the same reference sent again after a cut reply is in doubt or the same fill, and there is one conversion', async () => {
    const q = await port.quote({ sell: money('USD', 100_000n), buyCurrency: 'EUR', idempotencyKey: key() })
    const k = key()
    host.fault('airwallex', { kind: 'drop-after' })
    await expect(port.fill({ quoteId: q.quoteId, amount: q.sell, buy: q.buy, idempotencyKey: k })).rejects.toMatchObject({ kind: 'in-doubt' })
    const again = await port.fill({ quoteId: q.quoteId, amount: q.sell, buy: q.buy, idempotencyKey: k }).catch((e: { kind: string }) => e)
    expect((again as { kind?: string }).kind).not.toBe('refused')
    expect(sim.conversions).toHaveLength(1)
  })
})

describe('a resend, the quote id and the way the rate is quoted (round 3)', () => {
  it('a refused sign-in on a fill (a resend meets it too) is in doubt, not final; on a quote it is the provider\'s plain refusal', async () => {
    const q = await port.quote({ sell: money('USD', 100_000n), buyCurrency: 'EUR', idempotencyKey: key() })
    const fresh = against(host, 'airwallex', { secret: 'bad:bad', now: () => clock }).ports.exchange as ExchangePort
    await expect(fresh.fill({ quoteId: q.quoteId, amount: q.sell, buy: q.buy, idempotencyKey: key() })).rejects.toMatchObject({ kind: 'in-doubt' })
    await expect(fresh.quote({ sell: money('USD', 100n), buyCurrency: 'EUR', idempotencyKey: key() })).rejects.toMatchObject({ kind: 'refused' })
  })
  it('a 401, a 403, an expired quote and a quote used already are in doubt on a fill', async () => {
    const q = await port.quote({ sell: money('USD', 100_000n), buyCurrency: 'EUR', idempotencyKey: key() })
    for (const status of [401, 403]) { host.fault('airwallex', { kind: 'status', status }); await expect(port.fill({ quoteId: q.quoteId, amount: q.sell, buy: q.buy, idempotencyKey: key() }), String(status)).rejects.toMatchObject({ kind: 'in-doubt' }) }
    sim.now += 61_000
    await expect(port.fill({ quoteId: q.quoteId, amount: q.sell, buy: q.buy, idempotencyKey: key() })).rejects.toMatchObject({ kind: 'in-doubt', detail: { code: 'expired_quote' } })
  })
  it('a reply that names another quote than the one asked is in doubt', async () => {
    const q = await port.quote({ sell: money('USD', 100_000n), buyCurrency: 'EUR', idempotencyKey: key() })
    sim.skew = { quote_id: 'someone-elses-quote' }
    await expect(port.fill({ quoteId: q.quoteId, amount: q.sell, buy: q.buy, idempotencyKey: key() })).rejects.toMatchObject({ kind: 'in-doubt', message: expect.stringMatching(/quote/) })
  })
  it('the rate is units of the buy currency per one unit of the sell currency (the conversion page\'s example: 10000 USD bought for 12832.41 AUD at 0.779277); a quote whose rate runs the other way is refused', async () => {
    const q = await port.quote({ sell: money('USD', 100_000n), buyCurrency: 'EUR', idempotencyKey: key() })
    expect(Number(q.rate) * 1000).toBeCloseTo(Number(q.buy.minor) / 100, 1) // 1000.00 USD sold at 0.8955 buys 895.50 EUR
    sim.skew = { client_rate: 1.1167 } // the inverse
    await expect(port.quote({ sell: money('USD', 100_000n), buyCurrency: 'EUR', idempotencyKey: key() })).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/rate/) })
  })
})

describe('limits and replies on a resend (round 4)', () => {
  it('amount_above_limit is in doubt (the limit may count the first conversion), while amount_below_limit is final', async () => {
    const q = await port.quote({ sell: money('USD', 100_000n), buyCurrency: 'EUR', idempotencyKey: key() })
    host.fault('airwallex', { kind: 'status', status: 400, text: '{"code":"amount_above_limit","message":"x","source":"buyCurrency"}' })
    await expect(port.fill({ quoteId: q.quoteId, amount: q.sell, buy: q.buy, idempotencyKey: key() })).rejects.toMatchObject({ kind: 'in-doubt' })
    host.fault('airwallex', { kind: 'status', status: 400, text: '{"code":"amount_below_limit","message":"x","source":"buyCurrency"}' })
    await expect(port.fill({ quoteId: q.quoteId, amount: q.sell, buy: q.buy, idempotencyKey: key() })).rejects.toMatchObject({ kind: 'refused' })
  })
  it('a reply with no quote id is in doubt, not skipped', async () => {
    const q = await port.quote({ sell: money('USD', 100_000n), buyCurrency: 'EUR', idempotencyKey: key() })
    sim.omit = ['quote_id']
    await expect(port.fill({ quoteId: q.quoteId, amount: q.sell, buy: q.buy, idempotencyKey: key() })).rejects.toMatchObject({ kind: 'in-doubt', message: expect.stringMatching(/quote/) })
  })
})

describe('the module', () => {
  it('declares what its documentation says: idempotency by rejection with no window, no lookup by reference; a sandbox and a live address', () => {
    expect(adapter.abilities).toMatchObject({ lookupByReference: false, idempotency: { supported: true, windowMs: null } })
    expect(adapter.flavours['test-environment']!.baseUrl).toBe('https://api.sandbox.airwallex.com')
    expect(adapter.flavours.live!.baseUrl).toBe('https://api.airwallex.com')
  })
  it('reaches only the simulator\'s own origin', async () => {
    await port.quote({ sell: money('USD', 100n), buyCurrency: 'EUR', idempotencyKey: key() })
    expect(outboundLog.every((l) => l.adapter === 'airwallex' && l.origin === host.origin)).toBe(true)
  })
})
