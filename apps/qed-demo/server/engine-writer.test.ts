/**
 * The engine and the one writer (R17, ENGINE lane, brief items 2, 5 and 6), on a seeded database of HOUSEHOLDS households whose
 * month's events are all due (a cold pass: salaries, instalments and interest posted, every household reconciled):
 *   - no engine write holds the writer longer than WRITER_BOUND_MS (a test that fails when any step's transaction is longer),
 *     and a second writer, as the API is, is never kept waiting longer than PROBE_BOUND_MS; the engine before R17 did both;
 *   - a SIGTERM to a real engine process mid-backlog is honoured within STOP_BOUND_MS, exit 0, and leaves no half-done unit;
 *   - the heartbeat keeps being written while the backlog is worked through (ADR-4 A5).
 * Bounds are stated with room for a loaded machine; the measured figures are printed and are in the lane's report.
 */
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildFixture } from './backup-fixture.ts'
import { FakeClock, openDb } from './core.ts'
import { Engine } from './engine.ts'
import { verifyLedger } from './ledger.ts'
import { sqliteOnly } from './pg-sql.fixtures.ts'
const only = sqliteOnly('it copies SQLite store files and runs real engine processes on them; its bounds are SQLite\'s (PostgreSQL\'s are ADR-4 criterion 9, the load test)')

const HOUSEHOLDS = Number(process.env.QED_WRITER_HOUSEHOLDS ?? 1200)
/**
 * The bound this lane states: no engine transaction holds the writer longer than 50 ms (each holds one household, or one burst
 * of 10 ms of work). The test holds 999 writes in 1,000 to it and every write under WRITER_CEILING_MS: a loaded machine's stall,
 * or a WAL checkpoint SQLite runs inside a COMMIT, may stretch one write; a step that holds the writer for its pass fails both.
 */
const WRITER_BOUND_MS = 50
const WRITER_CEILING_MS = 200
/** What a second writer may wait at most behind the engine (the owner's p95 target; measured 21 to 106 ms, the engine before R17 800 to 1,120 ms). */
const PROBE_BOUND_MS = 400
/** A SIGTERM is honoured within this, the process's own exit included (brief item 5: under 2 s). */
const STOP_BOUND_MS = 2000
/** The heartbeat's age while the engine works (HEARTBEAT_MS is 3 s, written by a timer between units of work; measured 3.2 to 3.4 s). */
const HEARTBEAT_BOUND_MS = 5000
const APP = join(import.meta.dirname, '..')
const AT = Date.parse('2026-12-10T06:00:00Z') // 10 Dec 2026 11:30 IST: the month's salary, instalments and interest all due

let dir = '', seeded = ''
beforeAll(() => {
  if (only.skip) return   // nothing to seed for tests that do not run
  dir = mkdtempSync(join(tmpdir(), 'qed-engine-writer-'))
  seeded = join(dir, 'seeded.db')
  buildFixture(seeded, { households: HOUSEHOLDS, entries: 30 })
  // old events, as a database that ran for a while has: the hourly pruning deletes them
  const db = openDb(seeded)
  db.tx(() => { for (let i = 0; i < 150_000; i++) db.run(`INSERT INTO events (ts, user_id, type, payload_json) VALUES (?, NULL, 'old', '{}')`, AT - 10 * 86_400_000 + i) })
  db.close()
}, 300_000)
afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })

const copy = (name: string): string => { const p = join(dir, `${name}.db`); copyFileSync(seeded, p); return p }

/** A second writer on its own thread and connection, as the API is: a short write transaction every 20 ms; how long each waited (server/engine-writer.fixtures.ts). */
function probe(path: string): { stop: () => Promise<number[]> } {
  const w = new Worker(new URL('./engine-writer.fixtures.ts', import.meta.url), { workerData: { path, every: 20 } })
  return { stop: () => new Promise((r) => { w.once('message', (m: { waits: number[] }) => { void w.terminate(); r(m.waits) }); w.postMessage('stop') }) }
}

/** Every engine write timed: an outermost db.tx from BEGIN IMMEDIATE to COMMIT, and a write statement outside one. */
function timeWrites(engine: Engine): number[] {
  const holds: number[] = []
  const d = engine.db as unknown as { tx: <T>(fn: () => T) => T; run: (sql: string, ...p: unknown[]) => { changes: number }; inTransaction: boolean }
  const tx = d.tx.bind(engine.db), run = d.run.bind(engine.db)
  d.tx = <T>(fn: () => T): T => { if (d.inTransaction) return tx(fn); const t0 = performance.now(); try { return tx(fn) } finally { holds.push(performance.now() - t0) } }
  d.run = (sql: string, ...p: unknown[]) => { if (d.inTransaction) return run(sql, ...(p as never[])); const t0 = performance.now(); try { return run(sql, ...(p as never[])) } finally { holds.push(performance.now() - t0) } }
  return holds
}

