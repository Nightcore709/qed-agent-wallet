/**
 * Reading SQL text for the Postgres engine (R17, ADR-4 decisions 4 and 6, amendment A4). Three things are decided from a
 * statement's text, and each refuses what it cannot read with certainty instead of guessing:
 *
 *   numberPlaceholders   the call sites write `?`; PostgreSQL wants $1, $2, ... A `?` is a parameter only outside
 *                        strings, quoted names, comments and dollar-quoted bodies.
 *   classifyStatement    for get and all: 'read' only when the text is PROVEN to change nothing; anything else is a
 *                        'write' and runs under the installation's writer lock.
 *   writeCheck / splitStatements   for run and exec, which are writes whatever their text says, but must still not carry
 *                        transaction control or session state past db.tx and the engine.
 *
 * The text is the dialect both engines accept (decision 6), read by rules on which SQLite and PostgreSQL agree:
 * '...' with '' for a quote and no backslash escape (standard_conforming_strings is pinned on: server/db-limits.ts);
 * "..." for a name; -- to the end of the line; a block comment that is not nested. PostgreSQL's own forms are read too,
 * because the schema and the compatibility functions are PostgreSQL text: :: casts and $tag$ ... $tag$ bodies.
 */
import { DbStatementRefused } from './db-errors.ts'

export type SqlTokenKind =
  | 'space' | 'comment'
  | 'string'    // '...'
  | 'name'      // "..."
  | 'backtick'  // `...`   (SQLite and MySQL only)
  | 'bracket'   // [...]   (SQLite reads a name; PostgreSQL an array subscript)
  | 'dollar'    // $tag$ ... $tag$   (PostgreSQL only)
  | 'param'     // ?   and the forms that are refused: ?NNN  :name  @name  $name  $NNN
  | 'word' | 'number'
  | 'cast'      // ::
  | 'semi' | 'open' | 'close' | 'other'
export interface SqlToken { kind: SqlTokenKind; text: string; at: number }

const refuse = (reason: string, what: string, sql: string, at = 0): never => {
  throw new DbStatementRefused(reason, `${what} Statement: ${excerpt(sql, at)}`)
}
/** A short, single-line piece of the statement for a message. Parameters are never in SQL text, so it holds no value. */
function excerpt(sql: string, at: number): string {
  const from = Math.max(0, at - 30)
  const piece = sql.slice(from, from + 110).replace(/\s+/g, ' ').trim()
  return `${from > 0 ? '…' : ''}${piece}${from + 110 < sql.length ? '…' : ''}`
}

const isSpace = (c: string): boolean => c === ' ' || c === '\n' || c === '\t' || c === '\r' || c === '\f' || c === '\v'
const isDigit = (c: string | undefined): boolean => c !== undefined && c >= '0' && c <= '9'
const isWordStart = (c: string | undefined): boolean => c !== undefined && ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_' || c > '\u007f')
const isWordPart = (c: string | undefined): boolean => isWordStart(c) || isDigit(c) || c === '$'

