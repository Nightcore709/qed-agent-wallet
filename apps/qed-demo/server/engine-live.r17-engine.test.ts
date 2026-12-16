/**
 * The engine's loop stays live at any number of households (R17 round I, I-ENGINE). Block 2's soak at 10,000 households found
 * the engine silent for 20 s and more (the stall alert, then engine-down). A CPU profile of the engine at 10,000 households put
 * every long silence in the register's part of the pass (server/register-tick.ts), not in the household sweeps, which already
 * work a slice of each tick: the hourly checks of the whole register and house books (registerChecks, 33 s on the engine's
 * own thread) and the daily statements' search for what to reconcile (one scan of the register per counterparty and per day
 * looked back, 62 scans, 4 s and once 18 s, every minute).
 *
 * Now the hourly checks run on the engine's checker thread (server/register-checker.ts) over one snapshot, and the daily
 * statements' search reads the register once per counterparty a call. Proved here on a store of HOUSEHOLDS households whose house
 * books are projected (as the load seed's are, so the checks are due at the first tick, as they were in the soak):
 *   - while the engine works (the bank's and reconciliation's sweeps, the checks, the statements) and until every household has
 *     been banked and reconciled, the event loop is never held longer than BLOCK_BOUND_MS, and the heartbeat, read from another
 *     thread, is never older than BEAT_BOUND_MS;
 *   - the daily statements' search reads the register once per counterparty a call, however many days it looks back;
 *   - the checks still run in full and still find a break: on the checker thread, with the incident opened by the engine.
 * How a checker's answers are recorded (a snapshot with the house books behind is never counted as a pass) is in
 * server/register-checker.r17-engine.test.ts.
 * Bounds are stated with room for a loaded machine; the measured figures are printed and are in the lane's report.
 */
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildFixture } from './backup-fixture.ts'
import { type Db, openDb } from './core.ts'
import { Engine, HEARTBEAT_MS } from './engine.ts'
import { projectHouseBooks } from './house-books.ts'
import { incidentOpen } from './incidents.ts'
import { post } from './ledger.ts'
import { REGISTER_INCIDENT } from './register-tick.ts'
import { dailyStatements } from './statement-recon.ts'
import { sqliteOnly } from './pg-sql.fixtures.ts'
const only = sqliteOnly('it copies SQLite store files and runs the engine and its checker thread on them')

const HOUSEHOLDS = Number(process.env.QED_LIVE_HOUSEHOLDS ?? 2500)
/** The longest the engine may hold its event loop (a step that works the whole store in one call fails it). */
const BLOCK_BOUND_MS = 1000
/** The heartbeat's age while the engine works: written every HEARTBEAT_MS (3 s) by its own timer, so 3 s and a timer's turn. */
const BEAT_BOUND_MS = HEARTBEAT_MS + 2000
/**
 * Every household banked and reconciled from a cold start within this: the sweeps work a slice (PACING.sliceMs, 800 ms) of each
 * one-second tick, about 4 ms a household and step here, so one pass of each over HOUSEHOLDS households, with room for a loaded
 * machine. After that a household is reconciled again whenever it changes and at least every RECON_FULL_MS (5 minutes) plus one pass.
 */
const REACH_BOUND_S = 240
const ROOMY = (): { freeBytes: number; totalBytes: number } => ({ freeBytes: 400 * 2 ** 30, totalBytes: 460 * 2 ** 30 })

let dir = '', seeded = ''
beforeAll(() => {
  if (only.skip) return
  dir = mkdtempSync(join(tmpdir(), 'qed-engine-live-'))
  seeded = join(dir, 'seeded.db')
  buildFixture(seeded, { households: HOUSEHOLDS, entries: 30 })
  // the house books projected, as the load seed's are: the hourly checks are then due at the engine's first tick
  const db = openDb(seeded)
  for (;;) { const p = projectHouseBooks(db, Date.now()); if (p.stalled) throw new Error(p.stalled); if (p.cursor >= p.head || p.projected === 0) break }
  db.close()
}, 600_000)
afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })
const copy = (name: string): string => { const p = join(dir, `${name}.db`); copyFileSync(seeded, p); return p }

/** The heartbeat read every 50 ms on a thread of its own (server/engine-live.fixtures.ts), so a held event loop here cannot hide a stale heartbeat: its greatest age. */
function beatWatch(path: string): { stop: () => Promise<number> } {
  const w = new Worker(new URL('./engine-live.fixtures.ts', import.meta.url), { workerData: { path, every: 50 } })
  return { stop: () => new Promise((r) => { w.once('message', (m: number) => { void w.terminate(); r(m) }); w.postMessage('stop') }) }
}
/** How long this thread's event loop was held at most: a 5 ms timer's lateness. */
function loopWatch(): { stop: () => number } {
  let last = performance.now(), max = 0
  const t = setInterval(() => { const n = performance.now(); max = Math.max(max, n - last - 5); last = n }, 5)
  return { stop: () => { clearInterval(t); return max } }
}
const until = async (ok: () => boolean, ms: number): Promise<boolean> => { const end = Date.now() + ms; while (Date.now() < end) { if (ok()) return true; await new Promise((r) => setTimeout(r, 50)) } return ok() }

