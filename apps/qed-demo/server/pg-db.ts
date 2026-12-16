/**
 * PgDb: the database port on PostgreSQL (R17, ADR-4 decisions 1 to 4 and 6, as amended). The same seven synchronous
 * methods as SqliteDb (server/core.ts), over the blocking bridge (server/pg-bridge.ts).
 *
 * What it adds to a statement before the worker sees it:
 *   - `?` is numbered (server/db-sql.ts numberPlaceholders);
 *   - get and all are classified: a statement PROVEN read-only, outside a transaction, runs on the read connection with no
 *     lock; everything else is a write. run and exec are writes whatever their text says (decision 4);
 *   - every write holds the installation's one writer lock: inside db.tx the lock is taken when the transaction opens (as
 *     BEGIN IMMEDIATE takes SQLite's), and outside it the statement runs in a transaction of its own that takes it. So
 *     ids and sequence numbers are handed out in commit order, as they are under SQLite's single writer;
 *   - reads inside a transaction use the write connection, and see what the transaction has written.
 *
 * tx and keep are SqliteDb's, line for line: the same savepoint names, the same replay of kept writes after a rollback.
 *
 * Differences from SQLite that a caller can meet, each refused loudly rather than papered over (stage 2 reads every site):
 * a script given to exec outside a transaction is one transaction here (all or nothing), where SQLite commits statement
 * by statement; several statements in one get, all or run are refused, where SQLite runs the first and drops the rest;
 * binding fewer values than a statement has parameters is refused, where SQLite binds NULL for the missing ones.
 */
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import type { Row } from './core.ts'
import { DbEngineOnly, DbStatementRefused, DbUnreachable, DbValueRefused } from './db-errors.ts'
import { checkLimits, PG_LIMITS, type PgLimits } from './db-limits.ts'
import type { Db } from './db-port.ts'
import { classifyStatement, numberPlaceholders, refuseCompound, splitStatements, tokenize, writeCheck } from './db-sql.ts'
import { type BridgeState, PgBridge } from './pg-bridge.ts'
import type { PgConnect, PgTls, Pids, Route, StatementResult } from './pg-wire.ts'

export type { PgConnect, PgTls } from './pg-wire.ts'

const LOOPBACK_NAME = /^(?:localhost|::1|\[::1\])$/i
/**
 * Plaintext (ssl false) is for this computer only (m2): the password and every value cross the connection as they are. Any
 * other host needs TLS, whose certificate the engine always verifies.
 */
export function assertPlaintextIsLocal(host: string, ssl: false | PgTls): void {
  if (ssl !== false) return
  const octets = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (LOOPBACK_NAME.test(host) || (octets && octets.slice(1).every((o) => Number(o) <= 255))) return
  throw new DbValueRefused('plaintext-remote', `A connection to ${host} would send the password and every value unencrypted: plaintext is for this computer only. Give the connection a certificate authority (ssl).`)
}

const excerpt = (sql: string): string => { const s = sql.replace(/\s+/g, ' ').trim(); return s.length > 120 ? `${s.slice(0, 120)}…` : s }
/** Bytes are sent as their own exact copy: a view's whole underlying buffer is never posted with it. */
const sendable = (v: unknown): unknown => (ArrayBuffer.isView(v) ? new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) as ArrayBuffer) : v)

export class PgDb implements Db {
  readonly path: string
  readonly limits: PgLimits
  private readonly bridge: PgBridge
  private depth = 0
  private kept: { depth: number; fn: () => void }[] = []
  /** The bridge worker that holds the open transaction: a transaction does not outlive it. */
  private txGeneration = 0
  /** The caller's number for the transaction it has open (0 for none): every request carries it, so the worker can tell when one was abandoned. */
  private txId = 0
  private txCounter = 0
  /** What the server inferred for each statement's parameters: asked once, in a call of its own, never inside a deadline. */
  private readonly described = new Map<string, number[]>()
  /** For tests and diagnosis: how the last statement ran, and how many rows came back. */
  lastRoute: { connection: 'read' | 'write'; locked: boolean; pid: number; rows: number } | null = null

