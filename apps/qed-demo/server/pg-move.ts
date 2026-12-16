/**
 * Moving a database from SQLite to PostgreSQL (R17, ADR-4 decision 9 with amendment A8), and the proofs that it moved whole.
 *
 * The source is FROZEN by the caller first (maintenance mode, the engine stopped, a final sealed backup: docs/handoff/r17/pg-move-runbook.md);
 * this reads it and writes nothing to it. The target is a PostgreSQL database that holds the generated schema (server/pg-schema.ts) and no row.
 * Tables are copied, in the order the foreign keys need, inside ONE transaction of the target: either everything is there or nothing is.
 * Every INTEGER is read from SQLite as a bigint and bound as one, so nothing passes through a JavaScript number; the source's rowid is carried
 * into the explicit order columns (an INTEGER PRIMARY KEY is that column; the others get the identity column `rowid`); the identity sequences are
 * then advanced past the copied maximum.
 *
 * The proofs, each computed where the data is, never through JavaScript numbers:
 *   counts     the number of rows of every table, on each side;
 *   digests    a SHA-256 of every table's rows as canonical text, in source order, built IN SQL on each side (length-prefixed values, hex for bytes,
 *              NULL marked apart from the text "NULL"). Floating-point columns are left out of the text (the two engines print a fraction differently)
 *              and compared apart, by exact binary value (A8);
 *   verify     the application's own check (the ledger and receipt chains) on each side, when the caller gives one;
 *   identity   an insert into every table that has an identity column, with the next value: it must succeed and be greater than every copied one.
 * A source whose text cannot be stored (a NUL byte), whose number is outside 64 bits or whose row a CHECK of the target refuses stops the move with the
 * table and the reason, and the target keeps nothing.
 */
import { createHash } from 'node:crypto'
import type { SQLInputValue } from 'node:sqlite'
import { SqliteDb } from './core.ts'
import { DbStatementError } from './db-errors.ts'
import type { Db } from './db-port.ts'
import type { PgDb } from './pg-db.ts'
import { POSTGRES_ONLY_INDEXES, type PgSchema } from './pg-schema.ts'

interface Col { name: string; type: string; pk: number }
export interface TableProof { table: string; sqliteRows: number; postgresRows: number; sqliteDigest: string; postgresDigest: string; floatColumns: string[]; floatsEqual: boolean; ok: boolean }
export interface IdentityProof { table: string; column: string; maxCopied: string; method: 'insert' | 'sequence'; next: string; ok: boolean }
/** One side's run of the application's own check: `ran` says it ran at all (a check that could not run is not a pass); `ok` is its answer. */
export interface VerifySide { ran: boolean; ok: boolean; detail: unknown }
export interface MoveReport {
  tables: TableProof[]
  identity: IdentityProof[]
  verify: { sqlite: VerifySide; postgres: VerifySide } | null
  ok: boolean
  ms: number
}
export interface MoveOptions {
  schema: PgSchema
  /** The schema version the installation is at (core.ts SCHEMA_VERSION): the source's meta.schema_version must be exactly it. */
  schemaVersion: string
  /** The tables that got the identity column `rowid` (server/pg-rowid-tables.json). */
  rowidTables?: readonly string[]
  /** The application's own check, run on a database of EACH engine: it returns what it found and whether that is clean, or throws when it cannot run. */
  verify: (db: Db) => { ok: boolean; detail?: unknown }
  batch?: number
  /** For the tests only: runs inside the move's transaction after the copy, so that a proof that fails there can be seen to leave the target empty. */
  afterCopy?: (dst: PgDb) => void
}
/** The move was refused, before it touched the target or by a proof that failed before COMMIT: nothing was kept. */
export class MoveRefused extends Error {
  readonly report: MoveReport | null
  constructor(message: string, report: MoveReport | null = null) { super(message); this.name = 'MoveRefused'; this.report = report }
}

const quoteId = (s: string): string => `"${s.replaceAll('"', '""')}"`

