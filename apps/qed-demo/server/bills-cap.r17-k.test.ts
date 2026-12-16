/**
 * R17 K-FIX (QA-MONEY F7): a bills payer amended from a ₹5,000.50 cap to ₹6,000 signed "At most ₹6,000 for any one bill. At most
 * ₹5,000.50 in one run.": a bill between the two would be refused, and nothing said so. A cap for one bill above the limit for one run
 * is now a contradiction shown before signing, as a schedule over its monthly limit is.
 */
import { describe, expect, it } from 'vitest'
import { contradictionsOf } from './programs.ts'
import { makeKit } from './testkit.ts'
import type { Authority } from './types.ts'

const auth = (maxPerRun: number, now: number): Authority => ({ maxPerRun, maxPerMonth: 2_000_000, maxPerDay: null, expiresAt: now + 86_400_000, runMode: 'approve', noticeSec: 0, maxSlippageBps: 0, maxRuns: null } as unknown as Authority)
const params = (capPerBill: number) => ({ payeeHandles: ['bescom@upi'], capPerBill, leadMinutes: 60 })

describe('a bills payer whose cap for one bill is above its limit for one run (QA-MONEY F7)', () => {
  it('is a contradiction that names both figures; a cap within the run limit is none', () => {
    const k = makeKit(), now = k.clock.now()
    const c = contradictionsOf(k.db, k.userId, 'prg_none', 'bills', params(600_000), auth(500_050, now), now).find((x) => x.id === 'bill-cap-over-run-limit')
    expect(c?.text).toMatch(/₹6,000/)
    expect(c?.text).toMatch(/₹5,000\.50/)
    expect(contradictionsOf(k.db, k.userId, 'prg_none', 'bills', params(500_050), auth(500_050, now), now).map((x) => x.id)).not.toContain('bill-cap-over-run-limit')
  })
})