/** Every character of the text, in order, as tokens: joining them gives the text back. Refuses text it cannot read to the end. */
export function tokenize(sql: string): SqlToken[] {
  const out: SqlToken[] = []
  const n = sql.length
  let i = 0
  // the wire carries a statement's text up to its first NUL: the server would run only what came before it
  const nul = sql.indexOf('\0')
  if (nul >= 0) refuse('nul-in-text', 'The text holds a NUL character.', sql.replaceAll('\0', '␀'), nul)
  const push =(kind: SqlTokenKind, end: number): void => { out.push({ kind, text: sql.slice(i, end), at: i }); i = end }
  /** The end of a quoted run that opened at i with `q`, where a doubled `q` is one `q`; -1 if it never closes. */
  const quoted = (q: string): number => {
    for (let j = i + 1; j < n; j++) {
      if (sql[j] !== q) continue
      if (sql[j + 1] === q) { j++; continue }
      return j + 1
    }
    return -1
  }
  while (i < n) {
    const c = sql[i]!, d = sql[i + 1]
    if (isSpace(c)) { let j = i + 1; while (j < n && isSpace(sql[j]!)) j++; push('space', j); continue }
    if (c === '-' && d === '-') {
      // PostgreSQL ends a -- comment at a carriage return as well as at a line feed (M1): a text the two readings split differently is how a statement hides
      let e = i + 2
      while (e < n && sql[e] !== '\n' && sql[e] !== '\r') e++
      push('comment', e); continue
    }
    if (c === '/' && d === '*') {
      const e = sql.indexOf('*/', i + 2)
      if (e < 0) refuse('unterminated-comment', 'A block comment is never closed.', sql, i)
      const inner = sql.indexOf('/*', i + 2)
      if (inner >= 0 && inner < e) refuse('nested-comment', 'A block comment holds another: PostgreSQL nests them and SQLite does not, so the two would read what follows differently.', sql, i)
      push('comment', e + 2); continue
    }
    if (c === "'") {
      const prev = out[out.length - 1]
      if (prev && prev.kind === 'word' && prev.at + prev.text.length === i && /^e$/i.test(prev.text)) refuse('escape-string', "An E'...' string gives the backslash a meaning in PostgreSQL that SQLite does not have.", sql, prev.at)
      const e = quoted("'")
      if (e < 0) refuse('unterminated-string', 'A string is never closed.', sql, i)
      push('string', e); continue
    }
    if (c === '"') { const e = quoted('"'); if (e < 0) refuse('unterminated-identifier', 'A quoted name is never closed.', sql, i); push('name', e); continue }
    if (c === '`') { const e = quoted('`'); if (e < 0) refuse('unterminated-identifier', 'A back-quoted name is never closed.', sql, i); push('backtick', e); continue }
    if (c === '[') { const e = sql.indexOf(']', i + 1); if (e < 0) refuse('unterminated-identifier', 'A square bracket is never closed.', sql, i); push('bracket', e + 1); continue }
    if (c === '$') {
      let j = i + 1
      if (isDigit(d)) { while (isDigit(sql[j])) j++; push('param', j); continue }
      while (j < n && isWordPart(sql[j]) && sql[j] !== '$') j++
      if (sql[j] === '$') {
        const tag = sql.slice(i, j + 1), e = sql.indexOf(tag, j + 1)
        if (e < 0) refuse('unterminated-string', 'A dollar-quoted string is never closed.', sql, i)
        push('dollar', e + tag.length); continue
      }
      push(j > i + 1 ? 'param' : 'other', j); continue
    }
    if (c === '?') { let j = i + 1; while (isDigit(sql[j])) j++; push('param', j); continue }
    if (c === ':') {
      if (d === ':') { push('cast', i + 2); continue }
      if (isWordStart(d)) { let j = i + 2; while (isWordPart(sql[j])) j++; push('param', j); continue }
      push('other', i + 1); continue
    }
    if (c === '@' && isWordStart(d)) { let j = i + 2; while (isWordPart(sql[j])) j++; push('param', j); continue }
    if (isDigit(c) || (c === '.' && isDigit(d))) {
      const m = /^(?:0[xX][0-9a-fA-F]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/.exec(sql.slice(i, i + 400))
      push('number', i + (m ? m[0].length : 1)); continue
    }
    if (isWordStart(c)) { let j = i + 1; while (isWordPart(sql[j])) j++; push('word', j); continue }
    push(c === ';' ? 'semi' : c === '(' ? 'open' : c === ')' ? 'close' : 'other', i + 1)
  }
  return out
}

/**
 * `?` numbered for PostgreSQL, and every LIKE given `ESCAPE ''`. SQLite's LIKE has no escape character unless the statement names one;
 * PostgreSQL's default is the backslash, so a bound pattern such as `a\%` would mean something else there (a person's search text
 * that holds a backslash). An empty ESCAPE switches the escape off in PostgreSQL. A LIKE that names its own ESCAPE is left alone.
 * A named or numbered parameter is refused: the call sites bind by position only.
 */
export function numberPlaceholders(sql: string): { text: string; count: number } {
  let count = 0
  const toks = tokenize(sql)
  const after = new Map<number, string>()   // token index -> text added after it
  const next = (k: number): number => { for (let j = k; j < toks.length; j++) if (toks[j]!.kind !== 'space' && toks[j]!.kind !== 'comment') return j; return -1 }
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!
    if (t.kind !== 'word' || t.text.toUpperCase() !== 'LIKE') continue
    const k = next(i + 1)
    if (k < 0) continue
    // the pattern operand: a call such as LOWER( ... ), a parameter, a string, or a (qualified) name
    let end = k
    if (toks[k]!.kind === 'word' && toks[next(k + 1)]?.kind === 'open') {
      let depth = 0
      for (let j = next(k + 1); j < toks.length; j++) { if (toks[j]!.kind === 'open') depth++; if (toks[j]!.kind === 'close' && --depth === 0) { end = j; break } }
    } else if (toks[k]!.kind === 'word') {
      while (toks[next(end + 1)]?.text === '.' && toks[next(next(end + 1) + 1)]?.kind === 'word') end = next(next(end + 1) + 1)
    } else if (toks[k]!.kind !== 'param' && toks[k]!.kind !== 'string') continue
    const n = next(end + 1)
    if (n >= 0 && toks[n]!.kind === 'word' && toks[n]!.text.toUpperCase() === 'ESCAPE') continue
    after.set(end, " ESCAPE ''")
  }
  let text = ''
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!
    if (t.kind !== 'param') text += t.text
    else if (t.text === '?') text += `$${++count}`
    else if (t.text[0] === '?' || /^\$\d+$/.test(t.text)) refuse('numbered-parameter', `The parameter ${t.text} carries its own number: parameters are bound by position, written as a plain ?.`, sql, t.at)
    else refuse('named-parameter', `The parameter ${t.text} is named: parameters are bound by position, written as a plain ?.`, sql, t.at)
    text += after.get(i) ?? ''
  }
  return { text, count }
}

