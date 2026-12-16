/**
 * D-252 over every desk that books fills (R15): a public start judges the fills behind the PRESENT holding. For fund units (allotment at a NAV), a US desk fill and a China and
 * Hong Kong desk fill: a holding priced wholly by the generator starts; the same holding relabelled as priced by a provider this installation may not use is refused. And the
 * two hardenings of the walk: a running quantity that goes below nil at any step is not trusted (the whole history is judged), and fills with the same timestamp keep their rowid order.
 */
import { describe, expect, it } from 'vitest'
import { CnhkDesk } from './cn-hk-desk.ts'
import { CNHK_PROVIDER, type CnhkQuote, type PriceFeed } from './cn-hk-prices.ts'
import { declareDeployment } from './deployment.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import { istInstant } from './core.ts'
import { SyntheticProvider } from './synthetic.ts'
import { FINNHUB, FinnhubProvider } from './us-prices.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import { ownerOrder } from './us-test-helpers.ts'
import { LISTINGS } from '../shared/cnhk/identity.ts'
import { parsePx } from '../shared/cnhk/market-rules.ts'
import { ZONE } from '../shared/cnhk/calendar.ts'
import { zonedInstant } from '../shared/zone.ts'

const PUBLIC = { QED_PUBLIC_ORIGIN: 'https://qed.example.test' }
const starts = (k: Kit): string => { try { declareDeployment(k.db, 'engine', PUBLIC, () => undefined); return 'starts' } catch (e) { return `refused: ${(e as Error).message}` } }
const REFUSED = /^refused: .*1 household holds 1 instrument whose market it may not show/
const relabel = (k: Kit, provider: string): void => { k.db.run("UPDATE snapshots SET body_json = json_set(body_json, '$.provider', ?, '$.source', ?)", provider, provider) }
const purge = (k: Kit): void => { k.market.flush(); for (const t of ['quotes', 'quote_history', 'daily_values']) k.db.run(`DELETE FROM ${t}`) }

describe('fund units: an allotment at a NAV', () => {
  async function fundHolding(k: Kit): Promise<void> {
    k.nav('amfi:120716', '2026-11-17', '178.8713')
    ownerOrder(k, { userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-mf', economicId: 'f1', params: { instrumentId: 'amfi:120716', side: 'buy', type: 'nav', amount: '500000', purpose: 'manual' } as never })
    await settle(k, 4); k.clock.advance(12 * 3600_000); k.nav('amfi:120716', '2026-11-18', '180.0000'); await settle(k, 4)
    expect(k.db.get<{ n: number }>("SELECT COUNT(*) n FROM pv_fills WHERE instrument_id = 'amfi:120716'")!.n).toBeGreaterThan(0)
  }
  it('must start when the NAV was the stand-in\'s; must refuse when AMFI\'s', async () => {
    const k = makeKit(); await fundHolding(k); purge(k)
    relabel(k, 'synthetic'); expect(starts(k)).toBe('starts')
    relabel(k, 'amfi'); expect(starts(k)).toMatch(REFUSED)
  }, 60_000)
})

describe('a US desk fill', () => {
  const px = (k: Kit): void => { for (const [t, p] of [['bid', '500.00'], ['ask', '500.05']] as const) k.market.update({ instrumentId: 'xus:SPY', type: t, price: p, sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'synthetic-markets' }) }
  async function usHolding(): Promise<Kit> {
    const k = makeKit({ start: Date.parse('2026-11-23T16:00:00Z') }); px(k)
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount: '2000.00', fixed: 'buy' }); approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now()); convertApproved(k.ctx, k.userId, q.approvalId)
    // R17 (P8): signed knowingly that, counting the example household's ₹1,20,000 of instalments due after the next 30 days, the purchase goes below its floor (the sheet now asks it of a US purchase this size); the first floor check and every other check are as they were
    k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-us-exchange', economicId: 'u1', params: { instrumentId: 'xus:SPY', side: 'buy', type: 'market', currency: 'USD', purpose: 'manual', amount: '120000' } as never }, { acknowledged: { belowFloorWithLaterDues: true } })
    await settle(k, 4)
    expect(k.db.get<{ n: number }>("SELECT COUNT(*) n FROM pv_fills WHERE instrument_id = 'xus:SPY'")!.n).toBe(1)
    return k
  }
  it('must start when generated here; must refuse when priced by a provider it may not use', async () => {
    const k = await usHolding(); purge(k)
    expect(starts(k)).toBe('starts') // synthetic-markets
    relabel(k, 'finnhub'); expect(starts(k)).toMatch(REFUSED) // observed prices, not permitted here
  }, 60_000)
  /** The desk records the provider of the price it fills at: a book from a REAL provider (a fake fetch, no network), the provider read back from the fill's own snapshot. */
  it('fills against an observed (Finnhub) price record that provider in the fill\'s own snapshot, so a public start refuses it without any relabelling', async () => {
    const k = makeKit({ start: Date.parse('2026-11-23T16:00:00Z') })
    const fake = async (_url: string) => ({ ok: true, status: 200, json: async () => ({ c: 500.0, t: Math.floor(k.clock.now() / 1000) - 5 }) })
    expect(await new FinnhubProvider(k.market, 'KEY', { fetch: fake }).poll()).toBeGreaterThan(0)
    expect(k.market.get('xus:SPY', 'ask')!.provider).toBe(FINNHUB)
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount: '2000.00', fixed: 'buy' }); approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now()); convertApproved(k.ctx, k.userId, q.approvalId)
    k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-us-exchange', economicId: 'u2', params: { instrumentId: 'xus:SPY', side: 'buy', type: 'market', currency: 'USD', purpose: 'manual', amount: '120000' } as never }, { acknowledged: { belowFloorWithLaterDues: true } }) // R17 (P8): as above
    await settle(k, 4)
    const fill = k.db.get<{ body: string }>("SELECT s.body_json body FROM pv_fills f JOIN snapshots s ON s.id = f.snapshot_id WHERE f.instrument_id = 'xus:SPY'")
    expect(fill).toBeDefined()
    expect(JSON.parse(fill!.body).provider).toBe(FINNHUB)
    purge(k)
    expect(starts(k)).toMatch(REFUSED)
  }, 60_000)
})

