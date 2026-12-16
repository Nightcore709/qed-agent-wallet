/**
 * R15 FIN-A review: whole-run, per-day and per-month limits of a signed instruction (server/policy.ts decide,
 * server/liquidity.ts programUsage) at their boundary instants. Same-model-family reviewer, not an external audit.
 *
 * Property under test (the owner's words, 28 Nov directive section 4: "Enforce limits across a whole run, including
 * split actions"): for a signed maxPerDay L, the money the instruction sends during any one calendar day of the
 * household's zone is at most L, whatever day each action was first asked for. Expected outcomes are worked by hand in
 * the comments. A failing test here is a finding: it is kept failing, not weakened. All inputs are SYNTHETIC.
 */
import { describe, expect, it } from 'vitest'
import { approveWithPasskey } from './test-passkey.ts'
import { createAction, getAction, stepAction } from './execute.ts'
import { DEFAULT_OPENING } from './household.ts'
import { available, balance } from './ledger.ts'
import { programUsage } from './liquidity.ts'
import { activateProgram, requestProgramApproval, saveDraft } from './programs.ts'
import { sha256hex } from './receipts.ts'
import { makeKit, type Kit } from './testkit.ts'
import type { OrderParams } from './types.ts'

const DAY = 86_400_000
const FUND = 'amfi:120716'
const state = (k: Kit, id: string): string => getAction(k.db, id)!.state
const SENT = new Set(['working', 'submitting', 'done', 'partial'])

function instruction(k: Kit, authority: Record<string, unknown>): string {
  const d = saveDraft(k.ctx, k.userId, { kind: 'invest', params: { instrumentId: FUND, amount: 600_000, schedule: { type: 'every', minutes: 5 } }, authority: { expiresAt: k.clock.now() + 10 * DAY, runMode: 'auto', ...authority } })
  const req = requestProgramApproval(k.ctx, k.userId, d.programId, ['schedule-over-limit'])
  approveWithPasskey(k.db, k.userId, req.approvalId, k.clock.now())
  activateProgram(k.ctx, k.userId, d.programId, req.approvalId)
  return d.programId
}
function runAction(k: Kit, programId: string, n: number, amount: number): string {
  k.db.run(`INSERT INTO runs (id, program_id, user_id, version, occurrence, due_at, state, trigger_json, decision_json, created_at) VALUES (?, ?, ?, 1, ?, ?, 'executing', '{}', '{}', ?)`, `run_${n}`, programId, k.userId, String(n), k.clock.now(), k.clock.now())
  return createAction(k.ctx, { userId: k.userId, runId: `run_${n}`, programId, origin: 'program', kind: 'order', venue: 'paper-mf', economicId: `${programId}#${n}#0`, params: { instrumentId: FUND, side: 'buy', type: 'nav', amount: String(amount), purpose: 'invest' } satisfies OrderParams }).id
}

