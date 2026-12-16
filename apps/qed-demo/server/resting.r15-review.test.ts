/**
 * R15 FIN-A, independent of the lead's R15-L1 test: resting orders and the protection floor on the other paths. Same-model-family
 * reviewer, not an external audit. Each test states the outcome (the floor holds, or the owner was shown and accepted going below it),
 * not the mechanism. Hand figures in the comments. A failing test is a finding, kept failing. All inputs are SYNTHETIC.
 *
 * The kit's household (Wed 18 Nov 2026): bank 8,00,000.00, worst case 6,50,000.00, floor 5,00,000.00: room 1,50,000.00.
 * NIFTYBEES's limit is a 25% fall, so a buy of B puts B/4 at risk.
 */
import { describe, expect, it } from 'vitest'
import { maxOrder } from './capacity.ts'
import { istInstant } from './core.ts'
import { getAction, stepAllActions } from './execute.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import { getProfile } from './household.ts'
import { available, balance } from './ledger.ts'
import { staysLiquid } from './liquidity.ts'
import { atRiskUnderLimit } from './policy.ts'
import { securityCosts } from './securities.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import type { OrderParams } from './types.ts'
import { countedUsd } from './us-money.ts'
import { confirmPrepared } from './us-test-helpers.ts'
import { worstCase } from './valuation.ts'

const ETF = 'xchg:NIFTYBEES'
const px = (k: Kit, bid: string, ask: string): void => { k.quote(ETF, 'bid', bid); k.quote(ETF, 'ask', ask) }
const pass = async (k: Kit): Promise<void> => { await stepAllActions(k.ctx); await k.venues.exchange!.tick(); await k.venues.usExchange?.tick(); await stepAllActions(k.ctx); k.clock.advance(1000) }
const worst = (k: Kit) => { const w = worstCase(k.db, k.ctx.market, k.userId, k.clock.now(), undefined, getProfile(k.db, k.userId)); return { gHat: BigInt(w.gHat), line: BigInt(w.line) } }
// R17 (the floor lane, P8): this file is about the first floor check with orders resting. Every owner purchase here is signed knowingly for
// the second (the worst case less the example household's ₹1,20,000 of instalments due after the next 30 days), which a purchase of more
// than ₹1,20,000 of an index fund goes below; without it each would be refused when placed, and these tests would pass on nothing resting.
const KNOWING = { acknowledged: { belowFloorWithLaterDues: true as const } }
const buy = (k: Kit, eid: string, amount: bigint, extra: Partial<OrderParams> = {}) => k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: k.inst(ETF).venue, economicId: eid, params: { type: 'limit', purpose: 'manual', instrumentId: ETF, side: 'buy', amount: String(amount), limitPrice: '95.00', validity: { kind: 'gtc' }, ...extra } as OrderParams }, KNOWING)

