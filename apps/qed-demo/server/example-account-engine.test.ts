/**
 * R17 H-DEMO: the engine ends an example when its two hours are up, on its own pass, whether or not anyone is looking (as it
 * applies a deletion whose delay has ended), and it leaves every other household as it was.
 */
import { describe, expect, it } from 'vitest'
import { FakeClock } from './core.ts'
import { Engine } from './engine.ts'
import { EXAMPLE_MS, endDueExamples, startExample } from './example-account.ts'
import { liveHouseholds } from './owners.ts'
import { DEFAULT_OPENING, openHousehold } from './household.ts'

describe('the engine and the example household', () => {
  it('ends a due example on its pass, and only that', async () => {
    const clock = new FakeClock(Date.parse('2026-12-14T15:00:00Z'))
    const e = new Engine({ dbPath: ':memory:', moneyMode: 'paper' }, { clock, live: false })
    e.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', 'usr_real', 'real', 'Real', 'x', clock.now())
    openHousehold(e.db, 'usr_real', DEFAULT_OPENING, {}, clock.now())
    const ex = startExample(e.db, 'paper', { ip: '192.0.2.1', ua: 'test' }, clock.now())
    const ended = (): boolean => !!e.db.get('SELECT 1 FROM erasures WHERE person_id = ?', ex.personId)
    clock.advance(EXAMPLE_MS - 1000)
    await e.tick()
    expect(ended()).toBe(false)
    clock.advance(1000)
    await e.tick()
    expect(ended()).toBe(true)
    expect(e.db.get<{ n: number }>('SELECT COUNT(*) n FROM sessions WHERE user_id = ?', ex.personId)!.n).toBe(0)
    expect(e.db.get('SELECT 1 FROM erasures WHERE person_id = ?', 'usr_real')).toBeUndefined()
    expect(e.db.get<{ stop_at: number | null }>('SELECT stop_at FROM users WHERE id = ?', 'usr_real')!.stop_at).toBeNull()
  })
})

/**
 * R17 H-DEMO2: an example that has ended stays on disk (never deleted here) but leaves every engine loop over households.
 * The engine visits only what is live: the people and workspaces, and the examples still open.
 */
describe('the engine skips ended examples', () => {
  const build = (ended: number, real: number, open = 1) => {
    const clock = new FakeClock(Date.parse('2026-12-14T15:00:00Z'))
    const e = new Engine({ dbPath: ':memory:', moneyMode: 'paper' }, { clock, live: false })
    for (let i = 0; i < real; i++) {
      const id = `usr_real${String(i).padStart(3, '0')}`
      e.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', id, `real${i}`, 'Real', 'x', clock.now())
      openHousehold(e.db, id, DEFAULT_OPENING, {}, clock.now())
    }
    const endedIds: string[] = []
    for (let i = 0; i < ended; i++) {
      endedIds.push(startExample(e.db, 'paper', { ip: `192.0.2.${i % 250}`, ua: 'test' }, clock.now()).personId)
      if (i % 20 === 19) { clock.advance(EXAMPLE_MS + 1); endDueExamples(e.db, clock.now()) } else clock.advance(1)
    }
    clock.advance(EXAMPLE_MS + 1)
    endDueExamples(e.db, clock.now())
    const openIds = Array.from({ length: open }, (_, i) => startExample(e.db, 'paper', { ip: `198.51.100.${i}`, ua: 'test' }, clock.now()).personId)
    return { e, clock, endedIds, openIds }
  }

  it('the sweeps and the downtime notice leave out ended examples, keep open ones, and no row is deleted', async () => {
    const { e, clock, endedIds, openIds } = build(40, 5)
    const before = e.db.get<{ n: number }>('SELECT COUNT(*) n FROM users')!.n
    const bank = e.sweeps.dueForBank('', clock.now(), 10_000).map((h) => h.id)
    const recon = e.sweeps.dueForRecon('', clock.now(), 10_000).map((h) => h.id)
    for (const id of endedIds) { expect(bank).not.toContain(id); expect(recon).not.toContain(id) }
    for (const id of openIds) { expect(bank).toContain(id); expect(recon).toContain(id) }
    expect(bank.filter((id) => id.startsWith('usr_real'))).toHaveLength(5)
    expect(liveHouseholds(e.db).map((h) => h.id).sort()).toEqual([...bank].sort())
    expect(e.db.get<{ n: number }>('SELECT COUNT(*) n FROM users')!.n).toBe(before)
  })
})