describe('a China and Hong Kong desk fill', () => {
  const at = (date: string, t: string): number => zonedInstant(date, t, ZONE)
  class Feed implements PriceFeed {
    q = new Map<string, { bid: string; ask: string; prev: string }>()
    readonly now: () => number
    constructor(now: () => number) { this.now = now }
    held(): boolean { return false }
    quote(id: string, now: number): CnhkQuote | null { const x = this.q.get(id); if (!x) return null; return { listingId: id, bid: parsePx(x.bid)!, ask: parsePx(x.ask)!, last: parsePx(x.ask)!, prevClose: parsePx(x.prev)!, bidSize: 1_000_000n, askSize: 1_000_000n, provider: CNHK_PROVIDER, sourceTs: now, recvTs: now } }
  }
  it('must start when its prices are generated here; must refuse when priced by a provider it may not use', async () => {
    const k = makeKit({ start: at('2026-11-30', '10:00'), profile: { line: 3_000_000 } })
    const feed = new Feed(() => k.clock.now()); const desk = new CnhkDesk(k.db, k.clock, k.market, feed)
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'HKD', amount: '15000.00', fixed: 'buy' }); approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now()); convertApproved(k.ctx, k.userId, q.approvalId)
    const l = LISTINGS.find((x) => x.code === '2800')!
    feed.q.set(l.id, { bid: '24.98', ask: '25.02', prev: '25.00' })
    const s = desk.prepare(k.userId, { route: 'hk-direct', listingId: l.id, side: 'buy', type: 'limit', qty: '500', limitPrice: '25.02' })
    approveWithPasskey(k.db, k.userId, s.approval!.id, k.clock.now()); desk.place(k.userId, s.approval!.id); await desk.tick()
    expect(k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM pv_fills WHERE instrument_id = ?`, l.instrumentId)!.n).toBe(1)
    purge(k)
    expect(starts(k)).toBe('starts') // synthetic-cnhk
    relabel(k, 'coindcx'); expect(starts(k)).toMatch(REFUSED)
  }, 60_000)
  it('fills against a feed whose provider is a real one record that provider in the fill\'s own snapshot, so a public start refuses it without any relabelling', async () => {
    const k = makeKit({ start: at('2026-11-30', '10:00'), profile: { line: 3_000_000 } })
    class RealFeed extends Feed { override quote(id: string, now: number): CnhkQuote | null { const x = super.quote(id, now); return x ? { ...x, provider: 'finnhub' } : null } }
    const feed = new RealFeed(() => k.clock.now()); const desk = new CnhkDesk(k.db, k.clock, k.market, feed)
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'HKD', amount: '15000.00', fixed: 'buy' }); approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now()); convertApproved(k.ctx, k.userId, q.approvalId)
    const l = LISTINGS.find((x) => x.code === '2800')!
    feed.q.set(l.id, { bid: '24.98', ask: '25.02', prev: '25.00' })
    const s = desk.prepare(k.userId, { route: 'hk-direct', listingId: l.id, side: 'buy', type: 'limit', qty: '500', limitPrice: '25.02' })
    approveWithPasskey(k.db, k.userId, s.approval!.id, k.clock.now()); desk.place(k.userId, s.approval!.id); await desk.tick()
    const fill = k.db.get<{ body: string }>('SELECT s.body_json body FROM pv_fills f JOIN snapshots s ON s.id = f.snapshot_id WHERE f.instrument_id = ?', l.instrumentId)
    expect(fill).toBeDefined()
    expect(JSON.parse(fill!.body).provider).toBe('finnhub')
    purge(k)
    expect(starts(k)).toMatch(REFUSED)
  }, 60_000)
})

describe('the walk over the fills', () => {
  const BTC = 'coindcx:BTCINR'
  const order = (k: Kit, eid: string, side: 'buy' | 'sell', rest: Record<string, string>) => ownerOrder(k, { userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-crypto', economicId: eid, params: { instrumentId: BTC, side, type: 'market', purpose: 'manual', maxSlippageBps: 100, ...rest } as never })
  const real = (k: Kit, bid: string, ask: string): void => { k.market.setBook({ instrumentId: BTC, bids: [{ price: bid, qty: '0.5' }], asks: [{ price: ask, qty: '0.5' }], sourceTs: k.clock.now(), recvTs: k.clock.now(), provider: 'coindcx' } as never); for (const [t, p] of [['bid', bid], ['ask', ask]] as const) k.market.update({ instrumentId: BTC, type: t, price: p, sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'coindcx' } as never) }
  const units = (k: Kit): string => k.db.get<{ t: string }>("SELECT b.amount_text t FROM balances b JOIN accounts a ON a.id = b.account_id WHERE a.code = 'pos:coindcx:BTCINR'")?.t ?? '0'
  /** real buy, real sale (closed), then a buy at the stand-in's price; the stored prices removed. */
  async function world(): Promise<Kit> {
    const k = makeKit(); real(k, '6543200', '6543210')
    order(k, 'a', 'buy', { amount: '1000000' }); await settle(k, 4)
    k.clock.advance(60_000); real(k, '6612340', '6612350'); order(k, 'b', 'sell', { qty: units(k) }); await settle(k, 4)
    const s = new SyntheticProvider(k.market, { only: new Set(['coindcx']) }); s.seedHistory(k.clock.now()); k.clock.advance(60_000); s.tick(k.clock.now())
    order(k, 'c', 'buy', { amount: '1000000' }); await settle(k, 4)
    purge(k); return k
  }
  it('fills with the same timestamp keep their rowid order, so closed dealings still count for nothing', async () => {
    const k = await world()
    k.db.run('UPDATE pv_fills SET ts = 1700000000000') // all three at one instant: only the rowid says which came first
    expect(starts(k)).toBe('starts')
  }, 90_000)
  it('a running quantity that goes below nil at any step is not trusted: the whole history is judged, though the final quantity adds up', async () => {
    const k = await world()
    expect(starts(k)).toBe('starts')
    // move the sale before the real purchase: -q, then +q (back to nil), then +q2: the total still equals the balance, but it dipped below nil
    const [buy1, sell] = k.db.all<{ id: string; ts: number }>("SELECT id, ts FROM pv_fills ORDER BY ts, rowid LIMIT 2")
    k.db.run('UPDATE pv_fills SET ts = ? WHERE id = ?', buy1!.ts, sell!.id); k.db.run('UPDATE pv_fills SET ts = ? WHERE id = ?', sell!.ts, buy1!.id)
    expect(starts(k)).toMatch(REFUSED)
  }, 90_000)
})