/**
 * set_config() changes a session setting from inside a SELECT, which is what the read connection's pin and the engine's limits must
 * not meet. Refused wherever it can be written: as a word, as a quoted name ("set_config", also after a schema name), and inside a
 * subscript. A bracket that holds a call is refused outright, and so is a back-quoted name: PostgreSQL reads neither as SQLite
 * does, and an opaque token is where a call hides (the review's round 3).
 */
function refuseHidden(tokens: SqlToken[], sql: string): void {
  for (const t of tokens) {
    const name = t.kind === 'word' ? t.text : t.kind === 'name' ? t.text.slice(1, -1).replaceAll('""', '"') : ''
    if (name && name.toLowerCase() === 'set_config') refuse('session-state', 'set_config() changes the session, which the engine owns.', sql, t.at)
    if (t.kind === 'backtick') refuse('backtick', 'A back-quoted name is MySQL and SQLite syntax: PostgreSQL reads it differently, so it is refused, not guessed.', sql, t.at)
    if (t.kind === 'bracket' && (t.text.includes('(') || /set_config/i.test(t.text))) refuse('bracket-call', 'A [...] that holds a function call is refused: SQLite reads it as a name and PostgreSQL as a subscript, and a call can hide in it.', sql, t.at)
  }
}
/** Statements that would move the transaction or the session out from under db.tx and the engine. */
const TRANSACTION_CONTROL = new Set(['BEGIN', 'START', 'COMMIT', 'END', 'ROLLBACK', 'ABORT', 'SAVEPOINT', 'RELEASE'])
const SESSION_STATE = new Set(['SET', 'RESET', 'DISCARD', 'PREPARE', 'EXECUTE', 'DEALLOCATE', 'LISTEN', 'UNLISTEN', 'COPY', 'DO'])
/** Statement heads that can be read-only. Every other head is a write. */
const READ_HEADS = new Set(['SELECT', 'VALUES', 'WITH'])
/** A word that changes data, takes a row lock or makes an object, wherever it stands in the text. */
const WRITE_WORDS = new Set(['INSERT', 'UPDATE', 'DELETE', 'MERGE', 'RETURNING', 'INTO', 'CREATE', 'ALTER', 'DROP', 'TRUNCATE', 'CALL', 'COPY', 'LOCK', 'GRANT', 'REVOKE', 'NOTIFY', 'LISTEN', 'REFRESH', 'REINDEX', 'VACUUM', 'CLUSTER', 'SHARE'])
/** Words that may stand before an opening bracket without being a function call. */
const NOT_A_CALL = new Set(['IN', 'EXISTS', 'VALUES', 'AS', 'OVER', 'FILTER', 'USING', 'ON', 'AND', 'OR', 'NOT', 'WHEN', 'THEN', 'ELSE', 'CASE', 'FROM', 'WHERE', 'SELECT', 'UNION', 'INTERSECT', 'EXCEPT', 'ALL', 'ANY', 'SOME', 'DISTINCT', 'BY', 'HAVING', 'LIMIT', 'OFFSET', 'JOIN', 'GROUP', 'ORDER', 'PARTITION', 'WITHIN', 'BETWEEN', 'LIKE', 'IS', 'WITH', 'LATERAL', 'MATERIALIZED', 'CAST', 'WINDOW'])
/**
 * Functions known to change nothing: the SQL functions the shared dialect uses, and the compatibility functions, which
 * are declared free of side effects (A4). A call to any other function makes a statement a write: that costs a lock, never
 * correctness.
 */
