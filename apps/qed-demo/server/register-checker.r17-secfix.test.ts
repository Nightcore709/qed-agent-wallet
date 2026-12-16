/**
 * SEC-I's review of the engine's checker thread (read at a0ecc7b7), each finding proved here (R17 round I, H-SECFIX):
 *  - Major 1: the thread's connection wrote. It was opened with openDb, which takes the write lock (BEGIN IMMEDIATE), runs
 *    schema.sql and rewrites meta.schema_version; nothing set query_only. Waiting more than 8 s for that lock at open killed the
 *    thread, and the 33 s check went back onto the engine's pass with only a log line. Now it opens with no schema step, reads the
 *    schema version, and SQLite itself refuses every write (PRAGMA query_only): it cannot write, it opens while a writer holds the
 *    lock, and a clean store passes on it with nothing written.
 * The watchdog's bound (Minor 4) and the checks that keep comparing nothing (Minor 3) are in server/register-checker.r17-engine.test.ts.
 */
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildFixture } from './backup-fixture.ts'
import { openDb, SCHEMA_VERSION } from './core.ts'
import { projectHouseBooks } from './house-books.ts'
import { incidentOpen } from './incidents.ts'
import { sqliteOnly } from './pg-sql.fixtures.ts'
import { type CheckAnswer, openCheckerDb, RegisterChecker } from './register-checker.ts'
import { REGISTER_INCIDENT } from './register-tick.ts'

const only = sqliteOnly('the checker thread runs on SQLite store files only')
let dir = '', clean = ''
beforeAll(() => {
  if (only.skip) return
  dir = mkdtempSync(join(tmpdir(), 'qed-checker-secfix-'))
  clean = join(dir, 'clean.db')
  buildFixture(clean, { households: 12, entries: 6 })
  const db = openDb(clean)
  for (;;) { const p = projectHouseBooks(db, Date.now()); if (p.stalled) throw new Error(p.stalled); if (p.cursor >= p.head || p.projected === 0) break }
  db.close()
}, 120_000)
afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })

describe.skipIf(only.skip)('SEC-I Major 1: the checker thread\'s connection only reads' + only.note, () => {
  it('cannot write: SQLite refuses every change on it, whatever the statement', () => {
    const c = openCheckerDb(clean)
    try {
      expect(() => c.run(`INSERT INTO meta (key, value) VALUES ('secfix.probe', 'x')`)).toThrow(/readonly/i)
      expect(() => c.run(`UPDATE meta SET value = value WHERE key = 'schema_version'`)).toThrow(/readonly/i)
      expect(() => c.exec('CREATE TABLE secfix_probe (x INTEGER)')).toThrow(/readonly/i)
      expect(c.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', 'schema_version')).toEqual({ value: SCHEMA_VERSION })
    } finally { c.close() }
  })

  it('opens at once while another connection holds the write lock (the engine in a pass), and reads', () => {
    const writer = new DatabaseSync(clean)
    writer.exec('PRAGMA busy_timeout = 0; BEGIN IMMEDIATE')
    try {
      const t0 = performance.now()
      const c = openCheckerDb(clean)
      try {
        expect(performance.now() - t0).toBeLessThan(2000)
        expect(c.get<{ n: number }>(`SELECT COUNT(*) n FROM users WHERE kind <> 'house'`)!.n).toBeGreaterThan(0)
      } finally { c.close() }
    } finally { writer.exec('ROLLBACK'); writer.close() }
  }, 30_000)

  it('a store at another schema version is refused by reading it, with nothing changed', () => {
    const odd = join(dir, 'odd.db')
    buildFixture(odd, { households: 1, entries: 1 })
    const w = new DatabaseSync(odd)
    w.exec(`UPDATE meta SET value = '10' WHERE key = 'schema_version'`)
    try {
      expect(() => openCheckerDb(odd)).toThrow(/schema version 10/)
      expect((w.prepare(`SELECT value FROM meta WHERE key = 'schema_version'`).get() as { value: string }).value).toBe('10')
    } finally { w.close() }
  })

  it('a clean store passes on the thread, opened and checked while the engine holds the write lock (it waited 8 s for it, then died)', async () => {
    const db = openDb(clean)
    const writer = new DatabaseSync(clean)
    writer.exec('PRAGMA busy_timeout = 0; BEGIN IMMEDIATE') // the engine in a long pass, as the thread starts
    let held = true
    const checker = new RegisterChecker(db, clean)
    try {
      const t = Date.now()
      expect(checker.request(t)).toBe(true)
      const answers = (checker as unknown as { answers: CheckAnswer[] }).answers
      for (let i = 0; i < 240 && answers.length === 0; i++) await new Promise((r) => setTimeout(r, 50))
      expect(answers, 'the thread answered while the lock was held').toHaveLength(1)
      expect(answers[0]).toMatchObject({ now: t, behind: 0, verdict: { count: 0, why: null } })
      writer.exec('ROLLBACK'); held = false
      checker.settle(db)
      expect(incidentOpen(db, REGISTER_INCIDENT)).toBe(false)
      const line = db.get<{ detail_json: string }>(`SELECT detail_json FROM audit WHERE action = 'engine.register-checks' ORDER BY id DESC LIMIT 1`)
      expect(JSON.parse(line!.detail_json)).toMatchObject({ where: 'checker', ok: true, breaks: 0 })
      expect(checker.request(t + 1000), 'the thread is still there and free for the next check').toBe(true)
    } finally { if (held) writer.exec('ROLLBACK'); checker.close(); writer.close(); db.close() }
  }, 60_000)
})
