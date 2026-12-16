/**
 * The Postgres engine's worker thread (R17, ADR-4 decision 2 as amended by A1). It holds the connections; the calling
 * thread (server/pg-bridge.ts) posts one request, sleeps on the shared buffer, and is woken by the reply. This file is the
 * only one that touches the `pg` client.
 *
 * Two connections, each a single `pg` Client: one socket, never re-used after a failure, and no reconnection inside the
 * client. When one ends, this thread opens a new one by itself, pausing longer after each failure, and says in the shared
 * buffer whether EACH is up, so that the calling thread fails at once, without waiting, while the one it needs is not (A1: a
 * database that cannot be reached is a degraded state, and the service returns by itself).
 *   write   every write, and everything inside db.tx
 *   read    statements proven read-only, outside a transaction. Pinned read-only by the server (default_transaction_read_only),
 *           so that a statement the classifier took for a read and was not fails there and changes nothing (M1). It is checked
 *           at connect not to be a standby.
 *
 * A write outside db.tx is two round trips: BEGIN, the writer lock, the statement and a check that the lock is held, written
 * together (the client's pipeline mode: each has its own Sync, so one that fails does not stop the next from being
 * answered); then, if the caller's deadline has not passed and the commit gate can be claimed (server/pg-wire.ts), COMMIT.
 * A COMMIT is never started past the caller's deadline or after the caller has given up: the worker rolls back and says
 * "cannot reach the database" (M2, M3). A statement in db.tx is one round trip: SAVEPOINT, the statement, RELEASE. The
 * savepoint keeps the transaction usable after a statement fails, as on SQLite.
 *
 * Every request carries the transaction its caller believes is open. A worker that holds a transaction its caller no
 * longer has (a ROLLBACK that could not be delivered) rolls it back itself before anything else, so the writer lock is
 * never held for an idle limit by a transaction nobody owns (M4).
 *
 * The client's type parsing is off: every value is the server's text, turned into JavaScript by server/db-values.ts, and
 * every parameter is checked against the type the server inferred for it before anything is sent. The probe that asks the
 * server for those types is a call of its own (the `describe` request), sent as one statement by the extended protocol:
 * the caller's text is never pasted into a text that holds several (M1, M3).
 *
 * The environment is empty here (the bridge starts this thread with env: {}), so that no PG* variable can redirect a
 * connection or switch the client to a native add-on.
 */
import { parentPort, workerData } from 'node:worker_threads'
import pg from 'pg'
import type { Client, DatabaseError, RawResult } from 'pg'
import { DbCommitUnknown, DbEngineFault, DbStatementError, DbStatementRefused, DbUnreachable, DbValueRefused, toWire } from './db-errors.ts'
import { checkServerVersion, expectedSettings, startupOptions, WRITER_LOCK } from './db-limits.ts'
import { BIG_AMOUNT_COLUMNS } from './db-port.ts'
import { decodeValue, encodeParam, OID, type DbValue } from './db-values.ts'
import { claimCommit, commitAnswered, SLOT, STATE, type Pids, type Reply, type Request, type StatementResult, type StatusNote, type WorkerData } from './pg-wire.ts'

const { view, port, connect: target, limits } = workerData as WorkerData

const BEGIN = 'BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE'
const BEGIN_READ = 'BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY'
const LOCK = `SELECT pg_advisory_xact_lock(${WRITER_LOCK[0]}, ${WRITER_LOCK[1]})`
/** Asks the server whether this session holds the writer lock: '1' or '0'. What `locked` reports is this, not the route. */
const LOCK_HELD = `SELECT count(*)::text FROM pg_locks WHERE locktype = 'advisory' AND classid = ${WRITER_LOCK[0]} AND objid = ${WRITER_LOCK[1]} AND objsubid = 2 AND pid = pg_backend_pid() AND granted`
/** Statements that change what a statement's parameters or columns mean: the two small caches below are emptied after one. */
const DDL = new Set(['CREATE', 'ALTER', 'DROP', 'TRUNCATE', 'COMMENT', 'GRANT', 'REVOKE'])

// ------------------------------------------------------------------------------------------------ connections

interface Conn { role: 'read' | 'write'; client: Client | null; pid: number; retryMs: number; timer: NodeJS.Timeout | null; lastError: string; tried: boolean }
const newConn = (role: 'read' | 'write'): Conn => ({ role, client: null, pid: 0, retryMs: limits.reconnectMinMs, timer: null, lastError: 'not connected yet', tried: false })
const write = newConn('write'), read = newConn('read')
let serverVersionNum = 0
let closing = false
/**
 * The transaction db.tx opened on the write connection. `id`: the caller's number for it (every request carries it).
 * `lost`: it ended without a COMMIT or ROLLBACK from here (its connection went, or a savepoint failed). `locked`: the
 * server confirmed the writer lock when it began.
 */
