/** The test kit (R17, ADR-4 decision 16): a fresh database on either engine; PostgreSQL by cloning a template. */
import { type ChildProcess, spawn } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { closeKit, drainPool, dropAbandoned, engines, freshDb, leftovers, liveClones, openTestPostgres, pathDbName, pooledClones, POSTGRES_SKIPPED, RUN_ID, SEED_SQL, templateName, testPostgres, type TestSchema } from './db-kit.ts'
import type { PgDb } from './pg-db.ts'

const schema: TestSchema = {
  sqlite: 'CREATE TABLE k (id INTEGER PRIMARY KEY, v TEXT)',
  postgres: 'CREATE TABLE k (id BIGINT PRIMARY KEY GENERATED ALWAYS AS IDENTITY, v TEXT)',
}
afterAll(() => closeKit())

describe('the test server\'s settings', () => {
  it('no setting means no PostgreSQL, and the skip says so', () => {
    expect(testPostgres({})).toBeNull()
    const e = engines({})
    expect(e.map((x) => [x.engine, x.skip])).toEqual([['sqlite', false], ['postgres', true]])
    expect(e[1]!.name).toContain(POSTGRES_SKIPPED)
  })
  it('a wrong setting is an error, never "no server"; the kit only ever uses a server on this computer, and holds no password in the address', () => {
    expect(() => testPostgres({ QED_TEST_POSTGRES: 'postgres://u@db.example.com:5432/postgres' })).toThrow(/only ever uses a server on this computer/)
    expect(() => testPostgres({ QED_TEST_POSTGRES: 'postgres://u:secret@127.0.0.1:5432/postgres' })).toThrow(/must not carry a password/)
    expect(() => testPostgres({ QED_TEST_POSTGRES: 'mysql://u@127.0.0.1/x' })).toThrow(/postgres:\/\/ address/)
    expect(testPostgres({ QED_TEST_POSTGRES: 'postgres://u@127.0.0.1:14920/postgres', QED_TEST_POSTGRES_PASSWORD: 'p' })).toMatchObject({ host: '127.0.0.1', port: 14920, user: 'u', password: 'p', database: 'postgres', ssl: false })
  })
})

for (const { engine, name, skip } of engines()) {
  describe.skipIf(skip)(`a fresh database on ${name}`, () => {
    it('is empty of rows, has the schema, and is its own: what one test writes another does not see', () => {
      const a = freshDb(engine, schema), b = freshDb(engine, schema)
      try {
        a.db.run('INSERT INTO k (v) VALUES (?)', 'only in a')
        expect(a.db.all('SELECT v FROM k')).toHaveLength(1)
        expect(b.db.all('SELECT v FROM k')).toHaveLength(0)
        expect(a.engine).toBe(engine)
      } finally { a.close(); b.close() }
    })
    it('many in a row are cheap and leave nothing behind', () => {
      const clones = (admin: { all: <T>(sql: string) => T[] }): string[] => admin.all<{ datname: string }>("SELECT datname FROM pg_database WHERE datname ~ '^qed_kit_[0-9]+x'").map((r) => r.datname)
      const admin = engine === 'postgres' ? openTestPostgres('postgres') : null
      try {
        const before = admin ? clones(admin) : []
        const started = performance.now()
        for (let i = 0; i < 12; i++) { const f = freshDb(engine, schema); f.db.run('INSERT INTO k (v) VALUES (?)', String(i)); f.close() }
        expect(performance.now() - started).toBeLessThan(15_000)
        // anything a parallel test file made is its own business: nothing new of ours remains
        if (admin) expect(clones(admin).filter((n) => !before.includes(n) && n.startsWith(`qed_kit_${RUN_ID}_`))).toEqual([])
      } finally { admin?.close() }
    })
  })
}

describe.skipIf(!testPostgres())('on PostgreSQL the clone is of a template built once per schema text', () => {
  it('a second database from the same schema reuses the template; a different schema text gets its own', () => {
    const admin = openTestPostgres('postgres')
    try {
      const names = (): string[] => admin.all<{ datname: string }>("SELECT datname FROM pg_database WHERE LOWER(datname) LIKE LOWER('qed_kit_tpl_%')").map((r) => r.datname)
      // by name: other test files build templates of their own schemas meanwhile (R17 PG5: a count of all of them raced with them)
      const x = freshDb('postgres', schema); x.close()
      expect(names().filter((n) => n === templateName(schema.postgres))).toHaveLength(1)
      const y = freshDb('postgres', schema); y.close()
      expect(names().filter((n) => n === templateName(schema.postgres))).toHaveLength(1)
      const other = { ...schema, postgres: `${schema.postgres}; CREATE TABLE extra (id BIGINT); CREATE TABLE run_${Date.now()}_${process.pid} (id BIGINT)` }
      expect(names()).not.toContain(templateName(other.postgres))
      const z = freshDb('postgres', other); expect(z.db.all('SELECT * FROM extra')).toEqual([]); z.close()
      expect(names()).toContain(templateName(other.postgres))
      admin.maintenance(`DROP DATABASE ${templateName(other.postgres)}`)   // this test's own, and only that
    } finally { admin.close() }
  })
})

