/**
 * What the independent review of stage 1 found (10 Dec), against a real server: each test below failed on the code that
 * was reviewed. M1 a statement hidden behind --\r, M2 the commit gate and request ids, M3 PostgreSQL 17 and the deadline,
 * M4 a lost read connection inside db.tx, M5 failing at once while the database is down, m4 to m9 as named.
 * PostgreSQL only: without a configured test server (server/db-kit.ts) the whole file is SKIPPED.
 */
import { Worker } from 'node:worker_threads'
import { afterAll, describe, expect, it } from 'vitest'
import { DbCommitUnknown, DbStatementError, DbStatementRefused, DbUnreachable, DbValueRefused } from './db-errors.ts'
import { closeKit, engines, freshDb, openTestPostgres, testPostgres, type FreshDb, type TestSchema } from './db-kit.ts'
import { MODE } from './db-test-proxy.ts'
import { openPg, type PgDb } from './pg-db.ts'

const schema: TestSchema = {
  sqlite: 'CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, v TEXT UNIQUE); CREATE TABLE postings (id INTEGER PRIMARY KEY, amount INTEGER, amount_text TEXT)',
  postgres: 'CREATE TABLE t (id BIGINT PRIMARY KEY GENERATED ALWAYS AS IDENTITY, v TEXT UNIQUE); CREATE TABLE postings (id BIGINT PRIMARY KEY GENERATED ALWAYS AS IDENTITY, amount BIGINT, amount_text TEXT)',
}
const pg = engines().find((e) => e.engine === 'postgres')!
const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const caught = (fn: () => unknown): unknown => { try { fn() } catch (e) { return e } return undefined }
const SHORT = { lockTimeoutMs: 300, statementTimeoutMs: 600, transactionTimeoutMs: 6_000, idleInTransactionMs: 4_000 }
const QUICK = { lockTimeoutMs: 300, statementTimeoutMs: 600, transactionTimeoutMs: 1_000, idleInTransactionMs: 500, waitSlackMs: 300, reconnectMinMs: 100, reconnectMaxMs: 400 }
const open = (limits = {}): FreshDb & { db: PgDb } => freshDb('postgres', schema, limits) as FreshDb & { db: PgDb }
const second = (db: PgDb, limits = {}): PgDb => openPg({ ...testPostgres()!, database: db.path.split('/').pop()! }, limits)
const count = (db: { get: PgDb['get'] }): number => (db.get<{ c: number }>('SELECT COUNT(*) AS c FROM t')!).c
type Internals = { bridge: { nextId: number; lastId: number; call(body: unknown, what: string, waitMs?: number, tx?: number): unknown } }
const bridgeOf = (db: PgDb): Internals['bridge'] => (db as unknown as Internals).bridge

function proxy(): { port: number; mode(m: number): void; stop(): void } {
  const t = testPostgres()!
  const view = new Int32Array(new SharedArrayBuffer(8))
  const worker = new Worker(new URL('./db-test-proxy.ts', import.meta.url), { workerData: { view, host: t.host, port: t.port }, env: {} })
  worker.unref()
  Atomics.wait(view, 1, 0, 10_000)
  return { port: Atomics.load(view, 1), mode: (m) => { Atomics.store(view, 0, m) }, stop: () => { void worker.terminate() } }
}
const through = (db: PgDb, p: { port: number }, limits = QUICK): PgDb => openPg({ ...testPostgres()!, port: p.port, database: db.path.split('/').pop()! }, limits)

afterAll(() => closeKit())