const tx: { open: boolean; lost: boolean; cause: unknown; id: number; locked: boolean } = { open: false, lost: false, cause: null, id: 0, locked: false }

type ServerError = DatabaseError & { code: string }
const isServer = (e: unknown): e is ServerError => e instanceof pg.DatabaseError && typeof e.code === 'string'
/** FATAL and PANIC end the session: what was running did not finish, and the connection is gone. */
const endsSession = (e: unknown): boolean => isServer(e) && (e.severity === 'FATAL' || e.severity === 'PANIC')
/** An ERROR the session survives: the server's answer to one statement. */
const isRefusal = (e: unknown): e is ServerError => isServer(e) && !endsSession(e)
const textOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/**
 * PostgreSQL quotes the offending value in the message of a data error (class 22); SQLite never does, and a message may
 * be logged. The value is cut out of the message. (The server's DETAIL is never kept at all: server/db-errors.ts.)
 */
function safeMessage(sqlstate: string, message: string): string {
  if (!sqlstate.startsWith('22') || !message.includes('"')) return message
  const head = message.slice(0, message.indexOf('"')).replace(/[:\s]+$/, '')
  if (head.length >= 12) return head
  const type = /\bfor type ([a-z ]+(?:\(\d+(?:,\d+)?\))?)$/i.exec(message)?.[1]
  return `value refused${type ? ` for type ${type}` : ''}`
}
function refusal(e: ServerError): DbStatementError {
  return new DbStatementError({ sqlstate: e.code, message: safeMessage(e.code, e.message), severity: e.severity ?? null, constraint: e.constraint ?? null, table: e.table ?? null, column: e.column ?? null })
}
/** A session the server ended for being idle or too long in a transaction is the server's answer, not an outage. */
const isLimit = (e: unknown): e is ServerError => isServer(e) && (e.code === '25P03' || e.code === '25P04')
function lostError(conn: Conn, e: unknown): Error {
  if (isLimit(e)) return refusal(e)
  return new DbUnreachable('lost', `The ${conn.role} connection to the database ended: ${textOf(e)}`, isServer(e) ? e.code : null)
}
/** What a failure on the READ connection means: the pin turned a misclassified write into a refusal that says so (M1). */
function readRefusal(e: ServerError): Error {
  if (e.code === '42501') return new DbStatementRefused('read-role-denied', 'The read role has no privilege for this statement (it can only SELECT): a write that was taken for a read, or a table it was not granted. It changed nothing.')
  if (e.code === '25006') return new DbStatementRefused('misclassified-write', 'A statement that was taken for a read tried to change data on the read-only connection; it changed nothing.')
  return refusal(e)
}

const stateOf = (c: Conn): number => (closing ? STATE.closed : !c.tried ? STATE.starting : c.client ? STATE.up : STATE.down)
function publish(): void {
  const w = stateOf(write), r = stateOf(read)
  const message = [write, read].filter((c) => !c.client && c.tried).map((c) => `${c.role}: ${c.lastError}`).join('; ')
  Atomics.store(view, SLOT.write, w)
  Atomics.store(view, SLOT.read, r)
  Atomics.notify(view, SLOT.write)
  Atomics.notify(view, SLOT.read)
  const note: StatusNote = { id: 0, write: w, read: r, message }
  port.postMessage(note)
}

/** One query in a flight: text alone is the simple protocol; `values` (even empty) is Parse, Bind and Execute. */
interface Q { text: string; values?: (string | Buffer | null)[] }
type Settled = PromiseSettledResult<RawResult | RawResult[]>
/** Writes every query at once and gathers every answer. The client is in pipeline mode: nothing waits for the one before. */
function send(client: Client, qs: Q[]): Promise<Settled[]> {
  return Promise.allSettled(qs.map((q) => client.query(q.values ? { text: q.text, values: q.values, rowMode: 'array', queryMode: 'extended' } : { text: q.text, rowMode: 'array' })))
}
const failure = (r: Settled | undefined): unknown => (r && r.status === 'rejected' ? r.reason : null)
const single = (r: Settled | undefined): RawResult | null => (r && r.status === 'fulfilled' ? (Array.isArray(r.value) ? r.value[r.value.length - 1] ?? null : r.value) : null)
async function one(client: Client, text: string): Promise<RawResult> {
  const r = await client.query({ text, rowMode: 'array' })
  const last = Array.isArray(r) ? r[r.length - 1] : r
  if (!last) throw new DbEngineFault('no-result', `no result for: ${text}`)
  return last
}