function columns(src: SqliteDb, table: string): Col[] {
  return src.all<{ name: string; type: string; pk: number }>(`SELECT name, type, pk FROM pragma_table_info('${table}')`).map((c) => ({ name: c.name, type: c.type, pk: c.pk }))
}
/** The text of one value as the digest sees it: `-` for NULL, else its length, a colon and its text. Built by SQL on each engine. */
const sqliteCell = (c: Col): string => `CASE WHEN ${quoteId(c.name)} IS NULL THEN '-' ELSE length(${c.type === 'BLOB' ? `hex(${quoteId(c.name)})` : `CAST(${quoteId(c.name)} AS TEXT)`}) || ':' || ${c.type === 'BLOB' ? `hex(${quoteId(c.name)})` : `CAST(${quoteId(c.name)} AS TEXT)`} END`
const postgresCell = (c: Col): string => {
  const v = c.type === 'BLOB' ? `upper(encode(${quoteId(c.name)}, 'hex'))` : `${quoteId(c.name)}::text`
  return `CASE WHEN ${quoteId(c.name)} IS NULL THEN '-' ELSE length(${v}) || ':' || ${v} END`
}
const SEP31 = (e: 'sqlite' | 'postgres'): string => (e === 'sqlite' ? 'char(31)' : 'chr(31)')

/** The order the digests and the float comparison read in, the same key on both sides: the rowid alias, the carried `rowid`, else the primary key, else the row's own text (`rt`). */
function orderBy(cols: Col[], table: string, rowidTables: ReadonlySet<string>, alias: string | null): string {
  if (alias) return quoteId(alias)
  if (rowidTables.has(table)) return 'rowid'
  const pk = cols.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => quoteId(c.name))
  return pk.length ? pk.join(', ') : 'rt'
}

/**
 * Refuses the move unless the source is exactly the schema the target has: the same tables (a source table the schema lacks would vanish from
 * the target with every proof still green), the same columns in the same order (a column only the target has would take an unseen default), and the
 * schema version the installation is at.
 */
