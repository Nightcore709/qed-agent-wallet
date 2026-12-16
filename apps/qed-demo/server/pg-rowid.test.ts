/**
 * The implicit rowid on both engines (R17, stage 2 (d)): SQLite never shows a table's rowid in `SELECT *`; the generated schema gives the tables the
 * call sites order by it an identity column of that name, and the engine leaves it out of a result unless the statement asks for it. A row read through
 * either engine has the same keys; the order it gives is the same.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { closeKit, engines, freshDb } from './db-kit.ts'
import { generatePgSchema } from './pg-schema.ts'

const FIXTURE = 'CREATE TABLE IF NOT EXISTS events (kind TEXT NOT NULL, ts INTEGER NOT NULL, tag TEXT) STRICT; CREATE TABLE IF NOT EXISTS plain (id INTEGER PRIMARY KEY, v TEXT) STRICT;'
const schema = { sqlite: FIXTURE, postgres: generatePgSchema(FIXTURE, { rowidTables: ['events'] }).sql }
afterAll(() => closeKit())

const keys = async (): Promise<Record<string, string[]>> => ({})
void keys

for (const { engine, name, skip } of engines()) {
  describe.skipIf(skip)(`rows on ${name}`, () => {
    const seed = (db: { run(sql: string, ...p: never[]): unknown }): void => { for (const [k, ts] of [['a', 3], ['b', 1], ['c', 3]] as const) db.run('INSERT INTO events (kind, ts, tag) VALUES (?, ?, ?)', k as never, ts as never, null as never) }
    it('SELECT * has the table\'s own columns and no rowid; asking for rowid by name gets it; ORDER BY rowid is not asking', () => {
      const { db, close } = freshDb(engine, schema)
      try {
        seed(db as never)
        expect(Object.keys(db.get('SELECT * FROM events ORDER BY ts, rowid')!)).toEqual(['kind', 'ts', 'tag'])
        expect(Object.keys(db.all('SELECT * FROM events')[0]!)).toEqual(['kind', 'ts', 'tag'])
        expect(Object.keys(db.get('SELECT kind, rowid FROM events ORDER BY rowid')!)).toEqual(['kind', 'rowid'])
        expect(Object.keys(db.get('SELECT rowid AS n, * FROM events ORDER BY rowid')!)).toEqual(['n', 'kind', 'ts', 'tag'])
        expect(db.all<{ kind: string }>('SELECT kind FROM events ORDER BY ts, rowid').map((r) => r.kind)).toEqual(['b', 'a', 'c'])
        expect(db.all<{ kind: string }>('SELECT kind FROM events ORDER BY ts DESC, rowid DESC').map((r) => r.kind)).toEqual(['c', 'a', 'b'])
        const returned = db.get("INSERT INTO events (kind, ts) VALUES ('d', 9) RETURNING *")!
        expect(Object.keys(returned)).toEqual(['kind', 'ts', 'tag'])
        db.tx(() => { expect(Object.keys(db.get('SELECT * FROM events WHERE kind = ?', 'a')!)).toEqual(['kind', 'ts', 'tag']) })
        // a table with an INTEGER PRIMARY KEY has its id, as ever
        db.run("INSERT INTO plain (v) VALUES ('x')")
        expect(Object.keys(db.get('SELECT * FROM plain')!)).toEqual(['id', 'v'])
      } finally { close() }
    })
  })
}
