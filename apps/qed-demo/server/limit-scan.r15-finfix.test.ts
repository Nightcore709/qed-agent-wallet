/**
 * The R15 record scan (scripts/r15-limit-scan.ts) on two fixture databases: one holding the FA-02 case as the engine
 * before R15 recorded it (₹6,000 asked for at 23:59 on 18 Nov and committed at 00:00:30 on 19 Nov, then ₹6,000 more
 * committed at 00:01:30, against ₹10,000 a day), and one made by today's engine from the same steps (the second refused).
 * The scan finds the first and not the second, and changes neither file. The fixtures are written to data/r15-logs (git-
 * ignored) so the command-line run can be repeated on them. SYNTHETIC inputs only.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createAction, getAction, stepAction } from './execute.ts'
import { activateProgram, requestProgramApproval, saveDraft } from './programs.ts'
import { makeKit, type Kit } from './testkit.ts'
import type { OrderParams } from './types.ts'
import { scan } from '../scripts/r15-limit-scan.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { sqliteOnly } from './pg-sql.fixtures.ts'

const only = sqliteOnly('it copies the store into a file with VACUUM INTO, and scripts/r15-limit-scan.ts opens that SQLite file with node:sqlite')
const DIR = join(import.meta.dirname, '..', 'data', 'r15-logs')
const FUND = 'amfi:120716'
const DAY = 86_400_000
const file = (name: string) => { mkdirSync(DIR, { recursive: true }); const f = join(DIR, name); rmSync(f, { force: true }); return f }
/** After both windows of the fixture (19 Nov and November 2026) have ended. */
const LATER = Date.parse('2026-12-15T00:00:00Z')
const digest = (f: string) => createHash('sha256').update(readFileSync(f)).digest('hex')

function instruction(k: Kit): string {
  const d = saveDraft(k.ctx, k.userId, { kind: 'invest', params: { instrumentId: FUND, amount: 600_000, schedule: { type: 'every', minutes: 5 } }, authority: { expiresAt: k.clock.now() + 10 * DAY, runMode: 'auto', maxPerRun: 600_000, maxPerMonth: 5_000_000, maxPerDay: 1_000_000 } })
  const req = requestProgramApproval(k.ctx, k.userId, d.programId, ['schedule-over-limit'])
  // the kit's own approval helper, for the exact document requested (never an approval row written by hand)
  activateProgram(k.ctx, k.userId, d.programId, k.approveOwner(`program:${d.programId}@${req.version}`, req.draft.document))
  return d.programId
}
function buy(k: Kit, programId: string, n: number): string {
  k.db.run(`INSERT INTO runs (id, program_id, user_id, version, occurrence, due_at, state, trigger_json, decision_json, created_at) VALUES (?, ?, ?, 1, ?, ?, 'executing', '{}', '{}', ?)`, `run_${n}`, programId, k.userId, String(n), k.clock.now(), k.clock.now())
  return createAction(k.ctx, { userId: k.userId, runId: `run_${n}`, programId, origin: 'program', kind: 'order', venue: 'paper-mf', economicId: `${programId}#${n}#0`, params: { instrumentId: FUND, side: 'buy', type: 'nav', amount: '600000', purpose: 'invest' } satisfies OrderParams }).id
}

describe.skipIf(only.skip)('the R15 limit scan (read-only)' + only.note, () => {
  it('finds a day on which the engine before R15 let ₹12,000 through against ₹10,000, with the actions, and changes nothing', () => {
    const k = makeKit({ start: Date.parse('2026-11-18T18:20:00Z') })
    const id = instruction(k)
    // as the engine before R15 recorded it: both actions sent, each with the instant its decision was made
    const first = buy(k, id, 1) // both asked for at 23:50 IST on 18 Nov (created_at), as the old engine windowed them
    const second = buy(k, id, 2)
    const at1 = Date.parse('2026-11-18T18:30:30Z'), at2 = Date.parse('2026-11-18T18:31:30Z')
    for (const [a, t] of [[first, at1], [second, at2]] as const) k.db.run(`UPDATE actions SET state = 'done', policy_json = json_set(policy_json, '$.decidedAt', CAST(? AS BIGINT)), result_json = json_set(result_json, '$.movedPaise', '600000') WHERE id = ?`, t, a)
    const f = file('scan-with-case.db')
    k.db.run(`VACUUM INTO '${f}'`)
    const before = digest(f)
    const r = scan(f, LATER), found = r.findings
    expect(r.notJudged).toEqual([])
    expect(digest(f)).toBe(before)
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ programId: id, window: 'day', period: '2026-11-19', zone: 'Asia/Kolkata', limit: '1000000', limitVersion: 1, total: '1200000' })
    expect(found[0]!.actions.map((a) => [a.id, a.over])).toEqual([[first, false], [second, true]])
  })
  it('only past windows are reported: on 19 Nov at noon neither 19 Nov nor November has ended, so nothing is reported and both are counted as left out', () => {
    const f = join(DIR, 'scan-with-case.db')
    const r = scan(f, Date.parse('2026-11-19T06:30:00Z'))
    expect(r.findings).toEqual([])
    expect(r.openWindowsLeftOut).toBe(2)
  })
  it('an action with no run is summed but not judged, and is listed as such (never as clean)', () => {
    const k = makeKit({ start: Date.parse('2026-11-18T18:20:00Z') })
    const id = instruction(k)
    const a = buy(k, id, 1)
    k.db.run(`UPDATE actions SET run_id = NULL, state = 'done', policy_json = json_set(policy_json, '$.decidedAt', CAST(? AS BIGINT)) WHERE id = ?`, Date.parse('2026-11-18T18:30:30Z'), a)
    const f = file('scan-unjudged.db')
    k.db.run(`VACUUM INTO '${f}'`)
    const r = scan(f, LATER)
    expect(r.findings).toEqual([])
    expect(r.notJudged).toEqual([expect.objectContaining({ id: a, programId: id, why: 'no run', paise: '600000' })])
  })
  it('finds nothing in the records today\'s engine makes from the same steps (the second purchase refused)', async () => {
    const k = makeKit({ start: Date.parse('2026-11-18T18:20:00Z') })
    k.nav(FUND, '2026-11-17', '178.8713')
    const id = instruction(k)
    k.clock.advance(9 * 60_000)
    const first = buy(k, id, 1)
    k.clock.advance(90_000)
    await stepAction(k.ctx, first)
    k.clock.advance(60_000)
    const second = buy(k, id, 2)
    await stepAction(k.ctx, second)
    expect(getAction(k.db, second)!.state).toBe('blocked')
    const f = file('scan-without-case.db')
    k.db.run(`VACUUM INTO '${f}'`)
    const before = digest(f)
    expect(scan(f, LATER)).toMatchObject({ findings: [], notJudged: [] })
    expect(digest(f)).toBe(before)
  })
})
