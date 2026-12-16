/**
 * The call-site codemod (R17, ADR-4 decision 6): rewrites the SQL of the call sites to the subset that SQLite and PostgreSQL both
 * accept and read the same way. It is RE-RUNNABLE (a second run changes nothing), reads the newest tree, and touches only
 * string and template literals that read as SQL (server/db-ratchet-scan.ts sqlLike). What it cannot turn with certainty it
 * does not touch: it lists the statement as MANUAL with the reason, so that nothing is rewritten by guess.
 *
 * Each rewrite means the same on SQLite (server/pg-codemod.test.ts runs the original and the rewritten text on SQLite, and on
 * PostgreSQL, and compares the rows):
 *   insert-or-ignore     INSERT OR IGNORE INTO ... becomes INSERT INTO ... ON CONFLICT DO NOTHING, ONLY where the table cannot refuse a row for any other reason: OR IGNORE
 *                        also skips a NOT NULL and a CHECK failure, which ON CONFLICT raises. Every other site is MANUAL (a person proves it has only uniqueness conflicts).
 *   insert-or-replace    INSERT OR REPLACE INTO t (all columns) becomes ON CONFLICT (primary key) DO UPDATE SET c = excluded.c. Only when
 *                        every column is listed and the table has no other unique constraint (a REPLACE would delete a row that conflicts on
 *                        another one, and reset a column not listed); otherwise MANUAL.
 *   is-null-safe         `a IS ?` and `a IS b` become IS NOT DISTINCT FROM, `a IS NOT ?` IS DISTINCT FROM (SQLite reads both, identically).
 *   cast-integer         CAST(x AS INTEGER) becomes CAST(x AS BIGINT) (PostgreSQL's INTEGER is 32 bits; SQLite reads BIGINT as an integer);
 *                        AS REAL becomes AS DOUBLE PRECISION.
 *   nocase-handle        users.handle is COLLATE NOCASE: `handle = ?` becomes LOWER(handle) = LOWER(?), equal on both engines for ASCII. A handle of another table (payees) is case-sensitive in SQLite and untouched.
 *   json-compare         json_extract(...) <, <=, >, >= ? and `$.version = ?` are numbers: CAST(json_extract(...) AS BIGINT) <op> ?. Any other comparison of json_extract with a parameter is MANUAL (the type bound decides).
 *   like                 `a LIKE ?` becomes LOWER(a) LIKE LOWER(?): SQLite folds ASCII case in LIKE, PostgreSQL does not.
 *   order-nulls          ORDER BY a nullable column gets NULLS FIRST (ascending) or NULLS LAST (descending): SQLite sorts NULL as the smallest value,
 *                        PostgreSQL as the largest. A term the codemod cannot resolve to a column is MANUAL.
 *   order-rowid          ORDER BY rowid on a table with an INTEGER PRIMARY KEY is that column; on any other table it stays rowid and the table is
 *                        listed in `rowidTables`, for which the generated schema (server/pg-schema.ts) has an identity column of that name.
 *   alias-case           AS escalatedAt becomes AS "escalatedAt": PostgreSQL folds an unquoted alias to lower case and JavaScript would read undefined.
 *                        The quoted name is the same name on SQLite.
 *   ifnull               IFNULL( becomes COALESCE(.
 * What it lists as MANUAL: PRAGMA, GLOB, VACUUM, ATTACH, sqlite_master, BEGIN IMMEDIATE, REPLACE INTO, RAISE, a scalar MIN or MAX, IIF, TYPEOF,
 * TOTAL, GROUP_CONCAT, json_set and the other json functions, rowid outside ORDER BY, DELETE with ORDER BY or LIMIT.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { APP, blankComments, lineOf, read, sourceFiles, sqlLike, type Entry } from './db-ratchet-scan.ts'
import { tokenize, type SqlToken } from './db-sql.ts'
import { readSchemaSql, tableModel, type TableInfo } from './pg-schema.ts'

export type Model = Map<string, TableInfo>
export const loadModel = (): Model => tableModel(readSchemaSql(join(APP, 'server')))

export interface Rewrite { sql: string; changes: string[]; manual: string[]; rowidTables: string[] }

const PH = (n: number): string => `QEDPH${n}QED`
const isWord = (t: SqlToken | undefined, w?: string): boolean => t?.kind === 'word' && (w === undefined || t.text.toUpperCase() === w)
/** Index of the next token that is not a space, from i (inclusive), or -1. */
const nextAt = (ts: SqlToken[], i: number): number => { for (let k = i; k < ts.length; k++) if (ts[k]!.kind !== 'space') return k; return -1 }
const prevAt = (ts: SqlToken[], i: number): number => { for (let k = i; k >= 0; k--) if (ts[k]!.kind !== 'space') return k; return -1 }
const join_ = (ts: SqlToken[]): string => ts.map((t) => t.text).join('')

/** The tables a statement reads from or writes to, by name and by alias: `FROM t a`, `JOIN t AS a`, `UPDATE t`, `INSERT INTO t`. */
function tablesOf(ts: SqlToken[], model: Model): Map<string, TableInfo> {
  const found = new Map<string, TableInfo>()
  const words = ts.map((t, i) => [t, i] as const).filter(([t]) => t.kind !== 'space' && t.kind !== 'comment')
  for (let w = 0; w < words.length; w++) {
    const [t] = words[w]!
    if (!isWord(t) || !/^(FROM|JOIN|UPDATE|INTO)$/i.test(t.text)) continue
    const nm = words[w + 1]?.[0]
    if (!nm || nm.kind !== 'word') continue
    const table = model.get(nm.text)
    if (!table) continue
    found.set(nm.text, table)
    let a = words[w + 2]?.[0]
    if (isWord(a, 'AS')) a = words[w + 3]?.[0]
    if (a && a.kind === 'word' && !/^(WHERE|ON|JOIN|LEFT|RIGHT|INNER|OUTER|CROSS|GROUP|ORDER|LIMIT|UNION|SET|VALUES|USING|NATURAL|HAVING|SELECT|RETURNING|ON)$/i.test(a.text)) found.set(a.text, table)
  }
  return found
}

