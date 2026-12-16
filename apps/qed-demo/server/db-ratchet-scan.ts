/**
 * The source scanner behind the three ratchets (R17, ADR-4 decisions 4, 6 and 7): what in the code stands between today's
 * SQLite-only application and one that runs on either engine. The scanner reads text only; it never runs anything.
 *
 *   constructs   every SQLite-only construct outside the shared subset, by file and kind   (db-ratchet-constructs.test.ts)
 *   openers      every `new DatabaseSync(` outside the SQLite engine                         (db-ratchet-openers.test.ts)
 *   writes       every SQL write that is not lexically inside a `.tx(` callback              (db-ratchet-writes.test.ts)
 *
 * Each test compares the scan with a committed baseline in server/db-ratchet/. A scan entry the baseline does not have
 * (or has fewer of) fails the test and names the lines; an entry the baseline has and the scan does not asks for the
 * baseline to shrink, so that a fix is kept. Nothing may be added to a baseline to make a test pass: a baseline only
 * shrinks (UPDATE_RATCHET=1 refuses to grow one).
 *
 * What the scan cannot see, said once: SQL built from a variable (a call whose first argument is not a literal) is counted
 * as its own kind of write, not read; a helper that writes and is only ever called inside a transaction looks like a write
 * outside one (a request's own transaction, api.ts, wraps every route and is not lexical); constructs inside a string that
 * is not SQL are counted as if they were. The baseline pins what is there today, so that none of it can grow.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { classifyStatement } from './db-sql.ts'

export const APP = join(dirname(fileURLToPath(import.meta.url)), '..')
export const BASELINES = join(APP, 'server', 'db-ratchet')

/** Every folder of the app that holds source, and every extension that can hold SQL or open a database. Nothing else is looked at. */
const ROOTS = ['browser', 'chain', 'deploy', 'e2e', 'scripts', 'server', 'shared']   // src/ is the interface (React, .tsx): it has no database
const SOURCE = /\.(ts|mts|cts|js|mjs|cjs|sh|sql)$/
/** Folders that are not read, each with its reason. Anything not named here IS read, including tests, fixtures and browser/. */
export const SKIPPED_DIRS: Readonly<Record<string, string>> = {
  node_modules: 'other people\'s packages',
  dist: 'built output',
  '.build': 'built output of the wallet service (chain/.build)',
  vendor: 'a vendored copy of another package (chain/vendor), not this app\'s code',
  out: 'compiler output (Forge)',
  cache: 'compiler cache (Forge)',
  broadcast: 'recorded deployment transactions (Forge)',
  'db-ratchet': 'the ratchets\' own baselines',
  // R17 lead, 11 Dec: a merge check run beside a live browser run read Playwright's traces as source (FIX-STICKY's finding).
  // No tracked folder of these names holds a source file (chain/results and e2e/results hold logs, Markdown and JSON).
  results: 'browser run output (browser/results, git-ignored)',
  'test-results': 'Playwright output (git-ignored)',
  'playwright-report': 'Playwright output (git-ignored)',
}
/** Test files: scanned for constructs and openers (they must run on both engines), not for writes outside db.tx (a test drives the store directly). */
const TEST = /\.(test|spec|fixtures)\.(ts|tsx|mts|mjs|js)$|(?:^|\/)(?:tests?|__tests__)\//
export const isTest = (rel: string): boolean => TEST.test(rel)
/**
 * The files the ratchets do not read, each with its reason (the review's M6: no pattern, no whole family). A test checks that
 * every one still exists and still has a reason to be here: a file that no longer names a construct or opens a database is
 * removed from this list, not left.
 */
