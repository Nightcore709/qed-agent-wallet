/**
 * Every limit of the Postgres engine, stated in one place (R17, ADR-4 decision 2 as amended by A1 and A5).
 *
 * Two layers, and the order between them matters:
 *
 *   1. The SERVER's limits, set on every connection when it opens and read back before the connection is used. They are
 *      the ones that normally act: the server ends the statement or the session itself, the outcome is known (nothing was
 *      committed), and a frozen process cannot hold the installation's writer lock for long.
 *        lock_timeout                          a statement waits this long for a lock (the writer lock included), as
 *                                              SQLite's busy_timeout = 8000 does today, then fails as 'busy'
 *        statement_timeout                     one statement, waits included
 *        idle_in_transaction_session_timeout   a transaction left open with nothing running: the session is ended
 *        transaction_timeout                   a whole transaction (PostgreSQL 17 and later): the session is ended
 *      PostgreSQL ignores the longer of two timeouts when transaction_timeout is the shorter or equal one, so they are
 *      kept in this order: lock < statement < transaction, and idle-in-transaction < transaction.
 *
 *   2. The CALLING THREAD's wait for the bridge's answer: transaction_timeout plus slack. One call is: BEGIN, the writer
 *      lock, the statement (all three together can never outlast transaction_timeout: the server ends the transaction),
 *      then the worker's check of the caller's deadline, then COMMIT. The parameter probe is a call of its own. The
 *      deadline for STARTING a COMMIT is the wait less the slack (commitDeadlineMs): past it the worker rolls back and
 *      says "cannot reach the database", and a COMMIT it did start has the slack to be answered in. The wait only passes
 *      when the server could not answer at all (a dead network path, a frozen worker): then the outcome of a statement is
 *      "cannot reach the database", and of a COMMIT that was already claimed, "unknown" (server/db-errors.ts; the claim is
 *      a compare-and-swap in the shared buffer, server/pg-wire.ts).
 *
 * A5 asks that the API's transactions have a stated limit well under the readiness probe's 20 seconds, so that the
 * engine's heartbeat never waits behind one for longer: that limit is transactionTimeoutMs.
 */

import { DbEngineFault, DbUnreachable } from './db-errors.ts'

export interface PgLimits {
  /** lock_timeout, ms. */
  lockTimeoutMs: number
  /** statement_timeout, ms. */
  statementTimeoutMs: number
  /** idle_in_transaction_session_timeout, ms. */
  idleInTransactionMs: number
  /** transaction_timeout, ms: the server ends a whole transaction, lock wait and COMMIT included, past it. */
  transactionTimeoutMs: number
  /** The client's limit for opening one connection: TCP, TLS and authentication, ms. */
  connectMs: number
  /** TCP keepalive on every connection: idle time before the first probe, ms. */
  keepAliveIdleMs: number
  /** Added to the server's longest limit to make the calling thread's wait, ms. */
  waitSlackMs: number
  /** The worker's reconnection back-off: first and longest pause, ms. */
  reconnectMinMs: number
  reconnectMaxMs: number
}

export const PG_LIMITS: Readonly<PgLimits> = Object.freeze({
  lockTimeoutMs: 8_000,
  statementTimeoutMs: 9_000,
  idleInTransactionMs: 5_000,
  transactionTimeoutMs: 10_000,
  connectMs: 5_000,
  keepAliveIdleMs: 10_000,
  waitSlackMs: 2_000,
  reconnectMinMs: 250,
  reconnectMaxMs: 5_000,
})

/** Refuses a set of limits in which one would silence another, or which is not whole positive milliseconds. */
export function checkLimits(l: PgLimits): PgLimits {
  for (const [k, v] of Object.entries(l)) if (!Number.isSafeInteger(v) || v <= 0) throw new DbEngineFault('limits', `Database limit ${k} must be a whole number of milliseconds above zero; it is ${String(v)}.`)
  if (!(l.lockTimeoutMs < l.statementTimeoutMs)) throw new DbEngineFault('limits', 'Database limits: lock_timeout must be shorter than statement_timeout, or a lock wait is reported as a statement that ran too long.')
  if (!(l.statementTimeoutMs < l.transactionTimeoutMs)) throw new DbEngineFault('limits', 'Database limits: statement_timeout must be shorter than transaction_timeout, or PostgreSQL ignores it.')
  if (!(l.idleInTransactionMs < l.transactionTimeoutMs)) throw new DbEngineFault('limits', 'Database limits: idle_in_transaction_session_timeout must be shorter than transaction_timeout, or PostgreSQL ignores it.')
  if (!(l.reconnectMinMs <= l.reconnectMaxMs)) throw new DbEngineFault('limits', 'Database limits: the first reconnection pause must not be longer than the longest.')
  return l
}