async function open(conn: Conn): Promise<void> {
  const tls = target.ssl
  const login = conn.role === 'read' && target.read ? target.read : target
  const client = new pg.Client({
    host: target.host, port: target.port, user: login.user, password: () => login.password, database: target.database,
    // the server's certificate is always verified against the given authority: rejectUnauthorized is never false here; TLS 1.3 at least (ADR-6 A7)
    ssl: tls === false ? false : { ca: tls.ca, ...(tls.cert ? { cert: tls.cert } : {}), ...(tls.key ? { key: tls.key } : {}), ...(tls.servername ? { servername: tls.servername } : {}), rejectUnauthorized: true, minVersion: 'TLSv1.3' },
    application_name: `${target.application}-${conn.role}`, client_encoding: 'UTF8', options: startupOptions(limits, conn.role),
    connectionTimeoutMillis: limits.connectMs, keepAlive: true, keepAliveInitialDelayMillis: limits.keepAliveIdleMs,
    pipeline: true, types: { getTypeParser: () => (value: string): string => value },
  })
  let failed: unknown = null
  // a Client with no 'error' listener would throw into this thread when its socket fails
  client.on('error', (e: unknown) => { failed ??= e; lost(conn, client, e) })
  client.on('end', () => lost(conn, client, failed ?? new DbUnreachable('lost', 'the server closed the connection')))
  try {
    await client.connect()
    const info = (await one(client, `SELECT current_setting('server_version_num'), current_setting('server_encoding'), pg_is_in_recovery(), pg_backend_pid()`)).rows[0] ?? []
    const version = Number(info[0])
    checkServerVersion(version)
    if (info[1] !== 'UTF8') throw new DbEngineFault('encoding', `the database's encoding is ${String(info[1])}, not UTF8`)
    if (info[2] !== 'f') throw new DbEngineFault('standby', 'the server is a standby in recovery: no connection of the engine may point at a replica')
    if (conn.role === 'read' && target.read) {
      const powers = (await one(client, 'SELECT rolsuper::text, rolcreatedb::text, rolcreaterole::text FROM pg_roles WHERE rolname = current_user')).rows[0] ?? []
      if (powers.some((p) => p === 'true')) throw new DbEngineFault('read-role', `The read role ${login.user} is a superuser or can create databases or roles: the read role must be able to SELECT and do nothing else.`)
    }
    // LOWER() on this database must fold ASCII only, as SQLite's does (the call sites that relied on COLLATE NOCASE and LIKE are written with it): PostgreSQL's
    // lower() "follows the rules of the database's locale" (functions-string, PostgreSQL 17), and the locale is fixed when the database is made; the C locale is the one with no case rules beyond ASCII's
    const locale = (await one(client, `SELECT datlocprovider, datcollate, datctype FROM pg_database WHERE datname = current_database()`)).rows[0] ?? []
    if (locale[0] !== 'c' || locale[1] !== 'C' || locale[2] !== 'C') throw new DbEngineFault('locale', `the database's locale is not C (provider ${String(locale[0])}, LC_COLLATE ${String(locale[1])}, LC_CTYPE ${String(locale[2])}): LOWER(), the "C" ordering the move's digests compare and the case rules the call sites were written for need CREATE DATABASE ... LC_COLLATE 'C' LC_CTYPE 'C' (docs/handoff/r17/pg-readings.md)`)
    const want = expectedSettings(limits, conn.role)
    const have = new Map((await one(client, `SELECT name, setting FROM pg_settings WHERE name IN (${Object.keys(want).map((n) => `'${n}'`).join(', ')})`)).rows.map((r) => [String(r[0]), String(r[1])]))
    for (const [name, value] of Object.entries(want)) if (have.get(name) !== value) throw new DbEngineFault('settings', `the session's ${name} is ${have.get(name) ?? 'not set'}, not ${value}: the connection was not given the engine's settings (a pooler or a role default in the way?)`)
    if (failed) throw failed
    serverVersionNum = version
    conn.pid = Number(info[3])
    conn.client = client
  } catch (e) {
    failed ??= e
    try { client.connection.stream.destroy() } catch { /* never connected */ }
    throw new DbUnreachable('connect', `Cannot open the ${conn.role} connection to ${target.host}:${target.port}/${target.database}: ${textOf(e)}`, isServer(e) ? e.code : null)
  }
}