async function onePass(mode: 'due' | 'every'): Promise<{ longestHoldMs: number; p999HoldMs: number; writes: number; probeMaxMs: number; probeP99Ms: number; wallMs: number }> {
  const path = copy(`pass-${mode}`)
  const clock = new FakeClock(AT)
  const engine = new Engine({ dbPath: path, moneyMode: 'paper' }, { clock, live: false, sweeps: mode, space: () => ({ freeBytes: 400 * 2 ** 30, totalBytes: 460 * 2 ** 30 }) })
  const holds = timeWrites(engine)
  const p = probe(path)
  await new Promise((r) => setTimeout(r, 200))
  const t0 = performance.now()
  // the clock stands still: the passes that start at the first tick are worked through, a slice per tick, until both are done
  for (let i = 0; i < 10_000; i++) {
    await engine.tick()
    if (mode === 'every' || (engine.sweeps.finished.bank && engine.sweeps.finished.recon)) break
  }
  const wallMs = performance.now() - t0
  const waits = (await p.stop()).sort((a, b) => a - b)
  engine.stop()
  const sorted = [...holds].sort((a, b) => a - b)
  const r = { longestHoldMs: sorted.at(-1) ?? 0, p999HoldMs: sorted[Math.floor(sorted.length * 0.999)] ?? 0, writes: holds.length, probeMaxMs: waits.at(-1) ?? 0, probeP99Ms: waits[Math.floor(waits.length * 0.99)] ?? 0, wallMs }
  console.log(`[engine writer] ${mode} at ${HOUSEHOLDS} households: ${JSON.stringify(r)}`)
  return r
}

describe.skipIf(only.skip)('the one writer: no engine transaction holds it long, and a second writer gets in' + only.note, () => {
  it(`with the household sweeps: 999 engine writes in 1,000 under ${WRITER_BOUND_MS} ms and none over ${WRITER_CEILING_MS} ms, and the second writer waits at most ${PROBE_BOUND_MS} ms`, async () => {
    const r = await onePass('due')
    expect(r.p999HoldMs).toBeLessThan(WRITER_BOUND_MS)
    expect(r.longestHoldMs).toBeLessThan(WRITER_CEILING_MS)
    expect(r.probeMaxMs).toBeLessThan(PROBE_BOUND_MS)
  }, 300_000)

  it('the engine before R17 failed both: the same bounds catch it (so the test above can fail)', async () => {
    const r = await onePass('every')
    expect(r.p999HoldMs > WRITER_BOUND_MS || r.longestHoldMs > WRITER_CEILING_MS || r.probeMaxMs > PROBE_BOUND_MS).toBe(true)
  }, 300_000)
})

