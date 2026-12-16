/**
 * The register's hourly checks when they run elsewhere (R17 round I, I-ENGINE; server/register-checker.ts): what a check found is
 * recorded in the engine's pass as the checks in the pass record it, and nothing is counted that compared nothing. The thread
 * itself, on a seeded store, is in server/engine-live.r17-engine.test.ts.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { openDb } from './core.ts'
import { incidentOpen } from './incidents.ts'
import { type CheckAnswer, RegisterChecker, settleAnswer } from './register-checker.ts'
import { type ChecksRunner, REGISTER_INCIDENT, registerTick, runChecksElsewhere } from './register-tick.ts'
import { makeKit } from './testkit.ts'

/** A runner that records what it was asked and hands back the answers it is given, as the checker thread does. */
function fakeRunner(k: ReturnType<typeof makeKit>): { asked: number[]; answer: (a: CheckAnswer) => void } {
  const asked: number[] = [], waiting: CheckAnswer[] = []
  const runner: ChecksRunner = { request: (now) => { asked.push(now); return true }, settle: (db) => { for (const a of waiting.splice(0)) settleAnswer(db, a) } }
  runChecksElsewhere(k.db, runner)
  return { asked, answer: (a) => waiting.push(a) }
}
const recorded = (k: ReturnType<typeof makeKit>): Record<string, unknown>[] => k.db.all<{ detail_json: string }>(`SELECT detail_json FROM audit WHERE action = 'engine.register-checks' ORDER BY id`).map((r) => JSON.parse(r.detail_json) as Record<string, unknown>)
const PASS = { count: 0, why: null }
const BREAK = { count: 2, why: 'agrees-with-household: a leg at the wrong holder' }

describe('the hourly checks run elsewhere: their answers in the engine\'s pass', () => {
  it('the pass asks the runner, once an hour, and does not run them itself', () => {
    const k = makeKit(), t = k.clock.now(), r = fakeRunner(k)
    registerTick(k.db, t)
    registerTick(k.db, t + 60_000)
    expect(r.asked).toEqual([t])
    expect(recorded(k)).toEqual([]) // nothing found yet: nothing recorded until the answer comes
  })

  it('a check whose snapshot met the house books behind compared nothing: it is not counted, and it is asked for again at the next pass', () => {
    const k = makeKit(), t = k.clock.now(), r = fakeRunner(k)
    registerTick(k.db, t)
    r.answer({ now: t, ms: 5, behind: 3, verdict: PASS })
    registerTick(k.db, t + 1000)
    expect(r.asked).toEqual([t, t + 1000])
    expect(recorded(k)).toEqual([])
    expect(incidentOpen(k.db, REGISTER_INCIDENT)).toBe(false)
  })

  it('SEC-I Minor 3: checks that keep comparing nothing open an incident at the fifth in a row, closed by the next check that compares and passes', () => {
    const k = makeKit(), t = k.clock.now(), r = fakeRunner(k)
    for (let i = 0; i < 4; i++) { registerTick(k.db, t + i * 1000); r.answer({ now: t + i * 1000, ms: 5, behind: 2, verdict: PASS }) }
    registerTick(k.db, t + 4000)
    expect(incidentOpen(k.db, REGISTER_INCIDENT)).toBe(false) // four in a row: retried, said in the log only
    r.answer({ now: t + 4000, ms: 5, behind: 2, verdict: PASS })
    registerTick(k.db, t + 5000)
    expect(incidentOpen(k.db, REGISTER_INCIDENT)).toBe(true) // the fifth: an incident, and the check is still due again
    expect(k.db.all<{ detail: string | null }>(`SELECT v.detail FROM incident_events v JOIN incidents i ON i.id = v.incident_id WHERE i.key = ?`, REGISTER_INCIDENT).map((v) => v.detail).join(' ')).toMatch(/compared nothing 5 times in a row/)
    expect(r.asked).toEqual([t, t + 1000, t + 2000, t + 3000, t + 4000, t + 5000])
    r.answer({ now: t + 5000, ms: 5, behind: 0, verdict: PASS })
    registerTick(k.db, t + 6000)
    expect(incidentOpen(k.db, REGISTER_INCIDENT)).toBe(false)
  })

  it('a break is recorded even from a snapshot that was behind (the incident opens), and the hour\'s check is still due again', () => {
    const k = makeKit(), t = k.clock.now(), r = fakeRunner(k)
    registerTick(k.db, t)
    r.answer({ now: t, ms: 5, behind: 1, verdict: BREAK })
    registerTick(k.db, t + 1000)
    expect(incidentOpen(k.db, REGISTER_INCIDENT)).toBe(true)
    expect(recorded(k)).toEqual([{ where: 'checker', ok: false, breaks: 2, ms: 5, behind: 1 }])
    expect(r.asked).toEqual([t, t + 1000])
  })

  it('a check that could not run is a failed check: the incident opens and says why', () => {
    const k = makeKit(), t = k.clock.now(), r = fakeRunner(k)
    registerTick(k.db, t)
    r.answer({ now: t, ms: 7, error: 'disk I/O error' })
    registerTick(k.db, t + 1000)
    expect(incidentOpen(k.db, REGISTER_INCIDENT)).toBe(true)
    expect(k.db.all<{ detail: string | null }>(`SELECT v.detail FROM incident_events v JOIN incidents i ON i.id = v.incident_id WHERE i.key = ?`, REGISTER_INCIDENT).map((v) => v.detail).join(' ')).toMatch(/the checks could not run: disk I\/O error/)
    expect(r.asked).toEqual([t]) // counted: the next is due in an hour, as after a failed check in the pass
  })

  it('a check that has not answered within the bound (SEC-I Minor 4: six minutes, where an hour was waited): the thread is ended, and the checks run in the engine\'s pass again', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qed-checker-'))
    const path = join(dir, 'c.db'), db = openDb(path)
    const checker = new RegisterChecker(db, path)
    try {
      const t = Date.now()
      expect(checker.request(t)).toBe(true)
      // the same turn: no answer can have come; the check is made to look six minutes old (one check read 10,000 households in 28.9 s)
      ;(checker as unknown as { runningSince: number }).runningSince -= 6 * 60_000
      expect(checker.request(t + 1000)).toBe(false)
      const asked = vi.spyOn(checker, 'request')
      registerTick(db, t + 2000) // the hour's check is due again, and runs here: the checker is no longer asked
      expect(asked).not.toHaveBeenCalled()
      expect(checker.request(t + 3000)).toBe(false)
    } finally { checker.close(); db.close(); rmSync(dir, { recursive: true, force: true }) }
  })

  it('a check that passes closes the incident, with an audit line of where it ran, how long it took and what it found', () => {
    const k = makeKit(), t = k.clock.now(), r = fakeRunner(k)
    registerTick(k.db, t)
    r.answer({ now: t, ms: 9, behind: 0, verdict: BREAK })
    registerTick(k.db, t + 1000)
    expect(incidentOpen(k.db, REGISTER_INCIDENT)).toBe(true)
    registerTick(k.db, t + 3_600_000)
    r.answer({ now: t + 3_600_000, ms: 8, behind: 0, verdict: PASS })
    registerTick(k.db, t + 3_601_000)
    expect(incidentOpen(k.db, REGISTER_INCIDENT)).toBe(false)
    expect(recorded(k)).toEqual([{ where: 'checker', ok: false, breaks: 2, ms: 9 }, { where: 'checker', ok: true, breaks: 0, ms: 8 }])
    expect(r.asked).toEqual([t, t + 3_600_000])
  })
})
