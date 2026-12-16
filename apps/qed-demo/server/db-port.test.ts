/**
 * The database port (ADR-4 decision 1): `Db` is an interface, today's code is `SqliteDb`, and nothing a caller could see
 * has changed. The behaviour both engines must share is pinned in server/pg-engine.test.ts and
 * server/db-value-contract.test.ts; this file holds only what the rename itself must keep.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { Db, openDb, SqliteDb } from './core.ts'
import { onSqlite } from './db-engine.ts'
import type { Db as DbPort } from './db-port.ts'

const HERE = dirname(fileURLToPath(import.meta.url))

describe('the database port', () => {
  it('`new Db(path)` still makes the SQLite engine, whose own name is SqliteDb', () => {
    expect(Db).toBe(SqliteDb)
    const db = new Db(':memory:')
    expect(db).toBeInstanceOf(SqliteDb)
    expect(db.raw).toBeInstanceOf(DatabaseSync)
    expect(db.path).toBe(':memory:')
    db.close()
    const opened = onSqlite(() => openDb(':memory:'))   // the default engine: the switch (QED_DB_ENGINE) is not this test's subject
    expect(opened).toBeInstanceOf(SqliteDb)
    expect(opened.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', 'schema_version')?.value).toMatch(/^\d+$/)
    opened.close()
  })

  it('code that takes a `Db` accepts any object with the port\'s members, not only the SQLite class', () => {
    // Before the port, `Db` was a class with private fields: no other object could be passed where one was expected, so a
    // second engine could not exist. This must type-check (npx tsc --noEmit) as well as run.
    const calls: string[] = []
    const other: DbPort = {
      get raw(): DatabaseSync { throw new Error('no SQLite handle here') },
      path: 'another engine',
      run: (sql) => { calls.push(sql); return { changes: 1 } },
      get: () => undefined,
      all: () => [],
      exec: () => {},
      inTransaction: false,
      keep: (fn) => fn(),
      tx: (fn) => fn(),
      close: () => {},
    }
    const usesTheWrapper = (db: Db): number => db.tx(() => db.run('UPDATE t SET x = 1').changes)
    expect(usesTheWrapper(other)).toBe(1)
    expect(calls).toEqual(['UPDATE t SET x = 1'])
    const real: Db = new SqliteDb(':memory:')
    expect(real.inTransaction).toBe(false)
    real.close()
  })

  it('the SQLite engine has every member of the port and no other public one', () => {
    const db = new SqliteDb(':memory:')
    const own = Object.getOwnPropertyNames(SqliteDb.prototype).filter((n) => n !== 'constructor' && n !== 'prep' && n !== 'replayKept').sort()
    expect(own).toEqual(['all', 'close', 'exec', 'get', 'inTransaction', 'keep', 'run', 'tx'])
    db.close()
  })

  it('the edit to server/core.ts stays the size it was meant to be: one class, renamed in place', () => {
    const core = readFileSync(join(HERE, 'core.ts'), 'utf8')
    expect(core.match(/^export class \w+/gm)).toEqual(['export class AppError', 'export class FakeClock', 'export class SqliteDb'])
    expect(core).toContain('export class SqliteDb implements DbPort {')
    expect(core).toContain('export const Db = SqliteDb')
    expect((core.match(/new DatabaseSync\(/g) ?? []).length).toBe(1)
  })
})
