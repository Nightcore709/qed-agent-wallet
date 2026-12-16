/**
 * R15 FIN-B review of the public-start fault's fix (claude/r15-pubfix 95c27e45, merged f2a2a8e9), 29 Nov 2026: every other path that can
 * fetch, show or store a denied provider's data. A same-model-family reviewer's tests; a FINDING fails until fixed. The network is never
 * reached: global fetch is replaced by a recorder for each test and restored after it.
 *
 *   npx vitest run server/pubfix.r15-review.test.ts --maxWorkers=2
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { boundaryContextFrom, deniedProviders } from './deployment.ts'
import { Market } from './market.ts'
import { makeKit } from './testkit.ts'
import { usPriceAdapter } from './us-prices.ts'

const PUBLIC = { QED_PUBLIC_ORIGIN: 'https://qed.example.test' }
const FINNHUB_ON = { QED_FINNHUB_KEY: 'test-key-not-real', QED_FINNHUB_DISPLAY: 'approved' }
const saved = { ...process.env }
afterEach(() => { process.env = { ...saved }; vi.unstubAllGlobals() })
function recorder() {
  const urls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (u: string) => { urls.push(String(u)); return { ok: true, status: 200, json: async () => ({ c: 512.34, t: Math.floor(Date.now() / 1000) }), headers: { get: () => null } } }))
  return urls
}
async function finnhubOn(env: Record<string, string>) {
  Object.assign(process.env, env)
  const k = makeKit()
  const market = new Market(k.db, k.clock, { denied: deniedProviders(boundaryContextFrom(env)) })
  const urls = recorder()
  const adapter = usPriceAdapter(market, env, false)
  const polled = await (adapter as unknown as { poll?: () => Promise<number> }).poll?.() ?? 0
  const guards = k.db.get<{ n: number }>("SELECT COUNT(*) n FROM meta WHERE LOWER(key) LIKE LOWER('%finnhub%') OR LOWER(key) LIKE LOWER('us.guard%') OR LOWER(key) LIKE LOWER('guard.%')")!.n
  const stored = k.db.get<{ n: number }>("SELECT COUNT(*) n FROM quotes WHERE provider = 'finnhub'")!.n
  return { denied: deniedProviders(boundaryContextFrom(env)).has('finnhub'), adapter: adapter.id, finnhubRequests: urls.filter((u) => u.includes('finnhub')).length, polled, guards, stored }
}

describe('the US desk\'s Finnhub adapter on a public installation', () => {
  it('FINDING PF-1 (High): with a Finnhub key and the display flag but no provider permission, finnhub.io is not asked and nothing of it is stored', async () => {
    const r = await finnhubOn({ ...PUBLIC, ...FINNHUB_ON })
    expect(r.denied, 'the store\'s rule denies finnhub here').toBe(true)
    expect({ finnhubRequests: r.finnhubRequests, guards: r.guards, stored: r.stored }, JSON.stringify(r)).toEqual({ finnhubRequests: 0, guards: 0, stored: 0 })
  })
  it('control: with the provider\'s permission recorded, and on the owner\'s local review, it is asked as before (the guards change nothing there)', async () => {
    const perm = await finnhubOn({ ...PUBLIC, ...FINNHUB_ON, QED_PROVIDER_PERMISSION_FINNHUB: 'approved' })
    process.env = { ...saved }
    const local = await finnhubOn({ ...FINNHUB_ON })
    expect([perm.denied, perm.finnhubRequests > 0, local.denied, local.finnhubRequests > 0]).toEqual([false, true, false, true])
  })
})

describe('the paper crypto desk mis-wired on purpose (given a fetcher that returns the real CoinDCX book)', () => {
  it('on a public installation without CoinDCX\'s permission the order never fills at the real book, and waits or is refused in words', async () => {
    Object.assign(process.env, PUBLIC)
    const { PaperCryptoVenue } = await import('./venues.ts')
    const { SyntheticProvider } = await import('./synthetic.ts')
    const { stepAllActions, getAction } = await import('./execute.ts')
    const { ownerOrder } = await import('./us-test-helpers.ts')
    const k = makeKit()
    const s = new SyntheticProvider(k.market, { only: new Set(['coindcx']) }); s.seedHistory(k.clock.now()); s.tick(k.clock.now())
    let asked = 0
    const realBook = async () => { asked++; return { instrumentId: 'coindcx:BTCINR', bids: [{ price: '6543200', qty: '1' }], asks: [{ price: '6543210', qty: '1' }], sourceTs: k.clock.now(), recvTs: k.clock.now(), provider: 'coindcx' } }
    k.venues.crypto = new PaperCryptoVenue(k.db, k.market, k.clock, realBook as never)
    k.ctx.venues.crypto = k.venues.crypto
    const a = ownerOrder(k, { userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-crypto', economicId: 'miswired', params: { instrumentId: 'coindcx:BTCINR', side: 'buy', type: 'market', purpose: 'manual', amount: '1000000', maxSlippageBps: 300 } as never })
    // the stand-in's cached book grows older than the desk's 1.5 s, so the desk asks its fetcher (the fault's own condition)
    for (let i = 0; i < 4; i++) { k.clock.advance(2000); await stepAllActions(k.ctx); await k.venues.crypto.tick(); await stepAllActions(k.ctx) }
    expect(asked, 'the condition was reached: the desk asked its fetcher').toBeGreaterThan(0)
    const fills = k.db.get<{ n: number }>("SELECT COUNT(*) n FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id LEFT JOIN snapshots s ON s.id = f.snapshot_id WHERE o.client_ref = 'miswired' AND (s.body_json IS NULL OR LOWER(s.body_json) NOT LIKE LOWER('%synthetic%'))")!.n
    const stored = k.db.get<{ n: number }>("SELECT COUNT(*) n FROM snapshots WHERE body_json LIKE '%\"provider\":\"coindcx\"%'")!.n
    const act = getAction(k.db, a.id)!
    console.log(`PF-2: fetcher asked ${asked} times; action ${act.state}: ${act.error ?? ''}`)
    expect({ fillsNotGenerated: fills, stored }).toEqual({ fillsNotGenerated: 0, stored: 0 })
  }, 60_000)
})

describe('PF-1 re-review (0f098b59): rows left by an earlier PERMITTED run, and the provider named outright while denied', () => {
  const FINN_ROWS = (db: import('./core.ts').Db, now: number) => {
    // what an earlier run with Finnhub's permission recorded leaves: a guard baseline, a latest quote, history and a feed status (harness writes, labelled)
    db.run("INSERT INTO meta (key, value) VALUES ('us.guard:xus:SPY', ?)", JSON.stringify({ price: 512.34, date: '2026-11-27', held: false, pct: null }))
    db.run("INSERT INTO quotes (instrument_id, price_type, price, source_ts, source_precision, recv_ts, provider) VALUES ('xus:SPY', 'bid', '512.34', ?, 's', ?, 'finnhub') ON CONFLICT DO NOTHING", now, now)
    db.run("INSERT INTO quote_history (instrument_id, price_type, price, source_ts, recv_ts, provider) VALUES ('xus:SPY', 'last', '512.34', ?, ?, 'finnhub')", now - 60_000, now - 60_000)
    db.run("INSERT INTO provider_status (provider, state, since) VALUES ('finnhub', 'live', ?) ON CONFLICT DO NOTHING", now)
  }
  const left = (db: import('./core.ts').Db) => ({
    guard: db.get<{ n: number }>("SELECT COUNT(*) n FROM meta WHERE LOWER(key) LIKE LOWER('us.guard:%')")!.n,
    quotes: db.get<{ n: number }>("SELECT COUNT(*) n FROM quotes WHERE provider = 'finnhub'")!.n,
    history: db.get<{ n: number }>("SELECT COUNT(*) n FROM quote_history WHERE provider = 'finnhub'")!.n,
    status: db.get<{ n: number }>("SELECT COUNT(*) n FROM provider_status WHERE provider = 'finnhub' AND state = 'live'")!.n,
  })
  it('the engine\'s adapter on a denied public installation removes every Finnhub row an earlier permitted run left, and asks nothing', async () => {
    const env = { ...PUBLIC, ...FINNHUB_ON, QED_US_PRICE_PROVIDER: 'finnhub' }
    Object.assign(process.env, env)
    const k = makeKit()
    try { FINN_ROWS(k.db, k.clock.now()) } catch (e) { throw new Error(`harness: could not plant the earlier run's rows: ${(e as Error).message}`) }
    const urls = recorder()
    const a = usPriceAdapter(k.market, env, false); a.start(); await (a as unknown as { poll?: () => Promise<number> }).poll?.()
    expect({ adapter: a.id, asked: urls.length, ...left(k.db) }).toEqual({ adapter: 'unavailable', asked: 0, guard: 0, quotes: 0, history: 0, status: 0 })
  })
  it('named outright and denied: the desk says plainly why US prices are unavailable, and a US order neither fills nor is priced', async () => {
    const env = { ...PUBLIC, ...FINNHUB_ON, QED_US_PRICE_PROVIDER: 'finnhub' }
    Object.assign(process.env, env)
    const { usPriceState } = await import('./us-prices.ts')
    const { stepAllActions, getAction } = await import('./execute.ts')
    const { ownerOrder } = await import('./us-test-helpers.ts')
    const k = makeKit({ start: Date.parse('2026-11-18T16:00:00Z') })
    recorder()
    usPriceAdapter(k.market, env, false).start()
    const st = usPriceState(k.market, 'xus:SPY', k.clock.now())
    const a = ownerOrder(k, { userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-us-exchange', economicId: 'us-denied', params: { type: 'limit', purpose: 'manual', instrumentId: 'xus:SPY', side: 'buy', amount: '96200', limitPrice: '480.00', currency: 'USD' } as never })
    for (let i = 0; i < 3; i++) { await stepAllActions(k.ctx); await k.venues.usExchange?.tick(); await stepAllActions(k.ctx); k.clock.advance(1000) }
    const act = getAction(k.db, a.id)!
    const fills = k.db.get<{ n: number }>("SELECT COUNT(*) n FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.client_ref = 'us-denied'")!.n
    console.log(`PF-1 named: desk "${st.label}: ${st.text}"; order ${act.state}: ${act.error ?? ''}`)
    expect({ label: st.label, usable: st.usable, saysWhy: /public installation/.test(st.text) && /QED_PROVIDER_PERMISSION_FINNHUB/.test(st.text), fills, done: act.state === 'done' })
      .toEqual({ label: 'Unavailable', usable: false, saysWhy: true, fills: 0, done: false })
  })
  it('quote history: Finnhub rows left in the table are not served on a denied public installation (views.ts history)', async () => {
    Object.assign(process.env, PUBLIC)
    const { history } = await import('./views.ts')
    const k = makeKit()
    k.db.run("INSERT INTO quote_history (instrument_id, price_type, price, source_ts, recv_ts, provider) VALUES ('xus:SPY', 'last', '512.34', ?, ?, 'finnhub')", k.clock.now() - 60_000, k.clock.now() - 60_000)
    const h = history(k.db, 'xus:SPY', { hours: 24 }) as { points?: unknown[] }
    expect(JSON.stringify(h)).not.toContain('512.34')
  })
})

describe('PF-1 re-review: the words', () => {
  it('FINDING PF-3 (Low, wording): named outright and denied, the desk\'s sentence is one plain sentence (no "but A …, but", no doubled "Unavailable:")', async () => {
    const env = { ...PUBLIC, ...FINNHUB_ON, QED_US_PRICE_PROVIDER: 'finnhub' }
    Object.assign(process.env, env)
    const { usPriceState } = await import('./us-prices.ts')
    const k = makeKit()
    recorder(); usPriceAdapter(k.market, env, false).start()
    const st = usPriceState(k.market, 'xus:SPY', k.clock.now())
    expect(`${st.label}: ${st.text}`).not.toMatch(/, but A |Unavailable: Unavailable:/)
  })
})
