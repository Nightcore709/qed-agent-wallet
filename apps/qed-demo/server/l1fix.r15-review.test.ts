/**
 * R15 FIN-A review of the R15-L1 fix (claude/r14 at e2279412): waitingOrders in the worst case, fillBlocker and floorAtFill at every buy
 * fill. Same-model-family reviewer, not an external audit. Each test states the outcome with hand figures; a failing test is a finding,
 * kept failing. All inputs are SYNTHETIC.
 *
 * The kit's household (Wed 18 Nov 2026, 10:30 IST): bank 8,00,000.00, worst case 6,50,000.00, floor 5,00,000.00, room 1,50,000.00.
 * NIFTYBEES and the index fund amfi:120716 each have a 25% limit, so a buy of B is counted as B/4 at risk.
 */
import { describe, expect, it } from 'vitest'
import { istInstant } from './core.ts'
import { getAction, stepAllActions } from './execute.ts'
import { DEFAULT_OPENING, getProfile } from './household.ts'
import { previewAction, submitApprovedAction } from './owner.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import type { OrderParams } from './types.ts'
import { ownerOrder } from './us-test-helpers.ts'
import { worstCase } from './valuation.ts'

const ETF = 'xchg:NIFTYBEES', GOLD = 'xchg:GOLDBEES', FUND = 'amfi:120716'
const px = (k: Kit, id: string, bid: string, ask: string): void => { k.quote(id, 'bid', bid); k.quote(id, 'ask', ask) }
const pass = async (k: Kit): Promise<void> => { await stepAllActions(k.ctx); await k.venues.exchange!.tick(); await stepAllActions(k.ctx); k.clock.advance(1000) }
const worst = (k: Kit) => { const w = worstCase(k.db, k.ctx.market, k.userId, k.clock.now(), undefined, getProfile(k.db, k.userId)); return { gHat: BigInt(w.gHat), line: BigInt(w.line) } }
const order = (k: Kit, eid: string, p: Partial<OrderParams>) => ownerOrder(k, { userId: k.userId, origin: 'owner', kind: 'order', venue: k.inst(p.instrumentId!).venue, economicId: eid, params: { purpose: 'manual', side: 'buy', ...p } as OrderParams })

/**
 * R17 (the floor lane, P8): these tests pin the first floor check on the example household (worst case ₹6,50,000, floor ₹5,00,000, room
 * ₹1,50,000), written before the second check existed. Their households' loans are made small enough that the instalments of 5 December
 * repay them: the worst case is exactly what it was, and nothing falls due after the next 30 days, so the second floor check is the first
 * over again and every edge is the one the test was written for. What must stay in the bank falls (₹1,42,125.56, not ₹1,73,882.01); no
 * test here pins it. The second check at these edges is tested in floor-reserve-claims.r17-floor.test.ts and the property file beside it.
 */
