/**
 * The compatibility functions against SQLite's own answers (R17, ADR-4 decision 6, amendments A3 and A4): a property test per
 * function, each running the same statement on both engines and comparing the JavaScript value AND its type. PostgreSQL runs
 * only when a test server is configured (server/db-kit.ts); the pure checks run always.
 */
import fc from 'fast-check'
import { afterAll, describe, expect, it } from 'vitest'
import { classifyStatement } from './db-sql.ts'
import { closeKit, engines, freshDb, type FreshDb, type TestSchema } from './db-kit.ts'
import { COMPAT_SQL } from './pg-compat.ts'

const schema: TestSchema = {
  sqlite: 'CREATE TABLE a (id INTEGER PRIMARY KEY, t TEXT, n INTEGER); CREATE TABLE d (id INTEGER PRIMARY KEY, doc TEXT NOT NULL)',
  postgres: `${COMPAT_SQL}\nCREATE TABLE a (id BIGINT PRIMARY KEY GENERATED ALWAYS AS IDENTITY, t TEXT, n BIGINT); CREATE TABLE d (id BIGINT PRIMARY KEY GENERATED ALWAYS AS IDENTITY, doc TEXT NOT NULL)`,
}
const typed = (v: unknown): string => (v === null || v === undefined ? 'null' : `${typeof v}:${String(v)}`)
const RUNS = Number(process.env.QED_PROPERTY_RUNS ?? 150)
afterAll(() => closeKit())

describe('the compatibility functions are known to be free of side effects (A4)', () => {
  it('the classifier reads a statement that calls them as a read', () => {
    for (const sql of ["SELECT json_extract(doc, '$.a') FROM d", 'SELECT instr(t, ?) FROM a', 'SELECT hex(zeroblob(4))', 'SELECT amount_sum(t) FROM a', 'SELECT hex(t) FROM a']) expect(classifyStatement(sql).kind, sql).toBe('read')
  })
})