export const PURE_FUNCTIONS: ReadonlySet<string> = new Set([
  'COUNT', 'SUM', 'MIN', 'MAX', 'AVG', 'TOTAL', 'GROUP_CONCAT', 'STRING_AGG',
  'COALESCE', 'IFNULL', 'NULLIF', 'IIF', 'LEAST', 'GREATEST',
  'ABS', 'ROUND', 'SIGN', 'MOD', 'FLOOR', 'CEIL',
  'LOWER', 'UPPER', 'LENGTH', 'SUBSTR', 'SUBSTRING', 'TRIM', 'LTRIM', 'RTRIM', 'REPLACE', 'INSTR', 'HEX', 'CHAR', 'UNICODE', 'PRINTF', 'FORMAT', 'CONCAT', 'TYPEOF', 'QUOTE',
  'PRAGMA_TABLE_INFO', 'JSON_EXTRACT', 'JSON_VALID', 'JSON_TYPE', 'JSON_ARRAY_LENGTH', 'JSON_OBJECT', 'JSON_ARRAY', 'JSON_SET', 'JSON_REMOVE', 'JSON',
  'AMOUNT_SUM', 'ZEROBLOB',
  'ROW_NUMBER', 'RANK', 'DENSE_RANK', 'LAG', 'LEAD', 'FIRST_VALUE', 'LAST_VALUE', 'NTILE',
])

export interface Classified { kind: 'read' | 'write'; head: string; reason: string }

/** The tokens that carry meaning, and the checks every single statement passes before anything else is asked of it. */
function oneStatement(sql: string): { head: string; tokens: SqlToken[] } {
  const all = tokenize(sql)
  const first = all.find((t) => t.kind !== 'space')
  if (!first || (first.kind === 'semi' && all.every((t) => t.kind === 'space' || t.kind === 'semi' || t.kind === 'comment'))) refuse('empty', 'There is no statement in the text.', sql)
  if (first!.kind === 'comment') refuse('opens-with-comment', 'The statement opens with a comment: it is refused, not read past.', sql)
  if (first!.kind === 'open') refuse('opens-with-bracket', 'The statement opens with a bracket: it is refused, not guessed at.', sql)
  if (first!.kind !== 'word') refuse('unreadable', 'The statement does not open with a word.', sql)
  const tokens = all.filter((t) => t.kind !== 'space' && t.kind !== 'comment')
  const semi = tokens.findIndex((t) => t.kind === 'semi')
  if (semi >= 0 && tokens.slice(semi + 1).some((t) => t.kind !== 'semi')) refuse('several-statements', 'More than one statement in one text: SQLite would run the first and drop the rest. Use exec for a script.', sql, tokens[semi]!.at)
  const head = first!.text.toUpperCase()
  if (TRANSACTION_CONTROL.has(head)) refuse('transaction-control', `${head} is transaction control: transactions are opened and closed by db.tx only.`, sql)
  if (SESSION_STATE.has(head)) refuse('session-state', `${head} changes the session, which the engine owns.`, sql)
  refuseHidden(tokens, sql)
  return { head, tokens }
}

