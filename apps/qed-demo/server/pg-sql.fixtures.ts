/**
 * Test helpers that say one thing on either engine (R17 PG5): the few statements a test writes for itself that SQLite and
 * PostgreSQL spell differently. Only tests import this file (a .fixtures.ts file, read by the ratchets as test code); it
 * holds no rule of the product.
 */
import { readFileSync } from 'node:fs'
import type { Db } from './db-port.ts'
import { PgDb } from './pg-db.ts'
import { readSchemaSql, tableModel } from './pg-schema.ts'

/** Whether the handle is the PostgreSQL engine (QED_DB_ENGINE=postgres, server/db-engine.ts). */
export const onPostgres = (db: Db): boolean => db instanceof PgDb

/**
 * A number bound where only its use types the parameter (json_set's value): PostgreSQL reads such a parameter as text, and PgDb refuses a
 * number bound to text, so the statement names the type. It is the type SQLite gives the bound number: INTEGER for a whole number, REAL
 * for any other, so SQLite stores exactly what it stored before.   json_set(profile_json, '$.line', ${asNumber(v)})
 */
export const asNumber = (v: number): string => (Number.isInteger(v) ? 'CAST(? AS BIGINT)' : 'CAST(? AS DOUBLE PRECISION)')

/**
 * Rows that break a foreign key on purpose (a run row without its instruction). SQLite: the foreign_keys pragma is turned off, as these tests
 * always did, and left off. PostgreSQL: the named tables' triggers, its foreign keys among them, are lifted while fn runs (the test server's owner).
 */
export function withoutForeignKeys(db: Db, tables: string[], fn: () => void): void {
  if (!onPostgres(db)) { db.exec('PRAGMA foreign_keys = OFF'); fn(); return }
  for (const t of tables) db.exec(`ALTER TABLE ${t} DISABLE TRIGGER ALL`)
  try { fn() } finally { for (const t of tables) db.exec(`ALTER TABLE ${t} ENABLE TRIGGER ALL`) }
}

/**
 * A write that fails as if the process had stopped there or the disk were full: inserts into `table` (those `when` holds for) are refused with
 * `message`. SQLite: the trigger the tests always wrote (TEMP when asked), text for text. PostgreSQL: a function and a trigger of that name
 * (a `when` of '1', always, has no WHEN clause there). Returns the way to take it away.
 */
export function failInserts(db: Db, o: { name: string; table: string; when?: string; message: string; temp?: boolean }): () => void {
  if (!onPostgres(db)) {
    db.exec(`CREATE ${o.temp ? 'TEMP ' : ''}TRIGGER ${o.name} BEFORE INSERT ON ${o.temp ? 'main.' : ''}${o.table}${o.when ? ` WHEN ${o.when}` : ''} BEGIN SELECT RAISE(ABORT, '${o.message}'); END`)
    return () => db.exec(`DROP TRIGGER ${o.name}`)
  }
  db.exec(`CREATE FUNCTION ${o.name}_fn() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION '${o.message}'; END $f$`)
  db.exec(`CREATE TRIGGER ${o.name} BEFORE INSERT ON ${o.table} FOR EACH ROW${o.when && o.when !== '1' ? ` WHEN (${o.when})` : ''} EXECUTE FUNCTION ${o.name}_fn()`)
  return () => { db.exec(`DROP TRIGGER ${o.name} ON ${o.table}`); db.exec(`DROP FUNCTION ${o.name}_fn()`) }
}

/** A unique constraint's refusal, in each engine's words (the same refusal: server/db-errors.ts dbErrorKind says 'unique' for both). */
export const UNIQUE_VIOLATION = /UNIQUE constraint failed|duplicate key value violates unique constraint/
/** A CHECK constraint's refusal, in each engine's words (dbErrorKind: 'check'). */
export const CHECK_VIOLATION = /CHECK constraint failed|violates check constraint/

/** The whole suite runs on PostgreSQL (the engine switch, server/db-engine.ts). */
export const ON_PG_ENGINE = process.env.QED_DB_ENGINE === 'postgres'
/**
 * A test whose subject is SQLite itself (its file, its migrations of older files, its PRAGMAs, its backup of the file): under the engine
 * switch it is skipped, and its name says why. On SQLite the name is unchanged.
 *   const only = sqliteOnly('it copies the SQLite file'); describe.skipIf(only.skip)(`archives${only.note}`, () => { ... })
 */
export function sqliteOnly(why: string): { skip: boolean; note: string } {
  return { skip: ON_PG_ENGINE, note: ON_PG_ENGINE ? ` [skipped on PostgreSQL, SQLite only: ${why}]` : '' }
}

/**
 * The ORDER BY that puts a table's rows in one order on either engine (R17 PG6), for a test that digests or samples them: the rowid alias
 * (INTEGER PRIMARY KEY) where the table has one; `rowid` where the PostgreSQL schema makes that column (server/pg-rowid-tables.json), which
 * is SQLite's own rowid; otherwise the primary key, which every other table of the schema has. `desc` orders each column backwards. A table
 * the schema does not hold keeps SQLite's rowid.
 *   SELECT * FROM t WHERE ... ORDER BY ${rowOrder('t')}
 */
let rowOrders: Map<string, string[]> | null = null
export function rowOrder(table: string, desc = false): string {
  if (!rowOrders) {
    const rowid = new Set(JSON.parse(readFileSync(new URL('./pg-rowid-tables.json', import.meta.url), 'utf8')) as string[])
    rowOrders = new Map([...tableModel(readSchemaSql())].map(([name, t]) => [name, t.rowidAlias ? [t.rowidAlias] : rowid.has(name) || !t.primaryKey.length ? ['rowid'] : t.primaryKey]))
  }
  return (rowOrders.get(table) ?? ['rowid']).map((c) => (desc ? `${c} DESC` : c)).join(', ')
}

/**
 * DROP TRIGGER, the way a test removes a guard to forge a row. SQLite names the trigger alone; PostgreSQL also names its
 * table, read from its catalogue.
 */
export function dropTrigger(db: Db, name: string, opts: { ifExists?: boolean } = {}): void {
  const ifExists = opts.ifExists ? 'IF EXISTS ' : ''
  if (!onPostgres(db)) { db.exec(`DROP TRIGGER ${ifExists}${name}`); return }
  const t = db.get<{ tbl: string }>("SELECT c.relname AS tbl FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid WHERE g.tgname = ? AND c.relnamespace = 'public'::regnamespace", name)
  if (!t) { if (opts.ifExists) return; throw new Error(`no such trigger: ${name}`) }
  db.exec(`DROP TRIGGER ${ifExists}${name} ON ${t.tbl}`)
}
