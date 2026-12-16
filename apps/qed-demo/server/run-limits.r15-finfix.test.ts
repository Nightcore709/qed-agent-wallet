/**
 * R15 FINFIX, finding R15-FA-02 (the reviewer's own tests are in run-limits.r15-review.test.ts and are not changed).
 *
 * The rule (liquidity.ts programUsage): an action counts in the day and the month in which it was decided and committed to
 * be sent, the instant the limit check that let it through was made inside the transaction that reserved its money
 * (policy_json.decidedAt). It keeps counting there while in flight and at what it moved once done; it stops counting only
 * when it is refused or definitely fails. An action not yet decided counts in the window that holds now (it can be
 * committed no earlier). Days and months are the household's own zone. All inputs are SYNTHETIC.
 */
import { describe, expect, it } from 'vitest'
import { __testBetweenDecideAndWrite, createAction, getAction, stepAction } from './execute.ts'
import { available } from './ledger.ts'
import { dayStart, monthStart, programUsage } from './liquidity.ts'
import { withHome } from './home-currency.ts'
import { activateProgram, requestProgramApproval, saveDraft } from './programs.ts'
import { makeKit, type Kit } from './testkit.ts'
import type { OrderParams, PaymentParams } from './types.ts'
import { approveWithPasskey } from './test-passkey.ts'

const DAY = 86_400_000
const FUND = 'amfi:120716'
const state = (k: Kit, id: string): string => getAction(k.db, id)!.state
const SENT = new Set(['working', 'submitting', 'done', 'partial'])

function instruction(k: Kit, authority: Record<string, unknown>): string {
  const d = saveDraft(k.ctx, k.userId, { kind: 'invest', params: { instrumentId: FUND, amount: 600_000, schedule: { type: 'every', minutes: 5 } }, authority: { expiresAt: k.clock.now() + 10 * DAY, runMode: 'auto', ...authority } })
  const req = requestProgramApproval(k.ctx, k.userId, d.programId, ['schedule-over-limit'])
  // the kit's own approval helper, for the exact document requested (never an approval row written by hand)
  activateProgram(k.ctx, k.userId, d.programId, k.approveOwner(`program:${d.programId}@${req.version}`, req.draft.document))
  return d.programId
}
function run(k: Kit, programId: string, n: number): string {
  const id = `run_${n}`
  k.db.run(`INSERT INTO runs (id, program_id, user_id, version, occurrence, due_at, state, trigger_json, decision_json, created_at) VALUES (?, ?, ?, 1, ?, ?, 'executing', '{}', '{}', ?)`, id, programId, k.userId, String(n), k.clock.now(), k.clock.now())
  return id
}
function buy(k: Kit, programId: string, n: number, amount: number): string {
  const r = run(k, programId, n)
  return createAction(k.ctx, { userId: k.userId, runId: r, programId, origin: 'program', kind: 'order', venue: 'paper-mf', economicId: `${programId}#${n}#0`, params: { instrumentId: FUND, side: 'buy', type: 'nav', amount: String(amount), purpose: 'invest' } satisfies OrderParams }).id
}
function pay(k: Kit, programId: string, n: number, amount: number, payeeHandle: string): string {
  const r = run(k, programId, n)
  return createAction(k.ctx, { userId: k.userId, runId: r, programId, origin: 'program', kind: 'payment', venue: 'paper-rail', economicId: `${programId}#${n}#0`, params: { payeeHandle, payeeName: 'Test payee', amount: String(amount), purpose: 'spend' } satisfies PaymentParams }).id
}
/** Usage as a screen in the household's own zone reads it. */
const usedToday = (k: Kit, id: string): bigint => withHome(k.db, k.userId, () => programUsage(k.db, id, dayStart(k.clock.now())))
const usedMonth = (k: Kit, id: string): bigint => withHome(k.db, k.userId, () => programUsage(k.db, id, monthStart(k.clock.now())))