describe('Indian exchange: other actions after a resting buy (L1 class)', () => {
  it('a resting buy of 3,05,000.00 (76,250.00 at risk) then a market buy of 3,00,000.00 (75,000.00 at risk): 1,51,250.00 > room 1,50,000.00, so the floor must hold', async () => {
    const k = makeKit({ start: istInstant('2026-11-18', '10:30') }); px(k, '99.95', '100.00')
    buy(k, 'r1', 30_500_000n); await pass(k)
    k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: k.inst(ETF).venue, economicId: 'm1', params: { type: 'market', purpose: 'manual', instrumentId: ETF, side: 'buy', amount: '30000000', maxSlippageBps: 100 } as OrderParams }, KNOWING)
    await pass(k); await pass(k)
    px(k, '94.90', '95.00'); for (let i = 0; i < 40; i++) await pass(k)
    const w = worst(k)
    expect(w.gHat, `worst ${w.gHat} against floor ${w.line}`).toBeGreaterThanOrEqual(w.line)
  }, 120_000)
  it('a market fall between placement and fill: a resting buy that fitted is not filled once the fall has used the room', async () => {
    // hold 2,00,000.00 of NIFTYBEES (worst counts 1,50,000.00); room set to 1,00,000.00; a resting buy of 2,00,000.00 at 30.00
    // (50,000.00 at risk) fits; the price falls 70% (100 to 30): the holding's worst-case figure falls by 1,05,000.00, more than the
    // room, so the household is below its floor before the buy fills; filling it then adds 50,000.00 more at risk
    const k = makeKit({ start: istInstant('2026-11-18', '10:30'), profile: { line: 30_000_000 } }); px(k, '99.95', '100.00')
    k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: k.inst(ETF).venue, economicId: 'h1', params: { type: 'market', purpose: 'manual', instrumentId: ETF, side: 'buy', amount: '20000000', maxSlippageBps: 100 } as OrderParams }, KNOWING)
    for (let i = 0; i < 6; i++) await pass(k)
    // set the floor so that the room is 1,00,000.00 now (the household's own floor, as the owner could set it)
    const line = worst(k).gHat - 10_000_000n
    k.db.run(`UPDATE users SET profile_json = json_set(profile_json, '$.line', CAST(? AS BIGINT)) WHERE id = ?`, Number(line), k.userId)
    expect(worst(k).gHat - worst(k).line).toBe(10_000_000n)
    buy(k, 'r2', 20_000_000n, { limitPrice: '30.00' }); await pass(k) // 50,000.00 at risk: fits
    expect(getAction(k.db, k.db.get<{ id: string }>("SELECT id FROM actions WHERE economic_id = 'r2'")!.id)!.state).toBe('working') // it fitted and rests
    px(k, '29.95', '30.00'); for (let i = 0; i < 40; i++) await pass(k)
    expect(worst(k).gHat).toBeLessThan(worst(k).line) // the fall alone took it below
    const filled = k.db.get<{ n: number }>("SELECT COUNT(*) n FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.client_ref = 'r2'")!.n
    expect(filled, 'the resting buy filled into a floor already breached').toBe(0)
  }, 120_000)
  it('the capacity line while a buy rests counts that buy: no more than (1,50,000.00 - 76,250.00) x 4 = 2,95,000.00 more', async () => {
    const k = makeKit({ start: istInstant('2026-11-18', '10:30') }); px(k, '99.95', '100.00')
    buy(k, 'r3', 30_500_000n); await pass(k)
    const c = BigInt((await maxOrder(k.ctx, k.userId, ETF, 'buy', k.clock.now())).max)
    expect(c).toBeLessThanOrEqual(29_500_000n)
  }, 60_000)
  it('what must stay (stays-liquid) has no blind spot: the money set aside for a resting buy is not available to the next check', async () => {
    const k = makeKit({ start: istInstant('2026-11-18', '10:30') }); px(k, '99.95', '100.00')
    buy(k, 'r4', 30_500_000n); await pass(k)
    expect(available(k.db, k.userId, 'bank')).toBe(balance(k.db, k.userId, 'bank') - 30_500_000n)
    expect(staysLiquid(k.db, k.userId, k.clock.now(), 1).before.available).toBe(Number(available(k.db, k.userId, 'bank')))
  }, 60_000)
})

describe('US desk: two resting buys that each fit the room and together do not', () => {
  it('the floor holds after both fill (US shares count zero, so each buy takes its dollars, at the reference less its measured haircut, off the worst case)', async () => {
    const k = makeKit({ start: Date.parse('2026-11-18T16:00:00Z') })
    const usPx = (b: string, a: string) => { for (const [t, p] of [['bid', b], ['ask', a]] as const) k.market.update({ instrumentId: 'xus:SPY', type: t, price: p, sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'synthetic-markets' }) }
    usPx('500.00', '500.05')
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount: '3000.00', fixed: 'buy' }); confirmPrepared(k, q); convertApproved(k.ctx, k.userId, q.approvalId)
    const room = worst(k).gHat - worst(k).line
    // size each buy so its dollars count for 60% of the room: one fits, two do not
    // each buy is two whole shares at $480 and its $1 commission ($961.00; budget $962.00), so it spends almost all it sets aside
    const cents = 96_200n
    expect(countedUsd(k.ctx.market, k.clock.now(), 96_100n, 'INR').counted).toBeLessThanOrEqual(room) // one fits
    expect(countedUsd(k.ctx.market, k.clock.now(), 96_100n, 'INR').counted * 2n).toBeGreaterThan(room) // two do not
    const usBuy = (eid: string) => k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-us-exchange', economicId: eid, params: { type: 'limit', purpose: 'manual', instrumentId: 'xus:SPY', side: 'buy', amount: String(cents), limitPrice: '480.00', currency: 'USD' } as OrderParams }, KNOWING)
    const a = usBuy('u1'); await pass(k); const b = usBuy('u2'); await pass(k)
    usPx('479.90', '480.00'); for (let i = 0; i < 10; i++) await pass(k)
    const w = worst(k)
    expect(w.gHat, `room ${room}, each buy ${cents} cents; worst ${w.gHat} against floor ${w.line}; ends ${getAction(k.db, a.id)!.state}, ${getAction(k.db, b.id)!.state}`).toBeGreaterThanOrEqual(w.line)
  }, 120_000)
})

