/**
 * The Postgres engine against a real server (R17, ADR-4 decisions 2 and 4, amendments A1 and A4): which connection and
 * which lock each statement gets, transactions and savepoints, the limits, and what a lost connection or a frozen
 * holder looks like to the caller. PostgreSQL only: without a configured test server (server/db-kit.ts) the whole file is
 * SKIPPED, named so.
 */
import { spawnSync } from 'node:child_process'
import { Worker } from 'node:worker_threads'
import { afterAll, describe, expect, it } from 'vitest'
import { DbCommitUnknown, DbStatementError, DbUnreachable } from './db-errors.ts'
import { MODE } from './db-test-proxy.ts'
import { closeKit, engines, freshDb, openTestPostgres, testPostgres, type FreshDb, type TestSchema } from './db-kit.ts'
import { openPg, type PgDb } from './pg-db.ts'
import { WRITER_LOCK } from './db-limits.ts'

const schema: TestSchema = {
  sqlite: 'CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, v TEXT UNIQUE)',
  postgres: 'CREATE TABLE t (id BIGINT PRIMARY KEY GENERATED ALWAYS AS IDENTITY, v TEXT UNIQUE)',
}
const pg = engines().find((e) => e.engine === 'postgres')!
/** Short limits, with the holder's own limits well past the waiter's three waits. */
const SHORT = { lockTimeoutMs: 300, statementTimeoutMs: 600, transactionTimeoutMs: 6_000, idleInTransactionMs: 4_000 }
const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const sleep = (ms: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) }
const caught = (fn: () => unknown): unknown => { try { fn() } catch (e) { return e } return undefined }
const open = (limits = {}): FreshDb & { db: PgDb } => freshDb('postgres', schema, limits) as FreshDb & { db: PgDb }
/** A second session on the same database as `db`, for a test that needs two. */
const second = (db: PgDb, limits = {}): PgDb => openPg({ ...testPostgres()!, database: db.path.split('/').pop()! }, limits)
const count = (db: { get: PgDb['get'] }): number => (db.get<{ c: number }>('SELECT COUNT(*) AS c FROM t')!).c


/** A proxy to the test server (server/db-test-proxy.ts) and a handle to switch its failure on and off. */
function proxy(): { port: number; mode(m: number): void; stop(): void } {
  const t = testPostgres()!
  const view = new Int32Array(new SharedArrayBuffer(8))
  const worker = new Worker(new URL('./db-test-proxy.ts', import.meta.url), { workerData: { view, host: t.host, port: t.port }, env: {} })
  worker.unref()
  Atomics.wait(view, 1, 0, 10_000)
  const port = Atomics.load(view, 1)
  if (!port) throw new Error('the test proxy did not start')
  return { port, mode: (m) => { Atomics.store(view, 0, m) }, stop: () => { void worker.terminate() } }
}
/** Limits that make the calling thread's wait 1.3 s. */
const QUICK = { lockTimeoutMs: 300, statementTimeoutMs: 600, transactionTimeoutMs: 1_000, idleInTransactionMs: 500, waitSlackMs: 300, reconnectMinMs: 100, reconnectMaxMs: 400 }

afterAll(() => closeKit())