  /** Starts connecting and returns at once. A call made before both connections are up fails at once (DbUnreachable); openPg waits for them, within the limits. */
  constructor(target: PgConnect, limits: Partial<PgLimits> = {}) {
    assertPlaintextIsLocal(target.host, target.ssl)
    this.limits = checkLimits({ ...PG_LIMITS, ...limits })
    this.path = `postgres://${target.user}@${target.host}:${target.port}/${target.database}`
    this.bridge = new PgBridge(target, this.limits)
  }

  get raw(): DatabaseSync { throw new DbEngineOnly('db.raw is SQLite\'s own handle: the Postgres engine has none. Use the port\'s methods.') }
  get inTransaction(): boolean { return this.depth > 0 }
  /** 'up', or why not: for the wiring that answers 503 while the database cannot be reached (A1). Never blocks. */
  get state(): BridgeState { return this.bridge.state }
  get unreachableReason(): string { return this.bridge.reason }
  /** Waits on the calling thread until the connections are up, at most `ms`: for start-up and tests, never for a request. */
  waitUntilUp(ms?: number): void { this.bridge.waitUntilUp(ms) }
  /** Both connections answer; returns their backend process ids and the server's version number. */
  ping(): Pids { return this.bridge.call({ op: 'ping' }, 'ping').pids! }

  private inTx(): boolean {
    if (this.depth === 0) return false
    if (this.bridge.generation !== this.txGeneration) throw new DbUnreachable('lost', 'The transaction was lost with its connection: the database bridge was restarted. The server rolled it back.')
    return true
  }

  private statement(sql: string, params: readonly unknown[], head: string, route: Route, exact: boolean, one = false): StatementResult {
    const { text, count } = numberPlaceholders(sql)
    if (params.length !== count) throw new DbValueRefused('parameter-count', `The statement has ${count} parameter${count === 1 ? '' : 's'} and ${params.length} ${params.length === 1 ? 'value was' : 'values were'} bound. Statement: ${excerpt(sql)}`)
    // the parameters' types come from a call of their own, so that asking is never part of the statement's deadline (M3)
    let types = count ? this.described.get(text) : undefined
    if (count && !types) {
      types = this.bridge.call({ op: 'describe', route, text }, `describe: ${excerpt(sql)}`, undefined, this.depth > 0 ? this.txId : 0).types!
      if (this.described.size >= 5_000) this.described.clear()
      this.described.set(text, types)
    }
    const result = this.bridge.call({ op: 'statement', route, text, params: params.map(sendable), head, exact, ...(types ? { types } : {}), ...(one ? { one } : {}) }, excerpt(sql), undefined, this.depth > 0 ? this.txId : 0).result!
    this.lastRoute = { connection: result.connection, locked: result.locked, pid: result.pid, rows: result.rows.length }
    if (['CREATE', 'ALTER', 'DROP', 'TRUNCATE', 'COMMENT', 'GRANT', 'REVOKE'].includes(head)) this.described.clear()
    return result
  }
  private rows<T>(sql: string, params: readonly unknown[], exact: boolean, one = false): T[] {
    if (exact) refuseCompound(sql)
    const c = classifyStatement(sql)
    const r = this.statement(sql, params, c.head, this.inTx() ? 'tx' : c.kind === 'read' ? 'read' : 'auto', exact, one && c.kind === 'read')
    const names = r.columns
    if (exact && new Set(names).size !== names.length) throw new DbValueRefused('duplicate-column', `Two result columns have the same name: the exact reader cannot tell them apart. Statement: ${excerpt(sql)}`)
    return r.rows.map((values) => {
      // a row has no prototype and its keys are in column order, as node:sqlite's rows are
      const row = Object.create(null) as Record<string, unknown>
      for (let i = 0; i < names.length; i++) row[names[i]!] = values[i]
      return row as T
    })
  }

  run(sql: string, ...params: SQLInputValue[]): { changes: number } {
    const head = writeCheck(sql)
    return { changes: this.statement(sql, params, head, this.inTx() ? 'tx' : 'auto', false).changes }
  }
  /** The first row; a proven read asks the server for one row only, not for all of them (m5). */
  get<T = Row>(sql: string, ...params: SQLInputValue[]): T | undefined { return this.rows<T>(sql, params, false, true)[0] }
  all<T = Row>(sql: string, ...params: SQLInputValue[]): T[] { return this.rows<T>(sql, params, false) }
  /** all(), with the named amount columns (BIG_AMOUNT_COLUMNS) as bigint: amendment A2. See server/db-exact.ts. */
  exactAll<T = Row>(sql: string, ...params: SQLInputValue[]): T[] { return this.rows<T>(sql, params, true) }

