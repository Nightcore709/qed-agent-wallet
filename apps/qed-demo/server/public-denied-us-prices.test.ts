/**
 * PUBFIX, the US desk (R15, 29 Nov 2026; RISK-046): on an installation where the store's rule denies Finnhub (deployment.ts providerAllowedHere: a public address
 * without QED_PROVIDER_PERMISSION_FINNHUB=approved), nothing may request finnhub.io or write anything derived from its data, whatever key or display flag is set.
 * Found by reading while the crypto desk was fixed: with QED_FINNHUB_KEY and QED_FINNHUB_DISPLAY=approved the adapter chose Finnhub, asked it for each curated name
 * and wrote each price into the corporate-action guard's baseline (a `meta` row), while the store dropped the very same price as denied.
 *
 * Held here: the adapter choice is never a provider the rule denies (the desk is then priced by this installation's own generator and says "Synthetic"; named outright
 * with QED_US_PRICE_PROVIDER=finnhub it is Unavailable with the reason, never synthetic in disguise); a Finnhub poller, however it came to be built, refuses before the
 * network and writes no baseline; no US fill is priced at a denied price. With the permission recorded, and on the owner's own local review, nothing changes.
 *
 * In process: the kit's own database and clock. `fetch` is a spy, so nothing reaches a network, and a request that should not have been made is seen.
 *
 *   npx vitest run server/public-denied-us-prices.test.ts --maxWorkers=2
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { declareDeployment } from './deployment.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import { Market } from './market.ts'
import { US_CURATED_IDS } from './registry.ts'
import { SecuritiesProvider } from './securities.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import { FINNHUB, FinnhubProvider, NO_PERMISSION_REASON, NOT_ALLOWED_HERE_REASON, observedUsPrices, resolveUsPriceProvider, usPriceAdapter, usPriceState } from './us-prices.ts'

const PUBLIC = { QED_PUBLIC_ORIGIN: 'https://qed.example.test' }
const KEYED = { QED_FINNHUB_KEY: 'SECRET-KEY', QED_FINNHUB_DISPLAY: 'approved' }
/** A public address with the key and the display flag, and no permission recorded for the provider: the store's rule denies Finnhub. */
const DENIED = { ...PUBLIC, ...KEYED }
const PERMITTED = { ...DENIED, QED_PROVIDER_PERMISSION_FINNHUB: 'approved' }
const SPY = 'xus:SPY'
/** Monday 23 November 2026, 11 am in New York: the exchange is open. */
const OPEN = Date.parse('2026-11-23T16:00:00Z')
const THEIRS = 987.65

let kit: Kit | null = null
const requests = (): string[] => vi.mocked(globalThis.fetch).mock.calls.map((c) => String(c[0]))
beforeEach(() => { vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ c: THEIRS, t: Math.floor((kit?.clock.now() ?? OPEN) / 1000) - 3 }), { status: 200 })) })
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); kit = null })

/** An installation: the kit's market store is built under `env`, as the engine's is at start (Market reads the environment once, when it is made). */
function installation(env: Record<string, string>): Kit {
  for (const [name, v] of Object.entries(env)) vi.stubEnv(name, v)
  kit = makeKit({ user: true, start: OPEN })
  return kit
}
const guardRows = (k: Kit): string[] => k.db.all<{ key: string }>("SELECT key FROM meta WHERE LOWER(key) LIKE LOWER('us.guard:%') ORDER BY key").map((r) => r.key)
const finnhubQuotes = (k: Kit): number => { k.market.flush(); return k.db.get<{ n: number }>('SELECT COUNT(*) n FROM quotes WHERE provider = ?', FINNHUB)!.n }
const feedStatus = (k: Kit): { state: string; last_error: string | null } | undefined => k.db.get('SELECT state, last_error FROM provider_status WHERE provider = ?', FINNHUB)
const starts = (k: Kit, env: Record<string, string>): string => { try { declareDeployment(k.db, 'engine', env, () => undefined); return 'starts' } catch (e) { return `refused: ${(e as Error).message.slice(0, 900)}` } }
const settled = (): Promise<void> => new Promise((r) => setTimeout(r, 20))

