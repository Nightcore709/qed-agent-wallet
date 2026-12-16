/** Release 11: Finnhub data handling, the provider switch, and the persisted corporate-action guard. Fakes only; no key, no network. */
import { describe, expect, it } from 'vitest'
import { makeKit, type Kit } from './testkit.ts'
import { ATTRIBUTION, FinnhubProvider, clearHold, heldText, isHeldForChecking, purgeFinnhubData, resolveUsPriceProvider, usPriceAdapter, usPriceState } from './us-prices.ts'
import { routeTable } from './api.ts'

const SPY = 'xus:SPY'
const DAY = 86_400_000
const kit = (): Kit => makeKit({ start: Date.parse('2026-11-18T16:00:00Z') })
const feed = (k: Kit, price: () => number) => async () => ({ ok: true, status: 200, json: async () => ({ c: price(), t: Math.floor(k.clock.now() / 1000) }) })
const rows = (k: Kit, sql: string, ...a: (string | number)[]) => k.db.all<Record<string, unknown>>(sql, ...a)

describe('attribution', () => {
  it('rides with an observed price and not with a synthetic one', async () => {
    const k = kit()
    k.market.update({ instrumentId: SPY, type: 'bid', price: '500', sourceTs: null, precision: 'ms', recvTs: k.clock.now(), provider: 'synthetic-markets' })
    expect(usPriceState(k.market, SPY, k.clock.now()).attribution).toBeNull()
    await new FinnhubProvider(k.market, 'k', { fetch: feed(k, () => 500) }).poll()
    expect(usPriceState(k.market, SPY, k.clock.now()).attribution).toEqual({ text: 'Market data: Finnhub', url: 'https://finnhub.io' })
    expect(ATTRIBUTION.url).toBe('https://finnhub.io')
  })
})

describe('Finnhub data handling', () => {
  it('keeps the latest quote only: no history rows for Finnhub, and stale names pruned', async () => {
    const k = kit(); const p = new FinnhubProvider(k.market, 'k', { fetch: feed(k, () => 500) })
    for (let i = 0; i < 3; i++) { await p.poll(); k.clock.advance(20_000); k.market.flush() }
    expect(rows(k, "SELECT * FROM quote_history WHERE LOWER(instrument_id) LIKE LOWER('xus:%')")).toEqual([])
    expect(rows(k, "SELECT * FROM quotes WHERE provider = 'finnhub' AND instrument_id = ?", SPY).length).toBe(3) // bid, ask, last: one each
    k.db.run("INSERT INTO quotes (instrument_id, price_type, price, size, source_ts, source_precision, recv_ts, provider, seq) VALUES ('xus:GONE', 'bid', '1', NULL, NULL, 's', 1, 'finnhub', 1)")
    await p.poll()
    expect(rows(k, "SELECT * FROM quotes WHERE instrument_id = 'xus:GONE'")).toEqual([])
  })
  it('deletes Finnhub prices, history and guard baselines at boot unless it is enabled', async () => {
    const k = kit(); await new FinnhubProvider(k.market, 'k', { fetch: feed(k, () => 500) }).poll(); k.market.flush()
    k.db.run("INSERT INTO quote_history (instrument_id, price_type, price, source_ts, recv_ts) VALUES (?, 'last', '1', NULL, 1)", SPY)
    expect(rows(k, "SELECT 1 FROM meta WHERE LOWER(key) LIKE LOWER('us.guard:%')").length).toBeGreaterThan(0)
    usPriceAdapter(k.market, { QED_FINNHUB_KEY: 'k', QED_FINNHUB_DISPLAY: 'approved' }, false) // enabled: baselines stay, history goes
    expect(rows(k, "SELECT 1 FROM meta WHERE LOWER(key) LIKE LOWER('us.guard:%')").length).toBeGreaterThan(0)
    expect(rows(k, "SELECT 1 FROM quote_history WHERE LOWER(instrument_id) LIKE LOWER('xus:%')")).toEqual([])
    usPriceAdapter(k.market, { QED_FINNHUB_KEY: 'k' }, false) // flag missing
    expect(rows(k, "SELECT 1 FROM meta WHERE LOWER(key) LIKE LOWER('us.guard:%')")).toEqual([])
    expect(rows(k, "SELECT 1 FROM quotes WHERE provider = 'finnhub'")).toEqual([])
    expect(rows(k, "SELECT 1 FROM provider_status WHERE provider = 'finnhub'")).toEqual([])
  })
  it('serves price endpoints only to a signed-in session', () => {
    const open = routeTable().filter((r) => /^\/api\/market/.test(r.path) && !r.session)
    expect(open).toEqual([])
    expect(routeTable().some((r) => r.path === '/api/market' && r.session)).toBe(true)
  })
})

