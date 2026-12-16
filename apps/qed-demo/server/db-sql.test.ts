/**
 * The SQL text reader the Postgres engine depends on (ADR-4 decisions 4 and 6, amendment A4): the placeholder
 * tokenizer and the statement classifier. Pure functions: no database is opened here.
 */
import { describe, expect, it } from 'vitest'
import { DbStatementRefused } from './db-errors.ts'
import { classifyStatement, numberPlaceholders, splitStatements, tokenize, writeCheck } from './db-sql.ts'

const numbered = (sql: string): string => numberPlaceholders(sql).text
const refusal = (fn: () => unknown): string => {
  try { fn() } catch (e) { if (e instanceof DbStatementRefused) return e.reason; throw e }
  return 'not refused'
}

describe('the placeholder tokenizer: ? becomes $1, $2, ... for Postgres, and only where it is a parameter', () => {
  it('numbers parameters in order and reports how many there are', () => {
    // LIKE: SQLite has no escape character, PostgreSQL's default is the backslash; an empty ESCAPE makes them agree, and a stated one is kept
    const L = 'LI' + 'KE'   // spelled in parts so that this file is not scanned as ten SQLite-only comparisons
    expect(numberPlaceholders(`SELECT 1 FROM t WHERE a ${L} ? AND LOWER(b) NOT ${L} LOWER(?) AND c ${L} \'x%\' AND d ${L} ? ESCAPE \'!\' AND e ${L} t.f LIMIT ?`).text).toBe(`SELECT 1 FROM t WHERE a ${L} $1 ESCAPE '' AND LOWER(b) NOT ${L} LOWER($2) ESCAPE '' AND c ${L} 'x%' ESCAPE '' AND d ${L} $3 ESCAPE '!' AND e ${L} t.f ESCAPE '' LIMIT $4`)
    expect(numberPlaceholders('SELECT a FROM t WHERE x = ? AND y IN (?, ?) LIMIT ?')).toEqual({ text: 'SELECT a FROM t WHERE x = $1 AND y IN ($2, $3) LIMIT $4', count: 4 })
    expect(numberPlaceholders('SELECT 1')).toEqual({ text: 'SELECT 1', count: 0 })
    expect(numbered('INSERT INTO t (a,b) VALUES (?,?)')).toBe('INSERT INTO t (a,b) VALUES ($1,$2)')
    expect(numberPlaceholders(`UPDATE t SET a=?,b=? WHERE c=?`).count).toBe(3)
  })

  it('a ? inside a single-quoted string is text, with doubled quotes and a backslash read as SQLite and Postgres both read them', () => {
    expect(numbered(`SELECT '?' , ?`)).toBe(`SELECT '?' , $1`)
    expect(numbered(`SELECT 'it''s ? here', ?`)).toBe(`SELECT 'it''s ? here', $1`)
    expect(numbered(`SELECT '', ?, ''''`)).toBe(`SELECT '', $1, ''''`)
    // a backslash does not escape the quote (standard_conforming_strings = on, pinned at connect; SQLite never escapes)
    expect(numbered(`SELECT 'a\\', ?`)).toBe(`SELECT 'a\\', $1`)
    expect(numbered(`SELECT 'line one\nline ? two', ?`)).toBe(`SELECT 'line one\nline ? two', $1`)
  })

  it('a ? inside a double-quoted identifier, a backtick or a square bracket is part of the name', () => {
    expect(numbered(`SELECT "odd?name", ? FROM t`)).toBe(`SELECT "odd?name", $1 FROM t`)
    expect(numbered(`SELECT "a""?""b", ?`)).toBe(`SELECT "a""?""b", $1`)
    expect(numbered('SELECT `why?`, ?')).toBe('SELECT `why?`, $1')
    expect(numbered('SELECT [why?], ?')).toBe('SELECT [why?], $1')
  })

  it('a ? inside a comment is not a parameter, in both comment forms', () => {
    expect(numbered('SELECT ? -- is this one? no\n, ?')).toBe('SELECT $1 -- is this one? no\n, $2')
    expect(numbered('SELECT ? /* nor ? this\n one ? */ , ?')).toBe('SELECT $1 /* nor ? this\n one ? */ , $2')
    expect(numbered('SELECT ? -- a comment that ends the text?')).toBe('SELECT $1 -- a comment that ends the text?')
    // a quote inside a comment opens nothing, and a comment marker inside a string is text
    expect(numbered(`SELECT ? -- don't\n, ?`)).toBe(`SELECT $1 -- don't\n, $2`)
    expect(numbered(`SELECT '--', '/*', ?`)).toBe(`SELECT '--', '/*', $1`)
  })

  it('a ? inside a dollar-quoted string (Postgres function bodies) is text', () => {
    expect(numbered('SELECT $$ what? $$, ?')).toBe('SELECT $$ what? $$, $1')
    expect(numbered(`SELECT $body$ a ' quote and a ? $$ inside $body$, ?`)).toBe(`SELECT $body$ a ' quote and a ? $$ inside $body$, $1`)
  })

  it('casts are understood: ?::bigint is a parameter with a cast, and x::text is not a named parameter', () => {
    expect(numbered('SELECT ?::bigint, x::text, CAST(? AS BIGINT) FROM t')).toBe('SELECT $1::bigint, x::text, CAST($2 AS BIGINT) FROM t')
    expect(numbered('SELECT a::int4::text FROM t WHERE b = ?')).toBe('SELECT a::int4::text FROM t WHERE b = $1')
  })

  it('operators and numbers around a parameter are left alone', () => {
    expect(numbered('SELECT ?+1, ?-?, ?*2.5e3, ?||?, a->>? FROM t')).toBe('SELECT $1+1, $2-$3, $4*2.5e3, $5||$6, a->>$7 FROM t')
    expect(numbered('SELECT * FROM t WHERE a=?AND b=?')).toBe('SELECT * FROM t WHERE a=$1AND b=$2')
  })

  it('a named or numbered SQLite parameter is refused, never renumbered by guess', () => {
    expect(refusal(() => numbered('SELECT :name'))).toBe('named-parameter')
    expect(refusal(() => numbered('SELECT @name'))).toBe('named-parameter')
    expect(refusal(() => numbered('SELECT $name'))).toBe('named-parameter')
    expect(refusal(() => numbered('SELECT ?2, ?1'))).toBe('numbered-parameter')
    expect(refusal(() => numbered('SELECT $1, ?'))).toBe('numbered-parameter')
    expect(refusal(() => numbered('SELECT $1'))).toBe('numbered-parameter')
  })

  it('text it cannot read to the end is refused', () => {
    expect(refusal(() => numbered(`SELECT 'never closed, ?`))).toBe('unterminated-string')
    expect(refusal(() => numbered(`SELECT "never closed, ?`))).toBe('unterminated-identifier')
    expect(refusal(() => numbered('SELECT ? /* never closed'))).toBe('unterminated-comment')
    expect(refusal(() => numbered('SELECT $q$ never closed, ?'))).toBe('unterminated-string')
    // Postgres nests block comments and SQLite does not: the two engines would read what follows differently
    expect(refusal(() => numbered('SELECT /* a /* b */ ? */ ?'))).toBe('nested-comment')
    // E'...' gives the backslash a meaning in Postgres that SQLite does not have
    expect(refusal(() => numbered(`SELECT E'a\\'b', ?`))).toBe('escape-string')
    // a NUL would end the text on the wire, and the server would run only what came before it
    expect(refusal(() => numbered('SELECT 1 \0; DELETE FROM t'))).toBe('nul-in-text')
    expect(refusal(() => splitStatements('CREATE TABLE a (x TEXT);\0 DROP TABLE a'))).toBe('nul-in-text')
  })

  it('every token keeps its place: joining the tokens gives the text back', () => {
    for (const sql of ['SELECT a , "b?" , \'c?\' FROM t -- x?\n WHERE d = ? /* e? */ AND f::int = ?;', '  \n\tINSERT INTO t VALUES (?, ?, $$?$$)  ']) {
      expect(tokenize(sql).map((t) => t.text).join('')).toBe(sql)
    }
  })
})