describe('a public installation that may not use Finnhub, with the key and the display flag set (RISK-046)', () => {
  it('the adapter choice is never Finnhub: the generator prices the desk; named outright, it is Unavailable with the reason', () => {
    expect(observedUsPrices(DENIED, false)).toEqual({ on: false, reason: NOT_ALLOWED_HERE_REASON })
    expect(NOT_ALLOWED_HERE_REASON).toMatch(/QED_PROVIDER_PERMISSION_FINNHUB=approved/)
    expect(resolveUsPriceProvider(DENIED, false)).toEqual({ kind: 'synthetic' })
    const named = resolveUsPriceProvider({ ...DENIED, QED_US_PRICE_PROVIDER: 'finnhub' }, false)
    expect(named).toEqual({ kind: 'unavailable', reason: 'QED_US_PRICE_PROVIDER names Finnhub, but this is a public installation and Finnhub\'s written permission for it is not recorded (QED_PROVIDER_PERMISSION_FINNHUB=approved), so Finnhub is not asked and no US price is shown.' })
    // named outright, each shut gate is one plain sentence (the review's PF-3): one "but", lower case after it, nothing about synthetic prices, which the desk does not show then
    const sentences = [{ QED_US_PRICE_PROVIDER: 'finnhub' }, { QED_US_PRICE_PROVIDER: 'finnhub', QED_FINNHUB_KEY: 'k' }, { ...DENIED, QED_US_PRICE_PROVIDER: 'finnhub' }].map((e) => (resolveUsPriceProvider(e, false) as { reason: string }).reason)
    expect(sentences[0]).toContain('QED_FINNHUB_KEY'); expect(sentences[1]).toContain('QED_FINNHUB_DISPLAY=approved')
    for (const t of sentences) { expect(t).toMatch(/^QED_US_PRICE_PROVIDER names Finnhub, but [a-z][^.]*no US price is shown\.$/); expect(t.match(/\bbut\b/g)).toHaveLength(1); expect(t).not.toMatch(/synthetic/i) }
    // public by its bind address alone, as the image is (QED_HOST=0.0.0.0): the same
    expect(resolveUsPriceProvider({ ...KEYED, QED_HOST: '0.0.0.0' }, false)).toEqual({ kind: 'synthetic' })
    // a gate was added, none removed: the permission without the display flag is still not enough
    expect(observedUsPrices({ ...PUBLIC, QED_FINNHUB_KEY: 'k', QED_PROVIDER_PERMISSION_FINNHUB: 'approved' }, false)).toEqual({ on: false, reason: NO_PERMISSION_REASON })
  })

  it('the engine\'s own lines: no request, no baseline, nothing of Finnhub\'s left in the store; the person sees the generator\'s price, labelled Synthetic', async () => {
    const k = installation(DENIED)
    expect(k.market.allows(FINNHUB)).toBe(false)
    // what a run under a recorded permission could have left behind: a baseline derived from Finnhub's price
    k.db.run("INSERT INTO meta (key, value) VALUES ('us.guard:xus:SPY', ?)", JSON.stringify({ price: THEIRS, date: '2026-11-20', held: false, pct: null }))
    const us = usPriceAdapter(k.market, process.env, false) // engine.ts
    expect(us).toMatchObject({ id: 'synthetic', observedUs: false })
    const gen = new SecuritiesProvider(k.market, { observedUs: us.observedUs }) // engine.ts: the generator prices the US names when no observed feed is on
    us.start(); gen.tick(k.clock.now())
    await settled()
    us.stop()
    expect(requests()).toEqual([])
    expect(guardRows(k)).toEqual([])
    expect(finnhubQuotes(k)).toBe(0)
    expect(feedStatus(k)).toBeUndefined()
    expect(usPriceState(k.market, SPY, k.clock.now())).toMatchObject({ label: 'Synthetic', source: 'synthetic-markets', usable: true, attribution: null, text: 'Synthetic: generated on this QED installation, not market data.' })
  })

  it('named outright and denied: the desk reads Unavailable once, then one plain sentence; nothing is asked and no synthetic price stands in', async () => {
    const k = installation({ ...DENIED, QED_US_PRICE_PROVIDER: 'finnhub' })
    const us = usPriceAdapter(k.market, process.env, false)
    expect(us).toMatchObject({ id: 'unavailable', observedUs: true })
    const gen = new SecuritiesProvider(k.market, { observedUs: us.observedUs })
    us.start(); gen.tick(k.clock.now()); await settled(); us.stop()
    const st = usPriceState(k.market, SPY, k.clock.now())
    expect(`${st.label}: ${st.text}`).toBe('Unavailable: QED_US_PRICE_PROVIDER names Finnhub, but this is a public installation and Finnhub\'s written permission for it is not recorded (QED_PROVIDER_PERMISSION_FINNHUB=approved), so Finnhub is not asked and no US price is shown.')
    expect(st.usable).toBe(false); expect(k.market.get(SPY, 'bid')).toBeUndefined()
    expect(requests()).toEqual([]); expect(guardRows(k)).toEqual([]); expect(finnhubQuotes(k)).toBe(0)
  })

  it('a Finnhub poller, however it came to be built, refuses before the network, writes no baseline, and the desk says why', async () => {
    const k = installation(DENIED)
    let asked = 0
    const own = async () => { asked++; return { ok: true, status: 200, json: async () => ({ c: THEIRS, t: Math.floor(k.clock.now() / 1000) - 3 }) } }
    expect(await new FinnhubProvider(k.market, 'SECRET-KEY', { fetch: own }).poll()).toBe(0)
    const p = new FinnhubProvider(k.market, 'SECRET-KEY') // the default: the process's own fetch
    expect(await p.poll()).toBe(0)
    expect(feedStatus(k)).toMatchObject({ state: 'down', last_error: expect.stringMatching(/QED_PROVIDER_PERMISSION_FINNHUB=approved/) })
    expect(usPriceState(k.market, SPY, k.clock.now())).toMatchObject({ label: 'Unavailable', usable: false, text: expect.stringMatching(/^Observed US prices are off: this is a public installation .*Finnhub is not asked/) })
    p.start(); await settled(); p.stop()
    expect(asked).toBe(0); expect(requests()).toEqual([])
    expect(guardRows(k)).toEqual([]); expect(finnhubQuotes(k)).toBe(0)
    expect(k.market.get(SPY, 'bid')).toBeUndefined()
    expect(JSON.stringify(k.db.all('SELECT * FROM provider_status'))).not.toMatch(/SECRET-KEY/)
    // and the store has the last word over the choice: a store that would drop Finnhub's price is never given the Finnhub adapter, whatever the environment passed says
    const explicit = new Market(k.db, k.clock, { denied: new Set([FINNHUB]) })
    const a = usPriceAdapter(explicit, KEYED, false)
    expect(a.id).toBe('unavailable')
    a.start(); await settled(); a.stop()
    expect(requests()).toEqual([]); expect(guardRows(k)).toEqual([])
  })

  it('no US fill is priced at a denied price: the store gives the desk the generator\'s price, and the installation starts again', async () => {
    const k = installation(DENIED)
    const us = usPriceAdapter(k.market, process.env, false)
    new SecuritiesProvider(k.market, { observedUs: us.observedUs }).tick(k.clock.now())
    // Finnhub's price pushed at the store by any path is dropped: the desk reads only what the rule allows
    for (const t of ['bid', 'ask', 'last'] as const) k.market.update({ instrumentId: SPY, type: t, price: THEIRS.toFixed(2), size: null, sourceTs: k.clock.now(), precision: 's', recvTs: k.clock.now(), provider: FINNHUB })
    expect(k.market.get(SPY, 'ask')?.provider).toBe('synthetic-markets')
    const generated = k.market.get(SPY, 'ask')!.price
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount: '2000.00', fixed: 'buy' }); approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now()); convertApproved(k.ctx, k.userId, q.approvalId)
    // R17 (P8): signed knowingly that, counting the example household's ₹1,20,000 of instalments due after the next 30 days, the purchase goes below its floor (the sheet now asks it of a US purchase this size); the first floor check and every other check are as they were
    k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-us-exchange', economicId: 'u1', params: { instrumentId: SPY, side: 'buy', type: 'market', currency: 'USD', purpose: 'manual', amount: '120000' } as never }, { acknowledged: { belowFloorWithLaterDues: true } })
    await settle(k, 4)
    const fills = k.db.all<{ price: string; body: string }>('SELECT f.price, s.body_json body FROM pv_fills f JOIN snapshots s ON s.id = f.snapshot_id WHERE f.instrument_id = ?', SPY)
    expect(fills, JSON.stringify(k.db.get('SELECT state, error FROM actions WHERE economic_id = ?', 'u1'))).toHaveLength(1)
    expect(JSON.parse(fills[0]!.body).provider).toBe('synthetic-markets')
    expect(fills[0]!.price).toBe(generated); expect(Number(fills[0]!.price)).not.toBe(THEIRS)
    expect(requests()).toEqual([]); expect(guardRows(k)).toEqual([]); expect(finnhubQuotes(k)).toBe(0)
    expect(starts(k, DENIED)).toBe('starts')
  }, 60_000)
})

