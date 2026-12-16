/**
 * R15-L1 (the lead's finding at the merge of the Indian limit orders, 28 Nov 2026; High): resting orders and the protection floor.
 *
 * The engine decides an order once, when it is placed: the worst case after THIS order must stay at or above the floor
 * (policy.ts, worst-case-stays-above-floor). An order that then rests is invisible to that check for whatever comes next
 * (the money set aside for it is still counted as bank money), and nothing checks the floor again when it fills. So two
 * resting buys that each fit the room above the floor, and together do not, both rest and both fill, and the household
 * ends below its floor without ever having been shown that and approving it.
 *
 * Hand figures (the test kit's household on Wed 18 Nov 2026, 10:30 IST): bank 8,00,000.00; worst case 6,50,000.00; floor
 * 5,00,000.00, so the room is 1,50,000.00. NIFTYBEES's limit is a 25% fall. One buy of 3,05,000.00 puts 76,250.00 at risk
 * (it fits); two put 1,52,500.00 at risk (2,500.00 too much). Both together take 6,10,000.00 of the bank's 8,00,000.00 and
 * leave 1,90,000.00, above what must stay for what is due, so the liquidity rule does not stop the second one.
 *
 * These tests state the outcome, not the mechanism (D-236 gives the rule). They FAIL until it is built. The fix lane does
 * not edit this file.
 */
import { describe, expect, it } from 'vitest'
import { istInstant } from './core.ts'
import { getAction, stepAllActions } from './execute.ts'
import { getProfile } from './household.ts'
import { atRiskUnderLimit } from './policy.ts'
import { type Kit, makeKit } from './testkit.ts'
import type { OrderParams } from './types.ts'
import { limitFor, worstCase } from './valuation.ts'

const ETF = 'xchg:NIFTYBEES'
const SIZE = 30_500_000n // Rs 3,05,000.00 in paise
const px = (k: Kit, bid: string, ask: string): void => { k.quote(ETF, 'bid', bid); k.quote(ETF, 'ask', ask) }
const pass = async (k: Kit): Promise<void> => { await stepAllActions(k.ctx); await k.venues.exchange!.tick(); await k.venues.debt!.tick(); await stepAllActions(k.ctx); k.clock.advance(1000) }
const worst = (k: Kit) => { const w = worstCase(k.db, k.ctx.market, k.userId, k.clock.now(), undefined, getProfile(k.db, k.userId)); return { gHat: BigInt(w.gHat), line: BigInt(w.line) } }
// R17 (the floor lane, P8): signed knowingly for the second floor figure (the worst case less the ₹1,20,000 of instalments due after the
// next 30 days, below which one ₹3,05,000 buy already goes), so the first check, which is this finding's, is exercised as written
const restingBuy = (k: Kit, eid: string) => k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: k.inst(ETF).venue, economicId: eid,
  params: { type: 'limit', purpose: 'manual', instrumentId: ETF, side: 'buy', amount: String(SIZE), limitPrice: '95.00', validity: { kind: 'gtc' } } as OrderParams }, { acknowledged: { belowFloorWithLaterDues: true } })

describe('R15-L1: resting orders and the protection floor', () => {
  it('the figures of this household are the hand figures above (if this fails, the kit changed and the cases below prove nothing)', () => {
    const k = makeKit({ start: istInstant('2026-11-18', '10:30') }); px(k, '99.95', '100.00')
    const w = worst(k), fall = limitFor(k.db, k.inst(ETF)).fall
    expect(w.gHat - w.line).toBe(15_000_000n)
    expect(atRiskUnderLimit(SIZE, fall)).toBe(7_625_000n)
    expect(2n * atRiskUnderLimit(SIZE, fall)).toBeGreaterThan(w.gHat - w.line)
  })

  it('FINDING R15-L1 (High): two resting buys that each fit the room above the floor, and together do not, never take the household below its floor unseen', async () => {
    const k = makeKit({ start: istInstant('2026-11-18', '10:30') }); px(k, '99.95', '100.00')
    const a1 = restingBuy(k, 'l1-a'); await pass(k)
    const a2 = restingBuy(k, 'l1-b'); await pass(k)
    expect(getAction(k.db, a1.id)!.state).toBe('working') // the first fits, and rests above the market
    px(k, '94.90', '95.00'); for (let i = 0; i < 40; i++) await pass(k) // the price reaches both limits
    const w = worst(k)
    // whatever the mechanism (the second refused when placed, or held at its fill with the reason), the floor holds: the owner
    // approved each order as one that stays above the floor, and was never shown one that goes below it
    expect(w.gHat, `worst case ${w.gHat} against floor ${w.line} after the fills; second order ended ${getAction(k.db, a2.id)!.state}`).toBeGreaterThanOrEqual(w.line)
  }, 120_000)

  it('FINDING R15-L1: while a buy rests, the worst case every later decision reads already counts it', async () => {
    const k = makeKit({ start: istInstant('2026-11-18', '10:30') }); px(k, '99.95', '100.00')
    const before = worst(k)
    const a1 = restingBuy(k, 'l1-c'); await pass(k)
    expect(getAction(k.db, a1.id)!.state).toBe('working')
    const resting = worst(k)
    // the order may fill at any moment for up to its signed amount: the figure the floor is measured against cannot read as if it did not exist
    expect(before.gHat - resting.gHat).toBeGreaterThanOrEqual(atRiskUnderLimit(SIZE, limitFor(k.db, k.inst(ETF)).fall))
  }, 60_000)
})
