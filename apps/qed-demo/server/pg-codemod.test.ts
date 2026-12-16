/**
 * The call-site codemod (server/pg-codemod.ts): each rewrite means the same on SQLite, which is proved by running the original
 * and the rewritten statement on SQLite and on PostgreSQL and comparing what they leave and what they return; a second run
 * changes nothing; what it cannot turn is listed, not touched.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { closeKit, engines, freshDb, type FreshDb } from './db-kit.ts'
import { CODEMOD_EXCLUDED, codemodFiles, DYNAMIC_ROWID_TABLES, loadModel, NUMERIC_JSON_SITES, rewriteSql, rewriteSource, runCodemod } from './pg-codemod.ts'
import { generatePgSchema, tableModel } from './pg-schema.ts'
import { read, sourceFiles } from './db-ratchet-scan.ts'

const FIXTURE = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS people (id INTEGER PRIMARY KEY, name TEXT NOT NULL, n INTEGER, note TEXT, big TEXT) STRICT;
CREATE TABLE IF NOT EXISTS events (kind TEXT NOT NULL, ts INTEGER NOT NULL, tag TEXT) STRICT;
CREATE TABLE IF NOT EXISTS marks (id INTEGER PRIMARY KEY, note TEXT) STRICT;
CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, handle TEXT NOT NULL UNIQUE COLLATE NOCASE, doc TEXT) STRICT;
CREATE TABLE IF NOT EXISTS payees (id TEXT PRIMARY KEY, handle TEXT NOT NULL) STRICT;
`
const model = tableModel(FIXTURE)
const model2 = loadModel()   // the real schema
const rewritten = (sql: string): string => rewriteSql(sql, model, 'server/venues.ts').sql   // a listed file: its `$.expiresAt` is a number by construction
const schema = { sqlite: FIXTURE, postgres: generatePgSchema(FIXTURE, { rowidTables: ['events'] }).sql }

describe('what each rewrite writes', () => {
  it('INSERT OR IGNORE only where the table cannot refuse a row for any other reason; INSERT OR REPLACE where every column is listed', () => {
    // a table with a NOT NULL column (meta) or a CHECK: OR IGNORE also skips those failures, which ON CONFLICT raises: left for a person
    const r = rewriteSql('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)', model)
    expect(r.sql).toBe('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)')
    expect(r.manual.join()).toMatch(/also skips a NOT NULL or CHECK failure/)
    expect(rewritten('INSERT OR IGNORE INTO marks (id, note) VALUES (?, ?)')).toBe('INSERT INTO marks (id, note) VALUES (?, ?) ON CONFLICT DO NOTHING')
    expect(rewritten('INSERT OR IGNORE INTO marks (id, note) VALUES (?, ?) RETURNING id')).toBe('INSERT INTO marks (id, note) VALUES (?, ?) ON CONFLICT DO NOTHING RETURNING id')
    expect(rewritten('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)')).toBe('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value')
  })
  it('a REPLACE that resets columns it does not list is left for a person', () => {
    const r = rewriteSql('INSERT OR REPLACE INTO people (id, name) VALUES (?, ?)', model)
    expect(r.sql).toBe('INSERT OR REPLACE INTO people (id, name) VALUES (?, ?)')
    expect(r.manual.join()).toMatch(/not every column is listed/)
  })
  it('the difference that makes OR IGNORE manual is real: a NULL in a NOT NULL column is skipped by OR IGNORE and raised by ON CONFLICT', () => {
    const { db, close } = freshDb('sqlite', schema)
    try {
      expect(() => db.run('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)', 'k', null)).not.toThrow()
      expect(db.get('SELECT 1 AS one FROM meta')).toBeUndefined()
      expect(() => db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT DO NOTHING', 'k', null)).toThrow(/NOT NULL/)
    } finally { close() }
  })
  it('users.handle is COLLATE NOCASE and is compared with LOWER on both sides; another table\'s handle is not', () => {
    expect(rewritten('SELECT id FROM users WHERE handle = ?')).toBe('SELECT id FROM users WHERE LOWER(handle) = LOWER(?)')
    expect(rewritten("SELECT u.id FROM users u WHERE u.handle <> 'x' AND u.id = ?")).toBe("SELECT u.id FROM users u WHERE LOWER(u.handle) <> LOWER('x') AND u.id = ?")
    expect(rewritten('SELECT id FROM payees WHERE handle = ?')).toBe('SELECT id FROM payees WHERE handle = ?')
    expect(rewritten('SELECT p.id FROM users u JOIN payees p ON p.id = u.id WHERE u.handle = ? AND p.handle = ?')).toBe('SELECT p.id FROM users u JOIN payees p ON p.id = u.id WHERE LOWER(u.handle) = LOWER(?) AND p.handle = ?')
  })
  it('json_extract against a parameter: rewritten only at the sites that are numbers by construction (cited); every other comparison is left for a person', () => {
    const at = (sql: string, file: string): string => rewriteSql(sql, model, file).sql
    expect(at("SELECT 1 FROM users WHERE json_extract(doc, '$.expiresAt') <= ?", 'server/venues.ts')).toBe("SELECT 1 FROM users WHERE CAST(json_extract(doc, '$.expiresAt') AS BIGINT) <= ?")
    expect(at("SELECT 1 FROM users WHERE json_extract(doc, '$.version') = ?", 'server/runner.ts')).toBe("SELECT 1 FROM users WHERE CAST(json_extract(doc, '$.version') AS BIGINT) = ?")
    // the same text elsewhere, or another path at a listed file: left as it was, and listed
    for (const [sql, file] of [["SELECT 1 FROM users WHERE json_extract(doc, '$.expiresAt') <= ?", 'server/other.ts'], ["SELECT 1 FROM users WHERE json_extract(doc, '$.purpose') = ?", 'server/venues.ts'], ["SELECT 1 FROM users WHERE json_extract(doc, '$.version') = ?", 'server/venues.ts']] as const) {
      const r = rewriteSql(sql, model, file)
      expect(r.sql, `${file} ${sql}`).toBe(sql)
      expect(r.manual.join()).toMatch(/json-compare/)
    }
    // every listed site carries its reason, and names a file that exists
    for (const x of NUMERIC_JSON_SITES) { expect(x.why.length, x.file).toBeGreaterThan(30); expect(codemodFiles(), x.file).toContain(x.file) }
  })
  it('CAST changes what SQLite itself answers when the JSON value is a string: that is why only a number by construction is cast', () => {
    const { db, close } = freshDb('sqlite', schema)
    try {
      db.run('INSERT INTO users (id, handle, doc) VALUES (?, ?, ?)', 'u1', 'a', '{"v":"abc"}')
      db.run('INSERT INTO users (id, handle, doc) VALUES (?, ?, ?)', 'u2', 'b', '{"v":7}')
      const ids = (sql: string, ...p: number[]): string[] => db.all<{ id: string }>(sql, ...(p as never[])).map((r) => r.id)
      // a string against a number: SQLite orders a text above any number, so the string row is NOT found
      expect(ids("SELECT id FROM users WHERE json_extract(doc, '$.v') <= ? ORDER BY id", 9)).toEqual(['u2'])
      // cast, the string reads as 0 and IS found: a different answer
      expect(ids("SELECT id FROM users WHERE CAST(json_extract(doc, '$.v') AS BIGINT) <= ? ORDER BY id", 9)).toEqual(['u1', 'u2'])
    } finally { close() }
  })
  it('the shapes of users.handle that are not rewritten are listed, each', () => {
    const manual = (sql: string): string => rewriteSql(sql, model).manual.join('|')
    expect(manual('SELECT id FROM users WHERE handle IN (?, ?)')).toMatch(/handle IN/)
    expect(manual('SELECT id FROM users WHERE handle NOT IN (?, ?)')).toMatch(/handle IN/)
    expect(manual('SELECT id FROM users WHERE ? = handle')).toMatch(/on its left/)
    expect(manual('SELECT id FROM users ORDER BY handle')).toMatch(/ORDER BY or GROUP BY handle/)
    expect(manual('SELECT id FROM users GROUP BY handle')).toMatch(/ORDER BY or GROUP BY handle/)
    expect(manual('SELECT u.id FROM users u JOIN payees p ON p.id = u.id WHERE handle = ?')).toMatch(/unqualified handle beside another table/)
    // and the shape it does rewrite is not listed
    expect(manual('SELECT id FROM users WHERE handle = ?')).toBe('')
    // outside server/: the scripts' own look-ups of users.handle are rewritten by hand or listed here
    const found = ['scripts/review-password.ts', 'scripts/security.ts'].flatMap((f) => (rewriteSource(f, read(f), model)?.sites ?? []).filter((x) => x.changes.includes('nocase-handle') || x.manual.some((m) => m.startsWith('nocase-handle'))).map((x) => `${f}:${x.changes.length ? 'rewritable' : 'manual'}`))
    expect(found).toEqual(['scripts/security.ts:manual'])   // review-password.ts is LOWER() by hand; security.ts has an IN list, which a person writes
  })
  it('it reads server/ only, and leaves the frozen migration DDL and the wallet service alone', () => {
    const files = codemodFiles()
    expect(files.length).toBeGreaterThan(300)
    expect(files.every((f) => f.startsWith('server/'))).toBe(true)
    for (const f of Object.keys(CODEMOD_EXCLUDED)) { expect(files, f).not.toContain(f); expect(CODEMOD_EXCLUDED[f]!.length).toBeGreaterThan(20) }
    expect(files.some((f) => f.startsWith('chain/'))).toBe(false)
  })
  it('IS, LIKE, CAST, IFNULL, aliases, NULLS and rowid', () => {
    expect(rewritten('SELECT 1 FROM people WHERE note IS ? OR n IS NOT ? OR note IS NULL OR note IS NOT NULL')).toBe('SELECT 1 FROM people WHERE note IS NOT DISTINCT FROM ? OR n IS DISTINCT FROM ? OR note IS NULL OR note IS NOT NULL')
    expect(rewritten("SELECT 1 FROM people WHERE name LIKE ? AND note NOT LIKE 'a%'")).toBe("SELECT 1 FROM people WHERE LOWER(name) LIKE LOWER(?) AND LOWER(note) NOT LIKE LOWER('a%')")
    expect(rewritten('SELECT CAST(big AS INTEGER) AS v, CAST(big AS REAL) AS w FROM people')).toBe('SELECT CAST(big AS BIGINT) AS v, CAST(big AS DOUBLE PRECISION) AS w FROM people')
    expect(rewritten('SELECT IFNULL(note, 1) FROM people')).toBe('SELECT COALESCE(note, 1) FROM people')
    expect(rewritten('SELECT name AS escalatedAt, n AS plain FROM people')).toBe('SELECT name AS "escalatedAt", n AS plain FROM people')
    // an alias without AS is read the same way: a select-list item that ends in a word that has both cases
    expect(rewritten('SELECT name displayName, n plain, (SELECT COUNT(*) FROM events) eventCount FROM people')).toBe('SELECT name "displayName", n plain, (SELECT COUNT(*) FROM events) "eventCount" FROM people')
    expect(rewritten('SELECT p.id, CASE WHEN n IS NULL THEN 1 END isMissing FROM people p WHERE n > ?')).toBe('SELECT p.id, CASE WHEN n IS NULL THEN 1 END "isMissing" FROM people p WHERE n > ?')
    expect(rewritten('SELECT p.name FROM people pP JOIN events e ON e.kind = pP.name')).toBe('SELECT p.name FROM people pP JOIN events e ON e.kind = pP.name')   // a table alias is not a column name
    expect(rewritten('SELECT 1 FROM people ORDER BY note, n DESC, id')).toBe('SELECT 1 FROM people ORDER BY note NULLS FIRST, n DESC NULLS LAST, id')
    expect(rewritten('SELECT 1 FROM people ORDER BY rowid DESC')).toBe('SELECT 1 FROM people ORDER BY id DESC')
    const r = rewriteSql('SELECT 1 FROM events ORDER BY ts, rowid', model)
    expect(r.sql).toBe('SELECT 1 FROM events ORDER BY ts, rowid')
    expect(r.rowidTables).toEqual(['events'])
  })
  it('a ${} in the text is kept exactly, and what is not SQL is not touched', () => {
    expect(rewritten('SELECT 1 FROM people WHERE ${where} AND name LIKE ? ORDER BY ${order}')).toBe('SELECT 1 FROM people WHERE ${where} AND LOWER(name) LIKE LOWER(?) ORDER BY ${order}')
    expect(rewritten("the person's choice: select a card from the list")).toBe("the person's choice: select a card from the list")
  })
  it('what it cannot turn is listed with its reason, and the text is left as it was', () => {
    for (const [sql, kind] of [['PRAGMA table_info(people)', /pragma/], ['SELECT 1 FROM people WHERE name GLOB ?', /glob/], ['SELECT MIN(a, ?) FROM people', /scalar-min-max/], ["SELECT 1 FROM sqlite_master", /sqlite-master/], ['VACUUM INTO ?', /vacuum/]] as const) {
      const r = rewriteSql(sql, model)
      expect(r.sql, sql).toBe(sql)
      expect(r.manual.join(), sql).toMatch(kind)
    }
    expect(rewriteSql('SELECT 1 FROM people ORDER BY lower(name)', model).manual.join()).toMatch(/not a column the codemod can resolve/)
  })
  it('prose is not SQL: a sentence that starts with "with", or holds "is", or a template with a statement inside a hole, is left alone', () => {
    const src = [
      "it('with nothing bought there is nothing to compare, and says so', () => {})",
      "add('set-aside-is-the-goals', ok, 'The set-aside it names is not one of your goals.')",
      "throw new Error(`It is valid, so it cannot be opened: ${String(db.get<{ r: string }>('SELECT r FROM t WHERE id = ? AND note IS ?', id, x))}`)",
      "const s = 'On the 2nd of each month QED moves money from your bank account; what is left stays'",
      "const q = 'SELECT 1 FROM people WHERE note IS ?'",
    ].join('\n')
    const out = rewriteSource('server/x.ts', src, model)!.after.split('\n')
    expect(out.slice(0, 2).join('\n')).toBe(src.split('\n').slice(0, 2).join('\n'))
    expect(out[2]).toContain("It is valid, so it cannot be opened")
    expect(out[2]).toContain('note IS NOT DISTINCT FROM ?')   // the statement inside the hole is still rewritten
    expect(out[3]).toBe(src.split('\n')[3])
    expect(out[4]).toBe("const q = 'SELECT 1 FROM people WHERE note IS NOT DISTINCT FROM ?'")
  })
  it('AS IDENTITY and AS STORED are PostgreSQL keywords, not aliases to be quoted', () => {
    expect(rewritten('CREATE TABLE t (id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, v TEXT GENERATED ALWAYS AS (lower(x)) STORED)')).toBe('CREATE TABLE t (id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, v TEXT GENERATED ALWAYS AS (lower(x)) STORED)')
  })
  it('the tables a purge digests by rowid are all on the rowid list (records.ts builds that statement for every table it removes)', async () => {
    const { TABLES } = await import('./records.ts')
    const want: string[] = []
    for (const [t, rule] of Object.entries(TABLES as Record<string, { scope?: string; onDelete?: string; keep?: { period?: string }; purge?: object }>)) {
      if (rule.scope !== 'person' || ['users', 'erasures', 'purge_runs'].includes(t) || rule.onDelete === 'delete') continue
      if (!(rule.onDelete === 'scrub' || rule.keep?.period === 'financial')) continue
      if (rule.purge && 'skip' in rule.purge) continue
      const info = model2.get(t)
      if (info && !info.rowidAlias) want.push(t)
    }
    const listed = JSON.parse(readFileSync(join(import.meta.dirname, 'pg-rowid-tables.json'), 'utf8')) as string[]
    expect(want.filter((t) => !listed.includes(t)), 'a table a purge removes that is not on server/pg-rowid-tables.json (run node scripts/pg-codemod.ts --apply)').toEqual([])
    expect(DYNAMIC_ROWID_TABLES.filter((t) => !want.includes(t)), 'a table on DYNAMIC_ROWID_TABLES that a purge no longer removes').toEqual([])
  })
  it('it is re-runnable: a second pass over its own output changes nothing', () => {
    for (const sql of ['INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)', 'INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', "SELECT name AS aB, note IS ? FROM people WHERE name LIKE ? ORDER BY note, rowid DESC", 'SELECT CAST(big AS INTEGER) FROM people WHERE IFNULL(n, 0) > 1']) {
      const once = rewritten(sql)
      expect(rewritten(once), sql).toBe(once)
    }
  })
})

afterAll(() => closeKit())

for (const { engine, name, skip } of engines()) {
  describe.skipIf(skip)(`the rewritten text means the same: on SQLite (against the original) and on ${name}`, () => {
    const open = (): FreshDb => freshDb(engine, schema)
    const seed = (e: FreshDb): void => {
      for (const [id, n, nm, note, big] of [[1, 5, 'Ada', null, '9007199254740993'], [2, null, 'ada', 'x', '12'], [3, 7, 'BOB', 'a1', null], [4, null, 'bobby', null, '5'], [5, 2, 'Cy', 'A2', '-3'], [6, 1, 'a\\b', 'x\\%', '1']] as const)
        e.db.run('INSERT INTO people (id, name, n, note, big) VALUES (?, ?, ?, ?, ?)', id, nm, n, note, big)
      for (const [id, h, doc] of [['u1', 'Ada', '{"expiresAt":1700000000000,"version":3}'], ['u2', 'bob', '{"expiresAt":1800000000000,"version":4}']] as const) e.db.run('INSERT INTO users (id, handle, doc) VALUES (?, ?, ?)', id, h, doc)
      for (const [id, h] of [['y1', 'Ada'], ['y2', 'ada']] as const) e.db.run('INSERT INTO payees (id, handle) VALUES (?, ?)', id, h)
      for (const [kind, ts, tag] of [['a', 3, null], ['b', 1, 'x'], ['c', 3, null], ['d', 2, 'y'], ['e', 1, null]] as const) e.db.run('INSERT INTO events (kind, ts, tag) VALUES (?, ?, ?)', kind, ts, tag)
    }
    const rows = (e: FreshDb, sql: string, ...p: unknown[]): unknown[] => e.db.all(sql, ...(p as never[])).map((r) => ({ ...(r as object) }))

    const READS: [string, unknown[]][] = [
      ['SELECT id FROM people WHERE name LIKE ? ORDER BY id', ['a%']],
      ['SELECT id FROM people WHERE note NOT LIKE ? ORDER BY id', ['a%']],
      ['SELECT id FROM people WHERE name LIKE ? ORDER BY id', ['a\\%']],   // SQLite has no escape character: a backslash is a letter; PostgreSQL's default would read it as an escape
      ['SELECT id FROM people WHERE note LIKE ? ORDER BY id', ['x\\\\%']],
      ['SELECT id FROM people WHERE name NOT LIKE ? ORDER BY id', ['a\\_']],
      ['SELECT id FROM people WHERE note IS ? ORDER BY id', [null]],
      ['SELECT id FROM people WHERE n IS NOT ? ORDER BY id', [5]],
      ['SELECT id FROM people ORDER BY n, id', []],
      ['SELECT id FROM people ORDER BY n DESC, id', []],
      ['SELECT id FROM people ORDER BY note, id DESC', []],
      ['SELECT id FROM people ORDER BY rowid DESC', []],
      ['SELECT kind FROM events ORDER BY ts, rowid', []],
      ['SELECT kind FROM events ORDER BY ts DESC, rowid DESC LIMIT 3', []],
      ['SELECT id FROM people WHERE CAST(big AS INTEGER) > ? ORDER BY id', [4]],
      ['SELECT id, IFNULL(note, ?) AS fallbackNote FROM people ORDER BY id', ['none']],
      ['SELECT name AS displayName, n AS plain FROM people ORDER BY id', []],
      ['SELECT id, name displayName, n plain FROM people ORDER BY id', []],   // no AS: SQLite keeps the case, PostgreSQL folds it unless quoted
      ['SELECT p.id, p.big bigText, (SELECT COUNT(*) FROM events) eventCount, CASE WHEN n IS NULL THEN 1 ELSE 0 END isMissing FROM people p ORDER BY p.id', []],
      ['SELECT id FROM users WHERE handle = ? ORDER BY id', ['ada']],
      ['SELECT id FROM users WHERE handle <> ? ORDER BY id', ['ADA']],
      ['SELECT id FROM payees WHERE handle = ? ORDER BY id', ['Ada']],
      ["SELECT id FROM users WHERE json_extract(doc, '$.expiresAt') <= ? ORDER BY id", [1_750_000_000_000]],
    ]
    it('reads: the same rows in the same order, and the same keys', () => {
      const lite = freshDb('sqlite', schema), here = open()
      try {
        seed(lite); seed(here)
        for (const [sql, params] of READS) {
          const want = rows(lite, sql, ...params)
          const sqlRewritten = rewritten(sql)
          expect(rows(lite, sqlRewritten, ...params), `on SQLite: ${sqlRewritten}`).toEqual(want)
          expect(rows(here, sqlRewritten, ...params), `on ${engine}: ${sqlRewritten}`).toEqual(want)
        }
      } finally { lite.close(); here.close() }
    })

    it('writes: OR IGNORE and OR REPLACE leave the same rows, and a conflicting insert is dropped or updated as before', () => {
      const lite = freshDb('sqlite', schema), here = open()
      try {
        const run = (e: FreshDb, sql: string, ...p: unknown[]): void => { e.db.run(sql, ...(p as never[])) }
        for (const stmt of ['INSERT OR IGNORE INTO marks (id, note) VALUES (?, ?)', 'INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)']) {
          const fresh = freshDb('sqlite', schema)
          try {
            const marks = stmt.includes('marks')
            for (const [k, v] of [['a', '1'], ['b', '2'], ['a', '3']] as const) { const a = marks ? [k === 'a' ? 1 : 2, v] : [k, v]; run(lite, stmt, ...a); run(fresh, rewritten(stmt), ...a); run(here, rewritten(stmt), ...a) }
            const q = marks ? 'SELECT id, note FROM marks ORDER BY id' : 'SELECT key, value FROM meta ORDER BY key'
            expect(rows(fresh, q)).toEqual(rows(lite, q))
            expect(rows(here, q)).toEqual(rows(lite, q))
          } finally { fresh.close() }
          for (const e of [lite, here]) e.db.run(stmt.includes('marks') ? 'DELETE FROM marks' : 'DELETE FROM meta')
        }
      } finally { lite.close(); here.close() }
    })
  })
}

describe('the codemod on today\'s tree', () => {
  it('reads every file to its end, changes only SQL, and leaves nothing for a second run', () => {
    const a = runCodemod({ model: loadModel() })
    expect(a.unlexable).toEqual([])
    // the codemod has been applied to this tree: it is at its fixed point. A lane that lands a statement the codemod would still rewrite
    // (a LIKE, a handle compare, an IS between two expressions, an OR REPLACE) fails here until it runs `node scripts/pg-codemod.ts --apply`.
    expect(a.changed, 'files the codemod would still rewrite: run node scripts/pg-codemod.ts --apply').toEqual([])
    expect(a.counts).toEqual({})
    expect(a.manual['insert-or-ignore'] ?? 0).toBeLessThanOrEqual(1)   // the reviewed sites are on OR_IGNORE_REVIEWED; a new one is a person's to read
    // a second pass over every file changes nothing, and each file is byte for byte what it was
    for (const f of a.files.slice(0, 40)) expect(f.after).toBe(read(f.file))
    expect(sourceFiles('constructs').length).toBeGreaterThan(500)
  })
})