describe('where Finnhub may be used, nothing changes (the control)', () => {
  const asBefore = async (k: Kit): Promise<void> => {
    const us = usPriceAdapter(k.market, process.env, false)
    expect(us).toMatchObject({ id: 'finnhub', observedUs: true })
    expect(await (us as FinnhubProvider).poll()).toBe(US_CURATED_IDS.size)
    expect(requests()).toHaveLength(US_CURATED_IDS.size)
    expect(requests().every((u) => u.startsWith('https://finnhub.io/api/v1/quote?symbol='))).toBe(true)
    expect(requests().join(' ')).not.toMatch(/SECRET-KEY/) // the key goes in the header, never the URL
    expect(vi.mocked(globalThis.fetch).mock.calls[0]![1]).toMatchObject({ headers: { 'X-Finnhub-Token': 'SECRET-KEY' } })
    expect(guardRows(k)).toHaveLength(US_CURATED_IDS.size)
    expect(k.market.get(SPY, 'bid')).toMatchObject({ provider: FINNHUB, price: THEIRS.toFixed(2) })
    expect(finnhubQuotes(k)).toBe(US_CURATED_IDS.size * 3)
    expect(usPriceState(k.market, SPY, k.clock.now())).toMatchObject({ label: 'Live', source: FINNHUB, usable: true })
  }
  it('(control) a public installation with Finnhub\'s permission recorded: the adapter is Finnhub, it asks for each curated name and keeps its baseline', async () => {
    const k = installation(PERMITTED)
    expect(k.market.allows(FINNHUB)).toBe(true)
    expect(resolveUsPriceProvider(PERMITTED, false)).toEqual({ kind: 'finnhub', key: 'SECRET-KEY' })
    await asBefore(k)
    expect(starts(k, PERMITTED)).toBe('starts')
  })
  it('(control) the owner\'s own local review: the key and the display flag are enough', async () => {
    const k = installation(KEYED)
    expect(k.market.allows(FINNHUB)).toBe(true)
    expect(observedUsPrices(KEYED, false)).toEqual({ on: true, key: 'SECRET-KEY' })
    expect(resolveUsPriceProvider(KEYED, false)).toEqual({ kind: 'finnhub', key: 'SECRET-KEY' })
    expect(resolveUsPriceProvider({ ...KEYED, QED_US_PRICE_PROVIDER: 'finnhub' }, false)).toEqual({ kind: 'finnhub', key: 'SECRET-KEY' })
    await asBefore(k)
  })
})