const ENDS_IN_DECEMBER = { ...DEFAULT_OPENING, personalLoan: 900_000, homeLoan: 1_900_000 }
describe('3. charges and the spread at the seam (restated under D-243 (b): the engine refuses, the capacity line offers the largest that fits)', () => {
  // The 6,00,000.00 market buy at 10:30 on 18 Nov, worked from the terms table (registry.ts), not from buyAtRisk:
  //   brokerage min(0.03% x 6,00,000.00 = 180.00, 20.00) = 20.00; exchange charge 0.00307% = 18.42; SEBI 0.0001% = 0.60;
  //   GST 18% of 39.02 = 7.03 (up); stamp duty 0.015% = 90.00; charges 136.05 (no STT on a buy of an ETF)
  //   spread: (6,00,000.00 - 136.05) x (100.00 - 99.95) / 100.00 = 299.931975, up 299.94
  //   after the 25% limit: (6,00,000.00 - 136.05 - 299.94) x 25% = 1,49,891.0025, up 1,49,891.01
  //   at risk 1,50,327.00 against a room of 1,50,000.00: refused, the floor named.
  const up = (n: bigint, d: bigint) => (n + d - 1n) / d
  const charges = 2_000n + up(60_000_000n * 307n, 10_000_000n) + up(60_000_000n, 1_000_000n) + up((2_000n + up(60_000_000n * 307n, 10_000_000n) + up(60_000_000n, 1_000_000n)) * 18n, 100n) + up(60_000_000n * 15n, 100_000n)
  const spread = up((60_000_000n - charges) * 5n, 10_000n)
  const afterLimit = up((60_000_000n - charges - spread) * 25n, 100n)
  it('the hand figures: 136.05 + 299.94 + 1,49,891.01 = 1,50,327.00', () => {
    expect([charges, spread, afterLimit, charges + spread + afterLimit]).toEqual([13_605n, 29_994n, 14_989_101n, 15_032_700n])
  })
  it('the engine refuses that buy, with the floor named', async () => {
    const k = makeKit({ start: istInstant('2026-11-18', '10:30'), profile: { spending: 0 }, opening: ENDS_IN_DECEMBER }); px(k, ETF, '99.95', '100.00')
    const a = order(k, 'exact', { instrumentId: ETF, type: 'market', amount: '60000000', maxSlippageBps: 100 })
    for (let i = 0; i < 4; i++) await pass(k)
    expect(getAction(k.db, a.id)!.state).toBe('blocked')
    expect(String(getAction(k.db, a.id)!.error)).toMatch(/floor/)
  }, 60_000)
  it('the largest order the capacity line offers is accepted and, filled at that moment\'s prices, leaves the worst case at or above the floor; one paisa more is refused', async () => {
    const { maxOrder } = await import('./capacity.ts')
    const k = makeKit({ start: istInstant('2026-11-18', '10:30'), profile: { spending: 0 }, opening: ENDS_IN_DECEMBER }); px(k, ETF, '99.95', '100.00')
    const c = BigInt((await maxOrder(k.ctx, k.userId, ETF, 'buy', k.clock.now())).max)
    expect(c).toBeGreaterThan(0n)
    const p1 = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: ETF, side: 'buy', type: 'market', amount: Number(c + 1n), maxSlippageBps: 100 })
    expect(p1.refusal !== undefined || (JSON.parse(p1.document) as { acknowledged: { belowFloor: boolean } }).acknowledged.belowFloor).toBe(true)
    const a = order(k, 'cap', { instrumentId: ETF, type: 'market', amount: String(c), maxSlippageBps: 100 })
    for (let i = 0; i < 10; i++) { px(k, ETF, '99.95', '100.00'); await pass(k) }
    expect(['done', 'partial']).toContain(getAction(k.db, a.id)!.state)
    const w = worst(k)
    expect(w.gHat, `capacity ${c}; worst ${w.gHat} against floor ${w.line}`).toBeGreaterThanOrEqual(w.line)
  }, 120_000)
})