/** A connection ended. Whatever ran on it is over; a transaction open on it was rolled back by the server. */
function lost(conn: Conn, client: Client, e: unknown): void {
  if (conn.client !== client) return
  conn.client = null
  conn.lastError = textOf(e)
  if (conn === write && tx.open && !tx.lost) { tx.lost = true; tx.cause = e }
  try { client.connection.stream.destroy() } catch { /* already closed */ }
  publish()
  reconnect(conn, 0)
}
function reconnect(conn: Conn, afterMs: number): void {
  if (closing || conn.timer || conn.client) return
  conn.timer = setTimeout(() => {
    conn.timer = null
    if (closing || conn.client) return
    open(conn).then(() => { conn.retryMs = limits.reconnectMinMs; conn.tried = true; publish() }, (e: unknown) => {
      conn.lastError = textOf(e)
      conn.tried = true
      publish()
      const pause = conn.retryMs
      conn.retryMs = Math.min(conn.retryMs * 2, limits.reconnectMaxMs)
      reconnect(conn, pause)
    })
  }, afterMs)
}
function usable(conn: Conn): Client {
  if (!conn.client) throw new DbUnreachable('down', `The ${conn.role} connection to the database is not up (${conn.lastError}); it is being re-opened.`)
  return conn.client
}
/** Called when an answer shows the connection is gone before its own events have said so. */
function drop(conn: Conn, e: unknown): void { if (conn.client) lost(conn, conn.client, e) }

// ------------------------------------------------------------------------------------------------ the transaction's owner

/**
 * Forgets the transaction on the write connection, and ends it on the server if the server still has one open. Used when the
 * caller no longer has the transaction (it moved on, or its ROLLBACK could not be posted), and for ROLLBACK itself.
 */
async function reset(): Promise<void> {
  tx.open = false; tx.lost = false; tx.cause = null; tx.id = 0; tx.locked = false
  const client = write.client
  if (client && client.getTransactionStatus() !== 'I') {
    const [answer] = await send(client, [{ text: 'ROLLBACK' }])
    const failed = failure(answer)
    if (failed && !isRefusal(failed)) drop(write, failed)
  }
}
/** Before any request but ROLLBACK: a transaction open here that the caller does not name is not the caller's any more. */
async function reconcile(q: Request): Promise<void> {
  if (q.op === 'rollback' || q.op === 'close' || q.op === 'ping') return
  if (tx.open && (q.op === 'begin' || q.tx !== tx.id)) await reset()
}

// ------------------------------------------------------------------------------------------------ parameters and values

/** The type the server infers for each parameter of a statement, by the statement's text. Emptied after any DDL. */
const paramTypes = new Map<string, number[]>()
/** Whether a result column, by its table's OID and its number there, is a named amount column. Emptied after any DDL. */
const bigAmounts = new Map<string, boolean>()
let probes = 0
function forget(): void { paramTypes.clear(); bigAmounts.clear(); hiddenRowids.clear() }

/**
 * Asks the server what type it gives each parameter, without running the statement. Three statements, each sent ALONE by the
 * extended protocol (which refuses a text of several statements): PREPARE name AS <the caller's text>, a read of
 * pg_prepared_statements, DEALLOCATE. The caller's text is never part of a text that holds another statement. Inside db.tx
 * they run in a savepoint of their own, so a statement that cannot be prepared leaves the transaction usable.
 */
async function inferParamTypes(conn: Conn, client: Client, text: string, inTx: boolean): Promise<number[]> {
  const known = paramTypes.get(text)
  if (known) return known
  const name = `qed_probe_${++probes}`
  const steps: Q[] = [
    { text: `PREPARE ${name} AS ${text}`, values: [] },
    { text: 'SELECT parameter_types::oid[]::text FROM pg_prepared_statements WHERE name = $1', values: [name] },
    { text: `DEALLOCATE ${name}`, values: [] },
  ]
  const settled = await send(client, inTx ? [{ text: 'SAVEPOINT qed_probe' }, ...steps, { text: 'RELEASE SAVEPOINT qed_probe' }] : steps)
  const at = inTx ? 1 : 0
  const prepare = settled[at], listing = settled[at + 1]
  const sessionGone = settled.map(failure).find((e) => e && !isRefusal(e))
  if (sessionGone) { if (inTx) { tx.lost = true; tx.cause = sessionGone } drop(conn, sessionGone); throw lostError(conn, sessionGone) }
  const prepareFailure = failure(prepare)
  if (prepareFailure) {
    if (inTx) await recover(client, 'qed_probe')
    throw isRefusal(prepareFailure) ? (conn.role === 'read' ? readRefusal(prepareFailure) : refusal(prepareFailure)) : new DbEngineFault('describe', `the parameters could not be described: ${textOf(prepareFailure)}`)
  }
  const listed = single(listing)?.rows[0]?.[0]
  if (typeof listed !== 'string') throw new DbEngineFault('describe', `the server did not describe the parameters of: ${text.slice(0, 80)}`)
  const types = listed === '{}' ? [] : listed.slice(1, -1).split(',').map(Number)
  if (paramTypes.size >= 5000) paramTypes.clear()
  paramTypes.set(text, types)
  return types
}