describe.skipIf(!testPostgres())('a clone a test never closed is dropped when the test ends (R17 PG5: the disk filled)', () => {
  let left = ''
  it('a test opens a clone and leaves it open', () => {
    const f = freshDb('postgres', schema)
    left = f.db.path.slice(f.db.path.lastIndexOf('/') + 1)
    expect(liveClones()).toBeGreaterThanOrEqual(1)
  })
  it('the next test finds it gone, and the process holds no clone of the last test', () => {
    expect(left).toMatch(/^qed_kit_/)
    expect(liveClones()).toBe(0)
    const admin = openTestPostgres('postgres')
    try { expect(admin.get('SELECT 1 AS one FROM pg_database WHERE datname = ?', left)).toBeUndefined() } finally { admin.close() }
  })
})

describe.skipIf(!testPostgres())('a clone a test is done with comes back as new, or not at all (R17 PG5: making one per kit kept fseventsd at two cores)', () => {
  const seeded: TestSchema = {
    sqlite: '',
    postgres: `CREATE TABLE s (id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, v TEXT NOT NULL); INSERT INTO s (v) VALUES ('seed');
      CREATE TABLE r (id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, s_id BIGINT REFERENCES s(id), v TEXT);
      CREATE FUNCTION r_no_delete_fn() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'append-only'; END $f$;
      CREATE TRIGGER r_no_delete BEFORE DELETE ON r FOR EACH ROW EXECUTE FUNCTION r_no_delete_fn();
      ${SEED_SQL}`,
  }
  const nameOf = (f: { db: { path: string } }): string => f.db.path.slice(f.db.path.lastIndexOf('/') + 1)
  const exists = (name: string): boolean => { const a = openTestPostgres('postgres'); try { return !!a.get('SELECT 1 AS one FROM pg_database WHERE datname = ?', name) } finally { a.close() } }

  it('the same database serves again with its rows, sequences, foreign key and append-only trigger as new', () => {
    const a = freshDb('postgres', seeded, {}, { reuse: true })
    const first = nameOf(a)
    a.db.run("INSERT INTO s (v) VALUES ('x')"); a.db.run("INSERT INTO r (s_id, v) VALUES (2, 'y')")
    a.close()
    expect(pooledClones()).toBe(1)
    expect(exists(first)).toBe(true)
    const b = freshDb('postgres', seeded, {}, { reuse: true })
    try {
      expect(nameOf(b)).toBe(first)
      expect(b.db.all('SELECT id, v FROM s ORDER BY id')).toEqual([{ id: 1, v: 'seed' }])
      expect(b.db.all('SELECT id FROM r')).toEqual([])
      b.db.run("INSERT INTO s (v) VALUES ('z')")
      expect(b.db.get('SELECT MAX(id) AS id FROM s')).toEqual({ id: 2 })
      b.db.run("INSERT INTO r (s_id, v) VALUES (1, 'w')")
      expect(() => b.db.run('DELETE FROM r')).toThrow(/append-only/)
      expect(() => b.db.run("INSERT INTO r (s_id, v) VALUES (99, 'no such s')")).toThrow(/foreign key/)
    } finally { b.close() }
  })
  it('one whose catalogue a test changed (a trigger dropped) is dropped, never used again', () => {
    const a = freshDb('postgres', seeded, {}, { reuse: true })
    const changed = nameOf(a)
    a.db.exec('DROP TRIGGER r_no_delete ON r')
    a.close()
    const b = freshDb('postgres', seeded, {}, { reuse: true })
    try {
      expect(nameOf(b)).not.toBe(changed)
      expect(exists(changed)).toBe(false)
      b.db.run("INSERT INTO r (s_id, v) VALUES (1, 'w')")
      expect(() => b.db.run('DELETE FROM r')).toThrow(/append-only/)
    } finally { b.close() }
  })
  it('the clones put back go with the file: drainPool drops them', () => {
    const a = freshDb('postgres', seeded, {}, { reuse: true }); const name = nameOf(a); a.close()
    expect(drainPool()).toBeGreaterThanOrEqual(1)
    expect(pooledClones()).toBe(0)
    expect(exists(name)).toBe(false)
  })
})