describe('5. a market fall with a buy resting: it does not fill, says why, and fills once the worst case recovers', () => {
  it('a resting GOLDBEES buy is held while a NIFTYBEES fall has the household below its floor, with the reason, and fills when NIFTYBEES recovers', async () => {
    const k = makeKit({ start: istInstant('2026-11-18', '10:30'), profile: { spending: 0 }, opening: ENDS_IN_DECEMBER }); px(k, ETF, '99.95', '100.00'); px(k, GOLD, '59.95', '60.00')
    order(k, 'hold', { instrumentId: ETF, type: 'market', amount: '40000000', maxSlippageBps: 100 }) // 4,00,000.00 of NIFTYBEES: 1,00,000.00 at risk
    for (let i = 0; i < 20; i++) await pass(k)
    px(k, ETF, '99.95', '100.00'); px(k, GOLD, '59.95', '60.00') // fresh quotes for the placement
    const g = order(k, 'gold', { instrumentId: GOLD, type: 'limit', amount: '8000000', limitPrice: '55.00', validity: { kind: 'gtc' } }) // 80,000.00, under 50,000.00 room
    for (let i = 0; i < 4; i++) await pass(k)
    expect(getAction(k.db, g.id)!.state, String(getAction(k.db, g.id)!.error)).toBe('working')
    px(k, ETF, '79.95', '80.00') // a 20% fall on 4,00,000.00 of units takes 60,000.00 off the worst case: below the floor
    for (let i = 0; i < 6; i++) { px(k, ETF, '79.95', '80.00'); px(k, GOLD, '54.95', '55.00'); await pass(k) }
    expect(worst(k).gHat).toBeLessThan(worst(k).line)
    const filled = () => k.db.get<{ n: number }>("SELECT COUNT(*) n FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.client_ref = 'gold'")!.n
    expect(filled()).toBe(0)
    const note = String(k.db.get<{ m: string }>("SELECT meta_json m FROM pv_orders WHERE client_ref = 'gold'")!.m)
    expect(note).toMatch(/floor/)
    for (let i = 0; i < 6; i++) { px(k, ETF, '99.95', '100.00'); px(k, GOLD, '54.95', '55.00'); await pass(k) }
    expect(filled()).toBeGreaterThan(0)
  }, 120_000)
})

describe('2. the owner\'s acknowledgement: an order approved knowingly below the floor fills past the gate', () => {
  it('Indian exchange: a resting buy of 8,00,000.00 x 3/4 = 6,00,000.00 whose risk (1,50,000.00 + charges) passes the room is approved with the floor acknowledged, rests, and fills', async () => {
    const k = makeKit({ start: istInstant('2026-11-18', '10:30'), profile: { spending: 0 }, opening: ENDS_IN_DECEMBER }); px(k, ETF, '99.95', '100.00')
    const p = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: ETF, side: 'buy', type: 'limit', amount: 64_000_000, limitPrice: '95.00', validity: 'gtc' })
    expect(p.refusal).toBeUndefined()
    expect((JSON.parse(p.document) as { acknowledged: { belowFloor: boolean } }).acknowledged.belowFloor).toBe(true)
    approveWithPasskey(k.db, k.userId, p.approvalId, k.clock.now())
    const a = submitApprovedAction(k.ctx, k.userId, p.approvalId)
    await pass(k)
    expect(getAction(k.db, a.id)!.state).toBe('working')
    px(k, ETF, '94.90', '95.00'); for (let i = 0; i < 30; i++) await pass(k)
    expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.client_ref = ?', getAction(k.db, a.id)!.economic_id)!.n).toBeGreaterThan(0)
  }, 120_000)
})

describe('6. a fund purchase in transit (clear:mf) is the same class as R15-L1: money committed to a risky holding, counted as cash', () => {
  // A fund buy of 3,05,000.00 is decided as 76,250.00 at risk. Its money then waits in clear:mf (the units arrive at the next NAV),
  // which the worst case counts at full value. A market buy of 3,00,000.00 (75,000.00 at risk) decided meanwhile sees the whole room
  // of 1,50,000.00 and passes; once the units arrive both risks are in the worst case: 1,51,250.00 against 1,50,000.00.
  it('FINDING R15-FA-25 (High): a buy decided while a fund purchase is in transit does not take the household below its floor (FAILS today if it does)', async () => {
    const k = makeKit({ start: istInstant('2026-11-18', '10:30'), profile: { spending: 0 }, opening: ENDS_IN_DECEMBER }); px(k, ETF, '99.95', '100.00')
    k.nav(FUND, '2026-11-17', '205.0000')
    const f = order(k, 'fund', { instrumentId: FUND, type: 'nav' as never, amount: '30500000' })
    await pass(k)
    expect(getAction(k.db, f.id)!.state).toBe('working') // in transit at the registrar
    const m = order(k, 'mkt', { instrumentId: ETF, type: 'market', amount: '30000000', maxSlippageBps: 100 })
    for (let i = 0; i < 6; i++) await pass(k)
    k.nav(FUND, '2026-11-18', '205.0000'); k.clock.advance(86_400_000); k.nav(FUND, '2026-11-19', '205.0000'); px(k, ETF, '99.95', '100.00')
    await settle(k, 10)
    const w = worst(k)
    expect(w.gHat, `worst ${w.gHat} against floor ${w.line}; fund ${getAction(k.db, f.id)!.state}, market buy ${getAction(k.db, m.id)!.state}`).toBeGreaterThanOrEqual(w.line)
  }, 120_000)
})