/** After a statement failed inside a savepoint: back to the savepoint, and the transaction is usable again. */
async function recover(client: Client, savepoint: string): Promise<void> {
  const settled = await send(client, [{ text: `ROLLBACK TO SAVEPOINT ${savepoint}` }, { text: `RELEASE SAVEPOINT ${savepoint}` }])
  const failed = settled.map(failure).find((e) => e)
  if (!failed) return
  tx.lost = true; tx.cause = failed
  if (!isRefusal(failed)) drop(write, failed)
  throw lostError(write, failed)
}

/** Whether a result column is a named amount column. A view or a materialised view has no single origin the two engines agree on: refused. */
async function isBigAmount(client: Client, tableID: number, columnID: number): Promise<boolean> {
  if (!Number.isInteger(tableID) || !Number.isInteger(columnID) || tableID <= 0 || columnID <= 0) return false
  const key = `${tableID}:${columnID}`
  const known = bigAmounts.get(key)
  if (known !== undefined) return known
  let row: (string | null)[] | undefined
  try { row = (await one(client, `SELECT c.relname, a.attname, c.relkind FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid = a.attrelid WHERE a.attrelid = ${tableID} AND a.attnum = ${columnID}`)).rows[0] }
  catch (e) { throw isRefusal(e) ? refusal(e) : new DbUnreachable('lost', `The connection to the database ended while a column was being looked up: ${textOf(e)}`, isServer(e) ? e.code : null) }
  if (row && (row[2] === 'v' || row[2] === 'm')) throw new DbValueRefused('exact-view', `The exact reader does not read through a view (${String(row[0])}): which table a column came from is not the same on both engines. Read the table.`)
  const answer = !!row && (BIG_AMOUNT_COLUMNS[String(row[0])] ?? []).includes(String(row[1]))
  bigAmounts.set(key, answer)
  return answer
}

/** Whether a result column is the identity column `rowid` that the generated schema gives a table SQLite orders by its implicit rowid (server/pg-schema.ts). */
const hiddenRowids = new Map<string, boolean>()
async function isHiddenRowid(client: Client, tableID: number, columnID: number): Promise<boolean> {
  if (!Number.isInteger(tableID) || !Number.isInteger(columnID) || tableID <= 0 || columnID <= 0) return false
  const key = `${tableID}:${columnID}`
  const known = hiddenRowids.get(key)
  if (known !== undefined) return known
  let row: (string | null)[] | undefined
  try { row = (await one(client, `SELECT a.attname, a.attidentity FROM pg_catalog.pg_attribute a WHERE a.attrelid = ${tableID} AND a.attnum = ${columnID}`)).rows[0] }
  catch (e) { throw isRefusal(e) ? refusal(e) : new DbUnreachable('lost', `The connection to the database ended while a column was being looked up: ${textOf(e)}`, isServer(e) ? e.code : null) }
  const answer = !!row && row[0] === 'rowid' && row[1] === 'a'
  hiddenRowids.set(key, answer)
  return answer
}
/**
 * SQLite never shows a table's implicit rowid in `SELECT *`. The generated schema gives the tables the call sites order by it a column of that name, and
 * `*` would carry it: so a rowid column is left out of the result unless the statement asks for it by name, in its select list or RETURNING (a mention after
 * ORDER BY is not asking for it).
 */
function asksForRowid(text: string): boolean { return /\browid\b(?!\s+AS\b)/i.test(text.split(/\bORDER\s+BY\b/i)[0]!) }   // `rowid AS n` names another column: the star's own rowid still stays out

async function decode(client: Client, r: RawResult, exact: boolean, connection: 'read' | 'write', locked: boolean, pid: number, text = ''): Promise<StatementResult> {
  const keep: number[] = []
  const hide = !asksForRowid(text)
  for (let i = 0; i < r.fields.length; i++) {
    const f = r.fields[i]!
    if (hide && f.name === 'rowid' && await isHiddenRowid(client, f.tableID, f.columnID)) continue
    keep.push(i)
  }
  const columns = keep.map((i) => r.fields[i]!.name)
  const info: { name: string; bigAmount: boolean }[] = []
  for (const i of keep) { const f = r.fields[i]!; info.push({ name: f.name, bigAmount: exact && f.dataTypeID === OID.int8 ? await isBigAmount(client, f.tableID, f.columnID) : false }) }
  const rows: DbValue[][] = r.rows.map((raw) => keep.map((i, k) => (raw[i] === null ? null : decodeValue(raw[i]!, r.fields[i]!.dataTypeID, info[k]!, exact))))
  return { columns, rows, changes: r.rowCount ?? 0, connection, locked, pid }
}