export type RatchetName = 'constructs' | 'openers' | 'writes'
export const EXEMPT: Readonly<Record<string, { reason: string; from: readonly RatchetName[] }>> = {
  'server/core.ts': { from: ['openers'], reason: 'SqliteDb: the SQLite engine\'s own file holds the one opener of the SQLite engine (server/db-port.test.ts counts it: exactly one). Its constructs and writes are counted like any other file\'s.' },
  'server/store-mode-file.ts': { from: ['constructs', 'openers', 'writes'], reason: 'R17 mode lane: it binds the money mode in the wallet service\'s own SQLite registry (rail.db), which stays SQLite by design (chain/rail/store.ts), and reads the main database read-only for the supervisor: it opens those files directly and runs SQLite statements on them.' },
  'server/records-mode.r17-mode.test.ts': { from: ['constructs'], reason: 'R17 mode lane: a test that plays an older or tampered row removes the append-only triggers of its own in-memory SQLite database, and finds them in sqlite_master.' },
  'server/process-agreement.r17-mode.test.ts': { from: ['openers'], reason: 'R17 mode lane: a test of the wallet registry\'s mode binding reads and prepares small SQLite files by hand.' },
  'server/db-ratchet-scan.ts': { from: ['constructs'], reason: 'the scanner: it holds the patterns it searches for.' },
  'server/pg-compat.ts': { from: ['constructs'], reason: 'the compatibility functions: PostgreSQL text that gives SQLite\'s names to the functions the call sites use.' },
  'server/pg-compat.test.ts': { from: ['constructs'], reason: 'tests the compatibility functions against SQLite\'s own json_extract, instr, hex and amount_sum: it names them on purpose.' },
  'server/pg-schema.ts': { from: ['constructs'], reason: 'the schema generator: it reads SQLite\'s dialect and holds the hand-written replacements for its CHECKs.' },
  'server/pg-schema.test.ts': { from: ['constructs'], reason: 'tests the generated schema against schema.sql on SQLite: it names the SQLite catalogue and the constructs on purpose.' },
  'server/pg-codemod.ts': { from: ['constructs'], reason: 'the call-site codemod: it names every construct it rewrites.' },
  'server/pg-codemod.test.ts': { from: ['constructs'], reason: 'tests the codemod: it holds the original SQLite text on purpose.' },
  'server/pg-move.ts': { from: ['constructs', 'writes'], reason: 'reads a SQLite source (its catalogue and rowid) to move it to PostgreSQL.' },
  'server/pg-move.test.ts': { from: ['constructs'], reason: 'rehearses the move on a SQLite database: it writes SQLite-only rows on purpose.' },
  'server/pg-rowid.test.ts': { from: ['constructs'], reason: 'tests the implicit rowid on both engines: it names rowid on purpose.' },
  'server/db-sql.ts': { from: ['constructs'], reason: 'the Postgres engine\'s reading of SQL: its keyword tables name the constructs it classifies.' },
}

/** Every source file the ratchets cover, as paths relative to the app, sorted. `for`: the ratchet asking (a file exempt from it is left out); none: every file. */
export function sourceFiles(forRatchet?: RatchetName): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const name of readdirSync(join(APP, dir)).sort()) {
      const rel = `${dir}/${name}`
      const st = statSync(join(APP, rel))
      if (st.isDirectory()) { if (!(name in SKIPPED_DIRS)) walk(rel); continue }
      if (SOURCE.test(name) && !(forRatchet && EXEMPT[rel]?.from.includes(forRatchet))) out.push(rel)
    }
  }
  for (const r of ROOTS) if (existsSync(join(APP, r))) walk(r)
  return out
}
export const read = (rel: string): string => readFileSync(join(APP, rel), 'utf8')

/**
 * The text with every comment replaced by spaces (newlines kept, so positions and line numbers do not move). A small
 * lexer for TypeScript and JavaScript: strings, template literals with nested `${ }`, line and block comments; for .sql and
 * .sh files, `--` and `#` comment lines. Returns null if the text ends inside a string or a comment (a lexer that lost its
 * way must not silently under-count: the ratchet tests assert it never does).
 */
