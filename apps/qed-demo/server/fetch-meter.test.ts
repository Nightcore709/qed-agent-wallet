/** The meter of paid provider calls is a table of the schema (not made at run time), counted by one guarded statement. */
import { describe, expect, it } from 'vitest'
import { makeKit } from './testkit.ts'
import { dbFetchMeter } from './fetch-meter.ts'

describe('the fetch meter', () => {
  it('its table is in schema.sql: a store has it before any meter is made (a read of it works), and making a meter creates nothing', () => {
    const k = makeKit({ user: false })
    expect(k.db.all('SELECT key, day, n FROM provider_fetches')).toEqual([])
    dbFetchMeter(k.db); expect(k.db.all('SELECT key FROM provider_fetches')).toEqual([])
  })
  it('takes up to the limit, per key and day, and no more; a second meter on the same database sees the same count (a restart)', () => {
    const k = makeKit({ user: false }); const m = dbFetchMeter(k.db)
    for (let i = 0; i < 3; i++) expect(m.take('p:c1', '2026-12-10', 3)).toBe(true)
    expect(m.take('p:c1', '2026-12-10', 3)).toBe(false); expect(dbFetchMeter(k.db).take('p:c1', '2026-12-10', 3)).toBe(false)
    expect(m.take('p:c1', '2026-12-11', 3)).toBe(true); expect(m.take('p:c2', '2026-12-10', 3)).toBe(true)
    expect(k.db.get<{ n: number }>('SELECT n FROM provider_fetches WHERE key = ? AND day = ?', 'p:c1', '2026-12-10')!.n).toBe(3)
  })
})