// ------------------------------------------------------------------------------------------------ requests

/** ROLLBACK on a connection that is open and in a transaction; a connection that has gone has rolled back by itself. */
async function rollbackNow(conn: Conn, client: Client): Promise<void> {
  const [answer] = await send(client, [{ text: 'ROLLBACK' }])
  const failed = failure(answer)
  if (failed && !isRefusal(failed)) drop(conn, failed)
}
const timedOut = (what: string): DbUnreachable => new DbUnreachable('timeout', `${what}: it was rolled back and nothing was committed.`)

/**
 * A write outside db.tx: BEGIN, the writer lock, `work` and a check of the lock, written together; `finish` (the decoding,
 * which may ask the catalogue a question) while the transaction is still open; then the deadline, the claim of the commit
 * gate, and COMMIT. Whatever refuses or runs out before COMMIT is rolled back and committed nothing.
 */
async function ownTransaction<T>(q: Request, client: Client, work: Q, finish: (raw: RawResult | null, lockHeld: boolean) => Promise<T>): Promise<T> {
  const settled = await send(client, [{ text: BEGIN }, { text: LOCK }, work, { text: LOCK_HELD }])
  const first = settled.map(failure).find((e) => e)
  if (first) {
    const sessionGone = settled.map(failure).find((e) => e && !isRefusal(e))
    if (sessionGone) { drop(write, sessionGone); throw lostError(write, sessionGone) }
    await rollbackNow(write, client)   // the failed transaction is still open on the server until it is ended
    throw refusal(settled.map(failure).find(isRefusal)!)
  }
  let value: T
  try { value = await finish(single(settled[2]), single(settled[3])?.rows[0]?.[0] === '1') }
  catch (e) { if (write.client === client) await rollbackNow(write, client); throw e }
  if (performance.now() > startBy(q)) { await rollbackNow(write, client); throw timedOut('The call ran past the time it had to start COMMIT') }
  if (!claimCommit(view)) { await rollbackNow(write, client); throw timedOut('The caller had given up before COMMIT') }
  const [answer] = await send(client, [{ text: 'COMMIT' }])
  const done = single(answer), failed = failure(answer)
  if (done) {
    commitAnswered(view)
    if (done.command === 'COMMIT') return value
    throw new DbEngineFault('commit-answer', `COMMIT was answered ${String(done.command)}`)
  }
  if (isRefusal(failed)) { commitAnswered(view); throw refusal(failed) }   // the server refused the commit: rolled back
  drop(write, failed)
  if (isLimit(failed)) { commitAnswered(view); throw refusal(failed) }   // the server had ended the session before it read COMMIT
  throw new DbCommitUnknown('lost', `The connection to the database ended after COMMIT was sent, before its answer: the outcome is unknown (${textOf(failed)}).`)
}

/** `works` inside the open transaction, in a savepoint of their own: a refusal leaves the transaction as it was before them. Returns the answers to `works`. */
async function inTransaction(client: Client, works: Q[]): Promise<Settled[]> {
  const settled = await send(client, [{ text: 'SAVEPOINT qed_stmt' }, ...works, { text: 'RELEASE SAVEPOINT qed_stmt' }])
  const inner = settled.slice(1, 1 + works.length)
  if (single(settled[0]) && single(settled[settled.length - 1]) && inner.every((r) => single(r))) return inner
  const sessionGone = settled.map(failure).find((e) => e && !isRefusal(e))
  if (sessionGone) { tx.lost = true; tx.cause = sessionGone; drop(write, sessionGone); throw lostError(write, sessionGone) }
  const savepointRefused = failure(settled[0])
  if (isRefusal(savepointRefused)) { tx.lost = true; tx.cause = savepointRefused; throw refusal(savepointRefused) }
  await recover(client, 'qed_stmt')
  const refused = settled.map(failure).find((e) => e)
  throw isRefusal(refused) ? refusal(refused) : new DbEngineFault('statement', `a statement failed with no reason: ${textOf(refused)}`)
}

function lostTransaction(): Error {
  const e = tx.cause
  if (isRefusal(e) || isLimit(e)) return refusal(e)
  return new DbUnreachable('lost', `The transaction was lost with its connection${e ? `: ${textOf(e)}` : ''}. The server rolled it back.`, isServer(e) ? e.code : null)
}
function openTransaction(): Client {
  if (!tx.open) throw new DbUnreachable('lost', 'The transaction is not open here any more: its connection was lost and the server rolled it back.')
  if (tx.lost) throw lostTransaction()
  return usable(write)
}