export function checkSchemaMatch(src: SqliteDb, dst: PgDb, opts: MoveOptions): void {
  const problems: string[] = []
  const rowid = new Set(opts.rowidTables ?? [])
  const sourceTables = src.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'").map((r) => r.name).sort()
  const schemaTables = [...opts.schema.tables].sort()
  const extra = sourceTables.filter((t) => !schemaTables.includes(t)), missing = schemaTables.filter((t) => !sourceTables.includes(t))
  if (extra.length) problems.push(`the source has tables the schema does not make (they would not be moved): ${extra.join(', ')}`)
  if (missing.length) problems.push(`the schema makes tables the source does not have: ${missing.join(', ')}`)
  const target = new Map<string, string[]>()
  for (const r of dst.all<{ t: string; c: string }>("SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema = 'public' AND table_name IN (SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE') ORDER BY table_name, ordinal_position")) target.set(r.t, [...(target.get(r.t) ?? []), r.c])
  const targetExtra = [...target.keys()].filter((t) => !schemaTables.includes(t))
  if (targetExtra.length) problems.push(`the target has tables the schema does not make: ${targetExtra.join(', ')}`)
  for (const t of schemaTables) {
    const want = opts.schema.columns[t] ?? []
    const have = sourceTables.includes(t) ? columns(src, t).map((c) => c.name) : []
    if (sourceTables.includes(t) && have.join() !== want.join()) problems.push(`${t}: the source's columns (${have.join(', ')}) are not the schema's (${want.join(', ')})`)
    const there = (target.get(t) ?? []).filter((c) => !(rowid.has(t) && c === 'rowid'))
    if (target.has(t) && there.join() !== want.join()) problems.push(`${t}: the target's columns (${there.join(', ')}) are not the schema's (${want.join(', ')})`)
  }
  // the rules and the indexes: the rows could all arrive and the append-only triggers, the unique indexes and the lookups still be gone
  const same = (what: string, side: string, have: string[], want: string[]): void => {
    const miss = want.filter((n) => !have.includes(n)), extraN = have.filter((n) => !want.includes(n))
    if (miss.length) problems.push(`the ${side} is missing the ${what} the schema makes: ${miss.join(', ')}`)
    if (extraN.length) problems.push(`the ${side} has ${what} the schema does not make: ${extraN.join(', ')}`)
  }
  const wantIndexes = opts.schema.indexes ?? [], wantTriggers = opts.schema.triggers
  same('triggers', 'source', src.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name").map((r) => r.name), wantTriggers)
  same('indexes', 'source', src.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name").map((r) => r.name), wantIndexes.filter((n) => !POSTGRES_ONLY_INDEXES.includes(n)))
  same('triggers', 'target', dst.all<{ name: string }>("SELECT tgname AS name FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN (SELECT oid FROM pg_class WHERE relnamespace = 'public'::regnamespace) AND tgname NOT LIKE '%_no_truncate' ORDER BY tgname").map((r) => r.name), wantTriggers)
  same('indexes', 'target', dst.all<{ name: string }>("SELECT c.relname AS name FROM pg_class c JOIN pg_index x ON x.indexrelid = c.oid WHERE c.relnamespace = 'public'::regnamespace AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = c.oid) ORDER BY c.relname").map((r) => r.name), wantIndexes)
  const version = src.get<{ value: string }>("SELECT value FROM meta WHERE key = 'schema_version'")?.value
  if (version !== opts.schemaVersion) problems.push(`the source's schema version is ${String(version)}, not ${opts.schemaVersion}: migrate it first`)
  if (problems.length) throw new MoveRefused(`The move is refused, and nothing was touched:\n  ${problems.join('\n  ')}`)
}

/** The proof phase on its own: counts, digests and floats of every table, each computed where the data is, on a source and a target that are both there to read. */
export function proveTables(src: SqliteDb, dst: PgDb, opts: MoveOptions): TableProof[] {
  const rowidTables = new Set(opts.rowidTables ?? [])
  const proofs: TableProof[] = []
  for (const t of opts.schema.tables) {
    const cols = columns(src, t)
    const floats = cols.filter((c) => c.type === 'REAL').map((c) => c.name)
    const text = cols.filter((c) => c.type !== 'REAL')
    const pk = cols.filter((c) => c.pk > 0)
    const alias = pk.length === 1 && pk[0]!.type === 'INTEGER' ? pk[0]!.name : null
    const lite = text.length ? text.map(sqliteCell).join(` || ${SEP31('sqlite')} || `) : "'-'"
    const pg = text.length ? text.map(postgresCell).join(` || ${SEP31('postgres')} || `) : "'-'"
    const order = orderBy(cols, t, rowidTables, alias)
    const sqliteRows = src.get<{ c: number }>(`SELECT COUNT(*) AS c FROM ${t}`)!.c
    const postgresRows = dst.get<{ c: number }>(`SELECT COUNT(*) AS c FROM ${t}`)!.c
    // SQLite has no SHA-256 in SQL: its canonical row text is made in SQL and hashed as it streams out, in the same order
    const h = createHash('sha256')
    for (const row of src.raw.prepare(`SELECT rt FROM (SELECT ${lite} AS rt, rowid AS rowid, * FROM ${t}) ORDER BY ${order}`).iterate() as Iterable<{ rt: string }>) { h.update(row.rt); h.update('\u001e') }
    const sqliteDigest = h.digest('hex')
    const postgresDigest = dst.get<{ d: string }>(`SELECT encode(sha256(convert_to(COALESCE(string_agg(rt || chr(30), '' ORDER BY ${order}), ''), 'UTF8')), 'hex') AS d FROM (SELECT ${pg} AS rt, * FROM ${t}) q`)!.d
    const floatsEqual = floats.length === 0 || compareFloats(src, dst, t, floats, order === 'rt' ? floats.map(quoteId).join(', ') : order)
    proofs.push({ table: t, sqliteRows, postgresRows, sqliteDigest, postgresDigest, floatColumns: floats, floatsEqual, ok: sqliteRows === postgresRows && sqliteDigest === postgresDigest && floatsEqual })
  }
  return proofs
}

/** An insert into every table that has an identity column, with the next value, rolled back (see identityProof). */
export function proveIdentity(src: SqliteDb, dst: PgDb, opts: MoveOptions): IdentityProof[] {
  const rowidTables = new Set(opts.rowidTables ?? [])
  const out: IdentityProof[] = []
  for (const t of opts.schema.tables) { const cols = columns(src, t); for (const c of identityColumns(t, cols, opts, rowidTables)) out.push(identityProof(dst, t, c, cols)) }
  return out
}

const runVerify = (fn: NonNullable<MoveOptions['verify']>, db: Db): VerifySide => {
  try { const r = fn(db); return { ran: true, ok: r.ok, detail: r.detail ?? r.ok } }
  catch (e) { return { ran: false, ok: false, detail: `could not run: ${(e as Error).message.slice(0, 200)}` } }
}

/**
 * The SQLite source is held, from the schema check until after the target's COMMIT, by BEGIN IMMEDIATE: a writer that comes in meanwhile waits (or is
 * refused by SQLite's busy limit), so that a row written after its table was proved cannot be lost. Readers are not held (the source is in WAL mode).
 * Nothing is written to the source: the lock is released by ROLLBACK, which ends the transaction and changes nothing. If the lock cannot be had, the move is refused.
 */
export function moveToPostgres(src: SqliteDb, dst: PgDb, opts: MoveOptions): MoveReport {
  try { src.raw.exec('BEGIN IMMEDIATE') } catch (e) { throw new MoveRefused(`The source is being written to, so it is not frozen and the move is refused: ${(e as Error).message}`) }
  try { return moveLocked(src, dst, opts) }
  finally { try { src.raw.exec('ROLLBACK') } catch { /* no transaction left to end */ } }
}

function moveLocked(src: SqliteDb, dst: PgDb, opts: MoveOptions): MoveReport {
  if (typeof opts.verify !== 'function') throw new MoveRefused('The move is refused, and nothing was touched: it needs the application\'s own check of the books (verify), run on both sides before it reports ok.')
  const started = performance.now()
  const rowidTables = new Set(opts.rowidTables ?? [])
  const batch = opts.batch ?? 200
  const tables = opts.schema.tables
  // 1. the source is the schema, and the target is empty
  checkSchemaMatch(src, dst, opts)
  for (const t of tables) {
    const n = dst.get<{ c: number }>(`SELECT COUNT(*) AS c FROM ${t}`)!.c
    if (n !== 0) throw new MoveRefused(`The target is not empty: ${t} holds ${n} rows. A move starts from the schema alone.`)
  }
  const info = new Map(tables.map((t) => [t, columns(src, t)]))

  // 2. copy, prove, and only then commit: a proof that fails rolls the whole move back, and the target keeps nothing
  let report: MoveReport | null = null
  try {
    dst.tx(() => {
      for (const t of tables) {
        const cols = info.get(t)!
        const withRowid = rowidTables.has(t)
        const names = [...cols.map((c) => quoteId(c.name)), ...(withRowid ? ['rowid'] : [])]
        const stmt = src.raw.prepare(`SELECT ${[...cols.map((c) => quoteId(c.name)), ...(withRowid ? ['rowid AS "__rowid"'] : [])].join(', ')} FROM ${t} ORDER BY rowid`)
        stmt.setReadBigInts(true)
        const rows = stmt.all() as Record<string, unknown>[]
        for (let i = 0; i < rows.length; i += batch) {
          const slice = rows.slice(i, i + batch)
          const params: unknown[] = []
          const marks = slice.map((r) => { const vals = [...cols.map((c) => r[c.name]), ...(withRowid ? [r['__rowid']] : [])]; params.push(...vals); return `(${vals.map(() => '?').join(', ')})` })
          try { dst.run(`INSERT INTO ${t} (${names.join(', ')}) OVERRIDING SYSTEM VALUE VALUES ${marks.join(', ')}`, ...(params as SQLInputValue[])) }
          catch (e) { throw new MoveRefused(`Moving ${t} stopped at row ${i + 1}: ${e instanceof DbStatementError ? `${e.kind} (${e.sqlstate}) ${e.message}` : (e as Error).message}`) }
        }
      }
      // the sequences carry on from the largest copied value
      for (const t of tables) for (const c of identityColumns(t, info.get(t)!, opts, rowidTables))
        dst.get(`SELECT setval(pg_get_serial_sequence('${t}', '${c}'), COALESCE((SELECT max(${quoteId(c)}) FROM ${t}), 1), (SELECT count(*) > 0 FROM ${t})) AS v`)
      opts.afterCopy?.(dst)
      // the proofs, still inside the transaction
      const proofs = proveTables(src, dst, opts)
      const identity = proveIdentity(src, dst, opts)
      const verify: NonNullable<MoveReport['verify']> = { sqlite: runVerify(opts.verify, src), postgres: runVerify(opts.verify, dst) }
      const ok = proofs.every((p) => p.ok) && identity.every((i) => i.ok) && (verify.sqlite.ran && verify.sqlite.ok && verify.postgres.ran && verify.postgres.ok)
      report = { tables: proofs, identity, verify, ok, ms: Math.round(performance.now() - started) }
      if (!ok) {
        const named = [...proofs.filter((p) => !p.ok).map((p) => `table ${p.table} (rows ${p.sqliteRows}/${p.postgresRows}${p.sqliteDigest !== p.postgresDigest ? ', digest differs' : ''}${p.floatsEqual ? '' : ', floats differ'})`), ...identity.filter((i) => !i.ok).map((i) => `identity ${i.table}.${i.column}`), ...(verify ? (['sqlite', 'postgres'] as const).filter((k) => !(verify![k].ran && verify![k].ok)).map((k) => `verify on ${k}: ran ${verify![k].ran}, ${JSON.stringify(verify![k].detail).slice(0, 120)}`) : [])]
        throw new MoveRefused(`A proof failed, so the move was rolled back and the target holds nothing: ${named.join('; ')}`, report)
      }
    })
  } catch (e) { if (e instanceof MoveRefused) throw e; throw new MoveRefused(`The move failed and was rolled back: ${(e as Error).message}`, report) }
  return report!
}

function identityColumns(table: string, cols: Col[], opts: MoveOptions, rowidTables: ReadonlySet<string>): string[] {
  const out: string[] = []
  if (opts.schema.identityTables.includes(table)) { const pk = cols.filter((c) => c.pk > 0); if (pk.length === 1 && pk[0]!.type === 'INTEGER') out.push(pk[0]!.name) }
  if (rowidTables.has(table)) out.push('rowid')
  return out
}

/** Real columns compared by exact binary value, row by row in the same order: -0, NaN and the last digit all count. */
function compareFloats(src: SqliteDb, dst: PgDb, table: string, floats: string[], order: string): boolean {
  const sel = floats.map(quoteId).join(', ')
  const a = src.all<Record<string, number | null>>(`SELECT ${sel} FROM ${table} ORDER BY ${order}`)
  const b = dst.all<Record<string, number | null>>(`SELECT ${sel} FROM ${table} ORDER BY ${order}`)
  if (a.length !== b.length) return false
  const bits = (v: number | null): string => (v === null ? 'null' : Buffer.from(new Float64Array([v]).buffer).toString('hex'))
  for (let i = 0; i < a.length; i++) for (const f of floats) if (bits(a[i]![f]!) !== bits(b[i]![f]!)) return false
  return true
}

/**
 * An insert into the table with its next identity value. A copy of the table's last row is tried first (it satisfies the table's other rules); if the
 * table's own rules refuse the copy (a unique constraint on another column), the next value of the sequence is shown to be above every copied one. The
 * attempt is rolled back, and the sequence is put back where it was.
 */
function identityProof(dst: PgDb, table: string, column: string, cols: Col[]): IdentityProof {
  const max = dst.get<{ m: string | null }>(`SELECT max(${quoteId(column)})::text AS m FROM ${table}`)!.m ?? '0'
  const others = cols.filter((c) => c.name !== column).map((c) => quoteId(c.name))
  let method: IdentityProof['method'] = 'sequence', next = '0'
  const seq = dst.get<{ s: string }>(`SELECT pg_get_serial_sequence('${table}', '${column}') AS s`)!.s
  const ROLLBACK = new Error('rolled back on purpose')
  try {
    dst.tx(() => {
      if (others.length && max !== '0') {
        try {
          const got = dst.get<{ n: string }>(`INSERT INTO ${table} (${others.join(', ')}) SELECT ${others.join(', ')} FROM ${table} ORDER BY ${quoteId(column)} DESC LIMIT 1 RETURNING ${quoteId(column)}::text AS n`)
          if (got) { method = 'insert'; next = got.n }
        } catch { /* the table's own rules refused the copy: shown by the sequence instead */ }
      }
      if (method === 'sequence') next = dst.get<{ n: string }>(`SELECT nextval('${seq}')::text AS n`)!.n
      throw ROLLBACK
    })
  } catch (e) { if (e !== ROLLBACK) throw e }
  dst.get(`SELECT setval('${seq}', GREATEST(${max}, 1), ${max !== '0'}) AS v`)
  return { table, column, maxCopied: max, method, next, ok: BigInt(next) > BigInt(max) }
}