export function blankComments(rel: string, src: string, literals?: number[]): string | null {
  if (rel.endsWith('.sql')) return src.replace(/--[^\n]*/g, (m) => ' '.repeat(m.length))
  if (rel.endsWith('.sh')) return src.split('\n').map((l) => (/^\s*#/.test(l) ? ' '.repeat(l.length) : l)).join('\n')
  const out = src.split('')
  const blank = (a: number, b: number): void => { for (let k = a; k < b; k++) if (out[k] !== '\n') out[k] = ' ' }
  const n = src.length
  let i = 0
  let last: 'operand' | 'operator' = 'operator'   // what came last, to tell a regular expression's slash from a division
  const KEYWORDS = new Set(['return', 'typeof', 'case', 'in', 'of', 'delete', 'void', 'throw', 'new', 'else', 'do', 'yield', 'await', 'instanceof'])
  const closeQuote = (q: string): boolean => {
    const start = i
    for (i++; i < n; i++) { const c = src[i]; if (c === '\\') { i++; continue } if (c === q) { i++; literals?.push(start); return true } if (c === '\n') return false }
    return false
  }
  /** Inside a template literal: its text, and each `${ ... }` as code. */
  const template = (): boolean => {
    const start = i
    for (i++; i < n; i++) {
      const c = src[i]
      if (c === '\\') { i++; continue }
      if (c === '`') { i++; literals?.push(start); return true }
      if (c === '$' && src[i + 1] === '{') { i += 2; if (!code(true)) return false; i-- }
    }
    return false
  }
  /** Code, up to the end of the text, or (inTemplate) to the `}` that closes the `${`. */
  const code = (inTemplate: boolean): boolean => {
    let depth = 0
    while (i < n) {
      const c = src[i]!, d = src[i + 1]
      if (c === '/' && d === '/') { const s0 = i; while (i < n && src[i] !== '\n') i++; blank(s0, i); continue }
      if (c === '/' && d === '*') { const s0 = i, e = src.indexOf('*/', i + 2); if (e < 0) return false; i = e + 2; blank(s0, i); continue }
      if (c === "'" || c === '"') { if (!closeQuote(c)) return false; last = 'operand'; continue }
      if (c === '`') { if (!template()) return false; last = 'operand'; continue }
      if (c === '/' && last === 'operator') {
        // a regular expression literal: to the closing slash, skipping classes and escapes
        let inClass = false
        for (i++; i < n && src[i] !== '\n'; i++) {
          const r = src[i]
          if (r === '\\') { i++; continue }
          if (r === '[') inClass = true; else if (r === ']') inClass = false
          else if (r === '/' && !inClass) break
        }
        i++; last = 'operand'; continue
      }
      if (c === '{') depth++
      if (c === '}') { if (inTemplate && depth === 0) { i++; return true } depth-- }
      if (/[A-Za-z_$0-9]/.test(c)) {
        let e = i + 1
        while (e < n && /[\w$]/.test(src[e]!)) e++
        last = KEYWORDS.has(src.slice(i, e)) ? 'operator' : 'operand'
        i = e; continue
      }
      if (c === ')' || c === ']') last = 'operand'
      else if (c === '!' && last === 'operand') last = 'operand'   // a non-null assertion: x! / 2 divides
      else if (c !== ' ' && c !== '\t' && c !== '\n' && c !== '\r') last = 'operator'
      i++
    }
    return !inTemplate
  }
  return code(false) ? out.join('') : null
}

export function lineOf(text: string, index: number): number {
  let line = 1
  for (let k = 0; k < index; k++) if (text.charCodeAt(k) === 10) line++
  return line
}

// ---------------------------------------------------------------------------------------------------------- baselines

export interface Entry { key: string; count: number; lines: number[] }
/** Entries as `key<TAB>count` lines. */
/** A baseline's comment lines (each names the decision that let an entry grow), by the entry they stand above. */
export function baselineComments(text: string): Map<string, string[]> {
  const out = new Map<string, string[]>()
  let pending: string[] = []
  for (const line of text.split('\n')) {
    if (line.startsWith('#')) { pending.push(line); continue }
    if (!line.trim()) continue
    if (pending.length) { out.set(line.slice(0, line.lastIndexOf('\t')), pending); pending = [] }
  }
  return out
}
/** The baseline's text; `comments` (from the file it replaces) are kept above the entries they named, while those entries remain. */
export function formatBaseline(entries: Map<string, Entry>, comments: Map<string, string[]> = new Map()): string {
  return [...entries.values()].sort((a, b) => (a.key < b.key ? -1 : 1)).map((e) => [...(comments.get(e.key) ?? []), `${e.key}\t${e.count}`].join('\n')).join('\n') + '\n'
}
export function parseBaseline(text: string): Map<string, number> {
  const m = new Map<string, number>()
  for (const line of text.split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue // a comment: a decision that let the baseline grow, named
    const tab = line.lastIndexOf('\t')
    m.set(line.slice(0, tab), Number(line.slice(tab + 1)))
  }
  return m
}
export interface Comparison { grew: string[]; shrank: string[] }
/** What the scan has more of than the baseline (with the lines), and what it has less of. */
export function compare(scan: Map<string, Entry>, baseline: Map<string, number>): Comparison {
  const grew: string[] = [], shrank: string[] = []
  for (const e of scan.values()) {
    const had = baseline.get(e.key) ?? 0
    if (e.count > had) grew.push(`${e.key}: ${e.count} found, the baseline allows ${had} (lines ${e.lines.join(', ')})`)
  }
  for (const [key, had] of baseline) {
    const now = scan.get(key)?.count ?? 0
    if (now < had) shrank.push(`${key}: ${now} found, the baseline has ${had}`)
  }
  return { grew, shrank }
}
/**
 * The whole ratchet: fails when the scan grew past the baseline; fails when it shrank until the baseline is made smaller
 * (UPDATE_RATCHET=1 rewrites it, and refuses to when anything grew). QED_RATCHET_INIT=1 writes a baseline that does not exist.
 */
export function ratchet(name: string, scan: Map<string, Entry>): string[] {
  const path = join(BASELINES, `${name}.txt`)
  if (!existsSync(path)) {
    if (process.env.QED_RATCHET_INIT === '1') { writeFileSync(path, formatBaseline(scan)); return [] }
    return [`The baseline ${relative(APP, path)} does not exist. A new ratchet is started once, with QED_RATCHET_INIT=1, and the file is committed.`]
  }
  const { grew, shrank } = compare(scan, parseBaseline(readFileSync(path, 'utf8')))
  const problems: string[] = []
  if (grew.length) problems.push(`NEW (the job of moving to PostgreSQL just got bigger; write it the shared way, or fix the old site first):\n  ${grew.join('\n  ')}`)
  if (shrank.length) {
    if (process.env.UPDATE_RATCHET === '1' && !grew.length) writeFileSync(path, formatBaseline(scan, baselineComments(readFileSync(path, 'utf8'))))
    else if (!grew.length) problems.push(`GONE (good: ask for the baseline to shrink with UPDATE_RATCHET=1 and commit ${relative(APP, path)}):\n  ${shrank.join('\n  ')}`)
  }
  return problems
}
export function add(map: Map<string, Entry>, key: string, line: number): void {
  const e = map.get(key)
  if (e) { e.count++; e.lines.push(line) } else map.set(key, { key, count: 1, lines: [line] })
}

// ------------------------------------------------------------------------------------------------------------ openers

/**
 * Every way of constructing the SQLite handle outside the SQLite engine (decision 7): `new DatabaseSync(`, `new sqlite.DatabaseSync(`,
 * `new (await import('node:sqlite')).DatabaseSync(`, and `new X(` where X is DatabaseSync under another name (`DatabaseSync as X`,
 * `{ DatabaseSync: X }`). Tests are counted too: each is a place that must open a database on either engine.
 */
export function scanOpeners(files: string[] = sourceFiles('openers')): { entries: Map<string, Entry>; unlexable: string[] } {
  const entries = new Map<string, Entry>(), unlexable: string[] = []
  for (const rel of files) {
    const text = blankComments(rel, read(rel))
    if (text === null) { unlexable.push(rel); continue }
    const names = new Set(['DatabaseSync'])
    for (const m of text.matchAll(/\bDatabaseSync\s+as\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]!)
    for (const m of text.matchAll(/\bDatabaseSync\s*:\s*([A-Za-z_$][\w$]*)/g)) names.add(m[1]!)
    const forms = [
      new RegExp(`\\bnew\\s+(?:[A-Za-z_$][\\w$]*\\s*\\.\\s*)*(?:${[...names].join('|')})\\b`, 'g'),
      /\bnew\s*\(\s*await\s+import\([^)]*\)\s*\)\s*\.\s*DatabaseSync\b/g,
      /\bnew\s+\(?\s*(?:require|createRequire\([^)]*\))\s*\([^)]*\)\s*\)?\s*\.\s*DatabaseSync\b/g,
    ]
    const seen = new Set<number>()
    for (const re of forms) for (const m of text.matchAll(re)) if (!seen.has(m.index!)) { seen.add(m.index!); add(entries, rel, lineOf(text, m.index!)) }
  }
  return { entries, unlexable }
}