describe('Indian limit orders: the charges of an order filled in parts (terms: brokerage "at most ₹20 an order"; depository charge "per security per day")', () => {
  it('FINDING R15-FA-22 (Medium): a ₹1,50,000 sale filled in parts of at most ₹50,000 pays brokerage at most ₹20 and one depository charge, as the terms say', async () => {
    const k = makeKit({ start: istInstant('2026-11-18', '10:30') }); px(k, '99.95', '100.00')
    k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: k.inst(ETF).venue, economicId: 'own', params: { type: 'market', purpose: 'manual', instrumentId: ETF, side: 'buy', amount: '15500000', maxSlippageBps: 100 } as OrderParams }, KNOWING)
    await settle(k, 6)
    k.clock.advance(86_400_000) // next day: the units are settled and free to sell
    px(k, '99.95', '100.00')
    const units = k.db.get<{ q: string }>("SELECT CAST(qty AS TEXT) q FROM pv_fills WHERE user_id = ? AND side = 'buy'", k.userId)!.q
    k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: k.inst(ETF).venue, economicId: 'sell', params: { type: 'limit', purpose: 'manual', instrumentId: ETF, side: 'sell', qty: units, limitPrice: '99.95', validity: { kind: 'gtc' } } as OrderParams }, KNOWING)
    for (let i = 0; i < 20; i++) await pass(k)
    const fills = k.db.all<{ amount: string; fee: string }>("SELECT CAST(amount AS TEXT) amount, CAST(fee AS TEXT) fee FROM pv_fills WHERE user_id = ? AND side = 'sell' ORDER BY rowid", k.userId)
    expect(fills.length).toBeGreaterThan(1) // it did fill in parts
    const gross = fills.reduce((s, f) => s + BigInt(f.amount), 0n), charged = fills.reduce((s, f) => s + BigInt(f.fee), 0n)
    const once = securityCosts(k.db, k.inst(ETF), 'sell', gross)
    // allow one paisa a part for each rounded-up line (5 lines) beyond the one-order figure; brokerage and the depository charge not again
    expect(charged, `${fills.length} parts charged ${charged}; the same sale as one order ${once.fee}`).toBeLessThanOrEqual(once.fee + 5n * BigInt(fills.length))
  }, 120_000)
})

void atRiskUnderLimit

describe('Indian exchange desk: trading holidays (docs/research/lead/20261128-india-holidays-first-hand.md)', () => {
  it('FINDING R15-FA-23 (Medium): on Friday 25 Dec 2026 (Christmas, a trading holiday on both exchanges) the desk is shut, so no order can be told it filled (FAILS today: open)', async () => {
    const { sessionOf } = await import('./securities.ts')
    const k = makeKit({ start: istInstant('2026-12-25', '10:30') })
    expect(sessionOf(k.inst(ETF), istInstant('2026-12-25', '10:30')).open).toBe(false)
  })
  it('and a resting buy does not fill that day', async () => {
    const k = makeKit({ start: istInstant('2026-12-24', '10:30') }); px(k, '99.95', '100.00')
    buy(k, 'x1', 1_000_000n); await pass(k)
    k.clock.advance(istInstant('2026-12-25', '10:30') - k.clock.now()); px(k, '94.90', '95.00')
    for (let i = 0; i < 5; i++) await pass(k)
    expect(k.db.get<{ n: number }>("SELECT COUNT(*) n FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.client_ref = 'x1'")!.n).toBe(0)
  }, 60_000)
})
