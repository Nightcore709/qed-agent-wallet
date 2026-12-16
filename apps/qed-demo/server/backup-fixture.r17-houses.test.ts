/**
 * R17 (12 Dec, block 2's load test on ff166fe3): `node server/main.ts verify` on the load seed broke the house books for every one of
 * its 10,000 households, by exactly the net of the fixture's own entries: buildFixture posted its salaries and spending with no
 * register step, so the household's books held money at the paper bank that the register's legs never put there. The engine's own
 * salaries carry their step (server/bank.ts) and agreed. The fixture's postings must agree with the register as the product's do,
 * so that the load test's verify reads the product, not the seed.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { buildFixture, FIXTURE_T0, lateWrite } from './backup-fixture.ts'
import { FakeClock, openDb } from './core.ts'
import { Engine } from './engine.ts'
import { reconcileUser } from './recon.ts'
import { dailyStatements } from './statement-recon.ts'
import { projectHouseBooks } from './house-books.ts'
import { registerChecks } from './register-tick.ts'

const dir = mkdtempSync(join(tmpdir(), 'qed-fixture-houses-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** Project every register step, then the checks `node server/main.ts verify` prints. */
function checks(path: string, now: number) {
  const db = openDb(path)
  try {
    for (let i = 0; i < 100; i++) { const p = projectHouseBooks(db, now); if (p.stalled) throw new Error(p.stalled); if (p.cursor >= p.head) break }
    return registerChecks(db, now)
  } finally { db.close() }
}

describe('the backup fixture agrees with the movement register (the load test verify, 12 Dec)', () => {
  it('a fixture with salaries and spending: the register and the house books are consistent', () => {
    const fx = buildFixture(join(dir, 'a.db'), { households: 3, entries: 40, start: FIXTURE_T0, presentation: true })
    expect(fx.entries).toBe(120)
    const c = checks(fx.path, FIXTURE_T0 + 86_400_000)
    expect(c.lines.join('\n')).not.toMatch(/NOT COMPARED/)
    expect({ register: c.register, house: c.house }).toEqual({ register: [], house: [] })
    expect(c.ok).toBe(true)
  })
  it('nothing reconciles a fixture spend against the rail: the wallet\'s reconciliation and the day\'s statements find no break', () => {
    // review of 14 Dec: rail records without the action engine's own rows made every fixture spend "a payment the wallet never sent"
    const fx = buildFixture(join(dir, 'c.db'), { households: 2, entries: 40, start: FIXTURE_T0 })
    const engine = new Engine({ dbPath: fx.path, moneyMode: 'paper' }, { clock: new FakeClock(FIXTURE_T0 + 3 * 86_400_000), live: false })
    try {
      for (const u of fx.users) expect(reconcileUser(engine.ctx, u).breaks, u).toEqual([])
      expect(dailyStatements(engine.ctx.db, FIXTURE_T0 + 3 * 86_400_000)).toEqual({ reconciled: [], breaks: 0, failed: [] })
    } finally { engine.stop() }
  })
  it('a late write after a backup agrees too', () => {
    const fx = buildFixture(join(dir, 'b.db'), { households: 2, entries: 12, start: FIXTURE_T0 })
    const db = openDb(fx.path)
    try { lateWrite(db, fx.users[0]!, FIXTURE_T0 + 3_600_000, 'late-1') } finally { db.close() }
    const c = checks(fx.path, FIXTURE_T0 + 86_400_000)
    expect({ register: c.register, house: c.house }).toEqual({ register: [], house: [] })
  })
})