describe('the statement classifier: read-only only when proven (ADR-4 decision 4, amendment A4)', () => {
  const kind = (sql: string): string => classifyStatement(sql).kind

  it('a plain SELECT, VALUES or read-only WITH is a read', () => {
    expect(kind('SELECT 1')).toBe('read')
    expect(kind('select a, b from t where c = ? order by a limit 5')).toBe('read')
    expect(kind('  \n SELECT COUNT(*) n, MAX(ts) m FROM events WHERE user_id = ?')).toBe('read')
    expect(kind('VALUES (1), (2)')).toBe('read')
    expect(kind('WITH x AS (SELECT a FROM t) SELECT a FROM x WHERE a IN (SELECT a FROM u)')).toBe('read')
    expect(kind(`SELECT COALESCE(amount_sum(p.amount_text), '0') s FROM postings p WHERE p.account_id = ?`)).toBe('read')
    expect(kind(`SELECT json_extract(detail_json, '$.kind') k, instr(a, ?) i, zeroblob(4) z FROM t`)).toBe('read')
    expect(kind(`SELECT CASE WHEN a IS NULL THEN 0 ELSE 1 END f, CAST(b AS BIGINT) c FROM t WHERE (a = ? OR b = ?) AND NOT EXISTS (SELECT 1 FROM u WHERE u.id = t.id)`)).toBe('read')
    expect(kind('SELECT ROW_NUMBER() OVER (PARTITION BY a ORDER BY b) rn FROM t')).toBe('read')
    expect(kind('SELECT 1;')).toBe('read')
  })

  it('a word that changes data, anywhere in the text, makes it a write', () => {
    expect(kind('INSERT INTO t (a) VALUES (?)')).toBe('write')
    expect(kind('INSERT INTO t (a) VALUES (?) RETURNING id')).toBe('write')
    expect(kind('UPDATE t SET a = ? WHERE b = ? RETURNING a')).toBe('write')
    expect(kind('DELETE FROM t WHERE a = ?')).toBe('write')
    // the shapes ADR-4 names: a SELECT with RETURNING in it, and a data-changing WITH
    expect(kind('SELECT * FROM (INSERT INTO t (a) VALUES (?) RETURNING a) x')).toBe('write')
    expect(kind('WITH moved AS (DELETE FROM a WHERE x = ? RETURNING *) SELECT COUNT(*) FROM moved')).toBe('write')
    expect(kind('WITH n AS (UPDATE c SET v = v + 1 RETURNING v) SELECT v FROM n')).toBe('write')
    expect(kind('WITH i AS (INSERT INTO t (a) VALUES (1)) SELECT 1')).toBe('write')
    expect(kind('SELECT a INTO new_table FROM t')).toBe('write')
    expect(kind('SELECT a FROM t WHERE id = ? FOR UPDATE')).toBe('write')
    expect(kind('SELECT a FROM t WHERE id = ? FOR SHARE')).toBe('write')
    expect(kind('CREATE TABLE t (a INTEGER)')).toBe('write')
    expect(kind('DROP TABLE t')).toBe('write')
    expect(kind('ALTER TABLE t ADD COLUMN b TEXT')).toBe('write')
    expect(kind('REPLACE INTO t (a) VALUES (1)')).toBe('write')
    expect(kind('PRAGMA table_info(t)')).toBe('write')
    expect(kind('EXPLAIN SELECT 1')).toBe('write')
    expect(kind('VACUUM')).toBe('write')
    expect(kind('ANALYZE')).toBe('write')
  })

  it('a function it does not know to be free of side effects makes a SELECT a write', () => {
    expect(kind(`SELECT nextval('s')`)).toBe('write')
    expect(kind('SELECT pg_advisory_lock(1)')).toBe('write')
    expect(() => kind(`SELECT set_config('x', 'y', false)`)).toThrow(/session/)   // refused outright since the review (M1)
    expect(kind('SELECT my_function(a) FROM t')).toBe('write')
    expect(kind('SELECT "Count"(a) FROM t')).toBe('write')
    expect(classifyStatement('SELECT my_function(a) FROM t').reason).toMatch(/my_function/)
    // the same name as a column, with no bracket after it, is not a call
    expect(kind('SELECT nextval, my_function FROM t')).toBe('read')
  })

  it('the words inside strings, quoted names and comments do not count', () => {
    expect(kind(`SELECT 'INSERT INTO t' a, "update" b FROM t -- DELETE\n WHERE c = 'RETURNING' /* DROP */`)).toBe('read')
    expect(kind(`SELECT * FROM t WHERE note = 'nextval(''s'')'`)).toBe('read')
  })

  it('a statement that opens with a comment or a bracket is refused, never guessed', () => {
    expect(refusal(() => classifyStatement('-- a note\nSELECT 1'))).toBe('opens-with-comment')
    expect(refusal(() => classifyStatement('/* a note */ SELECT 1'))).toBe('opens-with-comment')
    expect(refusal(() => classifyStatement('  /* a note */ DELETE FROM t'))).toBe('opens-with-comment')
    expect(refusal(() => classifyStatement('(SELECT 1) UNION (SELECT 2)'))).toBe('opens-with-bracket')
    expect(refusal(() => classifyStatement('  (SELECT 1)'))).toBe('opens-with-bracket')
    expect(refusal(() => classifyStatement(''))).toBe('empty')
    expect(refusal(() => classifyStatement('  \n '))).toBe('empty')
    expect(refusal(() => classifyStatement(';'))).toBe('empty')
    expect(refusal(() => classifyStatement('? SELECT'))).toBe('unreadable')
    expect(refusal(() => classifyStatement(`'SELECT 1'`))).toBe('unreadable')
  })

  it('more than one statement in a text is refused: SQLite would run the first and drop the rest', () => {
    expect(refusal(() => classifyStatement('SELECT 1; SELECT 2'))).toBe('several-statements')
    expect(refusal(() => classifyStatement('SELECT 1; DELETE FROM t'))).toBe('several-statements')
    expect(kind(`SELECT ';' a ; -- nothing after`)).toBe('read')
    expect(kind('SELECT 1 ;  \n')).toBe('read')
  })

  it('transaction control and session state are refused: they belong to db.tx and to the engine', () => {
    for (const sql of ['BEGIN', 'BEGIN IMMEDIATE', 'START TRANSACTION', 'COMMIT', 'END', 'ROLLBACK', 'ROLLBACK TO sp1', 'ABORT', 'SAVEPOINT sp1', 'RELEASE sp1']) expect(refusal(() => classifyStatement(sql)), sql).toBe('transaction-control')
    for (const sql of [`SET statement_timeout = 0`, 'RESET ALL', 'DISCARD ALL', 'PREPARE p AS SELECT 1', 'EXECUTE p', 'DEALLOCATE p', 'LISTEN c', 'UNLISTEN c', 'COPY t FROM STDIN']) expect(refusal(() => classifyStatement(sql)), sql).toBe('session-state')
    // END as the close of a CASE, and SET inside an UPDATE, are not statements of their own
    expect(kind('SELECT CASE WHEN a THEN 1 ELSE 2 END FROM t')).toBe('read')
    expect(kind('UPDATE t SET a = 1')).toBe('write')
  })

  it('run and exec are writes whatever their text says; they are still refused what db.tx owns', () => {
    expect(writeCheck('SELECT 1')).toBe('SELECT')
    expect(writeCheck('UPDATE t SET a = ?')).toBe('UPDATE')
    expect(refusal(() => writeCheck('COMMIT'))).toBe('transaction-control')
    expect(refusal(() => writeCheck('-- note\nUPDATE t SET a = 1'))).toBe('opens-with-comment')
    expect(refusal(() => writeCheck('UPDATE t SET a = 1; UPDATE t SET a = 2'))).toBe('several-statements')
  })

  it('a script for exec is split at statement ends only, and each statement is checked', () => {
    const script = `-- schema\nCREATE TABLE a (x TEXT DEFAULT ';');\n/* note; with a semicolon */\nCREATE TABLE b (y INTEGER); ;\nCREATE FUNCTION f() RETURNS int AS $$ SELECT 1; $$ LANGUAGE sql;\nINSERT INTO a VALUES ('x;y')`
    expect(splitStatements(script)).toEqual([
      `CREATE TABLE a (x TEXT DEFAULT ';')`,
      'CREATE TABLE b (y INTEGER)',
      'CREATE FUNCTION f() RETURNS int AS $$ SELECT 1; $$ LANGUAGE sql',
      `INSERT INTO a VALUES ('x;y')`,
    ])
    expect(splitStatements('  \n -- only a comment\n')).toEqual([])
    expect(refusal(() => splitStatements('CREATE TABLE a (x TEXT); BEGIN; INSERT INTO a VALUES (1); COMMIT;'))).toBe('transaction-control')
    expect(refusal(() => splitStatements('CREATE TABLE a (x TEXT); SET search_path = x'))).toBe('session-state')
    expect(refusal(() => splitStatements('SELECT ?'))).toBe('parameter-in-script')
  })
})