// SQLite's catalogue, as the code reads it: the list of tables, indexes and triggers, and a table's columns
describe('the catalogue the code reads on SQLite (sqlite_master, pragma_table_info) answers the same on PostgreSQL', () => {
  it('the classifier reads them as reads', () => {
    for (const sql of ["SELECT name FROM sqlite_master WHERE type = 'table'", "SELECT 1 x FROM pragma_table_info('a') WHERE name = 'n'"]) expect(classifyStatement(sql).kind, sql).toBe('read')
  })
  for (const { engine, name, skip } of engines()) {
    it.skipIf(skip)(`on ${name}: two-argument max and min are the scalar functions, NULL if either is NULL, and the one-argument aggregates still work`, () => {
      const { db, close } = freshDb(engine, schema)
      try {
        const v = (sql: string, ...p: unknown[]): unknown => { const r = db.get<{ v: unknown }>(sql, ...(p as never[]))?.v; return r === null ? null : Number(r) }
        expect(v('SELECT MAX(3, 7) AS v')).toBe(7)
        expect(v('SELECT MIN(3, 7) AS v')).toBe(3)
        expect(v('SELECT MAX(COALESCE(NULL, 0), ?) AS v', 5)).toBe(5)
        expect(v('SELECT MAX(2.5, 1.5) AS v')).toBe(2.5)
        expect(v('SELECT MAX(NULL, 1) AS v')).toBeNull()
        db.run('INSERT INTO a (t, n) VALUES (?, ?)', 'x', 4); db.run('INSERT INTO a (t, n) VALUES (?, ?)', 'y', 9)
        expect(v('SELECT MAX(n) AS v FROM a')).toBe(9)
        expect(v('SELECT MIN(n) AS v FROM a')).toBe(4)
      } finally { close() }
    })
    it.skipIf(skip)(`on ${name}: json_set stores each value as the JSON type it has, and keeps the other keys`, () => {
      const { db, close } = freshDb(engine, schema)
      try {
        const v = (sql: string, ...p: unknown[]): unknown => db.get<{ v: unknown }>(sql, ...(p as never[]))?.v
        expect(v("SELECT CAST(json_extract(json_set('{\"a\":1,\"b\":{\"c\":2}}', '$.a', 5), '$.a') AS TEXT) AS v")).toBe('5')
        expect(v("SELECT CAST(json_extract(json_set('{\"a\":1}', '$.n', 'x'), '$.n') AS TEXT) AS v")).toBe('x')
        expect(v("SELECT CAST(json_extract(json_set('{\"a\":1,\"b\":{\"c\":2}}', '$.b.c', 9), '$.b.c') AS TEXT) AS v")).toBe('9')
        expect(v("SELECT CAST(json_extract(json_set('{\"a\":1}', '$.a', 7, '$.z', 'q'), '$.z') AS TEXT) AS v")).toBe('q')
        expect(v("SELECT CAST(json_extract(json_set('{\"a\":1}', '$.a', 7, '$.z', 'q'), '$.a') AS TEXT) AS v")).toBe('7')
        // R17 PG5: a NULL value is stored as JSON null and the document kept, as SQLite does; PostgreSQL's first cut made the whole document NULL
        // (jsonb_set is strict), and a NOT NULL column refused the row (server/commerce-month.r15-finfix.test.ts)
        for (const typed of ['CAST(? AS BIGINT)', 'CAST(? AS TEXT)', 'CAST(? AS DOUBLE PRECISION)']) {
          expect(v(`SELECT CASE WHEN json_set('{"a":1}', '$.b', ${typed}) IS NULL THEN 'gone' ELSE 'kept' END AS v`, null), typed).toBe('kept')
          expect(v(`SELECT CAST(json_extract(json_set('{"a":1}', '$.b', ${typed}), '$.a') AS TEXT) AS v`, null), typed).toBe('1')
          expect(v(`SELECT json_extract(json_set('{"a":1}', '$.b', ${typed}), '$.b') AS v`, null), typed).toBeNull()
          if (typed !== 'CAST(? AS DOUBLE PRECISION)') expect(v(`SELECT CAST(json_extract(json_set('{"a":1}', '$.a', ${typed}, '$.c', 'd'), '$.c') AS TEXT) AS v`, null), typed).toBe('d')   // the two-pair forms the code writes
        }
      } finally { close() }
    })
    it.skipIf(skip)(`on ${name}: json_remove takes a key away and keeps the others (R17 PG5: PostgreSQL had none)`, () => {
      const { db, close } = freshDb(engine, schema)
      try {
        const v = (sql: string): unknown => db.get<{ v: unknown }>(sql)?.v
        expect(v("SELECT json_extract(json_remove('{\"a\":1,\"b\":{\"c\":2}}', '$.a'), '$.a') AS v")).toBeNull()
        expect(v("SELECT CAST(json_extract(json_remove('{\"a\":1,\"b\":{\"c\":2}}', '$.a'), '$.b.c') AS TEXT) AS v")).toBe('2')
        expect(v("SELECT CAST(json_extract(json_remove('{\"a\":1,\"b\":{\"c\":2}}', '$.b.c'), '$.a') AS TEXT) AS v")).toBe('1')
        expect(v("SELECT json_extract(json_remove('{\"a\":1,\"b\":{\"c\":2}}', '$.b.c'), '$.b.c') AS v")).toBeNull()
        expect(v("SELECT CAST(json_extract(json_remove('{\"a\":1}', '$.zz'), '$.a') AS TEXT) AS v")).toBe('1')
        expect(v("SELECT CASE WHEN json_remove(NULL, '$.a') IS NULL THEN 'null' ELSE 'doc' END AS v")).toBe('null')
      } finally { close() }
    })
    it.skipIf(skip)(`on ${name}: the tables, and a table's columns, by name and order`, () => {
      const { db, close } = freshDb(engine, schema)
      try {
        expect(db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND LOWER(name) NOT LIKE LOWER('sqlite_%') ORDER BY name").map((r) => r.name)).toEqual(['a', 'd'])
        expect(db.all<{ name: string }>("SELECT name FROM pragma_table_info('a') ORDER BY cid").map((r) => r.name)).toEqual(['id', 't', 'n'])
        expect(db.get("SELECT 1 x FROM pragma_table_info('a') WHERE name = 'n'")).toEqual({ x: 1 })
        expect(db.get("SELECT 1 x FROM pragma_table_info('a') WHERE name = 'zz'")).toBeUndefined()
        expect(db.get("SELECT 1 x FROM pragma_table_info('nosuch')")).toBeUndefined()
        expect(db.all<{ pk: number }>("SELECT pk FROM pragma_table_info('a') ORDER BY cid").map((r) => Number(r.pk))).toEqual([1, 0, 0])
      } finally { close() }
    })
  }
})

// JSON documents as the code writes them: keys a, b, c; values of each JSON type; one level of nesting; arrays of integers.
const scalar = fc.oneof(
  fc.string({ maxLength: 12 }),
  fc.integer({ min: -1_000_000_000, max: 1_000_000_000 }),
  fc.integer({ min: -99_999, max: 99_999 }).map((n) => n / 100),   // reals with at most two decimals
  fc.boolean(), fc.constant(null),
)
const doc = fc.record({ a: scalar, b: fc.oneof(scalar, fc.record({ c: scalar, a: scalar }), fc.array(fc.integer({ min: 0, max: 9 }), { maxLength: 4 })) }, { requiredKeys: [] })
const paths = fc.constantFrom('$.a', '$.b', '$.b.c', '$.b.a', '$.b[0]', '$.b[1]', '$.zz', '$.b.zz', '$.a.x', '$')

for (const { engine, name, skip } of engines()) {
  describe.skipIf(skip)(`on ${name}`, () => {
    const open = (): FreshDb => freshDb(engine, schema)

    it('json_extract, A3: the typed forms give the same value of the same type as SQLite for every JSON type, and NULL for missing and JSON null', () => {
      const { db, close } = open()
      try {
        // the same statements on both engines; the property compares each with SQLite's answer, computed here in JavaScript from SQLite itself
        const lite = freshDb('sqlite', schema)
        try {
          fc.assert(fc.property(doc, paths, (d, p) => {
            const text = JSON.stringify(d)
            for (const sql of [
              'SELECT CAST(json_extract(?, ?) AS TEXT) AS v',
              'SELECT json_extract(?, ?) IS NULL AS v',
              'SELECT json_extract(?, ?) IS NOT NULL AS v',
            ]) {
              const want = lite.db.get<{ v: unknown }>(sql, text, p)!.v
              const got = db.get<{ v: unknown }>(sql, text, p)!.v
              // composites differ in spacing only (jsonb text): they are only ever asked IS NULL / IS NOT NULL
              const composite = typeof JSON.parse(text) === 'object' && /^[\[{]/.test(String(want ?? ''))
              if (composite && sql.includes('CAST')) continue
              expect(typed(got), `${sql} ${text} ${p}`).toBe(typed(want))
            }
            // a number kept as a number: the integer form
            const asInt = 'SELECT CAST(json_extract(?, ?) AS BIGINT) AS v'
            const w = lite.db.get<{ v: unknown }>(asInt, text, p)!.v
            const v = JSON.parse(text) as Record<string, unknown>
            const leaf = p === '$' ? v : p.split('.').slice(1).reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k.replace(/\[\d\]/, '')], v)
            if (typeof leaf === 'number' && Number.isInteger(leaf)) expect(typed(db.get<{ v: unknown }>(asInt, text, p)!.v)).toBe(typed(w))
          }), { numRuns: RUNS })
        } finally { lite.close() }
      } finally { close() }
    })

    it('json_extract in the comparison shapes the code uses: = ? on a string, IS NULL, IN (...), CAST ... <= ?, a column of documents', () => {
      const { db, close } = open()
      try {
        const rows = ['{"purpose":"rent","amount":"12.50","version":3,"effectiveAt":1700000000000,"nested":{"id":"x1"}}', '{"purpose":"food","version":4,"effectiveAt":1800000000000}', '{"nested":null}', '{}']
        for (const r of rows) db.run('INSERT INTO d (doc) VALUES (?)', r)
        const ids = (sql: string, ...p: (string | number)[]): number[] => db.all<{ id: number }>(sql, ...p).map((r) => r.id)
        expect(ids("SELECT id FROM d WHERE json_extract(doc, '$.purpose') = ? ORDER BY id", 'rent')).toEqual([1])
        expect(ids("SELECT id FROM d WHERE json_extract(doc, '$.purpose') IN (?, ?) ORDER BY id", 'rent', 'food')).toEqual([1, 2])
        expect(ids("SELECT id FROM d WHERE json_extract(doc, '$.amount') IS NULL ORDER BY id")).toEqual([2, 3, 4])
        expect(ids("SELECT id FROM d WHERE json_extract(doc, '$.nested') IS NOT NULL ORDER BY id")).toEqual([1])
        expect(ids("SELECT id FROM d WHERE json_extract(doc, '$.nested.id') = ? ORDER BY id", 'x1')).toEqual([1])
        expect(ids("SELECT id FROM d WHERE CAST(json_extract(doc, '$.effectiveAt') AS BIGINT) <= ? ORDER BY id", 1_750_000_000_000)).toEqual([1])
        expect(ids("SELECT id FROM d WHERE CAST(json_extract(doc, '$.version') AS TEXT) = ? ORDER BY id", '3')).toEqual([1])
        expect(db.get<{ v: unknown }>("SELECT json_extract(doc, '$.purpose') AS v FROM d WHERE id = 1")!.v).toBe('rent')
      } finally { close() }
    })

    it('json_extract: a real is spelled as SQLite spells it (up to 12 significant digits); more is refused, for full-precision doubles', () => {
      const { db, close } = open()
      try {
        const lite = freshDb('sqlite', schema)
        try {
          const spelled = (e: { get: FreshDb['db']['get'] }, doc: string): unknown => e.get<{ v: unknown }>("SELECT CAST(json_extract(?, '$.a') AS TEXT) AS v", doc)!.v
          expect(spelled(lite.db, '{"a":0.30000000000000004}')).toBe('0.30000000000000004')   // SQLite prints 17 digits when 15 do not read back
          if (engine === 'postgres') for (const doc of ['{"a":0.30000000000000004}', '{"a":999721387282.277}']) expect(() => spelled(db, doc), doc).toThrow(/not supported/)   // PostgreSQL does not guess SQLite's spelling of a real with many digits (it prints 999721387282.27698 for the second)
          // at most 12 significant digits: the spelling beyond that is SQLite's own arithmetic's (refused below)
          fc.assert(fc.property(fc.double({ noNaN: true, noDefaultInfinity: true, min: -1e12, max: 1e12 }).filter((x) => (x === 0 || Math.abs(x) >= 1e-4) && Number(x.toPrecision(12)) === x), (x) => {
            const doc = `{"a":${JSON.stringify(x)}}`
            if (/e/i.test(doc)) return
            expect(typed(spelled(db, doc)), doc).toBe(typed(spelled(lite.db, doc)))
          }), { numRuns: RUNS })
        } finally { lite.close() }
      } finally { close() }
    })

    it('instr, hex and zeroblob answer as SQLite does', () => {
      const { db, close } = open()
      try {
        const lite = freshDb('sqlite', schema)
        try {
          fc.assert(fc.property(fc.string({ maxLength: 20 }).filter((s) => !s.includes('\0')), fc.string({ maxLength: 4 }).filter((s) => !s.includes('\0')), fc.integer({ min: 0, max: 64 }), (x, y, n) => {
            expect(typed(db.get<{ v: unknown }>('SELECT instr(?, ?) AS v', x, y)!.v)).toBe(typed(lite.db.get<{ v: unknown }>('SELECT instr(?, ?) AS v', x, y)!.v))
            expect(typed(db.get<{ v: unknown }>('SELECT hex(?) AS v', x)!.v)).toBe(typed(lite.db.get<{ v: unknown }>('SELECT hex(?) AS v', x)!.v))
            expect(typed(db.get<{ v: unknown }>('SELECT hex(zeroblob(?)) AS v', n)!.v)).toBe(typed(lite.db.get<{ v: unknown }>('SELECT hex(zeroblob(?)) AS v', n)!.v))
          }), { numRuns: RUNS })
          expect(db.get<{ v: unknown }>('SELECT instr(CAST(NULL AS TEXT), ?) AS v', 'a')!.v).toBeNull()
        } finally { lite.close() }
      } finally { close() }
    })

    it('amount_sum is exact past 2^63, skips NULL, is "0" for no rows, and turns a value that is not an amount into the same refusal text', () => {
      const { db, close } = open()
      try {
        const lite = freshDb('sqlite', schema)
        try {
          const canonical = fc.oneof(fc.integer({ min: -1_000_000, max: 1_000_000 }).map(String), fc.bigInt({ min: -(2n ** 256n), max: 2n ** 256n }).map(String))
          fc.assert(fc.property(fc.array(fc.oneof(canonical, fc.constant(null)), { maxLength: 8 }), (items) => {
            for (const x of [db, lite.db]) { x.run('DELETE FROM a'); for (const t of items) x.run('INSERT INTO a (t) VALUES (?)', t) }
            expect(typed(db.get<{ v: unknown }>('SELECT amount_sum(t) AS v FROM a')!.v)).toBe(typed(lite.db.get<{ v: unknown }>('SELECT amount_sum(t) AS v FROM a')!.v))
          }), { numRuns: RUNS })
          // bigint input, past 2^63 in total
          for (const x of [db, lite.db]) { x.run('DELETE FROM a'); for (const n of [9_000_000_000_000_000_000n, 9_000_000_000_000_000_000n, -5n]) x.run('INSERT INTO a (n) VALUES (?)', n) }
          expect(typed(db.get<{ v: unknown }>('SELECT amount_sum(n) AS v FROM a')!.v)).toBe('string:17999999999999999995')
          expect(typed(lite.db.get<{ v: unknown }>('SELECT amount_sum(n) AS v FROM a')!.v)).toBe('string:17999999999999999995')
          // none, and the refusals
          for (const x of [db, lite.db]) x.run('DELETE FROM a')
          expect(typed(db.get<{ v: unknown }>('SELECT amount_sum(t) AS v FROM a')!.v)).toBe('string:0')
          for (const bad of ['01', '-0', '1.5', 'abc', ' 1', '', '+1', '1e3']) {
            for (const x of [db, lite.db]) { x.run('DELETE FROM a'); x.run('INSERT INTO a (t) VALUES (?)', '5'); x.run('INSERT INTO a (t) VALUES (?)', bad) }
            expect(typed(db.get<{ v: unknown }>('SELECT amount_sum(t) AS v FROM a')!.v), JSON.stringify(bad)).toBe(typed(lite.db.get<{ v: unknown }>('SELECT amount_sum(t) AS v FROM a')!.v))
          }
        } finally { lite.close() }
      } finally { close() }
    })
  })
}