describe.skipIf(only.skip)('a real engine process mid-backlog: the heartbeat keeps beating, and a SIGTERM is honoured between units' + only.note, () => {
  /** A real `node server/main.ts engine` on a copy of the seeded database; resolves once `ready(n)` holds of what it has done. */
  async function engineProcess(name: string): Promise<{ path: string; q: <T>(sql: string) => T | undefined; term: () => Promise<{ code: number | null; ms: number }>; log: () => string; close: () => void }> {
    const path = copy(name)
    // presentation mode (synthetic prices: no market-data provider is contacted) refuses limits calibrated on providers' history;
    // the fixture's registry seeds 13 (trading limits of live-provider instruments, nothing a household's bank or reconciliation reads)
    const fix = openDb(path); fix.run(`DELETE FROM terms WHERE status = 'calibrated'`); fix.close()
    const home = join(dir, `home-${name}`); mkdirSync(home, { recursive: true })
    const env: Record<string, string | undefined> = { ...process.env, HOME: home, QED_DB: path, QED_HOST: '127.0.0.1', QED_API_PORT: '15702', QED_AI_PROVIDER: 'none', QED_DELIVERY: 'none', QED_LOG_FORMAT: 'json', QED_PRESENTATION: '1', QED_TEST_STACK: '1', NODE_ENV: 'production', QED_STOP_GRACE_MS: '15000' }
    delete env.VITEST
    const m = spawnSync(process.execPath, [join(APP, 'server/main.ts'), 'migrate'], { env, encoding: 'utf8' })
    expect(m.status, m.stderr).toBe(0)
    const proc = spawn(process.execPath, [join(APP, 'server/main.ts'), 'engine'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let log = ''
    proc.stdout!.on('data', (b: Buffer) => { log += b.toString() })
    proc.stderr!.on('data', (b: Buffer) => { log += b.toString() })
    const exited = new Promise<{ code: number | null; at: number }>((r) => proc.once('exit', (code) => r({ code, at: performance.now() })))
    const reader = openDb(path) // the app's own wrapper: it reads here, as the API would, beside the engine process
    return {
      path, log: () => log,
      q: <T>(sql: string): T | undefined => { try { return reader.get<T>(sql) } catch { return undefined } },
      term: async () => { const t0 = performance.now(); proc.kill('SIGTERM'); const { code, at } = await exited; return { code, ms: at - t0 } },
      close: () => { reader.close(); if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL') },
    }
  }
  const banked = (p: { q: <T>(sql: string) => T | undefined }): number => p.q<{ n: number }>('SELECT COUNT(*) n FROM engine_households WHERE NOT (bank_seen IS NULL)')?.n ?? 0
  const reconciled = (p: { q: <T>(sql: string) => T | undefined }): number => p.q<{ n: number }>('SELECT COUNT(*) n FROM engine_households WHERE NOT (recon_seen IS NULL)')?.n ?? 0
  /** No half-done unit: a household's month's events and its bank mark were written together or not at all, and every ledger verifies; and the stop was clean. */
  function wholeUnits(path: string): void {
    const db = openDb(path)
    try {
      // the paper bank's own references: salary:, emi:, cardint:, savint: (the fixture's entries are fx-…)
      const banks = new Set(db.all<{ user_id: string; ref: string }>('SELECT user_id, ref FROM entries').filter((e) => /^(salary|emi|cardint|savint):/.test(e.ref)).map((e) => e.user_id))
      const rows = db.all<{ id: string; seen: number | null }>('SELECT u.id, h.bank_seen seen FROM users u LEFT JOIN engine_households h ON h.user_id = u.id')
      expect(rows.filter((r) => (r.seen !== null) !== banks.has(r.id)).map((r) => r.id)).toEqual([])
      expect(rows.flatMap((r) => verifyLedger(db, r.id).map((b) => `${r.id}: ${b.detail}`))).toEqual([])
      expect(JSON.parse(db.get<{ detail_json: string }>(`SELECT detail_json FROM heartbeats WHERE service = 'engine'`)!.detail_json).stopped).toBe(true) // a clean stop's last beat
    } finally { db.close() }
  }

  it(`keeps its heartbeat fresh (under ${HEARTBEAT_BOUND_MS} ms old) while it works through the backlog, then stops on SIGTERM within ${STOP_BOUND_MS} ms`, async () => {
    const p = await engineProcess('beat')
    try {
      for (let i = 0; i < 600 && banked(p) < 50; i++) await new Promise((r) => setTimeout(r, 50))
      expect(banked(p), p.log().slice(-2000)).toBeGreaterThan(0)
      let maxAge = 0
      for (let i = 0; i < 24; i++) {
        await new Promise((r) => setTimeout(r, 250))
        const hb = p.q<{ beat_at: number }>(`SELECT beat_at FROM heartbeats WHERE service = 'engine'`)
        if (hb) maxAge = Math.max(maxAge, Date.now() - hb.beat_at)
      }
      const midway = { banked: banked(p), reconciled: reconciled(p) }
      const stop = await p.term()
      console.log(`[engine stop] heartbeat run, ${HOUSEHOLDS} households: ${JSON.stringify({ heartbeatMaxAgeMs: maxAge, midway, stopMs: Math.round(stop.ms), exitCode: stop.code })}`)
      expect(midway.reconciled, 'the backlog was still being worked through').toBeLessThan(HOUSEHOLDS)
      expect(maxAge).toBeLessThan(HEARTBEAT_BOUND_MS)
      expect(stop.code, p.log().slice(-2000)).toBe(0)
      expect(stop.ms).toBeLessThan(STOP_BOUND_MS)
    } finally { p.close() }
    wholeUnits(join(dir, 'beat.db'))
  }, 300_000)

  it(`a SIGTERM while the bank's pass is posting the month's events: stopped within ${STOP_BOUND_MS} ms, exit 0, every household's events whole or not begun`, async () => {
    const p = await engineProcess('term')
    try {
      for (let i = 0; i < 600 && banked(p) < 100; i++) await new Promise((r) => setTimeout(r, 20))
      const before = banked(p)
      const stop = await p.term()
      const after = banked(p)
      console.log(`[engine stop] during the bank's pass, ${HOUSEHOLDS} households: ${JSON.stringify({ bankedAtSignal: before, bankedAtExit: after, stopMs: Math.round(stop.ms), exitCode: stop.code })}`)
      expect(before, p.log().slice(-2000)).toBeGreaterThan(0)
      expect(after, 'the SIGTERM came while the bank was still posting').toBeLessThan(HOUSEHOLDS)
      expect(stop.code, p.log().slice(-2000)).toBe(0)
      expect(stop.ms).toBeLessThan(STOP_BOUND_MS)
    } finally { p.close() }
    wholeUnits(join(dir, 'term.db'))
  }, 300_000)
})