describe('R15-FA-02 mirror: the month limit counts an action in the month it was committed', () => {
  // 30 Nov 2026 23:59:00 IST is 18:29:00 UTC. ₹6,000 is asked for then and decided at 00:00:30 IST on 1 Dec; a second ₹6,000 at
  // 00:01:30 IST on 1 Dec. Against ₹10,000 a month, ₹12,000 committed in December is over: the second must be refused.
  it('an action asked for on the last minute of November and committed on 1 December counts in December', async () => {
    const k = makeKit({ start: Date.parse('2026-11-30T18:20:00Z') })
    k.nav(FUND, '2026-11-27', '178.8713')
    const id = instruction(k, { maxPerRun: 600_000, maxPerMonth: 1_000_000, maxPerDay: null })
    k.clock.advance(9 * 60_000)
    const first = buy(k, id, 1, 600_000)
    k.clock.advance(90_000)
    await stepAction(k.ctx, first)
    expect(SENT.has(state(k, first))).toBe(true)
    expect(usedMonth(k, id)).toBe(600_000n)
    k.clock.advance(60_000)
    const second = buy(k, id, 2, 600_000)
    await stepAction(k.ctx, second)
    expect(state(k, second)).toBe('blocked')
    expect(getAction(k.db, second)!.policy.checks!.find((c) => c.name === 'within-month-limit')!.ok).toBe(false)
  })
  it('and it does not count in November: November\'s window holds only what was committed in November', async () => {
    const k = makeKit({ start: Date.parse('2026-11-30T18:20:00Z') })
    k.nav(FUND, '2026-11-27', '178.8713')
    const id = instruction(k, { maxPerRun: 600_000, maxPerMonth: 1_000_000, maxPerDay: null })
    k.clock.advance(9 * 60_000)
    const first = buy(k, id, 1, 600_000)
    k.clock.advance(90_000)
    await stepAction(k.ctx, first)
    const nov = Date.parse('2026-10-31T18:30:00Z'), dec = Date.parse('2026-11-30T18:30:00Z')
    expect(programUsage(k.db, id, nov, '', dec)).toBe(0n)
    expect(programUsage(k.db, id, dec)).toBe(600_000n)
  })
})

describe('R15-FA-02 mirror: what an action reserved is released exactly once, and a retry counts once', () => {
  it('an action refused at its decision reserves nothing and counts nowhere', async () => {
    const k = makeKit({ start: Date.parse('2026-11-18T18:20:00Z') })
    k.nav(FUND, '2026-11-17', '178.8713')
    const id = instruction(k, { maxPerRun: 600_000, maxPerMonth: 5_000_000, maxPerDay: 1_000_000 })
    const before = available(k.db, k.userId, 'bank')
    const first = buy(k, id, 1, 600_000)
    await stepAction(k.ctx, first)
    const second = buy(k, id, 2, 600_000)
    await stepAction(k.ctx, second)
    expect(state(k, second)).toBe('blocked')
    expect(usedToday(k, id)).toBe(600_000n)
    expect(available(k.db, k.userId, 'bank')).toBe(before - 600_000n)
    await stepAction(k.ctx, second) // stepping a refused action again changes nothing
    expect(usedToday(k, id)).toBe(600_000n)
    expect(available(k.db, k.userId, 'bank')).toBe(before - 600_000n)
  })
  it('a payment committed, then declined by the rail, stops counting and gives its money back once; the day\'s room is free again', async () => {
    const k = makeKit({ start: Date.parse('2026-11-18T18:20:00Z') })
    k.nav(FUND, '2026-11-17', '178.8713')
    const id = instruction(k, { maxPerRun: 600_000, maxPerMonth: 5_000_000, maxPerDay: 1_000_000 })
    const before = available(k.db, k.userId, 'bank')
    k.clock.advance(9 * 60_000)
    const p = pay(k, id, 1, 600_000, 'decline@paper')
    k.clock.advance(90_000) // committed 00:00:30 IST, 19 Nov
    let a = await stepAction(k.ctx, p)
    for (let i = 0; i < 5 && !['failed', 'done', 'blocked'].includes(a.state); i++) { k.clock.advance(1_000); a = await stepAction(k.ctx, p) }
    expect(a.state, JSON.stringify(a.policy.checks?.filter((c) => !c.ok))).toBe('failed')
    expect(usedToday(k, id)).toBe(0n)
    expect(available(k.db, k.userId, 'bank')).toBe(before)
    await stepAction(k.ctx, p)
    expect(available(k.db, k.userId, 'bank')).toBe(before)
    // ₹10,000 of room on 19 Nov: a ₹6,000 purchase now goes through
    const next = buy(k, id, 2, 600_000)
    await stepAction(k.ctx, next)
    expect(SENT.has(state(k, next))).toBe(true)
  })
  it('an action committed at 23:59:50 and stepped again after midnight (a restart) counts once, on the day it was committed', async () => {
    const k = makeKit({ start: Date.parse('2026-11-18T18:20:00Z') })
    k.nav(FUND, '2026-11-17', '178.8713')
    const id = instruction(k, { maxPerRun: 600_000, maxPerMonth: 5_000_000, maxPerDay: 1_000_000 })
    k.clock.advance(9 * 60_000 + 50_000) // 23:59:50 IST, 18 Nov
    const first = buy(k, id, 1, 600_000)
    await stepAction(k.ctx, first)
    expect(SENT.has(state(k, first))).toBe(true)
    expect(usedToday(k, id)).toBe(600_000n)
    k.clock.advance(40_000) // 00:00:30 IST, 19 Nov
    await stepAction(k.ctx, first)
    await stepAction(k.ctx, first)
    expect(usedToday(k, id)).toBe(0n)
    expect(usedMonth(k, id)).toBe(600_000n)
    const day18 = Date.parse('2026-11-17T18:30:00Z'), day19 = Date.parse('2026-11-18T18:30:00Z')
    expect(programUsage(k.db, id, day18, '', day19)).toBe(600_000n)
  })
})

