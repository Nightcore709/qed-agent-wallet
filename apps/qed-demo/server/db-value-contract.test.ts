/**
 * The value contract, round-tripped through BOTH engines (R17, ADR-4 decision 3 with amendment A2). The same statements
 * write and read every type at its boundaries on SQLite and on PostgreSQL, and each result is compared as a JavaScript
 * value AND by its type, against one list of expectations written once.
 *
 * PostgreSQL runs only when a test server is configured (server/db-kit.ts); without one its half is SKIPPED, named so.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { closeKit, engines, freshDb, type FreshDb, type TestSchema } from './db-kit.ts'
import { exactAll } from './db-exact.ts'

const schema: TestSchema = {
  sqlite: `
    CREATE TABLE ints (id INTEGER PRIMARY KEY, n INTEGER);
    CREATE TABLE stuff (id INTEGER PRIMARY KEY, t TEXT, b BLOB, r REAL, flag INTEGER, amount_text TEXT);
    CREATE TABLE postings (id INTEGER PRIMARY KEY, amount INTEGER, amount_text TEXT);
    CREATE TABLE balances (id INTEGER PRIMARY KEY, amount INTEGER, amount_text TEXT);
    CREATE TABLE holds (id INTEGER PRIMARY KEY, amount INTEGER, amount_text TEXT);
    CREATE VIEW postings_view AS SELECT id, amount FROM postings;`,
  postgres: `
    CREATE TABLE ints (id BIGINT PRIMARY KEY GENERATED ALWAYS AS IDENTITY, n BIGINT);
    CREATE TABLE stuff (id BIGINT PRIMARY KEY GENERATED ALWAYS AS IDENTITY, t TEXT, b BYTEA, r DOUBLE PRECISION, flag SMALLINT, amount_text TEXT);
    CREATE TABLE postings (id BIGINT PRIMARY KEY GENERATED ALWAYS AS IDENTITY, amount BIGINT, amount_text TEXT);
    CREATE TABLE balances (id BIGINT PRIMARY KEY GENERATED ALWAYS AS IDENTITY, amount BIGINT, amount_text TEXT);
    CREATE TABLE holds (id BIGINT PRIMARY KEY GENERATED ALWAYS AS IDENTITY, amount BIGINT, amount_text TEXT);
    CREATE VIEW postings_view AS SELECT id, amount FROM postings;`,
}

/** A value with its type, so that `5` and `5n` and `'5'` are three different answers. */
const typed = (v: unknown): string => {
  if (v === null) return 'null'
  if (v instanceof Uint8Array) return `bytes:${Buffer.from(v).toString('hex')}`
  return `${typeof v}:${String(v)}`
}
const outOfRange = (fn: () => unknown): string => {
  try { fn() } catch (e) { return (e as { code?: string }).code ?? String(e) }
  return 'no error'
}

const MAX = Number.MAX_SAFE_INTEGER
const TWO_53 = 2n ** 53n, TWO_63_1 = 2n ** 63n - 1n

afterAll(() => closeKit())

