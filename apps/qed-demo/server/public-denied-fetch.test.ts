/**
 * PUBFIX (R15, 29 Nov 2026; RISK-046, D-241): a provider a public installation may not use is "not fetched, shown or stored". Found in the release image: the paper
 * crypto desk fetched CoinDCX's real order book whenever its cached stand-in book was more than 1.5 s old, filled a practice trade at it and stored the book's levels
 * in the fill's snapshot; the next start was then refused over a holding bought at a denied provider's price. That refusal is right and is not touched here.
 *
 * Held here:
 *   (a) with the engine's and the API's own wiring (buildVenues with bookFetcher) a stand-in book that has aged past 1.5 s still leads to a fill from the stand-in, with
 *       no request made at all, and the installation starts again;
 *   and, in depth: a desk built WITHOUT that wiring (the default fetch, which is what the image ran) makes no request either and never fills at the denied book; the fetch
 *       refuses before the network; a desk handed a denied provider's book by any fetcher neither prices nor fills at it; a poller or stream of a denied provider, however
 *       it came to be built, contacts nobody;
 *   (b) with the permission recorded, or on the owner's own local review, the real fetch is made exactly as before.
 *
 * In process: the kit's own database and clock. `fetch` is a spy that answers with a scripted CoinDCX-shaped book, so nothing reaches a network, and a request that
 * should not have been made is seen (and, were it used, would fill at 6,220,000, as the image's row did).
 *
 *   npx vitest run server/public-denied-fetch.test.ts --maxWorkers=2
 */
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { declareDeployment } from './deployment.ts'
import { BinanceStream, type Book, checkClock, CoindcxPoller, fetchCoindcxBook, type Market, refreshCoindcxRules } from './market.ts'
import type { Instrument } from './registry.ts'
import { bookFetcher, SyntheticProvider } from './synthetic.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import { ownerOrder } from './us-test-helpers.ts'
import { buildVenues, PaperCryptoVenue, WAITING_FOR_A_BOOK_IT_MAY_USE } from './venues.ts'

const PUBLIC = { QED_PUBLIC_ORIGIN: 'https://qed.example.test' }
const PERMITTED = { ...PUBLIC, QED_PROVIDER_PERMISSION_COINDCX: 'approved' }
const BTC = 'coindcx:BTCINR'
const BOOK_URL = 'https://public.coindcx.com/market_data/orderbook?pair=I-BTC_INR'
/** The provider's answer, scripted: CoinDCX's own shape (price -> quantity maps and a millisecond timestamp). */
let answerMid = 6_220_050
const answer = (): Response => new Response(JSON.stringify({ bids: { [String(answerMid - 50)]: '0.5', [String(answerMid - 1050)]: '1' }, asks: { [String(answerMid + 50)]: '0.5', [String(answerMid + 1050)]: '1' }, timestamp: 1_795_000_000_000 }), { status: 200 })
const requests = (): string[] => vi.mocked(globalThis.fetch).mock.calls.map((c) => String(c[0]))

beforeEach(() => { answerMid = 6_220_050; vi.spyOn(globalThis, 'fetch').mockImplementation(async () => answer()) })
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals() })

/**
 * An installation: the kit's market store is built under `env`, as the engine's and the API's is at start (Market reads the environment once, when it is made), and
 * the crypto desk is built by the engine's and the API's own line, `buildVenues(db, market, clock, bookFetcher(presentation))`, or, for `wiring: 'default'`, with no
 * fetcher named (the default, CoinDCX's own fetch: what the image's engine ran outside presentation mode).
 */