function manualKinds(ts: SqlToken[], text: string): string[] {
  const out: string[] = []
  const has = (re: RegExp): boolean => re.test(text)
  if (has(/\bPRAGMA\b/i)) out.push('pragma')
  if (has(/\bGLOB\b/i)) out.push('glob')
  if (has(/\bVACUUM\b/i)) out.push('vacuum')
  if (has(/\bATTACH\b/i)) out.push('attach')
  if (has(/\bsqlite_(?:master|schema|sequence)\b/i)) out.push('sqlite-master')
  if (has(/\bBEGIN\s+(?:IMMEDIATE|EXCLUSIVE|DEFERRED)\b/i)) out.push('begin-immediate')
  if (has(/\bREPLACE\s+INTO\b/i)) out.push('replace-into')
  if (has(/\bRAISE\s*\(/i)) out.push('raise')
  if (has(/\b(?:IIF|TYPEOF|TOTAL|GROUP_CONCAT|PRINTF|STRFTIME|DATETIME|JULIANDAY|UNIXEPOCH|RANDOMBLOB|ZEROBLOB)\s*\(/i)) out.push('sqlite-function')
  if (has(/\bjson_(?:set|each|tree|array|object|type|valid|remove|insert|replace|patch|group_\w+|quote)\s*\(/i)) out.push('json-function')
  if (has(/\bDELETE\s+FROM\b[^]*\b(?:ORDER\s+BY|LIMIT)\b/i)) out.push('delete-with-order-or-limit')
  // a scalar MIN or MAX, `MIN(a, b)`
  for (let i = 0; i < ts.length; i++) {
    const t = ts[i]!
    if (t.kind !== 'word' || !/^(MIN|MAX)$/i.test(t.text)) continue
    const o = nextAt(ts, i + 1)
    if (o < 0 || ts[o]!.kind !== 'open') continue
    let depth = 0, comma = false
    for (let k = o; k < ts.length; k++) { const x = ts[k]!; if (x.kind === 'open') depth++; else if (x.kind === 'close' && --depth === 0) break; else if (x.text === ',' && depth === 1) comma = true }
    if (comma) { out.push('scalar-min-max'); break }
  }
  return out
}

/**
 * The json_extract comparisons that are numbers BY CONSTRUCTION, each with the code that makes it so. Only these are rewritten to CAST(... AS BIGINT):
 * on SQLite, CAST of a JSON string is 0 (or its leading digits), which is not what json_extract returns for it, so the cast is only the same answer
 * where the value can only be a number. Every other json_extract compared with a parameter is MANUAL.
 */
export const NUMERIC_JSON_SITES: readonly { file: string; path: string; why: string }[] = [
  { file: 'server/venues.ts', path: '$.expiresAt', why: 'pv_orders.meta_json.expiresAt is the order\'s `expiresAt?: number` (server/venues.ts:41), checked as a number at :296-297 and compared with the clock at :132' },
  { file: 'server/programs.ts', path: '$.version', why: 'program_events.detail_json.version is written as `{ version: next }`, a number (server/programs.ts:1570), and bound as a number' },
  { file: 'server/runner.ts', path: '$.version', why: 'written as `{ version: p.live_version }`, a number column\'s value (server/runner.ts:109), bound as p.live_version' },
  { file: 'server/views.ts', path: '$.version', why: 'the same program_events.version (written at server/programs.ts:1570 and server/runner.ts:109), bound as Number(v.version)' },
  { file: 'server/liquidity.ts', path: '$.version', why: 'the same program_events.version, bound as the version number v' },
]
/**
 * Sites of INSERT OR IGNORE that a person has read and found to have only uniqueness conflicts to ignore: every NOT NULL column is listed with
 * a value the code sets and never NULL, and nothing the statement binds can fail a CHECK (where the table has one, the code checks the row first).
 * OR IGNORE also skips a NOT NULL or CHECK failure on SQLite; ON CONFLICT DO NOTHING raises it, which is the intended behaviour for a value that
 * cannot occur. A new site is not on this list until someone has read it.
 */
export const OR_IGNORE_REVIEWED: readonly { file: string; table: string; why: string }[] = [
  { file: 'server/auth.ts', table: 'meta', why: "the key is a literal and the value is 32 random bytes in hex" },
  { file: 'server/chain-books.ts', table: 'assets', why: 'id, kind, name and scale come from the token list, a typed record' },
  { file: 'server/chain-books.ts', table: 'chain_books', why: 'the household id and the network constant' },
  { file: 'server/channel-terms.ts', table: 'channel_terms', why: 'every bound column is a typed, non-null value of the validated terms record' },
  { file: 'server/core.ts', table: 'memberships', why: 'the migration copies NOT NULL columns of users, so no value is NULL' },
  { file: 'server/core.ts', table: 'chain_books', why: 'a key read from meta and two literals' },
  { file: 'server/execute.ts', table: 'notices', why: "the notice record's level, kind, title and body are typed strings; subject and dedupe are nullable columns" },
  { file: 'server/market.ts', table: 'daily_values', why: 'the instrument id, the date, the price text and the source are non-null strings of the parsed feed row' },
  { file: 'server/securities.ts', table: 'daily_values', why: 'a generated price text, the synthetic source constant' },
  { file: 'server/synthetic.ts', table: 'daily_values', why: 'a generated price text, the synthetic source constant' },
  { file: 'server/notify.ts', table: 'notice_delivery', why: 'the notice id, the household, an urgency name and a computed time' },
  { file: 'server/prepared.ts', table: 'prepared', why: 'the kind, subject, workspace, person, method and session are the verified approver\'s own fields' },
  { file: 'server/registry.ts', table: 'assets', why: 'the registry constants' },
  { file: 'server/registry.ts', table: 'terms', why: 'the registry constants' },
  { file: 'server/runner.ts', table: 'runs', why: 'every NOT NULL column is set by the runner; the reason and finished_at columns are nullable' },
  { file: 'server/spending-history.ts', table: 'spending_history', why: 'checkHistoryRow validates the row first, so the kind and source CHECKs cannot fail' },
  { file: 'server/test-passkey.ts', table: 'users', why: 'a test helper with literal values' },
  { file: 'server/test-passkey.ts', table: 'memberships', why: 'a test helper with literal values' },
]
/**
 * Tables that are ordered by their implicit rowid where the table is not named in the statement: server/records.ts digests every table a purge
 * removes with `SELECT * FROM ${t.table} WHERE ... ORDER BY rowid`. A test (pg-codemod.test.ts) holds this list to what records.ts TABLES says.
 */
export const DYNAMIC_ROWID_TABLES: readonly string[] = ["outbox","outbox_log","outbox_resolutions","accounts","entries","balances","holds","lots","receipts","chain_books","chain_closings","recon_runs","payees","bills","xb_payments","xb_payees","runs","pv_payments","disputes","approval_signatures","prepared","programs","program_versions","earn_jobs","earn_disputes","directory_listings","adviser_reviews","conversations","risk_not_me","channel_consents","esign_consents","consents","ideas","commerce_mandates","paper_mandates","dispute_pauses","channel_terms","institution_setups","revocations","revocation_channels"]
/** The index of the token that closes the bracket opened at ts[open]. */
function closeOf(ts: SqlToken[], open: number): number { let d = 0; for (let k = open; k < ts.length; k++) { if (ts[k]!.kind === 'open') d++; if (ts[k]!.kind === 'close' && --d === 0) return k } return -1 }

/** Rewrites one SQL text (its `${}` already replaced by placeholder words). */
function rewriteText(sql: string, model: Model, file: string): Rewrite {
  const changes: string[] = [], manual: string[] = [], rowidTables = new Set<string>()
  let text = sql
  const pass = (name: string, fn: (ts: SqlToken[]) => string | null): void => {
    const out = fn(tokenize(text))
    if (out !== null && out !== text) { text = out; changes.push(name) }
  }

  // insert-or-ignore
  pass('insert-or-ignore', (ts) => {
    const first = nextAt(ts, 0)
    if (first < 0 || !isWord(ts[first], 'INSERT')) return null
    const or = nextAt(ts, first + 1)
    if (!isWord(ts[or], 'OR')) return null
    const kind = nextAt(ts, or + 1)
    if (!isWord(ts[kind], 'IGNORE')) return null
    const intoAt = nextAt(ts, kind + 1), tnAt = nextAt(ts, intoAt + 1)
    const table = model.get(ts[tnAt]?.text ?? '')
    const open0 = nextAt(ts, tnAt + 1)
    const listed = ts[open0]?.kind === 'open' ? join_(ts.slice(open0 + 1, closeOf(ts, open0))).split(',').map((c) => c.trim()) : null
    // only where the table cannot refuse a row for another reason: no CHECK, and every NOT NULL column has a default or is the rowid alias
    const reviewed = OR_IGNORE_REVIEWED.some((r) => r.file === file && r.table === ts[tnAt]?.text)
    const refusable = !reviewed && (!table || table.hasCheck || table.columns.some((c) => c.notNull && !c.hasDefault && !(c.primaryKey && c.type === 'INTEGER')) || listed === null)
    if (refusable) { manual.push(`insert-or-ignore into ${ts[tnAt]?.text}: OR IGNORE also skips a NOT NULL or CHECK failure, which ON CONFLICT raises; a person proves the site has only uniqueness conflicts`); return null }
    const body = [...ts.slice(0, first + 1), { kind: 'space', text: ' ', at: 0 } as SqlToken, ...ts.slice(nextAt(ts, kind + 1))]
    // the end of the statement: before a top-level RETURNING, else before trailing spaces and a semicolon
    let depth = 0, end = -1
    for (let i = 0; i < body.length; i++) { const t = body[i]!; if (t.kind === 'open') depth++; else if (t.kind === 'close') depth--; else if (depth === 0 && isWord(t, 'RETURNING')) { end = i; break } }
    if (/\bSELECT\b/i.test(join_(body)) && !/\bWHERE\b/i.test(join_(body))) { manual.push('insert-or-ignore: INSERT ... SELECT without a WHERE needs one before ON CONFLICT (SQLite reads the clause as part of the SELECT)'); return null }
    let cut = end >= 0 ? end : body.length
    while (cut > 0 && (body[cut - 1]!.kind === 'space' || body[cut - 1]!.kind === 'semi')) cut--
    return `${join_(body.slice(0, cut))} ON CONFLICT DO NOTHING${end >= 0 ? ' ' : ''}${join_(body.slice(end >= 0 ? end : body.length))}`.replace(/\s+$/, (m) => (end >= 0 ? '' : m))
  })

  // insert-or-replace
  pass('insert-or-replace', (ts) => {
    const first = nextAt(ts, 0)
    if (first < 0 || !isWord(ts[first], 'INSERT')) return null
    const or = nextAt(ts, first + 1)
    if (!isWord(ts[or], 'OR')) return null
    const kind = nextAt(ts, or + 1)
    if (!isWord(ts[kind], 'REPLACE')) return null
    const into = nextAt(ts, kind + 1), tn = nextAt(ts, into + 1)
    const table = model.get(ts[tn]?.text ?? '')
    const open = nextAt(ts, tn + 1)
    if (!table || ts[open]?.kind !== 'open') { manual.push('insert-or-replace: the table or its column list is not known'); return null }
    let close = open, depth = 0
    for (let i = open; i < ts.length; i++) { if (ts[i]!.kind === 'open') depth++; if (ts[i]!.kind === 'close' && --depth === 0) { close = i; break } }
    const cols = join_(ts.slice(open + 1, close)).split(',').map((c) => c.trim())
    const all = table.columns.map((c) => c.name)
    if (cols.length !== all.length || !all.every((c) => cols.includes(c))) { manual.push(`insert-or-replace into ${table.name}: not every column is listed, and a REPLACE resets the others`); return null }
    if (table.uniques.length) { manual.push(`insert-or-replace into ${table.name}: another unique constraint exists, and a REPLACE deletes a row that conflicts on it`); return null }
    if (!table.primaryKey.length) { manual.push(`insert-or-replace into ${table.name}: no primary key`); return null }
    const rest = join_(ts.slice(close + 1)).replace(/[\s;]+$/, '')
    const set = cols.filter((c) => !table.primaryKey.includes(c)).map((c) => `${c} = excluded.${c}`)
    const upsert = set.length ? `DO UPDATE SET ${set.join(', ')}` : 'DO NOTHING'
    if (/\bRETURNING\b/i.test(rest)) { manual.push('insert-or-replace: with RETURNING'); return null }
    return `${join_(ts.slice(0, first + 1))} INTO ${table.name} (${cols.join(', ')})${rest.startsWith(' ') || rest.startsWith('\n') ? '' : ' '}${rest} ON CONFLICT (${table.primaryKey.join(', ')}) ${upsert}`
  })

  // IS / IS NOT with an operand that is not NULL
  pass('is-null-safe', (ts) => {
    let changed = false
    const out: string[] = []
    for (let i = 0; i < ts.length; i++) {
      const t = ts[i]!
      if (isWord(t, 'IS')) {
        let n = nextAt(ts, i + 1)
        const not = isWord(ts[n], 'NOT')
        if (not) n = nextAt(ts, n + 1)
        const x = ts[n]
        if (x && !(isWord(x, 'NULL') || isWord(x, 'TRUE') || isWord(x, 'FALSE') || isWord(x, 'DISTINCT') || isWord(x, 'UNKNOWN') || isWord(x, 'NOT'))) {
          out.push(not ? 'IS DISTINCT FROM ' : 'IS NOT DISTINCT FROM ')
          i = n - 1; changed = true; continue
        }
      }
      out.push(t.text)
    }
    return changed ? out.join('') : null
  })

  // casts
  pass('cast-integer', (ts) => {
    let changed = false
    const out: string[] = []
    for (let i = 0; i < ts.length; i++) {
      const t = ts[i]!
      if (isWord(t, 'AS')) {
        const n = nextAt(ts, i + 1)
        if (isWord(ts[n], 'INTEGER') && followedByClose(ts, n)) { out.push(t.text, ' ', 'BIGINT'); i = n; changed = true; continue }
        if (isWord(ts[n], 'REAL') && followedByClose(ts, n)) { out.push(t.text, ' ', 'DOUBLE PRECISION'); i = n; changed = true; continue }
      }
      out.push(t.text)
    }
    return changed ? out.join('') : null
  })

  // users.handle is COLLATE NOCASE
  pass('nocase-handle', (ts) => {
    const tables = tablesOf(ts, model)
    const holders = [...new Set(tables.values())].filter((t) => t.columns.some((c) => c.name === 'handle'))
    const edits: { from: number; to: number; text: string }[] = []
    for (let i = 0; i < ts.length; i++) {
      if (!(ts[i]!.kind === 'word' && ts[i]!.text.toLowerCase() === 'handle')) continue
      const dot = prevAt(ts, i - 1), qual = ts[dot]?.text === '.' ? ts[prevAt(ts, dot - 1)] : undefined
      let owner: TableInfo | undefined
      if (qual) owner = tables.get(qual.text)
      else if (holders.length === 1) owner = holders[0]
      else if (holders.some((t) => t.columns.some((c) => c.name === 'handle' && c.nocase))) { manual.push('nocase-handle: an unqualified handle beside another table\'s handle: it is not known whose it is; qualify it'); continue }
      if (!owner || !owner.columns.some((c) => c.name === 'handle' && c.nocase)) continue
      const from = qual ? prevAt(ts, dot - 1) : i
      const before = prevAt(ts, from - 1)
      if (ts[before]?.kind === 'open' && isWord(ts[prevAt(ts, before - 1)], 'LOWER')) continue   // already LOWER(handle)
      // ORDER BY handle, GROUP BY handle: NOCASE orders and groups without regard to case
      let k = from - 1, depth = 0, inClause = false
      for (; k >= 0; k--) {
        const t = ts[k]!
        if (t.kind === 'close') depth++
        else if (t.kind === 'open') { if (depth === 0) break; depth-- }
        else if (depth === 0 && isWord(t, 'BY')) { inClause = true; break }
        else if (depth === 0 && /^(WHERE|SELECT|FROM|ON|AND|OR|SET|HAVING|JOIN|VALUES)$/i.test(t.text) && t.kind === 'word') break
      }
      if (inClause) { manual.push('nocase-handle: ORDER BY or GROUP BY handle: NOCASE orders without regard to case, and the "C" ordering does not'); continue }
      const op = nextAt(ts, i + 1)
      let opText = ts[op]?.text ?? '', after = op + 1
      if (opText === '<' && ts[after]?.text === '>') { opText = '<>'; after++ } else if (opText === '!' && ts[after]?.text === '=') { opText = '!='; after++ }
      if (isWord(ts[op], 'IN') || (isWord(ts[op], 'NOT') && isWord(ts[nextAt(ts, op + 1)], 'IN'))) { manual.push('nocase-handle: handle IN (...): each value would need LOWER()'); continue }
      if (isWord(ts[op], 'LIKE') || isWord(ts[op], 'NOT')) continue   // LIKE is the like pass's
      if (opText !== '=' && opText !== '<>' && opText !== '!=') {
        // the other way round: `? = handle`
        const p1 = prevAt(ts, from - 1)
        if (ts[p1]?.text === '=' || ts[p1]?.text === '>' && ts[prevAt(ts, p1 - 1)]?.text === '<') manual.push('nocase-handle: a parameter or string compared with handle on its left (`? = handle`)')
        continue
      }
      const rhs = nextAt(ts, after)
      const r = ts[rhs]
      if (!r || !(r.kind === 'param' || r.kind === 'string' || (r.kind === 'word' && /^QEDPH\d+QED$/.test(r.text)))) { manual.push('nocase-handle: a comparison of users.handle with something that is not a parameter or a string'); continue }
      edits.push({ from, to: rhs, text: `LOWER(${join_(ts.slice(from, i + 1))}) ${opText} LOWER(${r.text})` })
    }
    if (!edits.length) return null
    let toks = ts.map((t) => t.text)
    for (const e of edits.sort((x, y) => y.from - x.from)) toks = [...toks.slice(0, e.from), e.text, ...toks.slice(e.to + 1)]
    return toks.join('')
  })

  // json_extract compared with a bound value
  pass('json-compare', (ts) => {
    const edits: { open: number; close: number }[] = []
    for (let i = 0; i < ts.length; i++) {
      if (!isWord(ts[i], 'JSON_EXTRACT')) continue
      const o = nextAt(ts, i + 1)
      if (ts[o]?.kind !== 'open') continue
      const c = closeOf(ts, o)
      if (c < 0) continue
      const inner = join_(ts.slice(o + 1, c))
      const path = /'(\$[^']*)'/.exec(inner)?.[1] ?? ''
      const before = prevAt(ts, i - 1), beforeBefore = prevAt(ts, before - 1)
      if (ts[before]?.kind === 'open' && isWord(ts[beforeBefore], 'CAST')) continue   // already typed
      const rest = join_(ts.slice(c + 1))
      const m = /^\s*(<=|>=|<>|!=|=|<|>)\s*(\?|QEDPH\d+QED)/.exec(rest)
      if (!m) continue
      if (NUMERIC_JSON_SITES.some((x) => x.file === file && x.path === path)) edits.push({ open: i, close: c })
      else manual.push(`json-compare: json_extract(..., '${path}') ${m[1]} a parameter: the type bound decides on PostgreSQL, and CAST changes what SQLite itself answers for a JSON string; it is rewritten only where the value is a number by construction (NUMERIC_JSON_SITES), cited`)
    }
    if (!edits.length) return null
    let toks = ts.map((t) => t.text)
    for (const e of edits.sort((x, y) => y.open - x.open)) { toks = [...toks.slice(0, e.open), 'CAST(', ...toks.slice(e.open, e.close + 1), ' AS BIGINT)', ...toks.slice(e.close + 1)] }
    return toks.join('')
  })

  // LIKE
  pass('like', (ts) => {
    const edits: { from: number; to: number; text: string }[] = []
    for (let i = 0; i < ts.length; i++) {
      if (!isWord(ts[i], 'LIKE')) continue
      const lp = prevAt(ts, i - 1)
      const notAt = isWord(ts[lp], 'NOT') ? lp : -1
      const leftEnd = notAt >= 0 ? prevAt(ts, notAt - 1) : lp
      const left = operandBefore(ts, leftEnd)
      const rightStart = nextAt(ts, i + 1)
      const right = operandAfter(ts, rightStart)
      if (!left || !right) { manual.push('like: an operand that is not a column, a parameter or a string'); continue }
      const lText = join_(ts.slice(left.from, left.to + 1)), rText = join_(ts.slice(right.from, right.to + 1))
      if (/^LOWER\s*\(/i.test(lText) && /^LOWER\s*\(/i.test(rText)) continue   // already read the same on both engines
      const lower = (s: string): string => (/^LOWER\s*\(/i.test(s) ? s : `LOWER(${s})`)
      edits.push({ from: left.from, to: right.to, text: `${lower(lText)} ${notAt >= 0 ? 'NOT ' : ''}LIKE ${lower(rText)}` })
    }
    if (!edits.length) return null
    let out = '', cursor = 0
    for (const e of edits.sort((a, b) => a.from - b.from)) { out += join_(ts.slice(cursor, e.from)) + e.text; cursor = e.to + 1 }
    return out + join_(ts.slice(cursor))
  })

  // ORDER BY
  pass('order', (ts) => {
    const tables = tablesOf(ts, model)
    /** An edit replaces tokens [from, to] by text; to < from inserts before `from`. */
    const edits: { from: number; to: number; text: string }[] = []
    for (let i = 0; i < ts.length; i++) {
      if (!isWord(ts[i], 'ORDER') || !isWord(ts[nextAt(ts, i + 1)], 'BY')) continue
      // the terms: lists of token indexes at depth 0, up to LIMIT, OFFSET, a closing bracket, the end, or a semicolon
      const terms: number[][] = [[]]
      let depth = 0
      for (let k = nextAt(ts, i + 1) + 1; k < ts.length; k++) {
        const t = ts[k]!
        if (t.kind === 'open') depth++
        if (t.kind === 'close') { if (depth === 0) break; depth-- }
        if (depth === 0 && (t.kind === 'semi' || isWord(t, 'LIMIT') || isWord(t, 'OFFSET') || isWord(t, 'RETURNING') || isWord(t, 'UNION') || isWord(t, 'EXCEPT') || isWord(t, 'INTERSECT'))) break
        if (depth === 0 && t.text === ',') { terms.push([]); continue }
        terms[terms.length - 1]!.push(k)
      }
      for (const term of terms) {
        const idx = term.filter((k) => ts[k]!.kind !== 'space')
        if (!idx.length) continue
        const w = idx.map((k) => ts[k]!)
        if (w.some((t) => isWord(t, 'NULLS'))) continue   // already says where its NULLs go (its own earlier output, or the author's): nothing to do and nothing to list
        const dir = /^(ASC|DESC)$/i.test(w[w.length - 1]!.text) ? w[w.length - 1]!.text.toUpperCase() : null
        const hasNulls = w.some((t) => isWord(t, 'NULLS'))
        const core = w.filter((t) => !(dir && isWord(t, dir)) && !isWord(t, 'NULLS') && !isWord(t, 'FIRST') && !isWord(t, 'LAST'))
        const ident: [string | null, string] | null = core.length === 1 && core[0]!.kind === 'word' ? [null, core[0]!.text] : core.length === 3 && core[0]!.kind === 'word' && core[1]!.text === '.' && core[2]!.kind === 'word' ? [core[0]!.text, core[2]!.text] : null
        const termText = idx.map((k) => ts[k]!.text).join(' ')
        if (!ident) { if (core.length === 1 && core[0]!.kind === 'param') continue; manual.push(`order: the term "${squash(termText)}" is not a column the codemod can resolve`); continue }
        const [qual, col] = ident
        const candidates = qual ? [tables.get(qual)] : [...new Set(tables.values())]
        if (col.toLowerCase() === 'rowid') {
          const t = candidates.length === 1 ? candidates[0] : undefined
          if (!t) { manual.push(`order: rowid with no single table (${squash(termText)})`); continue }
          if (t.rowidAlias) { const at = idx.find((k) => ts[k]!.text.toLowerCase() === 'rowid')!; edits.push({ from: at, to: at, text: t.rowidAlias }) }
          else rowidTables.add(t.name)
          continue
        }
        if (hasNulls) continue
        const t = candidates.find((c) => c?.columns.some((x) => x.name === col))
        const column = t?.columns.find((x) => x.name === col)
        if (!column) {
          // a name this statement does not show a table for (a subquery, a join the reader could not follow): when every column of that name in
          // the schema is NOT NULL, there is no NULL whose place could differ between the engines
          const all = [...model.values()].flatMap((m) => m.columns.filter((c) => c.name === col))
          if (all.length > 0 && all.every((c) => c.notNull)) continue
          manual.push(`order: ${squash(termText)} is not a column of a table in this statement (an alias or an expression)`); continue
        }
        if (column.notNull) continue
        const last = idx[idx.length - 1]!
        edits.push({ from: last + 1, to: last, text: dir === 'DESC' ? ' NULLS LAST' : ' NULLS FIRST' })
      }
    }
    if (!edits.length) return null
    let toks = ts.map((t) => t.text)
    for (const e of edits.sort((x, y) => y.from - x.from || y.to - x.to)) {
      toks = e.to < e.from ? [...toks.slice(0, e.from), e.text, ...toks.slice(e.from)] : [...toks.slice(0, e.from), e.text, ...toks.slice(e.to + 1)]
    }
    return toks.join('')
  })

  // aliases that are not all lower case
  pass('alias-case', (ts) => {
    let changed = false
    const out: string[] = []
    for (let i = 0; i < ts.length; i++) {
      const t = ts[i]!
      out.push(t.text)
      if (!isWord(t, 'AS')) continue
      const n = nextAt(ts, i + 1)
      const a = ts[n]
      if (a?.kind === 'word' && a.text !== a.text.toLowerCase() && !/^QEDPH\d+QED$/.test(a.text) && !isKeywordAfterAs(a.text)) {
        out.push(join_(ts.slice(i + 1, n)), `"${a.text}"`); i = n; changed = true
      }
    }
    return changed ? out.join('') : null
  })

  // an alias written without AS, in a select list: `created_at createdAt`. SQLite keeps the case of what is written, PostgreSQL folds an
  // unquoted name to lower case and returns `createdat`. Only the select list is read (a table alias folds the same way wherever it is
  // used), and only a word with both cases (a keyword is never written that way).
  pass('alias-case-implicit', (ts) => {
    const quote = new Set<number>()
    for (let s = 0; s < ts.length; s++) {
      if (!isWord(ts[s], 'SELECT')) continue
      let depth = 0
      for (let k = s + 1; k < ts.length; k++) {
        const t = ts[k]!
        if (t.kind === 'open') depth++
        else if (t.kind === 'close') { if (--depth < 0) break }
        else if (depth === 0 && t.kind === 'semi') break
        else if (depth === 0 && t.kind === 'word') {
          if (/^(FROM|WHERE|UNION|INTERSECT|EXCEPT|LIMIT|ORDER|GROUP|HAVING|RETURNING)$/i.test(t.text)) break
          if (t.text === t.text.toLowerCase() || t.text === t.text.toUpperCase() || /^QEDPH\d+QED$/.test(t.text)) continue
          const p = prevAt(ts, k - 1), pt = ts[p]
          if (!pt) continue
          const after = pt.kind === 'close' || pt.kind === 'number' || pt.kind === 'string' || pt.kind === 'param' || (pt.kind === 'word' && !IN_LIST_KEYWORDS.test(pt.text))
          if (after) quote.add(k)
        }
      }
    }
    if (!quote.size) return null
    return ts.map((t, i) => (quote.has(i) ? `"${t.text}"` : t.text)).join('')
  })

  pass('ifnull', (ts) => {
    let changed = false
    const out = ts.map((t, i) => { if (isWord(t, 'IFNULL') && ts[nextAt(ts, i + 1)]?.kind === 'open') { changed = true; return 'COALESCE' } return t.text })
    return changed ? out.join('') : null
  })

  for (const m of manualKinds(tokenize(text), text)) manual.push(m)
  // rowid anywhere else
  if (/\browid\b/i.test(text.replace(/ORDER BY[^]*$/i, (m) => m.replace(/\browid\b/gi, '')))) manual.push('rowid outside ORDER BY')
  return { sql: text, changes, manual, rowidTables: [...rowidTables] }
}

const IN_LIST_KEYWORDS = /^(SELECT|DISTINCT|ALL|AS|AND|OR|NOT|WHEN|THEN|ELSE|CASE|IN|IS|LIKE|BETWEEN|BY|ON|NULL|TRUE|FALSE|ESCAPE|DESC|ASC|COLLATE)$/i
const squash = (s: string): string => s.replace(/\s+/g, ' ').trim()
const isKeywordAfterAs = (w: string): boolean => /^(SELECT|INTEGER|REAL|TEXT|BLOB|BIGINT|NUMERIC|DOUBLE|MATERIALIZED|NOT|IDENTITY|STORED)$/i.test(w)
/** After the type of a CAST: the closing bracket (so `AS INTEGER` in `CREATE TABLE ... AS`-like text is left alone). */
function followedByClose(ts: SqlToken[], at: number): boolean { const n = nextAt(ts, at + 1); return ts[n]?.kind === 'close' }

/** The operand that ends at ts[end]: a name, `a.b`, a parameter, a string, a placeholder, or LOWER(...) of one. */
function operandBefore(ts: SqlToken[], end: number): { from: number; to: number } | null {
  if (end < 0) return null
  const t = ts[end]!
  if (t.kind === 'close') {
    let depth = 0, k = end
    for (; k >= 0; k--) { if (ts[k]!.kind === 'close') depth++; if (ts[k]!.kind === 'open' && --depth === 0) break }
    const f = prevAt(ts, k - 1)
    return f >= 0 && ts[f]!.kind === 'word' && /^(LOWER|UPPER)$/i.test(ts[f]!.text) ? { from: f, to: end } : null
  }
  if (t.kind === 'word' || t.kind === 'param' || t.kind === 'string') {
    const d = prevAt(ts, end - 1)
    if (t.kind === 'word' && d >= 0 && ts[d]!.text === '.') { const q = prevAt(ts, d - 1); return q >= 0 && ts[q]!.kind === 'word' ? { from: q, to: end } : null }
    return { from: end, to: end }
  }
  return null
}
function operandAfter(ts: SqlToken[], start: number): { from: number; to: number } | null {
  if (start < 0) return null
  const t = ts[start]!
  if (t.kind === 'param' || t.kind === 'string') return { from: start, to: start }
  if (t.kind === 'word') {
    if (/^LOWER$/i.test(t.text) && ts[nextAt(ts, start + 1)]?.kind === 'open') {
      let depth = 0
      for (let k = nextAt(ts, start + 1); k < ts.length; k++) { if (ts[k]!.kind === 'open') depth++; if (ts[k]!.kind === 'close' && --depth === 0) return { from: start, to: k } }
      return null
    }
    const d = nextAt(ts, start + 1)
    if (d >= 0 && ts[d]!.text === '.') { const c = nextAt(ts, d + 1); return c >= 0 && ts[c]!.kind === 'word' ? { from: start, to: c } : null }
    return { from: start, to: start }
  }
  return null
}

/** The code inside a `${...}`: the SQL literals in it are rewritten as any others are. */
function rewriteHole(hole: string, model: Model, file: string): string {
  const inner = hole.slice(2, -1)
  const r = rewriteSource(file || 'hole.ts', inner, model)
  return r ? `\${${r.after}}` : hole
}

/** Rewrites the SQL of one string or template literal's raw source text, leaving every `${...}` as it is. */
export function rewriteSql(raw: string, model: Model, file = ''): Rewrite {
  const holes: string[] = []
  let masked = '', i = 0
  while (i < raw.length) {
    if (raw[i] === '$' && raw[i + 1] === '{') {
      let depth = 1, j = i + 2
      for (; j < raw.length && depth; j++) { if (raw[j] === '{') depth++; else if (raw[j] === '}') depth-- }
      holes.push(rewriteHole(raw.slice(i, j), model, file)); masked += PH(holes.length - 1); i = j; continue
    }
    masked += raw[i]; i++
  }
  let r: Rewrite
  try { r = rewriteText(masked, model, file) } catch { return { sql: raw, changes: [], manual: [], rowidTables: [] } }   // text the tokenizer cannot read to its end is prose, not a statement
  return { ...r, sql: r.sql.replace(/QEDPH(\d+)QED/g, (_, n: string) => holes[Number(n)]!) }
}

// -------------------------------------------------------------------------------------------------------------- the files

export interface Site { file: string; line: number; changes: string[]; manual: string[] }
export interface FileResult { file: string; before: string; after: string; sites: Site[] }
export interface Summary { files: FileResult[]; changed: string[]; rowidTables: string[]; counts: Record<string, number>; manual: Record<string, number>; manualSites: Site[]; linesChanged: number; unlexable: string[] }

/** The text with each `${...}` (braces nested) replaced by one letter, so that code inside a hole is not read as part of the text. */
function maskHoles(raw: string): string {
  let out = '', i = 0
  while (i < raw.length) {
    if (raw[i] === '$' && raw[i + 1] === '{') { let depth = 1, j = i + 2; for (; j < raw.length && depth; j++) { if (raw[j] === '{') depth++; else if (raw[j] === '}') depth-- } out += 'x'; i = j; continue }
    out += raw[i]; i++
  }
  return out
}
/**
 * Whether a literal is a statement the codemod may rewrite. sqlLike (the ratchet's reading) is deliberately wide, because the ratchet must
 * not miss a statement; a rewrite must not touch prose. The words of a sentence ("with nothing bought there is...", "set-aside-is-the-goals",
 * "It is valid, so...") are not SQL, so a literal must also carry a SQL keyword written in capitals or a bound parameter.
 */
export function readsAsStatement(masked: string): boolean {
  if (!sqlLike(masked)) return false
  return /\b(?:SELECT|INSERT|UPDATE|DELETE|FROM|WHERE|VALUES|JOIN|ORDER BY|GROUP BY|LIMIT|PRAGMA|VACUUM|CREATE|DROP|ALTER)\b/.test(masked) || masked.includes('?')
}

/** The SQL literals of one source file: where each raw text starts and ends (between its quotes). */
function literals(rel: string, src: string): { start: number; end: number }[] | null {
  const starts: number[] = []
  const text = blankComments(rel, src, starts)
  if (text === null) return null
  const out: { start: number; end: number }[] = []
  for (const s of [...new Set(starts)].sort((a, b) => a - b)) {
    const q = src[s]!
    // the raw end: the closing quote, skipping escapes and `${}` in a template
    let i = s + 1
    for (; i < src.length; i++) {
      const c = src[i]!
      if (c === '\\') { i++; continue }
      if (q === '`' && c === '$' && src[i + 1] === '{') { let depth = 1; for (i += 2; i < src.length && depth; i++) { if (src[i] === '{') depth++; else if (src[i] === '}') depth-- } i--; continue }
      if (c === q) break
    }
    const raw = src.slice(s + 1, i)
    if (q !== '`' && raw.includes('\\')) continue   // an escape in a quoted string: the text the code builds is not the text on the page
    if (!readsAsStatement(maskHoles(raw))) continue
    out.push({ start: s + 1, end: i })
  }
  // a literal that stands inside another's `${}` is rewritten by the outer one (rewriteSql turns the code of each hole)
  return out.filter((l, k) => !out.some((o, j) => j !== k && o.start <= l.start && l.end <= o.end && (o.start < l.start || o.end > l.end)))
}

/** The SQL literals of a source file, each with its line and its raw text (`${}` as written). For tools that plan or check every statement of the tree. */
export function sqlLiterals(rel: string, src: string): { line: number; raw: string }[] | null {
  const lits = literals(rel, src)
  return lits === null ? null : lits.map((l) => ({ line: lineOf(src, l.start), raw: src.slice(l.start, l.end) }))
}

export function rewriteSource(rel: string, src: string, model: Model): FileResult | null {
  const lits = literals(rel, src)
  if (lits === null) return null
  const sites: Site[] = []
  let out = '', cursor = 0
  for (const l of lits) {
    const r = rewriteSql(src.slice(l.start, l.end), model, rel)
    const line = lineOf(src, l.start)
    if (r.changes.length || r.manual.length) sites.push({ file: rel, line, changes: r.changes, manual: r.manual })
    out += src.slice(cursor, l.start) + r.sql
    cursor = l.end
  }
  out += src.slice(cursor)
  rowidSeen.push(...lits.flatMap((l) => rewriteSql(src.slice(l.start, l.end), model, rel).rowidTables))
  return { file: rel, before: src, after: out, sites }
}
let rowidSeen: string[] = []

/**
 * Files the codemod leaves alone, each with its reason. It works on `server/` only: the wallet service (chain/) keeps its own SQLite stores on SQLite
 * (ADR-4 decision 15) and has its own schema, which the codemod's model of the main store would misread. Frozen migration DDL is the text of an
 * older schema, written as it was; a test compares what a migration stores with it.
 */
export const CODEMOD_EXCLUDED: Readonly<Record<string, string>> = {
  'server/migrate-v6.ts': 'frozen migration DDL: the three money tables as they were at v6, compared byte for byte by server/amount-text-migration.test.ts',
  'server/schema-fixture.ts': 'the down-converters toSchemaV5 to V10: DDL of earlier schemas, written as they were',
  'server/amount-text-migration.test.ts': 'compares what a migration stores with the frozen DDL',
}
/** The files the codemod reads: `server/`, not the wallet service, not the frozen DDL, and not the codemod itself. */
export function codemodFiles(): string[] {
  return sourceFiles('constructs').filter((f) => f.startsWith('server/') && /\.(ts|mts|mjs|js|cjs|cts)$/.test(f) && !(f in CODEMOD_EXCLUDED) && !/(?:^|\/)pg-codemod[^/]*$/.test(f))
}

/** Runs the codemod over the files above. `write`: save the files. */
export function runCodemod(opts: { write?: boolean; files?: string[]; model?: Model } = {}): Summary {
  const model = opts.model ?? loadModel()
  rowidSeen = []
  const files: FileResult[] = [], unlexable: string[] = []
  for (const rel of opts.files ?? codemodFiles()) {
    const src = read(rel)
    const r = rewriteSource(rel, src, model)
    if (r === null) { unlexable.push(rel); continue }
    files.push(r)
  }
  const counts: Record<string, number> = {}, manual: Record<string, number> = {}, manualSites: Site[] = []
  let linesChanged = 0
  for (const f of files) {
    for (const s of f.sites) {
      for (const c of s.changes) counts[c] = (counts[c] ?? 0) + 1
      if (s.manual.length) { manualSites.push(s); for (const m of s.manual) { const k = m.split(':')[0]!.replace(/ into .*/, ''); manual[k] = (manual[k] ?? 0) + 1 } }
    }
    if (f.after !== f.before) {
      const a = f.before.split('\n'), b = f.after.split('\n')
      for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) linesChanged++
      if (opts.write) writeFileSync(join(APP, f.file), f.after)
    }
  }
  return { files, changed: files.filter((f) => f.after !== f.before).map((f) => f.file), rowidTables: [...new Set([...rowidSeen, ...DYNAMIC_ROWID_TABLES])].sort(), counts, manual, manualSites, linesChanged, unlexable }
}
export type { Entry }
