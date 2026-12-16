/**
 * Typed database errors (ADR-4 decision 2, amendment A1): the classes later wiring tells apart, PostgreSQL's error
 * classes on today's storage-fault kinds, and the same word for the same refusal on both engines.
 */
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { DbCommitUnknown, DbError, dbErrorKind, DbStatementError, DbStatementRefused, DbUnreachable, DbValueRefused, fromWire, pgStorageKind, toWire } from './db-errors.ts'
import { storageErrorKind, storageMessage } from './incidents.ts'

const server = (sqlstate: string, message: string): DbStatementError => new DbStatementError({ sqlstate, message })

describe('PostgreSQL error classes on the storage-fault kinds of server/incidents.ts', () => {
  const cases: [string, string, 'full' | 'io' | null][] = [
    ['53100', 'could not extend file "base/16384/16397": No space left on device', 'full'],
    ['53100', 'could not write to file "pg_wal/xlogtemp.123": No space left on device', 'full'],
    ['58030', 'could not read block 7 in file "base/16384/16397": Input/output error', 'io'],
    ['58030', 'could not fsync file "base/16384/16397": Input/output error', 'io'],
    ['58P01', 'could not open file "base/16384/16397": No such file or directory', 'io'],
    ['XX001', 'invalid page in block 3 of relation base/16384/16397', 'io'],
    ['XX002', 'index "postings_account" contains unexpected zero page at block 4', 'io'],
    ['25006', 'cannot execute INSERT in a read-only transaction', 'io'],
    ['42501', 'could not open file "base/16384/16397": Read-only file system', 'io'],
    // not storage faults: a refusal, a busy lock, a limit, a full connection table, memory
    ['23505', 'duplicate key value violates unique constraint "users_handle_key"', null],
    ['23514', 'new row for relation "postings" violates check constraint "postings_amount_text_check"', null],
    ['55P03', 'canceling statement due to lock timeout', null],
    ['57014', 'canceling statement due to statement timeout', null],
    ['53300', 'sorry, too many clients already', null],
    ['53200', 'out of memory', null],
    ['42601', 'syntax error at or near "FORM"', null],
  ]

  it('each class is the kind the engine already knows how to act on, and nothing else is', () => {
    for (const [sqlstate, message, kind] of cases) {
      expect(pgStorageKind(sqlstate, message), `${sqlstate} ${message}`).toBe(kind)
      const e = server(sqlstate, message)
      expect(e.storageKind, sqlstate).toBe(kind)
      // today's function, unchanged, gives the same answer for the typed error
      expect(storageErrorKind(e), `storageErrorKind for ${sqlstate}`).toBe(kind)
      expect(e.sqlstate).toBe(sqlstate)
      expect(e.message).toContain(message)
      if (kind) expect(storageMessage(kind)).toMatch(/Nothing was changed by this request/)
    }
  })

  it('a database that cannot be reached, a refused statement and an unknown commit are not storage faults', () => {
    for (const e of [new DbUnreachable('connect', 'connect ECONNREFUSED 127.0.0.1:14920'), new DbUnreachable('timeout', 'no answer within 12000 ms'), new DbCommitUnknown('lost', 'the connection ended after COMMIT was sent'), new DbStatementRefused('opens-with-comment', 'refused'), new DbValueRefused('not-finite', 'refused')]) {
      expect(e.storageKind).toBeNull()
      expect(storageErrorKind(e)).toBeNull()
    }
  })
})