describe('(c) a crypto market buy at the capacity edge, against a book it walks', () => {
  // The estimate takes the spread at the top of the book; a buy that eats into the second level pays more than the ask on part of it,
  // and units are valued at the bid. The fill has no gate. With the order at the largest the capacity line offers, the worst case must
  // still end at or above the floor.
  it('FINDING R15-FA-26 (Medium): the largest crypto buy the capacity line offers, filled through two levels of the book, leaves the worst case at or above the floor (FAILS today: 178.14 below)', async () => {
    const { maxOrder } = await import('./capacity.ts')
    const k = makeKit({ start: istInstant('2026-11-18', '10:30'), profile: { spending: 0 }, opening: ENDS_IN_DECEMBER })
    const thin = () => { k.book('coindcx:BTCINR', [['6499500.00', '0.01']], [['6500500.00', '0.01'], ['6510000.00', '0.05']]); k.quote('coindcx:USDTINR', 'bid', '99.95'); k.quote('coindcx:USDTINR', 'ask', '100.05'); k.quote('binance:BTCUSDT', 'bid', '64994'); k.quote('binance:BTCUSDT', 'ask', '65006') }
    thin()
    const c = BigInt((await maxOrder(k.ctx, k.userId, 'coindcx:BTCINR', 'buy', k.clock.now())).max)
    expect(c).toBeGreaterThan(6_500_500n * 1n) // more than the first level's 0.01 BTC (65,005.00): it walks the book
    const a = order(k, 'btc', { instrumentId: 'coindcx:BTCINR', type: 'market', amount: String(c), maxSlippageBps: 100 })
    for (let i = 0; i < 6; i++) { thin(); await stepAllActions(k.ctx); await k.venues.crypto.tick(); await stepAllActions(k.ctx); k.clock.advance(1000) }
    const w = worst(k)
    expect(w.gHat, `capacity ${c}; ${getAction(k.db, a.id)!.state}; worst ${w.gHat} against floor ${w.line}`).toBeGreaterThanOrEqual(w.line)
  }, 120_000)
})

describe('(b) the in-between states table against the code: proceeds in another currency', () => {
  it('US-dollar sale proceeds (recv:USD) DO count in a rupee household\'s worst case, at the reference less its measured haircut, as every currency\'s proceeds do (D-233 (c), foreign-worst.ts)', async () => {
    const { ensureAccount, post } = await import('./ledger.ts')
    const { ensureCurrencyAccounts } = await import('./fx.ts')
    const k = makeKit({ start: Date.parse('2026-11-18T09:00:00Z') })
    ensureCurrencyAccounts(k.db, k.userId, 'USD')
    ensureAccount(k.db, k.userId, 'recv:USD', 'asset', 'USD', 'US dollars from a sale, on their way', true)
    const before = worstCase(k.db, k.ctx.market, k.userId, k.clock.now()).gHat
    post(k.db, { userId: k.userId, ts: k.clock.now(), kind: 'test', ref: 'p', memo: 'synthetic', lines: [{ account: 'recv:USD', amount: 10_000n }, { account: 'fx:USD', amount: -10_000n }] })
    expect(worstCase(k.db, k.ctx.market, k.userId, k.clock.now()).gHat).toBeGreaterThan(before) // the table above worstCase says "nothing"
  })
})
