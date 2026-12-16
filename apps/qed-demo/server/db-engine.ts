/**
 * The engine switch for tests and for the evidence run (R17, ADR-4 decision 16, stage 2 (d)): with QED_DB_ENGINE=postgres, `openDb` (server/core.ts)
 * gives a PgDb on a scratch database of the local test server instead of a SQLite file, so that the test kit and every test that goes through
 * openDb run on PostgreSQL. Unset, or `sqlite`, it is not called and nothing changes.
 *
 * The scratch database is a clone of a template built once from the GENERATED schema (server/pg-schema.ts, with the tables the call sites order by
 * rowid), so opening one costs a file copy. It is dropped when the handle is closed; one a test never closed is dropped when the process ends, and
 * only by the run that made it (server/db-kit.ts RUN_ID). The server is the one named by QED_TEST_POSTGRES: on this computer only.
 */
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeKit, freshDb, openPathDb, SEED_SQL } from './db-kit.ts'
import type { Db } from './db-port.ts'
import { generatePgSchema, readSchemaSql } from './pg-schema.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
let schemaText: string | null = null
const open = new Set<{ close(): void }>()
let hooked = false

/** The generated schema, once per process. */
export function enginePgSchema(): string {
  if (schemaText === null) {
    const rowid = JSON.parse(readFileSync(join(HERE, 'pg-rowid-tables.json'), 'utf8')) as string[]
    schemaText = generatePgSchema(readSchemaSql(HERE), { rowidTables: rowid }).sql
  }
  return schemaText
}

/**
 * Runs fn with the switch off, so that openDb inside it gives SQLite whatever QED_DB_ENGINE says: for a test whose subject is a SQLite file
 * (the move's source, server/pg-move.ts), which the switch would otherwise replace with PostgreSQL (R17 PG5).
 */
export function onSqlite<T>(fn: () => T): T {
  const was = process.env.QED_DB_ENGINE
  delete process.env.QED_DB_ENGINE
  try { return fn() } finally { if (was !== undefined) process.env.QED_DB_ENGINE = was }
}

/**
 * A scratch PostgreSQL database holding the schema; `schemaVersion` is what openDb records. For ':memory:' a database of its own, which
 * closing the handle gives back (db-kit SEED_SQL); for a store path the one database that path names in this run (db-kit openPathDb), as
 * a file is one file whoever opens it, which closing the handle leaves for the next open.
 */
export function openEnginePg(schemaVersion: string, path = ':memory:'): Db {
  const schema = { sqlite: '', postgres: enginePgSchema() + SEED_SQL }
  if (path !== ':memory:' && path !== '') {
    const at = openPathDb(resolve(path), schema)
    if (at.made) at.db.tx(() => { at.db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', 'schema_version', schemaVersion) })
    const handle = { close: at.close }
    open.add(handle)
    at.db.close = (): void => { open.delete(handle); at.close() }
    hookExit()
    return at.db
  }
  // a clone the last test is done with comes back as new (db-kit SEED_SQL): one made and dropped per kit kept fseventsd at two cores (R17 PG5)
  const fresh = freshDb('postgres', schema, {}, { reuse: true })
  const db = fresh.db
  db.tx(() => { db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', 'schema_version', schemaVersion) })
  const handle = { close: () => fresh.close() }
  open.add(handle)
  const close = db.close.bind(db)
  db.close = (): void => { if (open.delete(handle)) fresh.close(); else close() }
  hookExit()
  return db
}

function hookExit(): void {
  if (hooked) return
  hooked = true
  // a database a test never closed: dropped when the process ends (this run's own, by name)
  process.on('exit', () => { for (const h of [...open]) { try { h.close() } catch { /* the server is gone */ } } try { closeKit() } catch { /* ditto */ } })
}