for (const { engine, name, skip } of engines()) {
  describe.skipIf(skip)(`the value contract on ${name}`, () => {
    const open = (): FreshDb => freshDb(engine, schema)

    it('64-bit integers: numbers inside the safe range, ERR_OUT_OF_RANGE outside it, bigint to bind', () => {
      const { db, close } = open()
      try {
        for (const n of [0, 1, -1, MAX, -MAX]) db.run('INSERT INTO ints (n) VALUES (?)', n)
        db.run('INSERT INTO ints (n) VALUES (?)', TWO_53)
        db.run('INSERT INTO ints (n) VALUES (?)', TWO_63_1)
        db.run('INSERT INTO ints (n) VALUES (?)', -(2n ** 63n))
        expect(db.all<{ n: number }>('SELECT n FROM ints WHERE id <= 5 ORDER BY id').map((r) => typed(r.n)))
          .toEqual(['number:0', 'number:1', 'number:-1', `number:${MAX}`, `number:${-MAX}`])
        for (const id of [6, 7, 8]) {
          expect(outOfRange(() => db.get('SELECT n FROM ints WHERE id = ?', id))).toBe('ERR_OUT_OF_RANGE')
          expect(outOfRange(() => db.all('SELECT n FROM ints WHERE id = ?', id))).toBe('ERR_OUT_OF_RANGE')
        }
        // an integer that is not safe is not made safe by an alias, a sum or the exact reader (it names no amount column)
        expect(outOfRange(() => db.get('SELECT n AS k FROM ints WHERE id = 7'))).toBe('ERR_OUT_OF_RANGE')
        expect(outOfRange(() => exactAll(db, 'SELECT n FROM ints WHERE id = 7'))).toBe('ERR_OUT_OF_RANGE')
        // a bigint that does not fit 64 bits is refused when it is bound
        expect(outOfRange(() => db.run('INSERT INTO ints (n) VALUES (?)', 2n ** 63n))).not.toBe('no error')
        // counts and extremes of safe values stay numbers (a sum over an amount is amount_sum's, server/amount-sql.ts)
        expect(typed(db.get<{ c: number }>('SELECT COUNT(*) AS c FROM ints WHERE id <= 5')!.c)).toBe('number:5')
        expect(typed(db.get<{ s: number }>('SELECT MAX(n) AS s FROM ints WHERE id <= 5')!.s)).toBe(`number:${MAX}`)
        // a whole number bound as a number reads back as an integer
        expect(typed(db.get<{ n: number }>('SELECT n FROM ints WHERE id = 1')!.n)).toBe('number:0')
      } finally { close() }
    })

    it('the named amount columns are bigint through the exact reader (A2), between 2^53 and 2^63 - 1', () => {
      const { db, close } = open()
      try {
        for (const table of ['postings', 'balances', 'holds']) {
          db.run(`INSERT INTO ${table} (amount, amount_text) VALUES (?, ?)`, TWO_63_1, TWO_63_1.toString())
          db.run(`INSERT INTO ${table} (amount, amount_text) VALUES (?, ?)`, TWO_53 + 1n, (TWO_53 + 1n).toString())
          db.run(`INSERT INTO ${table} (amount, amount_text) VALUES (?, ?)`, 5, '5')
          db.run(`INSERT INTO ${table} (amount, amount_text) VALUES (?, ?)`, null, (2n ** 256n - 1n).toString())
          const rows = exactAll<{ id: number; amount: bigint | null; amount_text: string }>(db, `SELECT id, amount, amount_text FROM ${table} ORDER BY id`)
          expect(rows.map((r) => typed(r.amount))).toEqual([`bigint:${TWO_63_1}`, `bigint:${TWO_53 + 1n}`, 'bigint:5', 'null'])
          expect(rows.map((r) => typed(r.id))).toEqual(['number:1', 'number:2', 'number:3', 'number:4'])   // other integers stay numbers
          expect(rows.map((r) => typed(r.amount_text))).toEqual([`string:${TWO_63_1}`, `string:${TWO_53 + 1n}`, 'string:5', `string:${2n ** 256n - 1n}`])
          // a plain read of the same column is the error, as before
          expect(outOfRange(() => db.all(`SELECT amount FROM ${table} WHERE id = 1`))).toBe('ERR_OUT_OF_RANGE')
          // a small value is a number on a plain read
          expect(typed(db.get<{ amount: number }>(`SELECT amount FROM ${table} WHERE id = 3`)!.amount)).toBe('number:5')
          // the same column under an alias is still the amount; an expression over it is not
          expect(typed(exactAll<{ k: bigint }>(db, `SELECT amount AS k FROM ${table} WHERE id = 1`)[0]!.k)).toBe(`bigint:${TWO_63_1}`)
          expect(outOfRange(() => exactAll(db, `SELECT amount + 0 AS k FROM ${table} WHERE id = 1`))).not.toBe('no error')
        }
      } finally { close() }
    })

    it('the exact reader refuses a UNION and a view on both engines: the two do not agree where such a column came from (m3)', () => {
      const { db, close } = open()
      try {
        db.run('INSERT INTO postings (amount, amount_text) VALUES (?, ?)', TWO_63_1, TWO_63_1.toString())
        const reason = (fn: () => unknown): string => { try { fn() } catch (e) { return (e as { reason?: string }).reason ?? String(e) } return 'not refused' }
        expect(reason(() => exactAll(db, 'SELECT amount FROM postings UNION ALL SELECT amount FROM balances'))).toBe('exact-compound')
        expect(reason(() => exactAll(db, 'SELECT amount FROM postings_view'))).toBe('exact-view')
        expect(reason(() => exactAll(db, 'SELECT amount FROM postings'))).toBe('not refused')
        // a plain read of the view follows the integer rule like any other
        expect(outOfRange(() => db.all('SELECT amount FROM postings_view'))).toBe('ERR_OUT_OF_RANGE')
      } finally { close() }
    })

    it('exact amounts are canonical integer text, to 2^256 - 1, byte for byte', () => {
      const { db, close } = open()
      try {
        const texts = ['0', '1', '9223372036854775807', '9223372036854775808', (2n ** 256n - 1n).toString(), (2n ** 256n).toString()]
        for (const t of texts) db.run('INSERT INTO stuff (amount_text) VALUES (?)', t)
        expect(db.all<{ amount_text: string }>('SELECT amount_text FROM stuff ORDER BY id').map((r) => typed(r.amount_text))).toEqual(texts.map((t) => `string:${t}`))
      } finally { close() }
    })

    it('text: empty, non-ASCII, quotes and a long string are returned unchanged and as strings', () => {
      const { db, close } = open()
      try {
        const texts = ['', ' ', 'héllo wörld', '日本語のテキスト', '😀 𝒳', "it's \"quoted\" \\ back\\slash", 'line\nbreak\ttab', 'x'.repeat(100_000)]
        for (const t of texts) db.run('INSERT INTO stuff (t) VALUES (?)', t)
        const back = db.all<{ t: string }>('SELECT t FROM stuff ORDER BY id').map((r) => r.t)
        expect(back).toEqual(texts)
        for (const t of back) expect(typeof t).toBe('string')
        // a string that looks like a number stays a string, so "5" + 1 is never 6 by accident
        db.run('INSERT INTO stuff (t) VALUES (?)', '5')
        expect(typed(db.get<{ t: string }>("SELECT t FROM stuff WHERE t = '5'")!.t)).toBe('string:5')
      } finally { close() }
    })

    it('a blob is a Uint8Array with every byte value, empty and large', () => {
      const { db, close } = open()
      try {
        const all256 = Uint8Array.from({ length: 256 }, (_, i) => i)
        const blobs = [new Uint8Array(0), new Uint8Array([0]), all256, new Uint8Array(70_000).fill(0xab)]
        for (const b of blobs) db.run('INSERT INTO stuff (b) VALUES (?)', b)
        const back = db.all<{ b: Uint8Array }>('SELECT b FROM stuff ORDER BY id').map((r) => r.b)
        for (const [i, b] of back.entries()) {
          expect(b).toBeInstanceOf(Uint8Array)
          expect(Buffer.from(b).equals(Buffer.from(blobs[i]!))).toBe(true)
        }
        // a view onto part of a larger buffer sends only its own bytes
        const big = new Uint8Array([9, 9, 1, 2, 3, 9, 9])
        db.run('INSERT INTO stuff (b) VALUES (?)', big.subarray(2, 5))
        expect(Buffer.from(db.get<{ b: Uint8Array }>('SELECT b FROM stuff ORDER BY id DESC LIMIT 1')!.b).toString('hex')).toBe('010203')
      } finally { close() }
    })

    it('NULL is null, for every type, and a missing row is undefined', () => {
      const { db, close } = open()
      try {
        db.run('INSERT INTO stuff (t, b, r, flag, amount_text) VALUES (?, ?, ?, ?, ?)', null, null, null, null, null)
        const row = db.get<Record<string, unknown>>('SELECT t, b, r, flag, amount_text FROM stuff')!
        expect(Object.values(row).map(typed)).toEqual(['null', 'null', 'null', 'null', 'null'])
        expect(db.get('SELECT t FROM stuff WHERE id = ?', 999)).toBeUndefined()
        expect(db.all('SELECT t FROM stuff WHERE id = ?', 999)).toEqual([])
        // undefined is NULL on SQLite and is NULL here
        db.run('INSERT INTO stuff (t) VALUES (?)', undefined as never)
        expect(typed(db.get<{ t: string | null }>('SELECT t FROM stuff ORDER BY id DESC LIMIT 1')!.t)).toBe('null')
      } finally { close() }
    })

    it('flags are the integers 0 and 1; a boolean binds as 0 or 1', () => {
      const { db, close } = open()
      try {
        db.run('INSERT INTO stuff (flag) VALUES (?)', 0)
        db.run('INSERT INTO stuff (flag) VALUES (?)', 1)
        db.run('INSERT INTO stuff (flag) VALUES (?)', true as never)
        db.run('INSERT INTO stuff (flag) VALUES (?)', false as never)
        expect(db.all<{ flag: number }>('SELECT flag FROM stuff ORDER BY id').map((r) => typed(r.flag))).toEqual(['number:0', 'number:1', 'number:1', 'number:0'])
        // a comparison reads as a flag, too, where both engines give a flag
        expect(db.all<{ c: number }>('SELECT COUNT(*) AS c FROM stuff WHERE flag <> 0').map((r) => typed(r.c))).toEqual(['number:2'])
      } finally { close() }
    })

    it('real numbers keep their value and their type; a whole real is still a number', () => {
      const { db, close } = open()
      try {
        const reals = [0, 1.5, -1.5, 0.1 + 0.2, 5, 1e300, -2.5e-300, Number.MAX_VALUE, Number.MIN_VALUE, 2 ** 53, 1e21]
        for (const r of reals) db.run('INSERT INTO stuff (r) VALUES (?)', r)
        const back = db.all<{ r: number }>('SELECT r FROM stuff ORDER BY id').map((x) => x.r)
        expect(back).toEqual(reals)
        for (const r of back) expect(typeof r).toBe('number')
        // NaN is stored as NULL by node:sqlite; the same here
        db.run('INSERT INTO stuff (r) VALUES (?)', Number.NaN)
        expect(db.get<{ r: number | null }>('SELECT r FROM stuff ORDER BY id DESC LIMIT 1')!.r).toBeNull()
      } finally { close() }
    })

    it('a row has no prototype and its keys are in column order', () => {
      const { db, close } = open()
      try {
        db.run('INSERT INTO stuff (t, flag) VALUES (?, ?)', 'a', 1)
        const row = db.get<Record<string, unknown>>('SELECT flag, t, id FROM stuff')!
        expect(Object.getPrototypeOf(row)).toBeNull()
        expect(Object.keys(row)).toEqual(['flag', 't', 'id'])
      } finally { close() }
    })
  })
}