// -------------------------------------------------------------------------------------------------------- SQL call sites

export interface Call { file: string; line: number; method: 'run' | 'get' | 'all' | 'exec' | 'prepare'; sql: string | null; insideTx: boolean }
const SQL_HEAD = /^\s*(?:SELECT|INSERT|UPDATE|DELETE|REPLACE|WITH|CREATE|DROP|ALTER|PRAGMA|VACUUM|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|ATTACH|DETACH|VALUES|REINDEX|ANALYZE)\b/i
/** A string or template literal that starts at `at`: its text with every `${…}` shown as `${}`, and where it ends. */
function literalAt(text: string, at: number): { value: string; end: number } | null {
  const q = text[at]
  if (q !== "'" && q !== '"' && q !== '`') return null
  let value = '', i = at + 1
  for (; i < text.length; i++) {
    const c = text[i]!
    if (c === '\\') { value += text[i + 1] ?? ''; i++; continue }
    if (c === q) return { value, end: i + 1 }
    if (q === '`' && c === '$' && text[i + 1] === '{') {
      let depth = 1
      for (i += 2; i < text.length && depth; i++) { if (text[i] === '{') depth++; else if (text[i] === '}') depth-- }
      i--; value += '${}'; continue
    }
    value += c
  }
  return null
}
/** After a method name: skips an optional `<type arguments>` (nested, with `=>` inside) and the `(`; returns the index after them, or -1. */
function afterTypeArguments(text: string, from: number): number {
  let i = from
  while (/\s/.test(text[i] ?? '')) i++
  if (text[i] === '<') {
    let depth = 0
    for (; i < text.length; i++) {
      const c = text[i]
      if (c === '=' && text[i + 1] === '>') { i++; continue }
      if (c === '<') depth++
      else if (c === '>' && --depth === 0) { i++; break }
      if (i - from > 1500) return -1
    }
    while (/\s/.test(text[i] ?? '')) i++
  }
  return text[i] === '(' ? i + 1 : -1
}
/** Where each `.tx(` call's argument list starts and ends. */
function txRanges(text: string): [number, number][] {
  const out: [number, number][] = []
  for (const m of text.matchAll(/\.tx(?=\s*[<(])/g)) {
    const after = afterTypeArguments(text, m.index! + m[0].length)
    if (after < 0) continue
    const open = after - 1
    let depth = 0, i = open
    for (; i < text.length; i++) { const c = text[i]; if (c === '(') depth++; else if (c === ')' && --depth === 0) break; else if (c === "'" || c === '"' || c === '`') { const l = literalAt(text, i); if (l) i = l.end - 1 } }
    out.push([open, i])
  }
  return out
}
/** Every `x.run(`, `.get(`, `.all(`, `.exec(` and `.prepare(` whose first argument is a SQL literal, or (sql null) a name. */
export function scanCalls(includeTests = false): { calls: Call[]; unlexable: string[] } {
  const calls: Call[] = [], unlexable: string[] = []
  for (const rel of sourceFiles('writes')) {
    if (!/\.(ts|mts|mjs|js|cjs|cts)$/.test(rel) || (!includeTests && isTest(rel))) continue
    const text = blankComments(rel, read(rel))
    if (text === null) { unlexable.push(rel); continue }
    const ranges = txRanges(text)
    for (const m of text.matchAll(/(?<![\w$])((?:[A-Za-z_$][\w$]*|\))(?:[?!]?\.[A-Za-z_$][\w$]*)*)[?!]?\.(run|get|all|exec|prepare)(?=\s*[<(])/g)) {
      const open = afterTypeArguments(text, m.index! + m[0].length)
      if (open < 0) continue
      let at = open
      while (/\s/.test(text[at] ?? '')) at++
      const lit = literalAt(text, at)
      let sql: string | null = null
      if (lit && SQL_HEAD.test(lit.value)) sql = lit.value
      else if (!lit) {
        // a variable or an expression as the first argument: only a database-looking receiver counts
        if (!/(?:^|\.)(?:db|database|d|raw|sdb|store\.db|kit\.db)$/.test(m[1]!) || !/^[A-Za-z_$]/.test(text.slice(at)) ) continue
        sql = null
      } else continue
      const idx = m.index!
      calls.push({ file: rel, line: lineOf(text, idx), method: m[2] as Call['method'], sql, insideTx: ranges.some(([a, b]) => idx > a && idx < b) })
    }
  }
  return { calls, unlexable }
}
const squash = (sql: string): string => sql.replace(/\s+/g, ' ').trim()
/** A call is a write when run or exec (decision 4), or get, all or prepare whose text is not proven read-only. */
export function isWrite(c: Call): { write: boolean; why: string } {
  if (c.sql === null) return { write: true, why: 'text built from a variable' }
  if (c.method === 'run' || c.method === 'exec') return { write: true, why: c.method }
  try {
    const k = classifyStatement(c.sql.replaceAll('${}', 'x'))
    return { write: k.kind === 'write', why: k.reason }
  } catch { return { write: true, why: 'text the classifier refuses' } }
}
/** Every write outside a `.tx(` callback, keyed by file, method and the start of its text. */
export function scanWrites(): { entries: Map<string, Entry>; unlexable: string[]; calls: Call[] } {
  const { calls, unlexable } = scanCalls()
  const entries = new Map<string, Entry>()
  for (const c of calls) {
    if (c.insideTx || !isWrite(c).write) continue
    add(entries, `${c.file}\t${c.method}\t${c.sql === null ? '(variable)' : squash(c.sql).slice(0, 70)}`, c.line)
  }
  return { entries, unlexable, calls }
}

// ---------------------------------------------------------------------------------------------------------- constructs

/**
 * SQLite-only constructs: what ADR-4 decision 6 says is rewritten, or given a compatibility function, or made explicit. Matched
 * without regard to case, inside SQL only (a string that reads as SQL: sqlLike; a whole .sql or .sh file).
 */
export const CONSTRUCTS: { kind: string; re: RegExp }[] = [
  { kind: 'insert-or-replace', re: /\bINSERT\s+OR\s+REPLACE\b/gi },
  { kind: 'insert-or-ignore', re: /\bINSERT\s+OR\s+(?:IGNORE|ABORT|FAIL|ROLLBACK)\b/gi },
  { kind: 'replace-into', re: /\bREPLACE\s+INTO\b/gi },
  { kind: 'rowid', re: /\b(?:oid|rowid)\b/gi },
  { kind: 'integer-primary-key', re: /\bINTEGER\s+PRIMARY\s+KEY\b/gi },
  { kind: 'autoincrement', re: /\bAUTOINCREMENT\b/gi },
  { kind: 'last-insert-rowid', re: /\blast_insert_rowid\s*\(/gi },
  { kind: 'pragma', re: /\bPRAGMA\b/gi },
  { kind: 'json-extract', re: /\bjson_extract\s*\(/gi },
  { kind: 'json-other', re: /\bjson_(?:set|each|tree|array|object|type|valid|remove|insert|replace|patch|group_\w+|quote)\s*\(/gi },
  { kind: 'like', re: /\bLIKE\b/gi },
  { kind: 'glob', re: /\bGLOB\b/gi },
  { kind: 'collate-nocase', re: /\bCOLLATE\s+NOCASE\b/gi },
  { kind: 'is-null-safe', re: /\bIS\s+(?!(?:NOT\s+)?(?:NULL|TRUE|FALSE|DISTINCT|UNKNOWN)\b)(?:NOT\s+)?(?:\?|'|\d|[a-z_][\w.]*\b)/gi },   // `a IS b` and `a IS NOT b` between two expressions; IS NULL, IS NOT NULL, IS TRUE and IS NOT DISTINCT FROM are portable and not flagged
  { kind: 'cast', re: /\bCAST\s*\(/gi },
  { kind: 'raise', re: /\bRAISE\s*\(/gi },
  { kind: 'vacuum', re: /\bVACUUM\b/gi },
  { kind: 'attach', re: /\bATTACH\s+(?:DATABASE\b|['"?:])/gi },
  { kind: 'sqlite-master', re: /\bsqlite_(?:master|schema|sequence|temp_master)\b/gi },
  { kind: 'begin-immediate', re: /\bBEGIN\s+(?:IMMEDIATE|EXCLUSIVE|DEFERRED)\b/gi },
  { kind: 'sqlite-function', re: /\b(?:IFNULL|IIF|PRINTF|INSTR|ZEROBLOB|RANDOMBLOB|TYPEOF|TOTAL|GROUP_CONCAT|HEX|QUOTE|UNICODE|CHANGES|STRFTIME|DATETIME|JULIANDAY|UNIXEPOCH|SUBSTR)\s*\(/gi },
  { kind: 'amount-sum', re: /\bamount_sum\s*\(/gi },
  { kind: 'strict-table', re: /\)\s*STRICT\b/gi },
  { kind: 'without-rowid', re: /\bWITHOUT\s+ROWID\b/gi },
]
/** A scalar MIN or MAX, `MIN(a, b)`: SQLite's two-argument form, which PostgreSQL spells with a CASE or LEAST. */
function scalarMinMax(text: string): number[] {
  const at: number[] = []
  for (const m of text.matchAll(/\b(?:MIN|MAX)\s*\(/gi)) {
    let depth = 1, comma = false
    for (let i = m.index! + m[0].length; i < text.length && depth; i++) {
      const c = text[i]
      if (c === '(') depth++; else if (c === ')') depth--; else if (c === ',' && depth === 1) comma = true
      else if (c === ';') break
    }
    if (comma) at.push(m.index!)
  }
  return at
}
/**
 * Whether a string reads as SQL, whatever its case (the review's round 3): lowercase SQL and the fragments a statement is built
 * from count. These are the statement shapes: SELECT ... FROM, a statement that opens with
 * SELECT, INSERT INTO, UPDATE ... SET, DELETE FROM, CREATE/DROP/ALTER of an object, PRAGMA, VACUUM, BEGIN IMMEDIATE, a WITH ... AS (
 * and the fragments the code builds statements from (ORDER BY ..., AND ...).
 */
const SQL_SHAPES: readonly RegExp[] = [
  /^\s*(?:SELECT|WITH|PRAGMA|VACUUM|ATTACH|REPLACE|VALUES)\b/i, /\bSELECT\b[^]*\bFROM\b/i, /\bINSERT\s+(?:OR\s+\w+\s+)?INTO\b/i, /\bUPDATE\b[^]*\bSET\b/i, /\bDELETE\s+FROM\b/i,
  /\b(?:CREATE|DROP|ALTER)\s+(?:UNIQUE\s+|TEMP\s+|VIRTUAL\s+)?(?:TABLE|INDEX|TRIGGER|VIEW)\b/i, /\bBEGIN\s+(?:IMMEDIATE|EXCLUSIVE|DEFERRED)\b/i, /\bWITH\s+\w+\s+AS\s*\(/i,
  /^\s*(?:ORDER BY|GROUP BY|WHERE|AND|OR|LIMIT|ON|JOIN|LEFT JOIN|HAVING|FROM|SET)\b/i,
  // a condition written as a piece of a statement: `handle LIKE ?`, `a IS NOT ?`, `col = ?`, `x IN (?, ?)`
  /\b[\w.]+\s+(?:NOT\s+)?(?:LIKE|GLOB)\s+(?:\?|'|\$\{\})/i, /\bIS\s+(?:NOT\s+)?\?/i, /[\w.)]\s*(?:<=|>=|<>|!=|=|<|>)\s*\?/, /\bIN\s*\(\s*\?/i,
]
export const sqlLike = (v: string): boolean => SQL_SHAPES.some((re) => re.test(v))

/** Every string and template literal of a TypeScript or JavaScript text that reads as SQL: where it starts, and its text. */
function sqlStrings(text: string, starts: number[]): { at: number; end: number; value: string }[] {
  const out: { at: number; end: number; value: string }[] = []
  for (const i of [...new Set(starts)].sort((a, b) => a - b)) {
    const l = literalAt(text, i)
    if (l && sqlLike(l.value)) out.push({ at: i, end: l.end, value: l.value })
  }
  return out
}
/** SQL text with quoted literals and quoted names blanked (their content is data, or a quoted name that PostgreSQL keeps as written), and `${}` blanked. */
const unquoted = (v: string): string => v.replace(/'(?:[^']|'')*'/g, (m) => ' '.repeat(m.length)).replace(/"(?:[^"]|"")*"/g, (m) => ' '.repeat(m.length)).replaceAll('${}', '    ')
const mixed = (w: string): boolean => /[a-z]/.test(w) && /[A-Z]/.test(w) && !/^[A-Z][a-z]+$/.test(w)
/**
 * PostgreSQL folds an unquoted name to lower case: `AS escalatedAt` comes back as `escalatedat`, and JavaScript reads undefined.
 * mixed-case-alias: ANY alias after AS that is not all lower case. mixed-case-identifier: any other unquoted name written in mixed case.
 */
function mixedCase(sql: string): { kind: 'mixed-case-alias' | 'mixed-case-identifier'; index: number }[] {
  const out: { kind: 'mixed-case-alias' | 'mixed-case-identifier'; index: number }[] = []
  const u = unquoted(sql)
  for (const m of u.matchAll(/(?<![\w$:@.])([A-Za-z_][A-Za-z0-9_]*)\b/g)) {
    const w = m[1]!
    const before = u.slice(0, m.index!).replace(/\s+$/, '')
    // an alias that is not all lower case (AS Total, AS N, AS escalatedAt): PostgreSQL folds it to lower case, and JavaScript reads undefined
    if (/\bAS$/i.test(before) && w !== w.toLowerCase()) { out.push({ kind: 'mixed-case-alias', index: m.index! }); continue }
    if (!mixed(w)) continue
    out.push({ kind: 'mixed-case-identifier', index: m.index! })
  }
  return out
}

export function scanConstructs(files: string[] = sourceFiles('constructs')): { entries: Map<string, Entry>; unlexable: string[] } {
  const entries = new Map<string, Entry>(), unlexable: string[] = []
  /** `first`: the line the text starts on; a hit's line is that plus the line breaks before it. */
  const scan = (rel: string, hay: string, first: number): void => {
    const line = (index: number): number => first + (hay.slice(0, index).match(/\n/g)?.length ?? 0)
    for (const { kind, re } of CONSTRUCTS) for (const m of hay.matchAll(re)) add(entries, `${rel}\t${kind}`, line(m.index!))
    for (const at of scalarMinMax(hay)) add(entries, `${rel}\tscalar-min-max`, line(at))
    for (const m of mixedCase(hay)) add(entries, `${rel}\t${m.kind}`, line(m.index))
  }
  for (const rel of files) {
    const starts: number[] = []
    const text = blankComments(rel, read(rel), starts)
    if (text === null) { unlexable.push(rel); continue }
    // .sql and .sh: the whole text is SQL (or a shell around it). Code: only the strings that read as SQL.
    if (rel.endsWith('.sql')) { scan(rel, text, 1); continue }
    if (rel.endsWith('.sh')) {
      // a shell script: only what is inside quotes and reads as SQL (ops.sh runs SQLite through an inline script)
      for (const m of text.matchAll(/'[^']*'|"(?:[^"\\]|\\.)*"/g)) if (sqlLike(m[0])) scan(rel, m[0], lineOf(text, m.index!))
      continue
    }
    for (const str of sqlStrings(text, starts)) scan(rel, str.value, lineOf(text, str.at))
  }
  return { entries, unlexable }
}