describe('the classes later wiring tells apart', () => {
  it('each is its own class, a DbError and an Error, and carries its reason as data', () => {
    const unreachable = new DbUnreachable('lost', 'the connection ended', '57P01')
    const unknown = new DbCommitUnknown('timeout', 'no answer to COMMIT within 12000 ms')
    const refused = server('23505', 'duplicate key value violates unique constraint "t_pkey"')
    for (const e of [unreachable, unknown, refused]) { expect(e).toBeInstanceOf(DbError); expect(e).toBeInstanceOf(Error) }
    expect(unreachable).not.toBeInstanceOf(DbCommitUnknown)
    expect(unknown).not.toBeInstanceOf(DbUnreachable)
    expect(refused).not.toBeInstanceOf(DbUnreachable)
    expect([unreachable.name, unknown.name, refused.name]).toEqual(['DbUnreachable', 'DbCommitUnknown', 'DbStatementError'])
    expect([unreachable.reason, unreachable.sqlstate, unknown.reason, refused.kind]).toEqual(['lost', '57P01', 'timeout', 'unique'])
  })

  it('an error crosses the thread boundary as plain data and comes back as the same class with the same fields', () => {
    const originals = [
      new DbUnreachable('connect', 'connect ECONNREFUSED 127.0.0.1:1', null),
      new DbUnreachable('lost', 'terminating connection due to administrator command', '57P01'),
      new DbCommitUnknown('lost', 'the connection ended after COMMIT was sent'),
      new DbStatementError({ sqlstate: '23505', message: 'duplicate key value violates unique constraint "t_pkey"', severity: 'ERROR', detail: 'Key (id)=(1) already exists.', constraint: 't_pkey', table: 't', column: null }),
      server('53100', 'could not extend file "base/1/2": No space left on device'),
      new DbStatementRefused('several-statements', 'More than one statement'),
      new DbValueRefused('not-finite', 'Parameter 1 is NaN'),
    ]
    for (const e of originals) {
      const wire = structuredClone(toWire(e))
      const back = fromWire(wire)
      expect(back.constructor).toBe(e.constructor)
      expect(back.message).toBe(e.message)
      expect({ ...back }).toEqual({ ...e })
    }
    const range = fromWire(structuredClone(toWire(Object.assign(new RangeError('too large'), { code: 'ERR_OUT_OF_RANGE' }))))
    expect(range).toBeInstanceOf(RangeError)
    expect((range as RangeError & { code: string }).code).toBe('ERR_OUT_OF_RANGE')
    // anything else is a fault of the engine's own code: it arrives as a plain Error that names what it was
    expect(fromWire(toWire(new TypeError('x is not a function'))).message).toBe('TypeError: x is not a function')
  })
})

describe('the same word for the same refusal on both engines', () => {
  const sqlite = (setup: string, sql: string): unknown => {
    const db = new DatabaseSync(':memory:')
    try { db.exec('PRAGMA foreign_keys = ON'); db.exec(setup); db.exec(sql); return null } catch (e) { return e } finally { db.close() }
  }

  it('SQLite\'s extended result codes and PostgreSQL\'s SQLSTATEs give one kind each', () => {
    const t = 'CREATE TABLE p (id INTEGER PRIMARY KEY, u TEXT UNIQUE, n TEXT NOT NULL, c INTEGER CHECK (c > 0)) STRICT; CREATE TABLE k (id TEXT PRIMARY KEY, p INTEGER REFERENCES p(id)) STRICT; CREATE TRIGGER no_delete BEFORE DELETE ON p BEGIN SELECT RAISE(ABORT, \'p is append-only\'); END;'
    const row = `INSERT INTO p (id, u, n, c) VALUES (1, 'a', 'x', 1);`
    const pairs: [string, unknown, string][] = [
      ['unique', sqlite(t, `${row} INSERT INTO p (id, u, n, c) VALUES (2, 'a', 'x', 1)`), '23505'],
      ['unique', sqlite(t, `${row} INSERT INTO p (id, u, n, c) VALUES (1, 'b', 'x', 1)`), '23505'],
      ['unique', sqlite(t, `INSERT INTO k (id) VALUES ('a'); INSERT INTO k (id) VALUES ('a')`), '23505'],
      ['not-null', sqlite(t, `INSERT INTO p (id, u, c) VALUES (1, 'a', 1)`), '23502'],
      ['check', sqlite(t, `INSERT INTO p (id, u, n, c) VALUES (1, 'a', 'x', 0)`), '23514'],
      ['foreign-key', sqlite(t, `INSERT INTO k (id, p) VALUES ('a', 99)`), '23503'],
      ['trigger', sqlite(t, `${row} DELETE FROM p`), 'P0001'],
      ['datatype', sqlite(t, `INSERT INTO p (id, u, n, c) VALUES (1, 'a', 'x', 'not a number')`), '22P02'],
      ['syntax', sqlite(t, 'SELEC 1'), '42601'],
    ]
    for (const [kind, sqliteError, sqlstate] of pairs) {
      expect(sqliteError, kind).toBeInstanceOf(Error)
      expect(dbErrorKind(sqliteError), `SQLite ${kind}: ${(sqliteError as Error).message}`).toBe(kind)
      expect(dbErrorKind(server(sqlstate, 'the server said no')), `PostgreSQL ${sqlstate}`).toBe(kind)
    }
    expect((pairs[6]![1] as Error).message).toBe('p is append-only')
    expect(dbErrorKind(server('55P03', 'canceling statement due to lock timeout'))).toBe('busy')
    expect(dbErrorKind(Object.assign(new Error('database is locked'), { errcode: 5 }))).toBe('busy')
    expect(dbErrorKind(Object.assign(new Error('database is locked'), { errcode: 517 }))).toBe('busy')
    expect(dbErrorKind(server('57014', 'canceling statement due to statement timeout'))).toBe('limit')
    expect(dbErrorKind(new Error('a programming error'))).toBeNull()
    expect(dbErrorKind(null)).toBeNull()
  })
})
