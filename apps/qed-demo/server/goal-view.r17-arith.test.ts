/**
 * R17, exact arithmetic (ADR-5 decision 1): a goal's own page (goals.ts goalView) offers its remedies in whole units of the
 * GOAL'S currency: one yen, a hundred paise, a thousand fils. conversion-oracle.r17-arith.test.ts pins parseGoal and shared/goal-math.ts;
 * this pins the line that hands goal-math the household's unit (a dropped unit there offered a hundred smallest units: a yen
 * household was told to put aside a multiple of a hundred yen).
 */
import { describe, expect, it } from 'vitest'
import { goalView } from './goals.ts'
import { DEFAULT_PROFILE, getProfile } from './household.ts'
import { activateProgram, requestProgramApproval, saveDraft } from './programs.ts'
import { makeKit } from './testkit.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { inHomeCurrency } from './home-currency.ts'
import type { Currency } from '../shared/currency.ts'

/** A signed goal in the given home currency whose own monthly figure (ten whole units) is far too small: behind, with its remedies. */
function behindGoal(home: Currency, unit: number, target: number) {
  const k = makeKit()
  if (home !== 'INR') k.db.run('UPDATE users SET profile_json = ? WHERE id = ?', JSON.stringify({ ...DEFAULT_PROFILE, ...getProfile(k.db, k.userId), homeCurrency: home }), k.userId)
  return inHomeCurrency(home, () => {
    const d = saveDraft(k.ctx, k.userId, { kind: 'goal', params: { name: 'A holiday', target, date: '2027-03-31', amount: 10 * unit }, authority: { maxPerRun: target, maxPerMonth: target, runMode: 'auto' } })
    const req = requestProgramApproval(k.ctx, k.userId, d.programId, ['schedule-over-limit'])
    approveWithPasskey(k.db, k.userId, req.approvalId, k.clock.now())
    activateProgram(k.ctx, k.userId, d.programId, req.approvalId)
    return goalView(k.db, k.userId, d.programId, k.clock.now())!
  })
}

describe('goalView offers whole units of the goal\'s own currency', () => {
  const UNIT: [Currency, number, number][] = [['INR', 100, 5_000_001], ['USD', 100, 5_000_001], ['JPY', 1, 50_001], ['BHD', 1_000, 500_001]]
  for (const [home, unit, target] of UNIT) {
    it(`${home}: a goal behind its target is offered sums that are whole units`, () => {
      const g = behindGoal(home, unit, target)
      expect(g.status).toBe('behind')
      // nothing is set aside: what is missing is the target less what is scheduled, and the sum "now" is that, rounded UP to a whole unit
      const missing = target - g.scheduled.amount
      expect(g.remedies?.now?.amount, home).toBe(Math.ceil(missing / unit) * unit)
      expect(g.remedies!.more!.extra % unit, home).toBe(0)
    })
  }
})
