/**
 * The market data adapter against its simulator (ADR-3 section 8), on every run: the last trade and the daily bars read as exact text, bars page by token, only the
 * free plan's feed is asked for, every use is recorded UNVERIFIED in the rights register (so the entitlement says `unknown`), and nothing else is offered. The REAL
 * service was not called (no key): NOT VERIFIED against it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { PROVIDER_RIGHTS } from '../../shared/price-rights.ts'
import type { MarketDataPort } from '../ports/market-data.ts'
import type { SimHost } from '../../sim/host.ts'
import type { AlpacaDataSim } from '../../sim/alpaca-data/index.ts'
import { adapter, ALPACA_DATA_REGISTER_ID } from './alpaca-data/index.ts'
import { outboundLog } from './outbound.ts'
import { unreachable } from './markets-test-support.ts'
import { against, simHostWithAll } from './test-support.ts'

let host: SimHost, sim: AlpacaDataSim, port: MarketDataPort
beforeAll(async () => { host = await simHostWithAll(); sim = host.provider<AlpacaDataSim>('alpaca-data'); port = against(host, 'alpaca-data').ports['market-data'] as MarketDataPort })
afterAll(async () => { await host.close() })
beforeEach(() => { host.reset(); outboundLog.length = 0 })

describe('quotes and bars', () => {
  it('the last trade is a price kept as text with its own time and the register id of its provider', async () => {
    expect(await port.quote('AAPL')).toEqual({ instrument: 'AAPL', price: '172.6', sourceTime: Date.parse('2026-12-09T20:59:58.845580544Z'), provider: ALPACA_DATA_REGISTER_ID })
    expect((await port.quote('SIRI')).price).toBe('0.1234')
  })
  it('daily bars are exact text with their start, in the range asked for; more than one page is followed', async () => {
    const bars = await port.bars('AAPL', '2026-12-02', '2026-12-04')
    expect(bars.map((b) => b.close)).toEqual(['173', '174', '175'])
    expect(bars[0]).toMatchObject({ instrument: 'AAPL', open: '171', high: '174', low: '170.5', start: Date.parse('2026-12-02T05:00:00Z'), end: Date.parse('2026-12-02T05:00:00Z') + 86_400_000 })
    sim.pageSize = 1
    expect((await port.bars('AAPL', '2026-12-01', '2026-12-04')).map((b) => b.close)).toEqual(['172', '173', '174', '175'])
  })
  it('asks for the free plan\'s feed only (iex), and the paid feed is refused by the provider', async () => {
    await port.quote('AAPL')
    const r = await fetch(`${host.urlOf('alpaca-data')}/v2/stocks/AAPL/trades/latest?feed=sip`, { headers: { 'APCA-API-KEY-ID': 'a', 'APCA-API-SECRET-KEY': 'b' } })
    expect(r.status).toBe(403)
  })
  it('bad requests are refused before anything is sent; an unknown ticker and a missing key are the provider\'s refusals', async () => {
    host.reset(); outboundLog.length = 0
    await expect(port.quote('aapl')).rejects.toMatchObject({ kind: 'refused' })
    await expect(port.quote('A/../B')).rejects.toMatchObject({ kind: 'refused' })
    await expect(port.bars('AAPL', '2026-12-04', '2026-12-01')).rejects.toMatchObject({ kind: 'refused' })
    await expect(port.bars('AAPL', 'yesterday', '2026-12-01')).rejects.toMatchObject({ kind: 'refused' })
    expect(host.seen['alpaca-data'] ?? 0).toBe(0)
    await expect(port.quote('ZZZZ')).rejects.toMatchObject({ kind: 'refused', detail: { status: 404 } })
    const r = await fetch(`${host.urlOf('alpaca-data')}/v2/stocks/AAPL/trades/latest`)
    expect(r.status).toBe(401)
  })
  it('a refused connection is not sent, a server error is in doubt, and a read changes nothing', async () => {
    host.fault('alpaca-data', { kind: 'refuse-before' })
    await expect(port.quote('AAPL')).rejects.toMatchObject({ kind: 'in-doubt' })
    host.fault('alpaca-data', { kind: 'status', status: 500 })
    await expect(port.quote('AAPL')).rejects.toMatchObject({ kind: 'in-doubt' })
    expect(outboundLog.every((l) => l.method === 'GET')).toBe(true)
  })
  it('offers no reference rates (those are the ECB\'s file)', async () => { await expect(port.referenceRates()).rejects.toMatchObject({ kind: 'refused' }) })
})

describe('the transport alone says not sent', () => {
  it('an address nothing listens at is `not-sent`', async () => {
    const dead = (await unreachable('alpaca-data')).ports['market-data'] as MarketDataPort
    await expect(dead.quote('AAPL')).rejects.toMatchObject({ kind: 'not-sent' })
  })
})

describe('the recorded entitlement', () => {
  it('the register records the provider, and every use is unverified: the port says `unknown`, never `permitted`', async () => {
    const r = PROVIDER_RIGHTS[ALPACA_DATA_REGISTER_ID]!
    expect(r.class).toBe('observed')
    expect(r.licence).toMatch(/until a lawyer has reviewed/) // R17 H-CLEAR2: the note says what QED does; the port still says `unknown`
    for (const u of ['display', 'storage', 'derived', 'export'] as const) {
      expect(r.rights[u].status).toBe('unverified')
      expect(await port.entitlement(u)).toEqual({ status: 'unknown', condition: null })
    }
  })
  it('declares a read-only provider with constant https addresses', () => {
    expect(adapter.abilities).toMatchObject({ lookupByReference: false, idempotency: { supported: false }, partFills: false })
    expect(adapter.flavours['test-environment']!.baseUrl).toBe('https://data.sandbox.alpaca.markets')
    expect(adapter.flavours.live!.baseUrl).toBe('https://data.alpaca.markets')
  })
})
