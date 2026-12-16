/**
 * R15 FIN-A review of D-246 and the orders lane's FA-22/FA-23 where they meet (claude/r14 at 0e379b76). Same-model-family reviewer,
 * not an external audit. All inputs are SYNTHETIC.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { istInstant } from './core.ts'
import { getAction, stepAllActions } from './execute.ts'
import { getProfile } from './household.ts'
import { securityCosts, securityCostsFor, sessionEndOf, sessionOf } from './securities.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import type { OrderParams } from './types.ts'
import { ownerOrder } from './us-test-helpers.ts'
import { worstCase } from './valuation.ts'

const ETF = 'xchg:NIFTYBEES', FUND = 'amfi:120716'
const worst = (k: Kit) => { const w = worstCase(k.db, k.ctx.market, k.userId, k.clock.now(), undefined, getProfile(k.db, k.userId)); return { gHat: BigInt(w.gHat), line: BigInt(w.line) } }

describe('(g) cumulative charges: parts at different prices pay exactly what one fill of the whole would (property, independent of the venue)', () => {
  it('a buy in 1 to 8 parts of random size: the sum of each part\'s charges equals the charges on the summed gross, line by line', () => {
    const k = makeKit()
    const inst = k.inst(ETF)
    fc.assert(fc.property(fc.array(fc.integer({ min: 100, max: 5_000_000 }), { minLength: 1, maxLength: 8 }), fc.constantFrom('buy' as const, 'sell' as const), (grosses, side) => {
      let prior = 0n, fee = 0n, tax = 0n
      grosses.forEach((g, i) => { const c = securityCostsFor(k.db, inst, side, prior, BigInt(g), i === 0); fee += c.fee; tax += c.tax; prior += BigInt(g) })
      const once = securityCosts(k.db, inst, side, prior)
      return fee === once.fee && tax === once.tax
    }), { numRuns: 500, seed: 20261129 })
  })
})

describe('(e) holidays and the day\'s end', () => {
  const k = makeKit()
  it('on Christmas Eve 2026 (a trading day before a holiday) and on 31 Dec 2026, "until the close of today\'s session" ends at 15:30 India time that day', () => {
    for (const d of ['2026-12-24', '2026-12-31']) expect(sessionEndOf(k.inst(ETF), istInstant(d, '10:00'))).toBe(istInstant(d, '15:30'))
  })
  it('Republic Day 2027 is on no published list yet; the desk treats it as open (stated in HOLIDAY_LIST_WORDS), unlike the US desk, which refuses dates outside its calendar', () => {
    // recorded as the behaviour today, not asserted right or wrong: an order resting into 26 Jan 2027 can be told it filled that day
    expect(sessionOf(k.inst(ETF), istInstant('2027-01-26', '10:30')).open).toBe(true)
  })
})

describe('(b) the fund allotment has no gate: the rounding bound against a NAV jump', () => {
  // buyAtRisk counts the units' rounding as one smallest unit (0.001) at the LATEST NAV plus a paisa. The loss at allotment is under one
  // smallest unit at the STRUCK NAV. The bound reads the latest NAV whenever it is asked, so once the day's NAV is published (a market
  // step) the waiting purchase is measured at it, and the allotment itself (an engine step) cannot lower the worst case below
  // min(worst after publication, floor). Tested at a jump of 205 to 305 (Rs 100 a unit, ten times the Rs 10 the lane names).
  it('allotment after a Rs 100-a-unit NAV jump: worst after allotment >= min(worst once the NAV was published, floor)', async () => {
    const { maxOrder } = await import('./capacity.ts')
    const k = makeKit({ start: istInstant('2026-11-18', '10:30'), profile: { spending: 0 } })
    k.nav(FUND, '2026-11-17', '205.0000')
    const c = BigInt((await maxOrder(k.ctx, k.userId, FUND, 'buy', k.clock.now())).max)
    ownerOrder(k, { userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-mf', economicId: 'f-edge', params: { type: 'nav', purpose: 'manual', instrumentId: FUND, side: 'buy', amount: String(c) } as never })
    await settle(k, 3)
    k.nav(FUND, '2026-11-18', '305.0000') // MARKET step: the day's NAV is struck far higher
    const published = worst(k)
    k.clock.advance(86_400_000); k.nav(FUND, '2026-11-19', '305.0000')
    await settle(k, 8) // ENGINE: units allotted at 305
    const after = worst(k), floor = published.gHat < published.line ? published.gHat : published.line
    expect(after.gHat, `capacity ${c}; worst once published ${published.gHat}, after allotment ${after.gHat}, floor ${after.line}`).toBeGreaterThanOrEqual(floor)
  }, 120_000)
})

describe('(c) a resting buy whose approval stops counting after a part has filled: withdrawn, released, never filled again', () => {
  // Instructions place no resting orders in this release, so the withdrawal is reached through an owner's order whose passkey is then
  // removed (the approval's proof no longer holds). After one part of 50,000.00 the order must end: what is still set aside released
  // to the paisa, the venue order closed, and no further part even when the price stays at the limit.
  it('one part filled, then the passkey removed: the order ends with the rest released and never fills again', async () => {
    const k = makeKit({ start: istInstant('2026-11-18', '10:30'), profile: { spending: 0 } })
    const q = (b: string, a: string) => { k.quote(ETF, 'bid', b); k.quote(ETF, 'ask', a) }
    q('99.95', '100.00')
    // R17 (P8): signed knowingly for the second floor figure (₹1,20,000 of instalments due after the next 30 days), which this ₹1,20,000 buy
    // goes below; the test is of the signature's withdrawal, not the floor
    const a = k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: k.inst(ETF).venue, economicId: 'wd', params: { type: 'limit', purpose: 'manual', instrumentId: ETF, side: 'buy', amount: '12000000', limitPrice: '95.00', validity: { kind: 'gtc' } } as OrderParams }, { acknowledged: { belowFloorWithLaterDues: true } })
    const step = async () => { q('94.90', '95.00'); await stepAllActions(k.ctx); await k.venues.exchange!.tick(); await stepAllActions(k.ctx); k.clock.advance(1000) }
    const parts = () => k.db.get<{ n: number }>("SELECT COUNT(*) n FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.client_ref = 'wd'")!.n
    for (let i = 0; i < 20 && parts() === 0; i++) await step()
    expect(parts(), 'one part filled first').toBeGreaterThanOrEqual(1)
    const before = parts()
    k.db.run('UPDATE webauthn_credentials SET removed_at = ? WHERE removed_at IS NULL', k.clock.now())
    for (let i = 0; i < 8; i++) await step()
    const held = k.db.get<{ n: number }>('SELECT COUNT(*) n FROM holds WHERE user_id = ? AND ref = ? AND released_at IS NULL', k.userId, `act:${a.id}`)!.n
    const venue = k.db.get<{ state: string }>("SELECT state FROM pv_orders WHERE client_ref = 'wd'")!.state
    expect([parts() - before, held, getAction(k.db, a.id)!.state === 'working'], `action ${getAction(k.db, a.id)!.state} (${getAction(k.db, a.id)!.error}); venue ${venue}`).toEqual([0, 0, false])
  }, 120_000)
})