describe.skipIf(!testPostgres())('only this run\'s own databases are ever dropped (m10)', () => {
  it('drops what carries this run\'s identity, and leaves a database with the same process id and another run\'s identity alone', () => {
    const admin = openTestPostgres('postgres')
    try {
      const mine = `qed_kit_${RUN_ID}_90001`
      const sameProcessOtherRun = `qed_kit_${process.pid}x0x_90002`
      const oldStyle = `qed_kit_${process.pid}_1_cafef00d`
      for (const n of [mine, sameProcessOtherRun, oldStyle]) admin.maintenance(`CREATE DATABASE ${n}`)
      expect(dropAbandoned(admin)).toBe(1)
      const names = admin.all<{ datname: string }>("SELECT datname FROM pg_database WHERE LOWER(datname) LIKE LOWER('qed_kit_%')").map((r) => r.datname)
      expect(names).not.toContain(mine)
      expect(names).toContain(sameProcessOtherRun)
      expect(names).toContain(oldStyle)
      expect(leftovers(admin)).toEqual(expect.arrayContaining([sameProcessOtherRun, oldStyle]))
      for (const n of [sameProcessOtherRun, oldStyle]) admin.maintenance(`DROP DATABASE ${n}`)
    } finally { admin.close() }
  })
})

/** A process that opens a store path when it reads a line, and says whether it made the path's database. */
const OPENER = `
const [kit, path, schema] = process.argv.slice(1)
const { openPathDb } = await import(kit)
process.stdout.write('loaded\\n')
process.stdin.once('data', () => {
  try { const r = openPathDb(path, JSON.parse(schema)); process.stdout.write('made=' + r.made + '\\n'); r.close(); process.exit(0) }
  catch (e) { process.stdout.write('error ' + (e && e.sqlstate) + ' ' + (e && e.message) + '\\n'); process.exit(1) }
})`

describe.skipIf(!testPostgres())('two processes open one store path at the same moment (R17 PG6: two engines started together, server/engine-lock.test.ts)', () => {
  it('both open the one database, and exactly one made it: the later of two CREATE DATABASE for one name is told 23505, not 42P04', async () => {
    // A template of this test's own, which a session of the test holds open. CREATE DATABASE checks the name, then waits while the template
    // has another session, then takes the name: both processes pass the check before either takes the name, as two started together may.
    const mine: TestSchema = { sqlite: '', postgres: `CREATE TABLE race_${RUN_ID.replace(/\W/g, '_')} (id BIGINT)` }
    freshDb('postgres', mine).close()
    const tpl = templateName(mine.postgres)
    const dir = mkdtempSync(join(tmpdir(), 'qed-kit-race-'))
    const path = join(dir, 'qed.db')
    const name = pathDbName(join(realpathSync.native(dir), 'qed.db'))
    const admin = openTestPostgres('postgres')
    let holder: PgDb | null = null
    const kids: ChildProcess[] = []
    try {
      admin.maintenance(`ALTER DATABASE ${tpl} WITH ALLOW_CONNECTIONS true`)
      holder = openTestPostgres(tpl)
      holder.get('SELECT 1 AS one')
      admin.maintenance(`ALTER DATABASE ${tpl} WITH ALLOW_CONNECTIONS false`)
      const opener = () => {
        const p = spawn(process.execPath, ['--input-type=module', '-e', OPENER, pathToFileURL(join(import.meta.dirname, 'db-kit.ts')).href, path, JSON.stringify(mine)], { stdio: ['pipe', 'pipe', 'pipe'] })
        kids.push(p)
        let out = ''
        p.stdout!.on('data', (b: Buffer) => { out += b.toString() })
        p.stderr!.on('data', (b: Buffer) => { out += b.toString() })
        const exited = new Promise<string>((r) => p.once('close', () => r(out.split('\n').filter((l) => /^(made|error)/.test(l)).join(' ') || out)))
        return { p, loaded: async () => { while (!out.includes('loaded')) { if (p.exitCode !== null) throw new Error(out); await new Promise((r) => setTimeout(r, 25)) } }, exited }
      }
      const a = opener(), b = opener()
      await a.loaded(); await b.loaded()
      a.p.stdin!.write('go\n'); b.p.stdin!.write('go\n')
      const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
      // in a transaction: on the test user's own connection, which sees other sessions' statements (the read role's does not)
      const waiting = (): number => admin.tx(() => admin.all<{ query: string }>("SELECT query FROM pg_stat_activity WHERE state = 'active'")).filter((r) => r.query.startsWith(`CREATE DATABASE ${name} `)).length
      for (let i = 0; i < 200 && waiting() < 2; i++) await sleep(20)
      expect(waiting()).toBe(2)   // both past the check of the name
      holder.close(); holder = null
      expect([await a.exited, await b.exited].sort()).toEqual(['made=false', 'made=true'])
      expect(admin.get('SELECT 1 AS one FROM pg_database WHERE datname = ?', name)).toBeTruthy()
    } finally {
      for (const k of kids) if (k.exitCode === null) k.kill('SIGKILL')
      holder?.close()
      admin.maintenance(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
      admin.maintenance(`DROP DATABASE IF EXISTS ${tpl} WITH (FORCE)`)   // this test's own, and only that
      admin.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)
})
