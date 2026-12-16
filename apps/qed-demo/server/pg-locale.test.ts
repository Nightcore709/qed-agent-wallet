/**
 * The database's locale (server/pg-worker.ts open): LOWER() on the target must fold ASCII only, as SQLite's does, so a database whose provider is not libc or
 * whose LC_COLLATE or LC_CTYPE is not C is refused at connect, by name. PostgreSQL 17, locale and functions-string pages (docs/handoff/r17/pg-readings.md).
 */
import { afterAll, describe, expect, it } from 'vitest'
import { DbUnreachable } from './db-errors.ts'
import { closeKit, engines, openTestPostgres, RUN_ID, testPostgres } from './db-kit.ts'
import { openPg } from './pg-db.ts'

const pg = engines().find((e) => e.engine === 'postgres')!
afterAll(() => closeKit())

describe.skipIf(pg.skip)('a database that is not in the C locale', () => {
  it('is refused at connect, naming LC_CTYPE; a C database is accepted', () => {
    const admin = openTestPostgres('postgres')
    const name = `qed_kit_${RUN_ID}_locale`
    try {
      admin.maintenance(`CREATE DATABASE ${name} TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'en_US.UTF-8' LC_CTYPE 'en_US.UTF-8'`)
      let e: unknown
      try { openPg({ ...testPostgres()!, database: name }, { connectMs: 2_000, statementTimeoutMs: 1_500, lockTimeoutMs: 500, transactionTimeoutMs: 3_000, idleInTransactionMs: 1_000 }) } catch (x) { e = x }
      expect(e).toBeInstanceOf(DbUnreachable)
      expect((e as Error).message).toMatch(/locale is not C[^]*LC_CTYPE en_US\.UTF-8/)
      const ok = openPg({ ...testPostgres()!, database: 'postgres' })
      ok.close()
    } finally { try { admin.maintenance(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`) } catch { /* closeKit drops this run's leftovers */ } admin.close() }
  })
})