/** A statement's own queries: the statement, or (a proven read that wants one row) a cursor read to its first row and closed. */
function queries(text: string, values: (string | Buffer | null)[], one: boolean): { qs: Q[]; at: number } {
  if (!one) return { qs: [{ text, values }], at: 0 }
  return { qs: [{ text: `DECLARE qed_one NO SCROLL CURSOR FOR ${text}`, values }, { text: 'FETCH 1 FROM qed_one' }, { text: 'CLOSE qed_one' }], at: 1 }
}

async function describe(q: Extract<Request, { op: 'describe' }>): Promise<number[]> {
  const conn = q.route === 'read' ? read : write
  const client = q.route === 'tx' ? openTransaction() : usable(conn)
  return inferParamTypes(conn, client, q.text, q.route === 'tx')
}

async function statement(q: Extract<Request, { op: 'statement' }>): Promise<StatementResult> {
  const conn = q.route === 'read' ? read : write
  const client = q.route === 'tx' ? openTransaction() : usable(conn)
  let values: (string | Buffer | null)[] = []
  if (q.params.length) {
    const types = q.types ?? await inferParamTypes(conn, client, q.text, q.route === 'tx')
    if (types.length !== q.params.length) throw new DbValueRefused('parameter-count', `The statement has ${types.length} parameter${types.length === 1 ? '' : 's'} and ${q.params.length} ${q.params.length === 1 ? 'value was' : 'values were'} bound.`)
    values = q.params.map((v, i) => encodeParam(v, types[i]!, i + 1))
  }
  const work = queries(q.text, values, q.one === true && q.route !== 'auto')
  let result: StatementResult
  if (q.route === 'auto') {
    result = await ownTransaction(q, client, work.qs[0]!, (raw, held) => decode(client, raw!, q.exact, 'write', held, write.pid, q.text))
  } else if (q.route === 'tx') {
    const answers = await inTransaction(client, work.qs)
    result = await decode(client, single(answers[work.at])!, q.exact, 'write', tx.locked, write.pid, q.text)
  } else {
    // a proven read, on the read connection, outside a transaction; a cursor is read inside a short read-only one
    const cursor = work.qs.length > 1
    const settled = await send(client, cursor ? [{ text: BEGIN_READ }, ...work.qs, { text: 'COMMIT' }] : work.qs)
    const raw = single(settled[cursor ? 1 + work.at : 0]), failed = settled.map(failure).find((e) => e)
    if (!raw || failed) {
      if (isRefusal(failed)) throw readRefusal(failed)
      drop(read, failed); throw lostError(read, failed)
    }
    result = await decode(client, raw, q.exact, 'read', false, read.pid, q.text)
  }
  if (DDL.has(q.head)) forget()
  return result
}

async function script(q: Extract<Request, { op: 'script' }>): Promise<void> {
  const work: Q = { text: q.text }
  try {
    if (q.route === 'tx') await inTransaction(openTransaction(), [work])
    else await ownTransaction(q, usable(write), work, async () => undefined)
  } finally { forget() }
}

/** A database-level command that PostgreSQL refuses inside a transaction (CREATE DATABASE): alone, with no lock. */
async function maintenance(text: string): Promise<void> {
  const client = usable(write)
  const [answer] = await send(client, [{ text }])
  const failed = failure(answer)
  if (!failed) return
  if (isRefusal(failed)) throw refusal(failed)
  drop(write, failed); throw lostError(write, failed)
}

async function begin(q: Extract<Request, { op: 'begin' }>): Promise<void> {
  const client = usable(write)
  const settled = await send(client, [{ text: BEGIN }, { text: LOCK }, { text: LOCK_HELD }])
  const failed = settled.map(failure).find((e) => e)
  if (!failed) { tx.open = true; tx.lost = false; tx.cause = null; tx.id = q.tx; tx.locked = single(settled[2])?.rows[0]?.[0] === '1'; return }
  const sessionGone = settled.map(failure).find((e) => e && !isRefusal(e))
  if (sessionGone) { drop(write, sessionGone); throw lostError(write, sessionGone) }
  await rollbackNow(write, client)
  throw refusal(settled.map(failure).find(isRefusal)!)   // the lock was not won within lock_timeout: 'busy'
}

async function commit(q: Extract<Request, { op: 'commit' }>): Promise<void> {
  const client = openTransaction()
  if (performance.now() > startBy(q)) { await reset(); throw timedOut('The call ran past the time it had to start COMMIT') }
  if (!claimCommit(view)) { await reset(); throw timedOut('The caller had given up before COMMIT') }
  const [answer] = await send(client, [{ text: 'COMMIT' }])
  tx.open = false; tx.id = 0
  const done = single(answer), failed = failure(answer)
  if (done) {
    commitAnswered(view)
    if (done.command === 'COMMIT') return
    throw new DbStatementError({ sqlstate: '40000', message: 'The transaction was rolled back instead of committed: it had failed before COMMIT.' })
  }
  if (isRefusal(failed)) { commitAnswered(view); throw refusal(failed) }   // the server refused the commit: rolled back
  drop(write, failed)
  // 25P03: the server had ended the session for sitting idle in the transaction, so it never read this COMMIT
  if (isServer(failed) && failed.code === '25P03') { commitAnswered(view); throw refusal(failed) }
  throw new DbCommitUnknown('lost', `The connection to the database ended after COMMIT was sent, before its answer: the outcome is unknown (${textOf(failed)}).`)
}