  exec(sql: string): void {
    if (splitStatements(sql).length === 0) return
    this.bridge.call({ op: 'script', route: this.inTx() ? 'tx' : 'auto', text: sql }, excerpt(sql), undefined, this.depth > 0 ? this.txId : 0)
  }

  /**
   * A database-level command that PostgreSQL refuses inside a transaction: CREATE, ALTER or DROP DATABASE, and nothing
   * else. It runs alone, outside the writer lock, which guards a database's rows and not the list of databases.
   */
  maintenance(sql: string): void {
    const words = tokenize(sql).filter((t) => t.kind !== 'space')
    const [first, second] = [words[0], words[1]]
    if (first?.kind !== 'word' || second?.kind !== 'word' || !/^(create|alter|drop)$/i.test(first.text) || !/^database$/i.test(second.text) || words.some((t) => t.kind === 'semi' || t.kind === 'comment' || t.kind === 'param')) {
      throw new DbStatementRefused('not-maintenance', `Only CREATE, ALTER or DROP DATABASE, alone, may run outside the writer lock. Statement: ${excerpt(sql)}`)
    }
    if (this.depth > 0) throw new DbStatementRefused('not-maintenance', 'A database-level command cannot run inside db.tx.')
    this.bridge.call({ op: 'maintenance', text: sql }, excerpt(sql), this.limits.statementTimeoutMs + this.limits.waitSlackMs)
  }

  /** See SqliteDb.keep (server/core.ts): the same contract. */
  keep(fn: () => void): void {
    fn()
    if (this.depth > 0) this.kept.push({ depth: this.depth, fn })
  }
  private replayKept(level: number): void {
    const lost = this.kept.filter((k) => k.depth > level)
    if (!lost.length) return
    this.kept = this.kept.filter((k) => k.depth <= level)
    for (const k of lost) {
      try {
        if (level === 0) this.tx(k.fn)
        else { k.fn(); this.kept.push({ depth: level, fn: k.fn }) }
      } catch { /* the store refused the count too (it cannot be reached): the request has failed, and says so */ }
    }
  }

  /** Run fn in one write transaction, which holds the writer lock from its first moment. Nested calls join it through savepoints. */
  tx<T>(fn: () => T): T {
    const id = this.txId
    if (this.inTx()) {
      const level = this.depth, sp = `sp${level}`
      this.bridge.call({ op: 'savepoint', name: sp }, `SAVEPOINT ${sp}`, undefined, id)
      this.depth = level + 1
      try { const r = fn(); this.inTx(); this.bridge.call({ op: 'release', name: sp }, `RELEASE ${sp}`, undefined, id); return r }
      catch (e) { this.inTx(); this.bridge.call({ op: 'rollback-to', name: sp }, `ROLLBACK TO ${sp}`, undefined, id); this.depth = level; this.replayKept(level); throw e }
      finally { this.depth = level }
    }
    const mine = this.txId = ++this.txCounter
    this.bridge.call({ op: 'begin' }, 'BEGIN', undefined, mine)
    this.txGeneration = this.bridge.generation
    this.depth = 1
    try { const r = fn(); this.inTx(); this.bridge.call({ op: 'commit' }, 'COMMIT', undefined, mine); this.depth = 0; this.txId = 0; this.kept = []; return r }
    catch (e) {
      // ROLLBACK is always posted when there is a worker to post it to; a worker that never gets it rolls back by itself at its next request (M4)
      try { if (this.bridge.generation === this.txGeneration) this.bridge.call({ op: 'rollback' }, 'ROLLBACK', undefined, mine) } catch { /* the connection is gone, and the server rolled the transaction back */ }
      this.depth = 0; this.txId = 0; this.replayKept(0); throw e
    }
    finally { this.depth = 0; this.txId = 0 }
  }

  close(): void { this.bridge.close() }
}

/** Opens the engine and waits, within the limits, until both connections are up. Throws DbUnreachable if they are not. */
export function openPg(target: PgConnect, limits: Partial<PgLimits> = {}): PgDb {
  const db = new PgDb(target, limits)
  try { db.waitUntilUp() } catch (e) { db.close(); throw e }
  return db
}