/** The calling thread's limit for one exchange with the bridge: no statement and no transaction can outlive the server's own limit. */
export const waitLimitMs = (l: PgLimits): number => l.transactionTimeoutMs + l.waitSlackMs
/** The last moment, from the start of a call that waits `waitMs`, at which the worker may still START a COMMIT; the slack is its answer's time. */
export const commitDeadlineMs = (l: PgLimits, waitMs: number): number => Math.max(waitMs - l.waitSlackMs, Math.floor(waitMs / 2))
/** The calling thread's limit for the bridge to open its connections. */
export const openWaitMs = (l: PgLimits): number => l.connectMs + l.statementTimeoutMs + l.waitSlackMs

/**
 * Session settings the engine depends on, pinned on every connection whatever the server's or the role's defaults are:
 *   standard_conforming_strings   the tokenizer reads '...' with no backslash escape (server/db-sql.ts)
 *   bytea_output, extra_float_digits   the text the value contract decodes (server/db-values.ts)
 *   default_transaction_isolation   READ COMMITTED: under the writer lock each statement must see what the last writer
 *                                   committed. In REPEATABLE READ the snapshot would be taken before the lock was won.
 */
export const SESSION_PINS: Readonly<Record<string, string>> = Object.freeze({
  standard_conforming_strings: 'on',
  bytea_output: 'hex',
  extra_float_digits: '1',
  default_transaction_isolation: 'read committed',
})

export type Role = 'read' | 'write'
/**
 * The settings a connection must report (pg_settings.setting: timeouts in milliseconds) before it is used. The read connection is
 * pinned read-only by the server (M1): a statement that the classifier took for a read and was not fails there, and changes nothing.
 * transaction_timeout exists from PostgreSQL 17, which is required (M3, ADR-4 A9).
 */
export function expectedSettings(l: PgLimits, role: Role): Record<string, string> {
  return {
    ...SESSION_PINS,
    lock_timeout: String(l.lockTimeoutMs),
    statement_timeout: String(l.statementTimeoutMs),
    idle_in_transaction_session_timeout: String(l.idleInTransactionMs),
    transaction_timeout: String(l.transactionTimeoutMs),
    default_transaction_read_only: role === 'read' ? 'on' : 'off',
  }
}

/** The `options` start-up parameter: every setting above, for this connection's role. */
export function startupOptions(l: PgLimits, role: Role): string {
  return Object.entries(expectedSettings(l, role)).map(([k, v]) => `-c ${k}=${v.replace(/([\\ ])/g, '\\$1')}`).join(' ')
}

/**
 * Advisory lock keys, in the two-integer form (its key space does not overlap the one-bigint form). Advisory locks are
 * per database. 5326148 is 0x514544, "QED".
 *   WRITER_LOCK   the installation's one writer lock, transaction-scoped: every write holds it (decision 4).
 *   ENGINE_LOCK   reserved for the engine's exclusion, a session lock on its own direct connection (decision 5, ADR-0013);
 *                 nothing takes it in stage 1.
 */
export const WRITER_LOCK: readonly [number, number] = [5326148, 1]
export const ENGINE_LOCK: readonly [number, number] = [5326148, 2]

/** The oldest server the engine accepts: PostgreSQL 17, the first with transaction_timeout (ADR-4 A9; the review's M3). */
export const MIN_SERVER_VERSION_NUM = 170000
/** The server's version number (170012 is 17.12) as the words an operator reads. */
export function versionName(num: number): string {
  const major = Math.floor(num / 10000), minor = num % 10000
  return `PostgreSQL ${major}.${minor}`
}
/** Refuses a server older than 17 at connect, by name. */
export function checkServerVersion(num: number): void {
  if (!(num >= MIN_SERVER_VERSION_NUM)) throw new DbUnreachable('connect', `The server is ${versionName(num)}; PostgreSQL 17 or later is required (transaction_timeout, which the engine's limits rest on, starts there).`)
}

/**
 * The read role (round 3 of the review). The read connection pins default_transaction_read_only on, and the classifier refuses
 * what could turn that off from inside a statement; the role below is the last line, a login that has no privilege to write at
 * all, so that nothing a statement does can change data through it. For production the same text is run once, as the owner,
 * after the schema is made, with the role's own password (docs/handoff/r17/pg-readings.md, "The read role"). The name is the
 * default; the connection names its own.
 */
export const READ_ROLE = 'qed_read'
export const READ_ROLE_SQL = (role: string): string => `GRANT USAGE ON SCHEMA public TO ${role}; GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${role}; ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO ${role}`