describe.skipIf(pg.skip)(`review findings on ${pg.name}`, () => {
  describe('M1: a statement hidden behind --\\r never runs on the read connection', () => {
    it('the exact statement of the review is refused, and nothing is deleted', () => {
      const { db, close } = open()
      try {
        db.run('INSERT INTO t (v) VALUES (?)', 'x')
        const e = caught(() => db.get('SELECT v FROM t WHERE v = ? --\r; DELETE FROM t', 'x'))
        expect(e).toBeInstanceOf(DbStatementRefused)
        expect(count(db)).toBe(1)
      } finally { close() }
    })
    it('a data-changing WITH after --\\r is a locked write, with no parameter at all', () => {
      const { db, close } = open()
      try {
        db.run('INSERT INTO t (v) VALUES (?)', 'x')
        const rows = db.all('WITH d AS (SELECT 1 --\r), x AS (DELETE FROM t RETURNING id) SELECT * FROM x')
        expect(rows).toHaveLength(1)
        expect(db.lastRoute).toMatchObject({ connection: 'write', locked: true })
        expect(count(db)).toBe(0)
      } finally { close() }
    })
    it('the parameter probe is one statement sent alone: text that carries a second statement is an error, not a second statement', () => {
      const { db, close } = open()
      try {
        db.run('INSERT INTO t (v) VALUES (?)', 'x')
        const body = { op: 'statement', route: 'auto', text: 'INSERT INTO t (v) VALUES ($1); DELETE FROM t', params: ['y'], head: 'INSERT', exact: false }
        expect(caught(() => bridgeOf(db).call(body, 'probe'))).toBeInstanceOf(Error)
        expect(count(db)).toBe(1)
      } finally { close() }
    })
    it('the read connection cannot write at all: a misclassified write fails there, typed, and changes nothing', () => {
      const { db, close } = open()
      try {
        db.run('INSERT INTO t (v) VALUES (?)', 'x')
        const body = { op: 'statement', route: 'read', text: 'DELETE FROM t', params: [], head: 'DELETE', exact: false }
        const e = caught(() => bridgeOf(db).call(body, 'misclassified'))
        expect(e).toBeInstanceOf(DbStatementRefused)
        expect((e as DbStatementRefused).reason).toBe('misclassified-write')
        expect(count(db)).toBe(1)
        const pinned = bridgeOf(db).call({ op: 'statement', route: 'read', text: "SELECT current_setting('default_transaction_read_only') AS v", params: [], head: 'SELECT', exact: false }, 'pin') as { result: { rows: string[][] } }
        expect(pinned.result.rows[0]![0]).toBe('on')
      } finally { close() }
    })
  })

  describe('M2: request ids wrap inside 32 bits, and the commit gate decides what a missing answer means', () => {
    it('ids start again at 1 after 2^31 - 1, and every call near the limit still works', () => {
      const { db, close } = open()
      try {
        bridgeOf(db).nextId = 2 ** 31 - 3
        const seen: number[] = []
        for (let i = 0; i < 6; i++) { db.run('INSERT INTO t (v) VALUES (?)', `n${i}`); seen.push(bridgeOf(db).lastId) }
        expect(seen.every((n) => Number.isInteger(n) && n >= 1 && n <= 2 ** 31 - 1)).toBe(true)
        expect(Math.min(...seen)).toBe(1)
        expect(count(db)).toBe(6)
      } finally { close() }
    })
    it('abandoned before the COMMIT was claimed: DbUnreachable, and nothing is ever committed, even after the network comes back', async () => {
      const { db, close } = open()
      const p = proxy()
      const viaProxy = through(db, p)
      try {
        p.mode(MODE.deaf)   // the server does the work; no answer ever comes back
        const e = caught(() => viaProxy.run("INSERT INTO t (v) VALUES ('never')"))
        expect(e).toBeInstanceOf(DbUnreachable)
        // no answer came: either the wait ran out, or the server ended the idle transaction first and the connection went with it; neither committed anything
        expect(['timeout', 'lost']).toContain((e as DbUnreachable).reason)
        expect(e).not.toBeInstanceOf(DbCommitUnknown)
        p.mode(MODE.forward)
        await pause(1_500)
        expect(count(db)).toBe(0)
      } finally { viaProxy.close(); p.stop(); close() }
    })
    it('claimed, and no answer: DbCommitUnknown (the other order of the race)', () => {
      const { db, close } = open()
      const p = proxy()
      const viaProxy = through(db, p)
      try {
        p.mode(MODE.afterCommit)
        expect(caught(() => viaProxy.run("INSERT INTO t (v) VALUES ('maybe')"))).toBeInstanceOf(DbCommitUnknown)
      } finally { viaProxy.close(); p.stop(); close() }
    })
  })

  describe('M3: the worker never starts a COMMIT past the caller\'s deadline', () => {
    // R17 PG5: the deadline was epoch milliseconds from the caller's Date.now, read by the worker on its own clock. A caller whose Date.now
    // is held still (tests of the day's start do this) or a wall clock that steps made a COMMIT in time look late, and a late one look in time.
    it('the deadline is the worker\'s own time from the request: the caller\'s Date.now, an hour behind or ahead, changes nothing', () => {
      const { db, close } = open()
      const realNow = Date.now
      try {
        Date.now = () => realNow() - 3_600_000
        db.tx(() => { db.run("INSERT INTO t (v) VALUES ('behind')") })
        db.run("INSERT INTO t (v) VALUES ('behind, alone')")
        Date.now = () => realNow() + 3_600_000
        db.tx(() => { db.run("INSERT INTO t (v) VALUES ('ahead')") })
        const body = { op: 'statement', route: 'auto', text: "WITH s AS (SELECT pg_sleep(0.9)) INSERT INTO t (v) SELECT 'late' FROM s", params: [], head: 'WITH', exact: false }
        expect(caught(() => bridgeOf(db).call(body, 'slow', 1_100))).toBeInstanceOf(DbUnreachable)   // still refused when it IS late
      } finally { Date.now = realNow; }
      try { expect(count(db)).toBe(3) } finally { close() }
    })
    it('work that outlasts the deadline is rolled back and reported unreachable: no commit, and not "unknown"', () => {
      const { db, close } = open()
      try {
        const body = { op: 'statement', route: 'auto', text: "WITH s AS (SELECT pg_sleep(0.9)) INSERT INTO t (v) SELECT 'late' FROM s", params: [], head: 'WITH', exact: false }
        const e = caught(() => bridgeOf(db).call(body, 'slow', 1_100))
        expect(e).toBeInstanceOf(DbUnreachable)
        expect(e).not.toBeInstanceOf(DbCommitUnknown)
        expect(count(db)).toBe(0)
      } finally { close() }
    })
    it('a long lock wait behind another session ends as DbUnreachable and commits nothing, then or later', async () => {
      const { db, close } = open()
      const other = second(db, SHORT)
      try {
        let e: unknown
        other.tx(() => {
          other.run('INSERT INTO t (v) VALUES (?)', 'holder')
          const body = { op: 'statement', route: 'auto', text: "INSERT INTO t (v) VALUES ('waiter')", params: [], head: 'INSERT', exact: false }
          e = caught(() => bridgeOf(db).call(body, 'waiting', 700))
        })
        expect(e).toBeInstanceOf(DbUnreachable)
        await pause(1_000)
        expect(db.all<{ v: string }>('SELECT v FROM t').map((r) => r.v)).toEqual(['holder'])
      } finally { other.close(); close() }
    })
  })

  describe('M4: a lost READ connection inside db.tx leaves nothing behind', () => {
    it('the transaction goes on (it never used that connection) and commits', () => {
      const { db, close } = open()
      const admin = openTestPostgres('postgres')
      try {
        db.tx(() => {
          db.run('INSERT INTO t (v) VALUES (?)', 'a')
          admin.get('SELECT pg_terminate_backend(?) AS ok', db.ping().read)
          db.run('INSERT INTO t (v) VALUES (?)', 'b')
        })
        db.waitUntilUp(5_000)   // the read connection re-opens by itself, in the worker
        expect(db.all<{ v: string }>('SELECT v FROM t ORDER BY id').map((r) => r.v)).toEqual(['a', 'b'])
      } finally { admin.close(); close() }
    })
    it('when the transaction then fails, the ROLLBACK is delivered at once: the writer lock is free and the next write succeeds', async () => {
      const { db, close } = open(SHORT)
      const admin = openTestPostgres('postgres')
      const other = second(db, SHORT)
      try {
        const readPid = db.ping().read
        expect(() => db.tx(() => {
          db.run('INSERT INTO t (v) VALUES (?)', 'gone')
          admin.get('SELECT pg_terminate_backend(?) AS ok', readPid)
          sleepMs(150)
          throw new Error('the request failed')
        })).toThrow('the request failed')
        // not "after the idle limit": at once, from another session, with a lock wait of 300 ms
        const started = performance.now()
        other.run('INSERT INTO t (v) VALUES (?)', 'next')
        expect(performance.now() - started).toBeLessThan(250)
        await pause(600)
        db.run('INSERT INTO t (v) VALUES (?)', 'and again')
        expect(other.all<{ v: string }>('SELECT v FROM t ORDER BY id').map((r) => r.v)).toEqual(['next', 'and again'])
      } finally { other.close(); admin.close(); close() }
    })
    it('a rollback that could not be delivered is done by the worker itself when the next request shows the caller moved on', () => {
      const { db, close } = open(SHORT)
      const other = second(db, SHORT)
      try {
        // a transaction the caller abandons without a ROLLBACK ever being posted (the caller's own bookkeeping reset)
        db.tx(() => { db.run('INSERT INTO t (v) VALUES (?)', 'orphan') })
        const d = db as unknown as { depth: number }
        db.exec('SELECT 1')
        d.depth = 0
        bridgeOf(db).call({ op: 'begin' }, 'orphan begin', undefined, 99)
        const started = performance.now()
        db.run('INSERT INTO t (v) VALUES (?)', 'after')   // outside db.tx: the worker finds a transaction its caller no longer has
        expect(performance.now() - started).toBeLessThan(250)
        expect(count(other)).toBe(2)
      } finally { other.close(); close() }
    })
    it('no failure of the engine is a plain Error: a write outside db.tx while the worker thinks one is open is typed', () => {
      const { db, close } = open()
      try {
        bridgeOf(db).call({ op: 'begin' }, 'begin', undefined, 99)
        const e = caught(() => db.run('INSERT INTO t (v) VALUES (?)', 'x'))
        // the caller moved on: the worker rolls its transaction back and the write goes through; or it is refused, typed
        if (e !== undefined) expect((e as object).constructor).not.toBe(Error)
      } finally { close() }
    })
  })

  describe('M5: while the database cannot be reached, a call fails at once', () => {
    it('after the first wait has run out, every call returns DbUnreachable within 100 ms, through the restarts of the worker', async () => {
      const { db, close } = open()
      const p = proxy()
      const viaProxy = through(db, p)
      try {
        p.mode(MODE.silent)
        expect(caught(() => viaProxy.get('SELECT 1 AS one'))).toBeInstanceOf(DbUnreachable)
        const slowest: number[] = []
        for (let i = 0; i < 14; i++) {
          await pause(60)
          const started = performance.now()
          const e = caught(() => viaProxy.get('SELECT 1 AS one'))
          slowest.push(performance.now() - started)
          expect(e).toBeInstanceOf(DbUnreachable)
        }
        expect(Math.max(...slowest)).toBeLessThan(100)
        p.mode(MODE.forward)
        const deadline = performance.now() + 15_000
        for (;;) { await pause(150); try { viaProxy.waitUntilUp(500); break } catch { if (performance.now() > deadline) throw new Error('did not come back') } }
        expect(viaProxy.get<{ one: number }>('SELECT 1 AS one')!.one).toBe(1)
      } finally { viaProxy.close(); p.stop(); close() }
    })
  })

  describe('round 3: the read connection logs in as a role that can only SELECT', () => {
    it('a write attempted through the read role is refused by privilege, typed, and changes nothing', () => {
      const { db, close } = open()
      try {
        db.run('INSERT INTO t (v) VALUES (?)', 'x')
        const who = bridgeOf(db).call({ op: 'statement', route: 'read', text: 'SELECT current_user AS u', params: [], head: 'SELECT', exact: false }, 'who') as { result: { rows: string[][] } }
        expect(who.result.rows[0]![0]).toBe('qed_read')
        const body = { op: 'statement', route: 'read', text: 'DELETE FROM t', params: [], head: 'DELETE', exact: false }
        expect(caught(() => bridgeOf(db).call(body, 'write through the read role'))).toBeInstanceOf(DbStatementRefused)
        // the pin turned off from inside a statement still leaves a role that has no privilege to write
        const off = { op: 'statement', route: 'read', text: "SELECT set_config('default_transaction_read_only', 'off', false)", params: [], head: 'SELECT', exact: false }
        bridgeOf(db).call(off, 'pin off')
        expect(caught(() => bridgeOf(db).call(body, 'write after the pin is off'))).toBeInstanceOf(DbStatementRefused)
        expect(count(db)).toBe(1)
      } finally { close() }
    })
    it('the exact statement of the review is refused before it is sent', () => {
      const { db, close } = open()
      try {
        const sql = "SELECT ('{1}'::int[])[length(set_config('default_transaction_read_only','off',false))] AS v"
        expect(caught(() => db.get(sql))).toBeInstanceOf(DbStatementRefused)
        expect(db.get<{ v: string }>("SELECT 1 AS v")!.v).toBe(1)
      } finally { close() }
    })
    it('a role that is a superuser cannot be the read role: the connection is refused', () => {
      const { db, close } = open()
      try {
        const t = testPostgres()!
        const e = caught(() => openPg({ ...t, database: db.path.split('/').pop()!, read: { user: t.user, password: t.password } }, { connectMs: 1_500 }))
        expect(e).toBeInstanceOf(DbUnreachable)
        expect((e as Error).message).toMatch(/read role.*superuser|superuser.*read role/i)
      } finally { close() }
    })
  })

  describe('minor findings', () => {
    it('m4: a write that committed is never reported unreachable because a column could not be looked up afterwards: the lookup is made before COMMIT', () => {
      const { db, close } = open()
      const p = proxy()
      const viaProxy = through(db, p)
      try {
        p.mode(MODE.cutOnLookup)
        const e = caught(() => viaProxy.exactAll('INSERT INTO postings (amount, amount_text) VALUES (?, ?) RETURNING amount', 5, '5'))
        expect(e).toBeInstanceOf(DbUnreachable)
        expect(db.get<{ c: number }>('SELECT COUNT(*) AS c FROM postings')!.c).toBe(0)   // rolled back, so "unreachable" is true
      } finally { viaProxy.close(); p.stop(); close() }
    })
    it('m5: get fetches one row, not all of them', () => {
      const { db, close } = open()
      try {
        db.run("INSERT INTO t (v) SELECT 'row' || n FROM generate_series(1, 20000) AS n")
        expect(db.get<{ v: string }>('SELECT v FROM t ORDER BY id')!.v).toBe('row1')
        expect(db.lastRoute).toMatchObject({ rows: 1, connection: 'read', locked: false })
        expect(db.all('SELECT v FROM t WHERE id <= 50')).toHaveLength(50)
        expect(db.lastRoute!.rows).toBe(50)
        db.run('INSERT INTO t (v) VALUES (?)', 'a')
        expect(db.get<{ id: number }>('SELECT id FROM t WHERE v = ?', 'a')!.id).toBeGreaterThan(0)
        expect(db.get('SELECT id FROM t WHERE v = ?', 'none')).toBeUndefined()
        db.tx(() => { expect(db.get<{ v: string }>('SELECT v FROM t WHERE v = ?', 'a')!.v).toBe('a'); expect(db.lastRoute!.rows).toBe(1) })
      } finally { close() }
    })
    it('m6: an error carries no row value: not in its detail, not in its message', () => {
      const { db, close } = open()
      try {
        db.run('INSERT INTO t (v) VALUES (?)', 'secret-value-1')
        const dup = caught(() => db.run('INSERT INTO t (v) VALUES (?)', 'secret-value-1')) as DbStatementError
        expect(dup.kind).toBe('unique')
        expect(dup.detail).toBeNull()
        expect(JSON.stringify({ m: dup.message, d: dup.detail })).not.toContain('secret-value-1')
        const bad = caught(() => db.get("SELECT CAST('secret-value-2' AS BIGINT)")) as DbStatementError
        expect(bad).toBeInstanceOf(DbStatementError)
        expect(JSON.stringify({ m: bad.message, d: bad.detail })).not.toContain('secret-value-2')
      } finally { close() }
    })
    it('m9: locked says whether the lock was held, whatever the route', () => {
      const { db, close } = open()
      try {
        // a write outside db.tx holds the lock in a one-statement transaction of its own
        const held = db.get<{ n: number }>("SELECT (SELECT COUNT(*) FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()) AS n, pg_backend_pid() AS p")!
        expect(held.n).toBe(1)
        expect(db.lastRoute).toMatchObject({ connection: 'write', locked: true })
        db.get('SELECT 1 AS one')
        expect(db.lastRoute).toMatchObject({ connection: 'read', locked: false })
        db.tx(() => { db.get('SELECT 1 AS one'); expect(db.lastRoute).toMatchObject({ connection: 'write', locked: true }) })
      } finally { close() }
    })
    it('m9: NUL in bound text is refused before it is sent, and nothing is written', () => {
      const { db, close } = open()
      try {
        const e = caught(() => db.run('INSERT INTO t (v) VALUES (?)', 'a\0b'))
        expect(e).toBeInstanceOf(DbValueRefused)
        expect((e as DbValueRefused).reason).toBe('nul-in-text')
        expect(count(db)).toBe(0)
      } finally { close() }
    })
  })
})

function sleepMs(ms: number): void { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) }
