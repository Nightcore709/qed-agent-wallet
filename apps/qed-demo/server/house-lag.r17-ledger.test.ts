/**
 * R17 LEDGER lane, ADR-2 amendment A5: the house books are built by the engine; the alarm when they fall behind is raised by
 * the supervisor's own check (scripts/house-books-lag.ts, which the supervisor runs every minute), so it is heard when the
 * engine is fenced. Here an engine projects, another engine takes its heartbeat (the first is fenced and stops acting), a
 * movement arrives, and the supervisor's script, in a process of its own, opens the incident; when an engine runs again the
 * books catch up and the same script resolves it.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Db, openDb, parse } from './core.ts'
import { Engine } from './engine.ts'
import { DEFAULT_OPENING, openHousehold } from './household.ts'
import { post } from './ledger.ts'
import { houseLag } from './house-books.ts'
import { sqliteOnly } from './pg-sql.fixtures.ts'

const only = sqliteOnly('scripts/house-books-lag.ts, the supervisor\'s check run here in a process of its own, opens the store with new Db, a SQLite file')
const APP = join(import.meta.dirname, '..')
const engines: Engine[] = []
afterEach(() => { for (const e of engines.splice(0)) { try { e.stop() } catch { /* already stopped */ } } })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const supervisorCheck = (db: string): { code: number | null; out: string } => {
  const r = spawnSync(process.execPath, [join(APP, 'scripts', 'house-books-lag.ts'), '--db', db, '--limit-s', '60'], { cwd: APP, encoding: 'utf8', timeout: 60_000 })
  return { code: r.status, out: `${r.stdout}${r.stderr}` }
}
const openIncident = (db: string): boolean => {
  const d = new Db(db)
  try { return !!d.get(`SELECT 1 FROM incidents WHERE key = 'house-books-lag' AND resolved_at IS NULL`) } finally { d.close() }
}

describe.skipIf(only.skip)('a fenced engine: the supervisor raises the lag alarm (A5)' + only.note, () => {
  it('the engine projects; once fenced it projects nothing; the supervisor\'s check opens the incident, and resolves it when the books catch up', async () => {
    const db = join(mkdtempSync(join(tmpdir(), 'qed-house-lag-')), 'qed.db')
    const first = new Engine({ dbPath: db, moneyMode: 'paper' }, { live: false, onFenced: () => {} })
    engines.push(first)
    first.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', 'usr_lag', 'lag', 'Lag', 'x', Date.now())
    openHousehold(first.db, 'usr_lag', DEFAULT_OPENING, {}, Date.now()) // registered: the opening is a movement
    first.start()
    for (let i = 0; i < 80 && houseLag(first.db, Date.now()).behind > 0; i++) { await sleep(50); await first.tick() } // the start's own first pass may be running
    expect(houseLag(first.db, Date.now()).behind).toBe(0)
    expect(supervisorCheck(db).code).toBe(0)

    // another engine takes the heartbeat: the first is fenced and acts on nothing more
    const other = new Db(db)   // a second connection to the store file
    const hb = other.get<{ detail_json: string }>(`SELECT detail_json FROM heartbeats WHERE service = 'engine'`)!
    other.tx(() => other.run(`UPDATE heartbeats SET pid = ?, detail_json = ? WHERE service = 'engine'`, 424_242, JSON.stringify({ ...parse<Record<string, unknown>>(hb.detail_json, {}), instance: 'another-host' })))
    other.close()
    // a movement arrives through another process (the API), two minutes old by the time anyone looks
    const api = openDb(db)
    post(api, { userId: 'usr_lag', ts: Date.now() - 120_000, kind: 'paper-topup', ref: 'in:lag', memo: 'in', lines: [{ account: 'bank', amount: 100n }, { account: 'inc:other', amount: -100n }], movement: { at: 'booked', source: 'route:money-in', kind: 'money-in', counterparty: 'paper-bank', rail: 'paper-bank', legs: { bank: 'paper-bank' } } })
    await first.tick()
    for (let i = 0; i < 20; i++) await sleep(25)
    expect(houseLag(api, Date.now()).behind).toBe(1) // the fenced engine did not project it

    const raised = supervisorCheck(db)
    expect(raised.code, raised.out).toBe(1)
    expect(raised.out).toContain('behind the record of movements')
    expect(openIncident(db)).toBe(true)

    // an engine runs again (the fenced one let go of its lock): the books catch up and the supervisor's check resolves the incident
    first.stop()
    const next = new Engine({ dbPath: db, moneyMode: 'paper' }, { live: false })
    engines.push(next)
    next.start()
    for (let i = 0; i < 80 && houseLag(api, Date.now()).behind > 0; i++) { await sleep(50); await next.tick() }
    expect(houseLag(api, Date.now()).behind).toBe(0)
    const cleared = supervisorCheck(db)
    expect(cleared.code, cleared.out).toBe(0)
    expect(openIncident(db)).toBe(false)
    api.close()
  }, 120_000)
})