describe.skipIf(only.skip)(`the engine's loop at ${HOUSEHOLDS} households` + only.note, () => {
  it(`never holds its event loop longer than ${BLOCK_BOUND_MS} ms and its heartbeat is never older than ${BEAT_BOUND_MS} ms, while it runs the hourly checks, searches the daily statements and reaches every household (banked and reconciled) within ${REACH_BOUND_S} s`, async () => {
    const path = copy('live')
    const engine = new Engine({ dbPath: path, moneyMode: 'paper' }, { live: false, space: ROOMY })
    const n = (sql: string): number => engine.db.get<{ n: number }>(sql)!.n
    const households = n(`SELECT COUNT(*) n FROM users WHERE kind <> 'house'`)
    const beats = beatWatch(path), loop = loopWatch()
    const t0 = performance.now()
    engine.start()
    let checked = false, reached = false
    try {
      // the first tick finds the checks due (the house books are caught up) and the bank's pass begins; work on until the checks are
      // recorded and every household has been banked and reconciled once
      reached = await until(() => {
        checked ||= n(`SELECT COUNT(*) n FROM audit WHERE action = 'engine.register-checks'`) > 0
        return checked && n('SELECT COUNT(*) n FROM engine_households WHERE NOT (bank_seen IS NULL) AND NOT (recon_seen IS NULL)') === households
      }, REACH_BOUND_S * 1000)
    } finally {
      const blockMs = loop.stop(), beatMs = await beats.stop()
      const work = { households, banked: n('SELECT COUNT(*) n FROM engine_households WHERE NOT (bank_seen IS NULL)'), reconciled: n('SELECT COUNT(*) n FROM engine_households WHERE NOT (recon_seen IS NULL)'), checked, wallMs: Math.round(performance.now() - t0) }
      engine.stop()
      process.stdout.write(`[engine live] ${HOUSEHOLDS} households: ${JSON.stringify({ longestLoopHoldMs: Math.round(blockMs), oldestHeartbeatMs: beatMs, ...work })}\n`)
      expect(work.banked, 'the bank\'s sweep was working meanwhile').toBeGreaterThan(0)
      expect(blockMs).toBeLessThan(BLOCK_BOUND_MS)
      expect(beatMs).toBeLessThan(BEAT_BOUND_MS)
    }
    expect(checked, 'the hourly checks ran and were recorded').toBe(true)
    expect(reached, 'every household banked and reconciled').toBe(true)
  }, 600_000)

  it('the daily statements\' search reads the register once per counterparty a call, not once per counterparty and day looked back', () => {
    const path = copy('statements')
    const db = openDb(path)
    try {
      const d = db as unknown as { all: (sql: string, ...p: unknown[]) => unknown[] }
      const all = d.all.bind(db)
      let scans = 0
      d.all = (sql: string, ...p: unknown[]) => { if (/movement_events/.test(sql) && /effective_at/.test(sql)) scans++; return all(sql, ...p) }
      const t0 = performance.now()
      const r = dailyStatements(db, Date.now(), { limit: 10 })
      process.stdout.write(`[engine live] daily statements' search at ${HOUSEHOLDS} households: ${JSON.stringify({ scans, ms: Math.round(performance.now() - t0), reconciled: r.reconciled.length })}\n`)
      expect(scans).toBe(2) // the paper rail and the crypto desk; it was 2 × 31 days = 62
    } finally { db.close() }
  })
})

describe.skipIf(only.skip)('the hourly checks on the engine\'s checker thread' + only.note, () => {
  /** A leg booked at the wrong holder (server/register-verify.r17-ledger.test.ts): every total agrees, the per-household comparison does not. */
  function plantBreak(db: Db): void {
    const userId = db.get<{ id: string }>(`SELECT id FROM users WHERE kind <> 'house' ORDER BY id LIMIT 1`)!.id
    post(db, { userId, ts: Date.now(), kind: 'paper-topup', ref: 'live:wrong-holder', memo: 'Money in', lines: [{ account: 'bank', amount: 25_000n }, { account: 'inc:other', amount: -25_000n }],
      movement: { at: 'booked', source: 'route:money-in', kind: 'money-in', counterparty: 'paper-bank', rail: 'paper-bank', legs: { bank: 'paper-crypto' } } })
    for (;;) { const p = projectHouseBooks(db, Date.now()); if (p.cursor >= p.head || p.projected === 0) break }
  }

  it('run there in full, find a break, and the engine opens the incident, with an audit line of where the checks ran and what they found', async () => {
    const path = copy('break')
    const fix = openDb(path); plantBreak(fix); fix.close()
    const engine = new Engine({ dbPath: path, moneyMode: 'paper' }, { live: false, space: ROOMY })
    engine.start()
    try {
      expect(await until(() => incidentOpen(engine.db, REGISTER_INCIDENT), 120_000), 'the incident opened').toBe(true)
      const a = engine.db.get<{ detail_json: string }>(`SELECT detail_json FROM audit WHERE action = 'engine.register-checks' ORDER BY ts DESC LIMIT 1`)
      expect(a, 'the checks were recorded').toBeDefined()
      expect(JSON.parse(a!.detail_json)).toMatchObject({ where: 'checker', ok: false, breaks: 2 })
    } finally { engine.stop() }
  }, 300_000)
})