describe('R15-FA-02 mirror: two actions decided at once across midnight, together over the day limit: exactly one passes', () => {
  it('the second, committed while the first waits for its write lock, is counted by the first\'s decision in that lock', async () => {
    const k = makeKit({ start: Date.parse('2026-11-18T18:20:00Z') })
    k.nav(FUND, '2026-11-17', '178.8713')
    const id = instruction(k, { maxPerRun: 600_000, maxPerMonth: 5_000_000, maxPerDay: 1_000_000 })
    k.clock.advance(9 * 60_000)
    const first = buy(k, id, 1, 600_000) // asked for 23:59:00 IST, 18 Nov
    k.clock.advance(80_000)
    const second = buy(k, id, 2, 600_000) // asked for 00:00:20 IST, 19 Nov
    k.clock.advance(10_000) // both decided at 00:00:30 IST, 19 Nov
    let inner: Promise<unknown> | null = null
    __testBetweenDecideAndWrite(() => { __testBetweenDecideAndWrite(null); inner = stepAction(k.ctx, second) })
    try { await stepAction(k.ctx, first) } finally { __testBetweenDecideAndWrite(null) }
    await inner
    const passed = [first, second].filter((a) => SENT.has(state(k, a)))
    expect(passed.length).toBe(1)
    expect(usedToday(k, id)).toBe(600_000n)
  })
})

describe('R15-FA-02: the household\'s own zone decides the day', () => {
  it('a household in New York: 23:59 and 00:00:30 New York time are two days there, and one day in India', async () => {
    // 18 Nov 2026 23:59:00 in New York (EST, UTC-5) is 04:59:00 UTC on 19 Nov.
    const k = makeKit({ start: Date.parse('2026-11-19T04:50:00Z') })
    k.db.run(`UPDATE users SET profile_json = json_set(profile_json, '$.timeZone', 'America/New_York') WHERE id = ?`, k.userId)
    k.nav(FUND, '2026-11-17', '178.8713')
    const id = instruction(k, { maxPerRun: 600_000, maxPerMonth: 5_000_000, maxPerDay: 1_000_000 })
    k.clock.advance(9 * 60_000)
    const first = buy(k, id, 1, 600_000)
    k.clock.advance(90_000) // 00:00:30 on 19 Nov in New York
    await stepAction(k.ctx, first)
    expect(SENT.has(state(k, first))).toBe(true)
    k.clock.advance(60_000)
    const second = buy(k, id, 2, 600_000)
    await stepAction(k.ctx, second)
    expect(state(k, second)).toBe('blocked')
    expect(getAction(k.db, second)!.policy.checks!.find((c) => c.name === 'within-day-limit')!.detail).toContain('6,000.00 used today')
  })
})

describe('an action that is not stored (a preview) is later than every stored one: its planned siblings all count', () => {
  it('programUsage and runUsage count every stored planned action when the excluded id is not in the table', async () => {
    const { runUsage } = await import('./liquidity.ts')
    const k = makeKit({ start: Date.parse('2026-11-18T06:00:00Z') })
    k.nav(FUND, '2026-11-17', '178.8713')
    const id = instruction(k, { maxPerRun: 600_000, maxPerMonth: 5_000_000, maxPerDay: 5_000_000 })
    buy(k, id, 1, 200_000); buy(k, id, 2, 300_000) // two planned, not yet decided
    const since = withHome(k.db, k.userId, () => dayStart(k.clock.now()))
    expect(programUsage(k.db, id, since, 'act_preview_not_stored')).toBe(500_000n)
    expect(runUsage(k.db, 'run_1', 'act_preview_not_stored')).toBe(200_000n)
    // a stored action still leaves out the planned ones after it, as before
    const first = getAction(k.db, k.db.get<{ id: string }>(`SELECT id FROM actions WHERE run_id = 'run_1'`)!.id)!
    expect(programUsage(k.db, id, since, first.id)).toBe(0n)
  })
})