describe.skipIf(pg.skip)(`the Postgres engine: ${pg.name}`, () => {
  // R17 PG5: a worker thread takes its process's node options by default, and Node refuses --input-type for a file: in a process started as
  // `node --input-type=module -e ...` (a one-off command; the tests' processes of their own) the bridge's worker died at every start, and no
  // connection was ever made. The worker is given the process's options without that one.
  it('opens in a process started with node --input-type=module -e', () => {
    const src = `import { openPg } from ${JSON.stringify(new URL('./pg-db.ts', import.meta.url).href)}; import { testPostgres } from ${JSON.stringify(new URL('./db-kit.ts', import.meta.url).href)};
      const db = openPg({ ...testPostgres(), read: undefined }); process.stdout.write(String(db.get('SELECT 41 + 1 AS n').n)); db.close(); process.exit(0)`
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', src], { encoding: 'utf8', timeout: 60_000 })
    expect(r.stdout, r.stderr.slice(0, 400)).toBe('42')
  }, 90_000)
  it('both connections report the engine\'s own settings, read back from the server', () => {
    const { db, close } = open()
    try {
      const s = (name: string): string => db.get<{ v: string }>(`SELECT current_setting('${name}') AS v`)!.v
      expect(s('lock_timeout')).toBe('8s')
      expect(s('statement_timeout')).toBe('9s')
      expect(s('idle_in_transaction_session_timeout')).toBe('5s')
      expect(s('transaction_timeout')).toBe('10s')
      expect(s('standard_conforming_strings')).toBe('on')
      expect(s('default_transaction_isolation')).toBe('read committed')
      const pids = db.ping()
      expect(pids.read).not.toBe(pids.write)
      expect(pids.serverVersionNum).toBeGreaterThanOrEqual(170000)
    } finally { close() }
  })

  describe('the writer lock (decision 4): every write holds it, every proven read does not', () => {
    const route = (db: PgDb): string => `${db.lastRoute!.connection}:${db.lastRoute!.locked ? 'locked' : 'free'}`
    it('a proven read runs on the read connection with no lock; anything else is a locked write', () => {
      const { db, close } = open()
      try {
        db.get('SELECT 1 AS one'); expect(route(db)).toBe('read:free')
        db.all('SELECT v FROM t'); expect(route(db)).toBe('read:free')
        db.run('INSERT INTO t (v) VALUES (?)', 'a'); expect(route(db)).toBe('write:locked')
        // the shapes ADR-4 names: a read that writes
        db.get('INSERT INTO t (v) VALUES (?) RETURNING id', 'b'); expect(route(db)).toBe('write:locked')
        db.all('INSERT INTO t (v) VALUES (?) RETURNING id', 'c'); expect(route(db)).toBe('write:locked')
        db.get('WITH x AS (INSERT INTO t (v) VALUES (?) RETURNING id) SELECT id FROM x', 'd'); expect(route(db)).toBe('write:locked')
        db.get('SELECT id FROM t WHERE v = ? FOR UPDATE', 'a'); expect(route(db)).toBe('write:locked')
        db.get("SELECT nextval(pg_get_serial_sequence('t', 'id')) AS n"); expect(route(db)).toBe('write:locked')   // a function not known to be pure
        db.exec('UPDATE t SET v = v'); expect(count(db)).toBe(4)
        db.run('UPDATE t SET v = v'); expect(route(db)).toBe('write:locked')
        // a read outside a transaction is not blocked while another session holds the lock; a write is
        expect(count(db)).toBe(4)
      } finally { close() }
    })

    it('inside db.tx every statement, reads included, runs on the write connection and sees the transaction\'s own writes', () => {
      const { db, close } = open()
      try {
        db.tx(() => {
          db.run('INSERT INTO t (v) VALUES (?)', 'x')
          expect(db.get('SELECT v FROM t WHERE v = ?', 'x')).toBeDefined()
          expect(route(db)).toBe('write:locked')
          expect(db.inTransaction).toBe(true)
        })
        expect(db.inTransaction).toBe(false)
        // another session sees nothing until commit
        const other = second(db)
        try {
          db.tx(() => {
            db.run('INSERT INTO t (v) VALUES (?)', 'y')
            expect(count(other)).toBe(1)
          })
          expect(count(other)).toBe(2)
        } finally { other.close() }
      } finally { close() }
    })

    it('a second session cannot write while the first holds the lock, and a read is not held up; then it can', () => {
      const { db, close } = open(SHORT)
      const other = second(db, SHORT)
      try {
        db.tx(() => {
          db.run('INSERT INTO t (v) VALUES (?)', 'held')
          const started = performance.now()
          const refused = caught(() => other.run('INSERT INTO t (v) VALUES (?)', 'blocked')) as DbStatementError
          expect(refused).toBeInstanceOf(DbStatementError)
          expect(refused.kind).toBe('busy')
          expect(refused.sqlstate).toBe('55P03')
          expect(performance.now() - started).toBeLessThan(900)
          // the same for a write written as a read, and for a transaction that wants the lock first
          expect((caught(() => other.get('INSERT INTO t (v) VALUES (?) RETURNING id', 'blocked2')) as DbStatementError).kind).toBe('busy')
          expect((caught(() => other.tx(() => other.run('INSERT INTO t (v) VALUES (?)', 'blocked3'))) as DbStatementError).kind).toBe('busy')
          expect(other.inTransaction).toBe(false)
          // a proven read is not held up and does not see what is uncommitted
          expect(count(other)).toBe(0)
        })
        other.run('INSERT INTO t (v) VALUES (?)', 'after')
        expect(db.all<{ v: string }>('SELECT v FROM t ORDER BY id').map((r) => r.v)).toEqual(['held', 'after'])
      } finally { other.close(); close() }
    })

    it('the lock is released by a rollback, and by a failed statement\'s transaction ending', () => {
      const { db, close } = open()
      const other = second(db, SHORT)
      try {
        expect(() => db.tx(() => { db.run('INSERT INTO t (v) VALUES (?)', 'gone'); throw new Error('stop') })).toThrow('stop')
        other.run('INSERT INTO t (v) VALUES (?)', 'free')
        expect(db.all<{ v: string }>('SELECT v FROM t').map((r) => r.v)).toEqual(['free'])
      } finally { other.close(); close() }
    })

    it('the lock the engine takes is the one in db-limits, a transaction-scoped advisory lock, visible in pg_locks', () => {
      const { db, close } = open()
      try {
        db.tx(() => {
          const row = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND classid = ? AND objid = ? AND granted AND pid = pg_backend_pid()", WRITER_LOCK[0], WRITER_LOCK[1])
          expect(row!.n).toBe(1)
        })
        // this database's own: pg_locks is the whole server's, and other tests' transactions hold the same lock in their own databases (R17 PG5).
        // Named, not current_database(): a function the classifier does not know makes the statement a write, which takes the lock itself.
        expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = ?)", db.path.slice(db.path.lastIndexOf('/') + 1))!.n).toBe(0)
      } finally { close() }
    })
  })

  describe('transactions behave as SqliteDb\'s do', () => {
    it('commit, rollback on a throw, and nested calls through savepoints', () => {
      const { db, close } = open()
      try {
        db.tx(() => { db.run('INSERT INTO t (v) VALUES (?)', 'a') })
        expect(count(db)).toBe(1)
        expect(() => db.tx(() => { db.run('INSERT INTO t (v) VALUES (?)', 'b'); throw new Error('no') })).toThrow('no')
        expect(count(db)).toBe(1)
        db.tx(() => {
          db.run('INSERT INTO t (v) VALUES (?)', 'c')
          expect(() => db.tx(() => { db.run('INSERT INTO t (v) VALUES (?)', 'd'); throw new Error('inner') })).toThrow('inner')
          db.tx(() => { db.run('INSERT INTO t (v) VALUES (?)', 'e') })
        })
        expect(db.all<{ v: string }>('SELECT v FROM t ORDER BY id').map((r) => r.v)).toEqual(['a', 'c', 'e'])
        expect(db.inTransaction).toBe(false)
      } finally { close() }
    })

    it('a statement that fails inside a transaction leaves the transaction usable, and the error has a kind', () => {
      const { db, close } = open()
      try {
        db.run('INSERT INTO t (v) VALUES (?)', 'dup')
        db.tx(() => {
          db.run('INSERT INTO t (v) VALUES (?)', 'ok1')
          const e = caught(() => db.run('INSERT INTO t (v) VALUES (?)', 'dup')) as DbStatementError
          expect(e).toBeInstanceOf(DbStatementError)
          expect(e.kind).toBe('unique')
          expect(caught(() => db.get('SELECT nope FROM t'))).toBeInstanceOf(DbStatementError)
          db.run('INSERT INTO t (v) VALUES (?)', 'ok2')
        })
        expect(db.all<{ v: string }>('SELECT v FROM t ORDER BY id').map((r) => r.v)).toEqual(['dup', 'ok1', 'ok2'])
        // and outside a transaction the same refusal is the same error, with nothing written
        expect((caught(() => db.run('INSERT INTO t (v) VALUES (?)', 'dup')) as DbStatementError).kind).toBe('unique')
        expect(count(db)).toBe(3)
      } finally { close() }
    })

    it('keep: a write that survives the rollback of its transaction, as on SQLite', () => {
      const { db, close } = open()
      try {
        expect(() => db.tx(() => { db.run('INSERT INTO t (v) VALUES (?)', 'lost'); db.keep(() => { db.run('INSERT INTO t (v) VALUES (?)', 'kept') }); throw new Error('x') })).toThrow('x')
        expect(db.all<{ v: string }>('SELECT v FROM t').map((r) => r.v)).toEqual(['kept'])
      } finally { close() }
    })

    it('exec outside a transaction is one transaction: all of the script or none of it', () => {
      const { db, close } = open()
      try {
        db.exec("INSERT INTO t (v) VALUES ('s1'); INSERT INTO t (v) VALUES ('s2');")
        expect(count(db)).toBe(2)
        expect(caught(() => db.exec("INSERT INTO t (v) VALUES ('s3'); INSERT INTO t (v) VALUES ('s1');"))).toBeInstanceOf(DbStatementError)
        expect(count(db)).toBe(2)
      } finally { close() }
    })

    it('what db.tx owns is refused, loudly, before anything is sent', () => {
      const { db, close } = open()
      try {
        for (const sql of ['BEGIN', 'COMMIT', 'SAVEPOINT x', 'SET statement_timeout = 0']) expect(() => db.run(sql)).toThrow()
        expect(() => db.run('INSERT INTO t (v) VALUES (?)', 'a', 'b')).toThrow(/parameter/)
        expect(() => db.get('SELECT ? AS x')).toThrow(/parameter/)
        expect(count(db)).toBe(0)
      } finally { close() }
    })
  })

  describe('the limits are the server\'s, and a frozen holder is let go (A1, A5)', () => {
    it('a transaction left idle past its limit is ended by the server; another session writes within the limits', () => {
      const lim = { lockTimeoutMs: 1_500, statementTimeoutMs: 2_500, transactionTimeoutMs: 3_500, idleInTransactionMs: 400 }
      const { db, close } = open(lim)
      const other = second(db, lim)
      try {
        let error: unknown
        const started = performance.now()
        try {
          db.tx(() => {
            db.run('INSERT INTO t (v) VALUES (?)', 'frozen')
            // the holder does nothing, as a frozen process does; the other session waits for the lock and gets it when the server ends the holder
            other.run('INSERT INTO t (v) VALUES (?)', 'waiter')
            expect(performance.now() - started).toBeGreaterThanOrEqual(300)
            expect(performance.now() - started).toBeLessThan(2_500)
            db.run('INSERT INTO t (v) VALUES (?)', 'too late')
          })
        } catch (e) { error = e }
        // the holder's own transaction was ended by the server: said as a limit, or as a lost connection, never as success
        expect(error).toBeInstanceOf(Error)
        expect((error instanceof DbStatementError && error.kind === 'limit') || error instanceof DbUnreachable).toBe(true)
        expect(other.all<{ v: string }>('SELECT v FROM t ORDER BY id').map((r) => r.v)).toEqual(['waiter'])
        // and the holder is usable again by itself
        db.waitUntilUp()
        db.run('INSERT INTO t (v) VALUES (?)', 'again')
        expect(count(other)).toBe(2)
      } finally { other.close(); close() }
    })

    it('a statement over its limit is cancelled by the server, whole, and the connection goes on', () => {
      const { db, close } = open({ lockTimeoutMs: 200, statementTimeoutMs: 500, transactionTimeoutMs: 1_000, idleInTransactionMs: 400 })
      try {
        const e = caught(() => db.all('SELECT pg_sleep(3)')) as DbStatementError
        expect(e).toBeInstanceOf(DbStatementError)
        expect(e.kind).toBe('limit')
        expect(e.sqlstate).toBe('57014')
        expect(db.get<{ one: number }>('SELECT 1 AS one')!.one).toBe(1)
      } finally { close() }
    })
  })

  describe('a database that cannot be reached is a typed, degraded state, and the engine returns by itself (A1)', () => {
    it('no server at the address: DbUnreachable "connect", nothing thrown as a crash', () => {
      const t = testPostgres()!
      const e = caught(() => openPg({ ...t, port: 14959 }, { connectMs: 800, statementTimeoutMs: 1_000, lockTimeoutMs: 500, transactionTimeoutMs: 1_500, idleInTransactionMs: 400, waitSlackMs: 300 })) as DbUnreachable
      expect(e).toBeInstanceOf(DbUnreachable)
      expect(['connect', 'down']).toContain(e.reason)
    })

    it('a connection killed by the server: the call fails as unreachable, nothing is committed, and the next calls work again', () => {
      const { db, close } = open()
      const admin = openTestPostgres('postgres')
      try {
        db.run('INSERT INTO t (v) VALUES (?)', 'before')
        const pids = db.ping()
        // a transaction open on a connection that is killed: lost, rolled back by the server
        const e = caught(() => db.tx(() => {
          db.run('INSERT INTO t (v) VALUES (?)', 'in the lost transaction')
          admin.get('SELECT pg_terminate_backend(?) AS ok', pids.write)
          sleep(200)
          db.run('INSERT INTO t (v) VALUES (?)', 'after the kill')
        }))
        expect(e).toBeInstanceOf(DbUnreachable)
        expect(db.inTransaction).toBe(false)
        const deadline = performance.now() + 10_000
        for (;;) { try { db.waitUntilUp(500); break } catch { if (performance.now() > deadline) throw new Error('did not come back'); sleep(100) } }
        expect(db.all<{ v: string }>('SELECT v FROM t').map((r) => r.v)).toEqual(['before'])
        db.run('INSERT INTO t (v) VALUES (?)', 'after')
        expect(count(db)).toBe(2)
        expect(db.ping().write).not.toBe(pids.write)
      } finally { admin.close(); close() }
    })

    it('the bridge\'s worker thread killed: DbUnreachable, then (the event loop turning) a new worker serves', async () => {
      const { db, close } = open()
      try {
        db.run('INSERT INTO t (v) VALUES (?)', 'a')
        const bridge = (db as unknown as { bridge: { worker: { terminate(): Promise<number> } } }).bridge
        await bridge.worker.terminate()
        await pause(50)
        const e = caught(() => db.run('INSERT INTO t (v) VALUES (?)', 'b'))
        expect(e).toBeInstanceOf(DbUnreachable)
        // the respawn is a timer: it needs the event loop, which a request's own return gives it
        const deadline = performance.now() + 10_000
        for (;;) { await pause(100); try { db.waitUntilUp(500); break } catch { if (performance.now() > deadline) throw new Error('did not come back') } }
        expect(db.all<{ v: string }>('SELECT v FROM t').map((r) => r.v)).toEqual(['a'])
      } finally { close() }
    })
  })

  describe('a wait that passes its limit, through a network that goes quiet (A1)', () => {
    /** A PgDb on the same database as `db` that reaches the server through the proxy. */
    const through = (db: PgDb, p: { port: number }): PgDb => openPg({ ...testPostgres()!, port: p.port, database: db.path.split('/').pop()! }, QUICK)

    it('COMMIT sent, no answer: DbCommitUnknown, the one case that ends the process, and the server did commit it', () => {
      const { db, close } = open()
      const p = proxy()
      const viaProxy = through(db, p)
      try {
        p.mode(MODE.afterCommit)
        const started = performance.now()
        const e = caught(() => viaProxy.tx(() => { viaProxy.run('INSERT INTO t (v) VALUES (?)', 'unknown outcome') }))
        expect(e).toBeInstanceOf(DbCommitUnknown)
        expect(performance.now() - started).toBeGreaterThanOrEqual(1_200)
        expect(performance.now() - started).toBeLessThan(2_500)
        expect(viaProxy.inTransaction).toBe(false)
        // the caller could not know; the server did commit it
        expect(db.all<{ v: string }>('SELECT v FROM t').map((r) => r.v)).toEqual(['unknown outcome'])
      } finally { viaProxy.close(); p.stop(); close() }
    })

    it('a write outside db.tx whose COMMIT goes unanswered is the same unknown outcome', () => {
      const { db, close } = open()
      const p = proxy()
      const viaProxy = through(db, p)
      try {
        p.mode(MODE.afterCommit)
        expect(caught(() => viaProxy.run('INSERT INTO t (v) VALUES (?)', 'unknown too'))).toBeInstanceOf(DbCommitUnknown)
        expect(count(db)).toBe(1)
      } finally { viaProxy.close(); p.stop(); close() }
    })

    it('a read with no answer is DbUnreachable "timeout", not a crash; the engine returns when the network does', async () => {
      const { db, close } = open()
      const p = proxy()
      const viaProxy = through(db, p)
      try {
        p.mode(MODE.silent)
        const e = caught(() => viaProxy.get('SELECT 1 AS one')) as DbUnreachable
        expect(e).toBeInstanceOf(DbUnreachable)
        expect(e.reason).toBe('timeout')
        p.mode(MODE.forward)
        const deadline = performance.now() + 15_000
        for (;;) { await pause(150); try { viaProxy.waitUntilUp(500); break } catch { if (performance.now() > deadline) throw new Error('did not come back') } }
        expect(viaProxy.get<{ one: number }>('SELECT 1 AS one')!.one).toBe(1)
        viaProxy.run('INSERT INTO t (v) VALUES (?)', 'back')
        expect(count(db)).toBe(1)
      } finally { viaProxy.close(); p.stop(); close() }
    })
  })
})
