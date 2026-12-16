/**
 * Schema v11 part (b) (R15 US): quote_history.provider. A v10 database has no such column; migrating adds it, keeps every sample and leaves its provider NULL
 * (origin unknown: a public installation does not show it); a new sample records who published it.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { openDb, SCHEMA_VERSION } from './core.ts'
import { toSchemaV10, V11_COLUMNS } from './schema-fixture.ts'
import { makeKit } from './testkit.ts'
import { sqliteOnly } from './pg-sql.fixtures.ts'
const only = sqliteOnly('it migrates a v10 SQLite store file; openDb\'s migration steps run on a SQLite file only')

const columns = (d: DatabaseSync, t: string): string[] => (d.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name)
describe('schema v11 (b): quote_history.provider', () => {
  describe.skipIf(only.skip)('SQLite file' + only.note, () => { it('a v10 database lacks it; migrating adds it, keeps the old samples with a NULL provider and changes nothing else', () => {
    expect(SCHEMA_VERSION).toBe('11')
    const path = join(mkdtempSync(join(tmpdir(), 'qed-v11b-')), 'qed.db')
    const db = openDb(path)
    db.run("INSERT INTO quote_history (instrument_id, price_type, price, source_ts, recv_ts, provider) VALUES ('coindcx:BTCINR', 'bid', '5', 1, 2, 'coindcx')")
    db.close()
    toSchemaV10(path)
    const raw = new DatabaseSync(path, { readOnly: true })
    for (const [t, c] of V11_COLUMNS) expect(columns(raw, t)).not.toContain(c)
    expect((raw.prepare(`SELECT value FROM meta WHERE key = 'schema_version'`).get() as { value: string }).value).toBe('10')
    raw.close()
    const migrated = openDb(path)
    try {
      expect(migrated.get(`SELECT value FROM meta WHERE key = 'schema_version'`)).toEqual({ value: '11' })
      expect(columns(new DatabaseSync(path, { readOnly: true }), 'quote_history')).toContain('provider')
      expect(migrated.get<{ n: number; p: string | null }>('SELECT COUNT(*) n, MAX(provider) p FROM quote_history')).toEqual({ n: 1, p: null })
    } finally { migrated.close() }
  }) })
  it('a sample recorded now carries its provider', () => {
    const k = makeKit(); k.clock.advance(20_000)
    k.market.update({ instrumentId: 'coindcx:BTCINR', type: 'bid', price: '9', sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'synthetic' }); k.market.flush()
    expect(k.db.get<{ provider: string }>("SELECT provider FROM quote_history WHERE instrument_id = 'coindcx:BTCINR' AND price = '9'")).toEqual({ provider: 'synthetic' })
  })
})