/**
 * For get and all. 'read' only when proven: a SELECT, VALUES or WITH in which no word changes data, takes a lock or makes
 * an object, and every function called is known to be free of side effects.
 */
export function classifyStatement(sql: string): Classified {
  const { head, tokens } = oneStatement(sql)
  if (!READ_HEADS.has(head)) return { kind: 'write', head, reason: `${head} is not a statement that can be read-only` }
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k]!, next = tokens[k + 1]
    if (t.kind === 'word') {
      const w = t.text.toUpperCase()
      if (WRITE_WORDS.has(w)) return { kind: 'write', head, reason: `the word ${w}` }
      if (next?.kind === 'open' && !NOT_A_CALL.has(w) && !PURE_FUNCTIONS.has(w) && !isColumnList(tokens, k)) return { kind: 'write', head, reason: `calls ${t.text}(), which is not known to be free of side effects` }
    } else if ((t.kind === 'name' || t.kind === 'backtick' || t.kind === 'bracket') && next?.kind === 'open' && !isColumnList(tokens, k)) {
      return { kind: 'write', head, reason: `calls ${t.text}(), which is not known to be free of side effects` }
    }
  }
  return { kind: 'read', head, reason: 'proven read-only' }
}
/** `WITH name (a, b) AS` and `... AS alias (a, b)`: a name with a column list, not a call. */
function isColumnList(tokens: SqlToken[], k: number): boolean {
  const before = tokens[k - 1]
  return before?.kind === 'word' && /^(as|with|recursive)$/i.test(before.text)
}

/** For run: a write whatever the text says. Returns the statement's first word; refuses what classifyStatement refuses. */
export function writeCheck(sql: string): string { return oneStatement(sql).head }

/**
 * For exec: the statements of a script, split where a statement ends and nowhere else (not at a semicolon inside a string,
 * a quoted name, a comment or a dollar-quoted body). Comments between statements are dropped. Each statement is refused
 * transaction control and session state as run is; a parameter is refused, since a script binds none.
 */
export function splitStatements(sql: string): string[] {
  const out: string[] = []
  let current: SqlToken[] = []
  const flush = (): void => {
    const meaningful = current.filter((t) => t.kind !== 'space' && t.kind !== 'comment')
    if (meaningful.length) {
      const first = meaningful[0]!, last = meaningful[meaningful.length - 1]!
      const text = sql.slice(first.at, last.at + last.text.length)
      const head = first.kind === 'word' ? first.text.toUpperCase() : ''
      if (TRANSACTION_CONTROL.has(head)) refuse('transaction-control', `${head} is transaction control: transactions are opened and closed by db.tx only.`, text)
      if (SESSION_STATE.has(head)) refuse('session-state', `${head} changes the session, which the engine owns.`, text)
      refuseHidden(meaningful, text)
      const p = meaningful.find((t) => t.kind === 'param')
      if (p) refuse('parameter-in-script', `A script binds no parameters, and this one holds ${p.text}.`, sql, p.at)
      out.push(text)
    }
    current = []
  }
  for (const t of tokenize(sql)) { if (t.kind === 'semi') flush(); else current.push(t) }
  flush()
  return out
}

/**
 * For the exact reader (A2): a column's origin is read from where the statement takes it, and a UNION, INTERSECT or EXCEPT has no
 * single origin that both engines report the same way (SQLite names the first select's table, PostgreSQL none). Refused on both.
 */
export function refuseCompound(sql: string): void {
  const t = tokenize(sql).find((x) => x.kind === 'word' && /^(union|intersect|except)$/i.test(x.text))
  if (t) refuse('exact-compound', `The exact reader does not read a ${t.text.toUpperCase()}: which table a column came from is not the same on both engines. Read each select on its own.`, sql, t.at)
}
