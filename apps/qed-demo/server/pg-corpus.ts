/**
 * Every statement of the server, planned on PostgreSQL (R17, ADR-4 decision 16, stage 2 (d)): each SQL literal of the non-test server files is taken
 * as the codemod would leave it, its `?` numbered, and PREPAREd against the generated schema, which is exactly what the engine does before it
 * runs one (server/pg-worker.ts inferParamTypes). The statements that PostgreSQL refuses to plan are listed with the server's SQLSTATE and cause:
 * the work the codemod leaves for a person, and the failures that would stop the whole unit suite on PostgreSQL. A statement with a `${}` in it is
 * built at run time and is counted apart (the suite plans those when it meets them).
 */
import { numberPlaceholders } from './db-sql.ts'
import { DbStatementError, DbValueRefused } from './db-errors.ts'
import { encodeParam, OID } from './db-values.ts'
import { add, read, sourceFiles, type Entry } from './db-ratchet-scan.ts'
import { loadModel, rewriteSql, sqlLiterals } from './pg-codemod.ts'
import type { PgDb } from './pg-db.ts'

export interface Corpus { total: number; dynamic: number; unreadable: number; planned: number; failures: Map<string, Entry>; causes: Record<string, number> }
const squash = (s: string): string => s.replace(/\s+/g, ' ').trim()
/** The cause of a refusal in words that group alike statements. */
function cause(e: DbStatementError): string {
  const m = e.message
  if (e.sqlstate === '42601') return `syntax: ${/at or near "([^"]+)"/.exec(m)?.[1] ?? m.slice(0, 40)}`
  if (e.sqlstate === '42703') return `no such column: ${/column "([^"]+)"/.exec(m)?.[1] ?? ''}`
  if (e.sqlstate === '42P01') return `no such table: ${/relation "([^"]+)"/.exec(m)?.[1] ?? ''}`
  if (e.sqlstate === '42883') return `no such function or operator: ${m.replace(/\s+/g, ' ').slice(0, 70)}`
  if (e.sqlstate === '42P18') return 'a parameter whose type cannot be known (cast it)'
  return `${e.sqlstate}: ${m.slice(0, 70)}`
}

/** The value a typical call site binds for a parameter of each type the server infers: a number for a number, bytes for bytes, text for anything text-like. */
const NUMBERS: Record<number, unknown> = { [OID.int8]: 1, [OID.int4]: 1, [OID.int2]: 1, [OID.oid]: 1, [OID.float8]: 1.5, [OID.float4]: 1.5, [OID.numeric]: 1, [OID.bytea]: new Uint8Array(1) }
const sampleFor = (oid: number): unknown => (oid in NUMBERS ? NUMBERS[oid] : 'x')

export function planCorpus(db: PgDb, limit = Infinity): Corpus {
  const model = loadModel()
  const failures = new Map<string, Entry>(), causes: Record<string, number> = {}
  let total = 0, dynamic = 0, planned = 0, unreadable = 0
  const bridge = (db as unknown as { bridge: { call(b: unknown, w: string, ms?: number, tx?: number): unknown } }).bridge
  for (const rel of sourceFiles('constructs').filter((f) => f.startsWith('server/') && f.endsWith('.ts') && !/\.(test|spec|fixtures)\.ts$/.test(f))) {
    const lits = sqlLiterals(rel, read(rel))
    if (!lits) continue
    for (const { line, raw } of lits) {
      if (total >= limit) return { total, dynamic, unreadable, planned, failures, causes }
      total++
      const sql = rewriteSql(raw, model, rel).sql
      if (sql.includes('${')) { dynamic++; continue }
      // a literal that is only a fragment is not a statement
      if (!/^\s*(?:SELECT|INSERT|UPDATE|DELETE|WITH|REPLACE|VALUES)\b/i.test(sql)) { dynamic++; continue }
      let text: string
      try { text = numberPlaceholders(sql).text } catch { unreadable++; continue }
      try {
        const { types } = bridge.call({ op: 'describe', route: 'auto', text }, rel) as { types: number[] }
        // BIND typical values to the types the server inferred, as the engine does before it sends a statement
        types.forEach((oid, i) => { encodeParam(sampleFor(oid), oid, i + 1) })
        // the A3 shape: a number bound where json_extract (text) is compared with a parameter
        for (const m of text.matchAll(/json_extract\([^)]*\)\s*(?:<=|>=|<>|!=|=|<|>)\s*\$(\d+)/gi)) { const oid = types[Number(m[1]) - 1]; if (oid !== undefined) encodeParam(1, oid, Number(m[1])) }
        planned++
      }
      catch (e) {
        if (e instanceof DbValueRefused) {
          const c = `bind: ${e.reason}`
          causes[c] = (causes[c] ?? 0) + 1
          add(failures, `${rel}\t${c}\t${squash(sql).slice(0, 70)}`, line)
          continue
        }
        if (!(e instanceof DbStatementError)) throw e
        // a literal that stops mid-statement is the front of a statement the code finishes at run time: dynamic, not refused
        if (e.sqlstate === '42601' && /at end of input/.test(e.message)) { dynamic++; continue }
        const c = cause(e)
        causes[c] = (causes[c] ?? 0) + 1
        add(failures, `${rel}\t${c}\t${squash(sql).slice(0, 70)}`, line)
      }
    }
  }
  return { total, dynamic, unreadable, planned, failures, causes }
}
