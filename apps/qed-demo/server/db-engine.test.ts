/**
 * The engine switch (server/db-engine.ts): QED_DB_ENGINE=postgres makes openDb give a PgDb on a scratch database holding the generated schema;
 * unset it gives SQLite as it always did. PostgreSQL half only with a configured test server.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { type Db, openDb, SCHEMA_VERSION, SqliteDb } from './core.ts'
import { engines, openTestPostgres } from './db-kit.ts'
import { PgDb } from './pg-db.ts'

const pg = engines().find((e) => e.engine === 'postgres')!
afterEach(() => { delete process.env.QED_DB_ENGINE })

describe('openDb without the switch', () => {
  it('is SQLite, line for line as before, for no value and for "sqlite"', () => {
    for (const v of [undefined, 'sqlite', '']) {
      if (v === undefined) delete process.env.QED_DB_ENGINE; else process.env.QED_DB_ENGINE = v
      const db = openDb(':memory:')
      expect(db).toBeInstanceOf(SqliteDb)
      expect(db.get<{ value: string }>("SELECT value FROM meta WHERE key = 'schema_version'")!.value).toBe(SCHEMA_VERSION)
      db.close()
    }
  })
})

describe.skipIf(pg.skip)(`openDb with QED_DB_ENGINE=postgres on ${pg.name}`, () => {
  it('is a PgDb on its own scratch database with the schema and the schema version, dropped on close', () => {
    process.env.QED_DB_ENGINE = 'postgres'
    const a = openDb(':memory:'), b = openDb(':memory:')
    try {
      expect(a).toBeInstanceOf(PgDb)
      expect(a.path).not.toBe(b.path)
      expect(a.get<{ value: string }>("SELECT value FROM meta WHERE key = 'schema_version'")!.value).toBe(SCHEMA_VERSION)
      a.run("INSERT INTO meta (key, value) VALUES ('only-in-a', '1')")
      expect(b.get("SELECT 1 AS one FROM meta WHERE key = 'only-in-a'")).toBeUndefined()
      expect(a.get<{ n: number }>("SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = 'public'")!.n).toBeGreaterThanOrEqual(106)
    } finally { a.close(); b.close() }
  })

  // R17 PG5: a database the test never closed is given back when the test ends (server/pg-test-cleanup.ts), its connections closed FIRST: the
  // first cut dropped it under open connections, whose worker then retried a database that was gone and filled the server's connection slots.
  // It is not dropped: the next openDb in this file gets it back as new (server/db-kit.ts SEED_SQL), and the file's end drops it.
  let left: Db | null = null
  it('a test leaves its database open, with a row in it', () => {
    process.env.QED_DB_ENGINE = 'postgres'
    left = openDb(':memory:')
    left.run("INSERT INTO meta (key, value) VALUES ('left-behind', '1')")
  })
  it('the next test finds its connections closed, and the next openDb gets the same database back as new', () => {
    const pgLeft = left as PgDb
    expect(pgLeft.state).toBe('closed')
    const name = pgLeft.path.slice(pgLeft.path.lastIndexOf('/') + 1)
    const admin = openTestPostgres('postgres')
    try { expect(admin.get<{ n: number }>('SELECT COUNT(*) AS n FROM pg_stat_activity WHERE datname = ?', name)!.n).toBe(0) } finally { admin.close() }
    process.env.QED_DB_ENGINE = 'postgres'
    const again = openDb(':memory:')
    try {
      expect(again.path).toBe(pgLeft.path)
      expect(again.get("SELECT 1 AS one FROM meta WHERE key = 'left-behind'")).toBeUndefined()
      expect(again.get<{ value: string }>("SELECT value FROM meta WHERE key = 'schema_version'")!.value).toBe(SCHEMA_VERSION)
    } finally { again.close() }
  })
})