async function savepoint(q: Extract<Request, { op: 'savepoint' | 'release' | 'rollback-to' }>): Promise<void> {
  if (!/^sp\d{1,4}$/.test(q.name)) throw new DbEngineFault('savepoint-name', `not a savepoint name of db.tx: ${q.name}`)
  const client = openTransaction()
  const qs: Q[] = q.op === 'savepoint' ? [{ text: `SAVEPOINT ${q.name}` }] : q.op === 'release' ? [{ text: `RELEASE SAVEPOINT ${q.name}` }] : [{ text: `ROLLBACK TO SAVEPOINT ${q.name}` }, { text: `RELEASE SAVEPOINT ${q.name}` }]
  const settled = await send(client, qs)
  const failed = settled.map(failure).find((e) => e)
  if (!failed) return
  tx.lost = true; tx.cause = failed
  if (!isRefusal(failed)) drop(write, failed)
  throw lostError(write, failed)
}

async function ping(): Promise<Pids> {
  await Promise.all([one(usable(write), 'SELECT 1'), one(usable(read), 'SELECT 1')])
  return { read: read.pid, write: write.pid, serverVersionNum }
}

async function close(): Promise<void> {
  closing = true
  for (const c of [write, read]) {
    if (c.timer) { clearTimeout(c.timer); c.timer = null }
    const client = c.client
    c.client = null
    if (client) await Promise.race([client.end().catch(() => {}), new Promise((r) => setTimeout(r, 500))])
  }
  publish()
}

async function handle(q: Request): Promise<Reply> {
  try {
    await reconcile(q)
    switch (q.op) {
      case 'statement': return { id: q.id, ok: true, result: await statement(q) }
      case 'describe': return { id: q.id, ok: true, types: await describe(q) }
      case 'script': await script(q); return { id: q.id, ok: true }
      case 'maintenance': await maintenance(q.text); return { id: q.id, ok: true }
      case 'begin': await begin(q); return { id: q.id, ok: true }
      case 'commit': await commit(q); return { id: q.id, ok: true }
      case 'rollback': await reset(); return { id: q.id, ok: true }
      case 'savepoint': case 'release': case 'rollback-to': await savepoint(q); return { id: q.id, ok: true }
      case 'ping': return { id: q.id, ok: true, pids: await ping() }
      case 'close': await close(); return { id: q.id, ok: true }
    }
  } catch (e) {
    return { id: q.id, ok: false, error: toWire(e) }
  }
}

/** One request at a time, in the order they came. The reply is posted first and the sleeper woken second. */
let chain: Promise<void> = Promise.resolve()
/** When each request's COMMIT must have started by, on this thread's monotonic clock: its budget from the moment it arrived (pg-wire.ts). */
const arrived = new WeakMap<Request, number>()
const startBy = (q: Request): number => arrived.get(q) ?? -Infinity
parentPort!.on('message', (q: Request) => {
  arrived.set(q, performance.now() + q.budgetMs)
  chain = chain.then(async () => {
    const reply = await handle(q)
    port.postMessage(reply)
    Atomics.add(view, SLOT.reply, 1)
    Atomics.notify(view, SLOT.reply)
    if (q.op === 'close') { port.close(); parentPort!.close() }
  })
})

/** If this thread stops by an error of its own, the sleeper is told at once instead of waiting out its limit. */
process.on('uncaughtException', (e) => {
  const note: StatusNote = { id: 0, write: STATE.down, read: STATE.down, message: `the worker stopped: ${textOf(e)}` }
  port.postMessage(note)
  Atomics.store(view, SLOT.write, STATE.down)
  Atomics.store(view, SLOT.read, STATE.down)
  Atomics.store(view, SLOT.dead, 1)
  Atomics.add(view, SLOT.reply, 1)
  Atomics.notify(view, SLOT.reply)
  process.exit(1)
})

void Promise.allSettled([open(write), open(read)]).then((results) => {
  results.forEach((r, i) => {
    const conn = i === 0 ? write : read
    conn.tried = true
    if (r.status === 'rejected') { conn.lastError = textOf(r.reason); reconnect(conn, conn.retryMs) }
  })
  publish()
})
