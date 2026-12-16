/**
 * O-26 (the lead, 11 Dec 2026): the register's cut-over is recorded by `main.ts migrate` (server/cutover.ts recordCutover); the engine
 * checks the mark before any pass. While it is missing in a store that holds books from before the register, the engine runs no
 * pass (no bank visit, no reconciliation) and opens the incident 'engine-cutover'; once migrate has recorded it, the next tick runs
 * and the incident is resolved. A store with no such books has nothing to place, so it is not held (the first register write
 * records its empty mark, server/cutover.ts requireCutover).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { FakeClock } from './core.ts'
import { cutoverRecorded, recordCutover, requireCutover } from './cutover.ts'
import { Engine } from './engine.ts'
import { ensureAccount, post } from './ledger.ts'
import { T0 } from './testkit.ts'

const engines: Engine[] = []
afterEach(() => { for (const e of engines.splice(0)) { try { e.stop() } catch { /* stopped */ } } })
const ROOMY = (): { freeBytes: number; totalBytes: number } => ({ freeBytes: 400 * 2 ** 30, totalBytes: 460 * 2 ** 30 })
function boot(households: number): { engine: Engine; clock: FakeClock } {
  const clock = new FakeClock(T0)
  const engine = new Engine({ dbPath: ':memory:', moneyMode: 'paper' }, { live: false, clock, space: ROOMY, requireCutover: true })
  engines.push(engine)
  for (let i = 0; i < households; i++) {
    const id = `usr_co${i}`
    engine.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', id, `co${i}`, `Household ${i}`, 'x', clock.now())
    // books from before the register: entries with no register step, and no mark (as an older build posted them)
    for (const [code, kind] of [['bank', 'asset'], ['eq:opening', 'equity']] as const) ensureAccount(engine.db, id, code, kind, 'INR', code)
    post(engine.db, { userId: id, ts: clock.now(), kind: 'opening', ref: 'opening', memo: 'Opening', lines: [{ account: 'bank', amount: 500_000n }, { account: 'eq:opening', amount: -500_000n }] })
  }
  return { engine, clock }
}
const recons = (e: Engine): number => e.db.get<{ n: number }>('SELECT COUNT(*) n FROM recon_runs')!.n
const incident = (e: Engine, open: boolean): boolean => !!e.db.get(`SELECT 1 x FROM incidents WHERE key = 'engine-cutover' AND ${open ? 'resolved_at IS NULL' : 'resolved_at > 0'}`)

describe('the engine and the register\'s cut-over mark (O-26)', () => {
  it('runs no pass and opens an incident while the mark is missing from a store with older books; runs, and resolves it, once migrate has recorded it', async () => {
    const { engine, clock } = boot(2)
    expect(cutoverRecorded(engine.db)).toBe(false)
    for (let i = 0; i < 4; i++) { clock.advance(10_000); await engine.tick() }
    expect(recons(engine), 'no reconciliation ran').toBe(0)
    expect(engine.db.get('SELECT 1 x FROM engine_households WHERE bank_seen > -1'), 'no bank visit ran').toBeUndefined()
    expect(incident(engine, true)).toBe(true)
    expect(cutoverRecorded(engine.db), 'the engine did not record it itself').toBe(false)

    recordCutover(engine.db, clock.now()) // what `main.ts migrate` does
    for (let i = 0; i < 4; i++) { clock.advance(10_000); await engine.tick() }
    expect(recons(engine)).toBe(2)
    expect(incident(engine, false)).toBe(true)
    expect(incident(engine, true)).toBe(false)
    // a register write after the engine's first pass finds the mark recorded: it is not refused and records nothing more
    expect(() => requireCutover(engine.db, clock.now(), null)).not.toThrow()
  })

  it('a store with no books from before the register is not held', async () => {
    const { engine, clock } = boot(0)
    for (let i = 0; i < 3; i++) { clock.advance(10_000); await engine.tick() }
    expect(incident(engine, true)).toBe(false)
    expect(engine.db.get('SELECT 1 x FROM incidents WHERE key = ?', 'engine-cutover')).toBeUndefined()
  })
})