describe('the provider switch', () => {
  const on = { QED_FINNHUB_KEY: 'k', QED_FINNHUB_DISPLAY: 'approved' }
  it('defaults to finnhub with key and flag, synthetic otherwise', () => {
    expect(resolveUsPriceProvider(on, false).kind).toBe('finnhub')
    expect(resolveUsPriceProvider({}, false).kind).toBe('synthetic')
    expect(resolveUsPriceProvider({ QED_FINNHUB_KEY: 'k' }, false).kind).toBe('synthetic')
    expect(resolveUsPriceProvider({ ...on, QED_US_PRICE_PROVIDER: 'synthetic' }, false).kind).toBe('synthetic')
    expect(resolveUsPriceProvider(on, true).kind).toBe('synthetic')
  })
  it('names a plain reason for finnhub without its key or flag, and for an unknown value', () => {
    const a = resolveUsPriceProvider({ QED_US_PRICE_PROVIDER: 'finnhub' }, false), b = resolveUsPriceProvider({ QED_US_PRICE_PROVIDER: 'finnhub', QED_FINNHUB_KEY: 'k' }, false), c = resolveUsPriceProvider({ QED_US_PRICE_PROVIDER: 'polygon' }, false)
    for (const x of [a, b, c]) expect(x.kind).toBe('unavailable')
    expect(a).toMatchObject({ reason: expect.stringContaining('QED_FINNHUB_KEY') })
    expect(b).toMatchObject({ reason: expect.stringContaining('QED_FINNHUB_DISPLAY=approved') })
    expect(c).toMatchObject({ reason: expect.stringContaining('polygon') })
  })
  it('shows Unavailable with the reason, never synthetic in disguise', () => {
    const k = kit()
    k.market.update({ instrumentId: SPY, type: 'bid', price: '500', sourceTs: null, precision: 'ms', recvTs: k.clock.now(), provider: 'synthetic-markets' })
    const a = usPriceAdapter(k.market, { QED_US_PRICE_PROVIDER: 'polygon' }, false); a.start()
    const s = usPriceState(k.market, SPY, k.clock.now())
    expect(a.observedUs).toBe(true)
    expect(s).toMatchObject({ label: 'Unavailable', usable: false })
    expect(s.text).toMatch(/does not know/)
    expect(usPriceAdapter(k.market, {}, false).observedUs).toBe(false)
  })
})

describe('the corporate-action guard survives a restart and is cleared only as a data error', () => {
  it('holds after a restart with the owner-facing message, and clears with an audited reason', async () => {
    const k = kit(); let c = 100
    await new FinnhubProvider(k.market, 'k', { fetch: feed(k, () => c) }).poll()
    k.clock.advance(DAY); c = 50
    await new FinnhubProvider(k.market, 'k', { fetch: feed(k, () => c) }).poll() // a new provider object: the process restarted
    expect(isHeldForChecking(k.market, SPY)).toBe(true)
    const s = usPriceState(k.market, SPY, k.clock.now())
    expect(s.text).toBe('Prices for SPY are held for checking: the latest is 50% from the last price seen, which may be a split or a data error. Orders in SPY are paused until this is resolved.')
    expect(heldText(SPY, 50.4)).toContain('50%')
    expect(() => clearHold(k.db, SPY, 'ok', 'team', k.clock.now())).toThrow(/reason/)
    clearHold(k.db, SPY, 'Finnhub returned a wrong print on 19 Nov; checked against the exchange', 'team', k.clock.now())
    expect(isHeldForChecking(k.market, SPY)).toBe(false)
    const a = rows(k, "SELECT * FROM audit WHERE action = 'us.guard.cleared'")
    expect(a.length).toBe(1); expect(String(a[0]!.detail_json)).toMatch(/wrong print/)
    expect(() => clearHold(k.db, SPY, 'a long enough reason', 'team', k.clock.now())).toThrow(/not held/)
  })
  it('purge removes baselines', () => { const k = kit(); k.db.run("INSERT INTO meta (key, value) VALUES ('us.guard:xus:SPY', '{}')"); purgeFinnhubData(k.db); expect(rows(k, "SELECT 1 FROM meta WHERE LOWER(key) LIKE LOWER('us.guard:%')")).toEqual([]) })
})