function installation(env: Record<string, string>, wiring: 'engine' | 'default' = 'engine'): Kit {
  for (const [name, v] of Object.entries(env)) vi.stubEnv(name, v)
  const k = makeKit({ user: true })
  k.venues.crypto = (wiring === 'engine' ? buildVenues(k.db, k.market, k.clock, bookFetcher(false)) : buildVenues(k.db, k.market, k.clock)).crypto
  return k
}
/** The stand-in, as the engine starts it on a public installation (engine.ts: the markets of the providers it may not use). */
const standIn = (k: Kit): SyntheticProvider => { const s = new SyntheticProvider(k.market, { only: k.market.denied }); s.seedHistory(k.clock.now()); s.tick(k.clock.now()); return s }
const buy = (k: Kit, eid: string) => ownerOrder(k, { userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-crypto', economicId: eid, params: { instrumentId: BTC, side: 'buy', type: 'market', purpose: 'manual', maxSlippageBps: 200, amount: '1000000' } as never })
const held = (k: Kit): string => k.db.get<{ t: string }>('SELECT b.amount_text t FROM balances b JOIN accounts a ON a.id = b.account_id WHERE a.user_id = ? AND a.code = ?', k.userId, `pos:${BTC}`)?.t ?? '0'
const fills = (k: Kit): { provider?: string; asks?: { price: string }[] }[] => k.db.all<{ b: string | null }>('SELECT s.body_json b FROM pv_fills f LEFT JOIN snapshots s ON s.id = f.snapshot_id WHERE f.user_id = ? ORDER BY f.ts', k.userId).map((r) => JSON.parse(r.b ?? '{}') as { provider?: string; asks?: { price: string }[] })
const storedOf = (k: Kit, provider: string): number => k.db.get<{ n: number }>('SELECT COUNT(*) n FROM snapshots WHERE LOWER(body_json) LIKE LOWER(?)', `%"provider":"${provider}"%`)!.n
const starts = (k: Kit, env: Record<string, string>): string => { try { declareDeployment(k.db, 'engine', env, () => undefined); return 'starts' } catch (e) { return `refused: ${(e as Error).message.slice(0, 900)}` } }
/** The desk's own record of the household's one order in a test, with the action it belongs to (so a purchase that did not fill says why). */
const order = (k: Kit, eid: string): { state: string; reject_reason: string | null; meta_json: string; action: string } | undefined => {
  const o = k.db.get<{ state: string; reject_reason: string | null; meta_json: string }>('SELECT state, reject_reason, meta_json FROM pv_orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 1', k.userId)
  const a = k.db.get<{ state: string; error: string | null }>('SELECT state, error FROM actions WHERE economic_id = ?', eid)
  return o ? { ...o, action: `${a?.state}: ${a?.error ?? ''}` } : undefined
}
const realQuotes = (k: Kit, mid: number): void => { for (const [t, p] of [['bid', mid - 50], ['ask', mid + 50]] as const) k.market.update({ instrumentId: BTC, type: t, price: String(p), sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'coindcx' }) }

describe('a public installation that may not use CoinDCX (RISK-046)', () => {
  it('(a) the stand-in\'s book has aged past 1.5 s: the practice buy fills from the stand-in, no request is made, and the installation starts again', async () => {
    const k = installation(PUBLIC)
    expect(k.market.allows('coindcx')).toBe(false)
    standIn(k)
    expect(k.market.book(BTC)?.provider).toBe('synthetic')
    k.clock.advance(2000)
    expect(k.clock.now() - k.market.book(BTC)!.recvTs, 'the cached stand-in book is older than the desk\'s 1.5 s').toBeGreaterThan(1500)
    buy(k, 'pub-buy'); await settle(k, 4)
    expect(held(k), `the practice purchase filled (${JSON.stringify(order(k, 'pub-buy'))})`).not.toBe('0')
    expect(fills(k).map((f) => f.provider)).toEqual(fills(k).map(() => 'synthetic'))
    expect(fills(k).length).toBeGreaterThan(0)
    expect(storedOf(k, 'coindcx')).toBe(0)
    expect(requests(), 'no request to any provider').toEqual([])
    expect(starts(k, PUBLIC)).toBe('starts')
  }, 60_000)

  it('the engine and the API build their desks with that wiring', () => {
    for (const f of ['engine.ts', 'api.ts']) expect(readFileSync(new URL(`./${f}`, import.meta.url), 'utf8'), f).toMatch(/venues: buildVenues\([^\n]*, bookFetcher\(cfg\.presentation/)
  })

  it('a desk built without that wiring (the default fetch: what the image ran) makes no request, never fills at the denied book, and fills from the stand-in when it is fresh', async () => {
    const k = installation(PUBLIC, 'default')
    const gen = standIn(k)
    k.clock.advance(2000)
    buy(k, 'pub-buy'); await settle(k, 2)
    expect(requests(), 'no request to any provider').toEqual([])
    expect(held(k), 'nothing was bought at a denied book').toBe('0')
    expect(JSON.parse(order(k, 'pub-buy')!.meta_json).lastNote, 'a waiting order says why in plain words, with no provider\'s name').toBe(WAITING_FOR_A_BOOK_IT_MAY_USE)
    expect(WAITING_FOR_A_BOOK_IT_MAY_USE).not.toMatch(/coindcx/i)
    expect(k.db.get<{ r: string }>("SELECT result_json r FROM actions WHERE economic_id = 'pub-buy'")!.r, 'and the person\'s own record of the order carries it').toContain(WAITING_FOR_A_BOOK_IT_MAY_USE)
    gen.tick(k.clock.now()) // the stand-in's next price: its book is fresh in the store
    await settle(k, 3)
    expect(held(k)).not.toBe('0')
    expect(fills(k).map((f) => f.provider)).toEqual(fills(k).map(() => 'synthetic'))
    expect(storedOf(k, 'coindcx')).toBe(0)
    expect(requests()).toEqual([])
    expect(starts(k, PUBLIC)).toBe('starts')
  }, 60_000)

  it('the fetch itself refuses before the network: the order book, the venue\'s rules and the clock check', async () => {
    const k = installation(PUBLIC)
    await expect(fetchCoindcxBook(k.market, k.inst(BTC))).rejects.toThrow(/this installation may not use coindcx/)
    await expect(refreshCoindcxRules(k.db, [k.inst(BTC)], k.clock.now())).rejects.toThrow(/this installation may not use coindcx/)
    await expect(checkClock(k.db, k.clock)).rejects.toThrow(/this installation may not use binance/)
    expect(k.market.book(BTC)).toBeUndefined()
    expect(requests()).toEqual([])
  })

  it('a desk handed a denied provider\'s book by its fetcher neither prices a preview nor fills at it, and nothing of it is stored', async () => {
    const k = installation(PUBLIC)
    const theirs = async (_m: Market, i: Instrument): Promise<Book> => ({ instrumentId: i.id, bids: [{ price: '6220000', qty: '0.5' }], asks: [{ price: '6220100', qty: '0.5' }], sourceTs: k.clock.now(), recvTs: k.clock.now(), provider: 'coindcx' })
    k.venues.crypto = new PaperCryptoVenue(k.db, k.market, k.clock, theirs)
    standIn(k); k.clock.advance(2000)
    await expect(k.venues.crypto.book(k.inst(BTC))).rejects.toThrow(/this installation may not use coindcx/)
    buy(k, 'pub-buy'); await settle(k, 4)
    expect(held(k)).toBe('0'); expect(fills(k)).toEqual([])
    expect(storedOf(k, 'coindcx')).toBe(0)
    expect(JSON.parse(order(k, 'pub-buy')!.meta_json).lastNote).toBe(WAITING_FOR_A_BOOK_IT_MAY_USE)
    k.clock.advance(31_000); await settle(k, 2) // a market order that can get no book it may use is refused, in words, and its money released
    expect(order(k, 'pub-buy')).toMatchObject({ state: 'rejected', reject_reason: 'No fresh order book could be obtained; the order was not filled on stale prices.' })
    expect(held(k)).toBe('0')
    expect(starts(k, PUBLIC)).toBe('starts')
  }, 60_000)

  it('a poller or a stream of a denied provider, however it came to be built, contacts nobody', async () => {
    const k = installation(PUBLIC)
    let sockets = 0
    vi.stubGlobal('WebSocket', class { constructor() { sockets++ } close(): void { /* nothing */ } })
    const poller = new CoindcxPoller(k.market, [k.inst(BTC)]), stream = new BinanceStream(k.market, ['BTCUSDT'])
    poller.start(); stream.start()
    await new Promise((r) => setTimeout(r, 20))
    poller.stop(); stream.stop()
    expect(requests()).toEqual([]); expect(sockets).toBe(0)
  })
})

describe('where CoinDCX may be used, nothing changes (the control)', () => {
  it('(b) the owner\'s own local review: the desk fetches the provider\'s book as before and fills at it', async () => {
    const k = installation({})
    expect(k.market.allows('coindcx')).toBe(true)
    k.btc(6_220_050); k.clock.advance(2000) // the kit's own book has aged past 1.5 s, so the desk asks its fetcher
    buy(k, 'local-buy'); await settle(k, 4)
    expect(requests().length).toBeGreaterThan(0)
    expect([...new Set(requests())]).toEqual([BOOK_URL])
    expect(held(k), JSON.stringify(order(k, 'local-buy'))).not.toBe('0')
    expect(fills(k)[0]).toMatchObject({ provider: 'coindcx', asks: [{ price: '6220100' }, { price: '6221100' }] })
  }, 60_000)

  it('(b) the owner\'s own local review: the fetch, the rules, the clock check, a poller and a stream ask their providers as before', async () => {
    const k = installation({})
    const b = await fetchCoindcxBook(k.market, k.inst(BTC))
    expect(b).toMatchObject({ provider: 'coindcx', instrumentId: BTC, bids: [{ price: '6220000', qty: '0.5' }, { price: '6219000', qty: '1' }] })
    expect(k.market.book(BTC)).toEqual(b)
    expect(requests()).toEqual([BOOK_URL])
    vi.mocked(globalThis.fetch).mockImplementation(async () => new Response(JSON.stringify([{ symbol: 'BTCINR', step: 0.00001, min_notional: 100, max_quantity_market: 5, base_currency_precision: 5, status: 'active' }]), { status: 200 }))
    expect(await refreshCoindcxRules(k.db, [k.inst(BTC)], k.clock.now())).toBe(1)
    vi.mocked(globalThis.fetch).mockImplementation(async () => new Response(JSON.stringify({ serverTime: k.clock.now() }), { status: 200 }))
    await checkClock(k.db, k.clock)
    expect(requests().slice(1, 3)).toEqual(['https://api.coindcx.com/exchange/v1/markets_details', 'https://data-api.binance.vision/api/v3/time'])
    let sockets = 0
    vi.stubGlobal('WebSocket', class { constructor() { sockets++ } close(): void { /* nothing */ } })
    vi.mocked(globalThis.fetch).mockClear(); vi.mocked(globalThis.fetch).mockImplementation(async () => new Response('[]', { status: 200 }))
    const poller = new CoindcxPoller(k.market, [k.inst(BTC)]), stream = new BinanceStream(k.market, ['BTCUSDT'])
    poller.start(); stream.start()
    await new Promise((r) => setTimeout(r, 20))
    poller.stop(); stream.stop()
    expect(requests()[0]).toBe('https://api.coindcx.com/exchange/ticker'); expect(sockets).toBe(1)
  })

  it('(b) a public installation with CoinDCX\'s permission recorded: the fetch is made, the desk fills at the provider\'s book, and the installation starts again', async () => {
    const k = installation(PERMITTED)
    expect(k.market.allows('coindcx')).toBe(true)
    expect((await bookFetcher(false)(k.market, k.inst(BTC))).provider).toBe('coindcx')
    expect(requests()).toEqual([BOOK_URL])
    realQuotes(k, 6_220_050); k.clock.advance(2000)
    buy(k, 'permitted-buy'); await settle(k, 4)
    expect([...new Set(requests())]).toEqual([BOOK_URL])
    expect(requests().length).toBeGreaterThan(1)
    expect(held(k), JSON.stringify(order(k, 'permitted-buy'))).not.toBe('0')
    expect(fills(k)[0]).toMatchObject({ provider: 'coindcx', asks: [{ price: '6220100' }, { price: '6221100' }] })
    k.market.flush()
    expect(starts(k, PERMITTED)).toBe('starts')
    expect(starts(k, PUBLIC), 'and the refusal stands: without the permission this holding stops a public start').toMatch(/^refused: .*1 household holds 1 instrument/)
  }, 60_000)
})