describe('1. FINDING R15-FA-02: the day limit counts an action on the day it was asked for, not the day its money moves', () => {
  // 23:59:00 IST on 18 Nov 2026 is 18:29:00 UTC. A ₹6,000 purchase is asked for then (run 1) and decided 90 s later, at
  // 00:00:30 IST on 19 Nov (inside START_BY_MS, 150 s): it is checked against 19 Nov's usage (nothing yet) and sent on
  // 19 Nov. A second ₹6,000 purchase (run 2) is asked for and decided at 00:01:30 IST on 19 Nov. Against a signed limit of
  // ₹10,000 a day, ₹6,000 + ₹6,000 = ₹12,000 on 19 Nov is over the limit: the second purchase must be refused.
  // programUsage(since = 19 Nov 00:00 IST) counts actions by created_at, so the first purchase (created 18 Nov) is not in
  // 19 Nov's usage and the second is sent too.
  it('two purchases sent on the same calendar day stay within the signed day limit (FAILS today: both are sent)', async () => {
    const k = makeKit({ start: Date.parse('2026-11-18T18:20:00Z') })
    k.nav(FUND, '2026-11-17', '178.8713')
    const id = instruction(k, { maxPerRun: 600_000, maxPerMonth: 5_000_000, maxPerDay: 1_000_000 })
    k.clock.advance(9 * 60_000) // 18:29:00 UTC = 23:59:00 IST, 18 Nov
    const first = runAction(k, id, 1, 600_000)
    k.clock.advance(90_000) // 00:00:30 IST, 19 Nov
    await stepAction(k.ctx, first)
    expect(SENT.has(state(k, first))).toBe(true)
    k.clock.advance(60_000) // 00:01:30 IST, 19 Nov
    const second = runAction(k, id, 2, 600_000)
    await stepAction(k.ctx, second)
    const sentOn19 = [first, second].filter((a) => SENT.has(state(k, a))).length * 600_000
    expect(sentOn19).toBeLessThanOrEqual(1_000_000)
    expect(state(k, second)).toBe('blocked')
  })
  it('the usage the next decision sees for 19 Nov includes the purchase sent on 19 Nov (FAILS today: it reads 0)', async () => {
    const k = makeKit({ start: Date.parse('2026-11-18T18:20:00Z') })
    k.nav(FUND, '2026-11-17', '178.8713')
    const id = instruction(k, { maxPerRun: 600_000, maxPerMonth: 5_000_000, maxPerDay: 1_000_000 })
    k.clock.advance(9 * 60_000)
    const first = runAction(k, id, 1, 600_000)
    k.clock.advance(90_000)
    await stepAction(k.ctx, first)
    const dayStart19 = Date.parse('2026-11-18T18:30:00Z') // 00:00 IST, 19 Nov
    expect(programUsage(k.db, id, dayStart19)).toBe(600_000n)
  })
})

describe('1. limits at their boundary instants (worked by hand; these pass today)', () => {
  it('within one day, a split into pieces cannot pass the day limit: ₹4,000 + ₹4,000 + ₹4,000 against ₹10,000 sends two', async () => {
    const k = makeKit()
    k.nav(FUND, '2026-11-17', '178.8713')
    const id = instruction(k, { maxPerRun: 600_000, maxPerMonth: 5_000_000, maxPerDay: 1_000_000 })
    const acts = [1, 2, 3].map((n) => runAction(k, id, n, 400_000))
    for (const a of acts) await stepAction(k.ctx, a)
    expect(acts.map((a) => state(k, a))).toEqual(['working', 'working', 'blocked'])
  })
  it('authority that ends at T: an action decided at T - 1 ms may go; one decided at T is refused', async () => {
    for (const [offset, want] of [[-1, true], [0, false]] as const) {
      const k = makeKit()
      k.nav(FUND, '2026-11-17', '178.8713')
      const ends = k.clock.now() + 2 * DAY
      const id = instruction(k, { maxPerRun: 600_000, maxPerMonth: 5_000_000, expiresAt: ends })
      k.clock.advance(ends + offset - k.clock.now())
      const a = runAction(k, id, 1, 100_000)
      await stepAction(k.ctx, a)
      expect(SENT.has(state(k, a)), `offset ${offset}`).toBe(want)
    }
  })
})

describe('3. money pending elsewhere cannot be spent twice (worked by hand; passes today)', () => {
  it('₹10,000 free in the bank: a ₹6,000 purchase in flight leaves ₹4,000, and a second ₹6,000 purchase is refused', async () => {
    const k = makeKit({ opening: { ...DEFAULT_OPENING, bank: 1_000_000, card: 0, personalLoan: 0, homeLoan: 0 }, profile: { line: 0, spending: 0, income: 0, personalLoanEmi: 0, homeLoanEmi: 0 } })
    k.nav(FUND, '2026-11-17', '178.8713')
    const id = instruction(k, { maxPerRun: 600_000, maxPerMonth: 5_000_000, maxPerDay: 5_000_000 })
    const first = runAction(k, id, 1, 600_000), second = runAction(k, id, 2, 600_000)
    await stepAction(k.ctx, first)
    expect(state(k, first)).toBe('working')
    expect(available(k.db, k.userId, 'bank')).toBe(400_000n)
    await stepAction(k.ctx, second)
    expect(state(k, second)).toBe('blocked')
    expect(balance(k.db, k.userId, 'bank')).toBeGreaterThanOrEqual(0n)
  })
})
