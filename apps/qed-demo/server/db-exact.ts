/**
 * The exact reader (R17, ADR-4 amendment A2). Integers above 2^53 exist by design in the INTEGER copy of postings,
 * balances and holds (BIG_AMOUNT_COLUMNS, server/db-port.ts): up to 2^63 - 1. A plain get or all that meets one is an
 * ERR_OUT_OF_RANGE error on both engines, as it is today on SQLite. exactAll is the one way to read those columns as
 * numbers at all: it returns them as bigint, on both engines, and every other 64-bit integer exactly as all() would (a
 * number inside the safe range, the same error outside it). Readers of money use amount_text and need neither.
 *
 * Which columns are bigint is decided by where a result column comes from (its table and its name there), never by its
 * alias or its value: `SELECT amount AS n FROM postings` is a bigint, `SELECT amount + 0 FROM postings` is not.
 */
import type { SQLInputValue } from 'node:sqlite'
import type { Row } from './core.ts'
import { DbValueRefused, outOfRange } from './db-errors.ts'
import { BIG_AMOUNT_COLUMNS, type Db } from './db-port.ts'
import { refuseCompound, tokenize } from './db-sql.ts'
import { PgDb } from './pg-db.ts'

export function exactAll<T = Row>(db: Db, sql: string, ...params: SQLInputValue[]): T[] {
  if (db instanceof PgDb) return db.exactAll<T>(sql, ...params)
  // SQLite follows a column through a view or a UNION to the table it came from; PostgreSQL does not: neither is read exactly (m3)
  refuseCompound(sql)
  const views = new Set(db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'view'").map((v) => v.name.toLowerCase()))
  if (views.size) {
    const used = tokenize(sql).find((t) => (t.kind === 'word' || t.kind === 'name') && views.has(t.text.replace(/^"|"$/g, '').toLowerCase()))
    if (used) throw new DbValueRefused('exact-view', `The exact reader does not read through a view (${used.text}): which table a column came from is not the same on both engines. Read the table.`)
  }
  // SQLite: read every INTEGER as a bigint, then give back as numbers all but the named columns
  const statement = db.raw.prepare(sql)
  statement.setReadBigInts(true)
  const columns = statement.columns()
  const names = columns.map((c) => c.name)
  if (new Set(names).size !== names.length) throw new DbValueRefused('duplicate-column', 'Two result columns have the same name: the exact reader cannot tell them apart.')
  const big = columns.map((c) => c.table !== null && c.column !== null && (BIG_AMOUNT_COLUMNS[c.table] ?? []).includes(c.column))
  return statement.all(...params).map((found) => {
    const row = Object.create(null) as Record<string, unknown>
    for (let i = 0; i < names.length; i++) {
      const v = found[names[i]!]
      if (typeof v !== 'bigint' || big[i]) { row[names[i]!] = v; continue }
      const n = Number(v)
      if (!Number.isSafeInteger(n)) throw outOfRange(`Value is too large to be represented as a JavaScript number: ${v}`)
      row[names[i]!] = n
    }
    return row as T
  })
}
