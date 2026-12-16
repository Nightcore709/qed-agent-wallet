/**
 * Typed database errors (R17, ADR-4 decision 2 as amended by A1). Later wiring must be able to tell three things apart
 * without reading a message:
 *
 *   DbUnreachable     the database cannot be reached (refused, timed out, connection lost, the bridge's worker gone, a
 *                     wait past its limit). A DEGRADED state: nothing was committed by the call that met it, the process
 *                     stays up, and the engine reconnects by itself.
 *   DbCommitUnknown   a COMMIT was sent and its answer never came. The outcome is unknown: the ONLY case in which the
 *                     process exits, so that every flow finds its own idempotent reference after the restart.
 *   DbStatementError  the database answered, and the answer was no (a constraint, a lock wait past its limit, bad SQL).
 *                     The statement did nothing; inside a transaction the transaction stays usable, as on SQLite.
 *
 * and two refusals made before anything is sent: DbStatementRefused (text the classifier or tokenizer will not guess at)
 * and DbValueRefused (a value outside the value contract, server/db-values.ts).
 *
 * Storage faults: PostgreSQL's error classes are mapped onto the two kinds server/incidents.ts acts on ('full', 'io'), so
 * "disk full" and "cannot write" still put the engine into its act-on-nothing state. Every DbError carries storageKind,
 * and its message is worded so that today's storageErrorKind() gives the same answer with no change to that file
 * (server/db-errors.test.ts holds the two equal).
 */

export type StorageKind = 'full' | 'io'

export class DbError extends Error {
  /** 'full' or 'io' when this is a storage fault of the kinds server/incidents.ts acts on; null otherwise. */
  readonly storageKind: StorageKind | null
  constructor(message: string, storageKind: StorageKind | null = null) {
    super(message)
    this.name = new.target.name
    this.storageKind = storageKind
  }
}

export type UnreachableReason =
  | 'connect'   // no connection could be made (refused, no route, the server not accepting, bad credentials or database)
  | 'lost'      // a connection that was up ended while it was in use
  | 'timeout'   // a wait passed its limit with no answer
  | 'worker'    // the bridge's worker thread is gone
  | 'down'      // known to be unreachable already: failed at once, nothing was sent
  | 'closed'    // close() was called
/** The database cannot be reached. A degraded state, not a crash (A1). Nothing was committed by the call that threw it. */
export class DbUnreachable extends DbError {
  readonly reason: UnreachableReason
  /** The server's SQLSTATE when the server itself said why (57P03 cannot_connect_now, 53300 too_many_connections, ...). */
  readonly sqlstate: string | null
  constructor(reason: UnreachableReason, message: string, sqlstate: string | null = null) {
    // a FATAL or PANIC that ended the session still says "disk full" or "cannot write" when that is what it was (m8)
    const storage = sqlstate ? pgStorageKind(sqlstate, message) : null
    super(storage ? `${message} [${STORAGE_LABEL[storage]}]` : message, storage)
    this.reason = reason
    this.sqlstate = sqlstate
  }
}

/** A COMMIT was sent and no answer arrived: committed or not, nobody here knows. The only case in which the process exits (A1). */
export class DbCommitUnknown extends DbError {
  readonly reason: 'lost' | 'timeout'
  constructor(reason: 'lost' | 'timeout', message: string) {
    super(message)
    this.reason = reason
  }
}

/** A fault of the engine itself, not of the database or of a value: a request that makes no sense to the worker, a state that cannot be. Never a plain Error. */
export class DbEngineFault extends DbError {
  readonly reason: string
  constructor(reason: string, message: string) {
    super(message)
    this.reason = reason
  }
}

/** Text the engine will not send because it cannot read it with certainty (A4), or because it would break what db.tx owns. */
export class DbStatementRefused extends DbError {
  readonly reason: string
  constructor(reason: string, message: string) {
    super(message)
    this.reason = reason
  }
}

/** A value outside the value contract: refused, never converted by guess. */
export class DbValueRefused extends DbError {
  readonly reason: string
  constructor(reason: string, message: string) {
    super(message)
    this.reason = reason
  }
}

/** A member only the other engine has (the SQLite handle on Postgres). */
export class DbEngineOnly extends DbError {}

export type StatementErrorKind = 'unique' | 'foreign-key' | 'not-null' | 'check' | 'trigger' | 'datatype' | 'busy' | 'limit' | 'syntax' | 'other'
export interface ServerErrorFields { sqlstate: string; message: string; severity?: string | null; detail?: string | null; constraint?: string | null; table?: string | null; column?: string | null }

/** The database answered no. `kind` is the same word on both engines for the same refusal (dbErrorKind below). */
export class DbStatementError extends DbError {
  readonly sqlstate: string
  readonly kind: StatementErrorKind
  readonly severity: string | null
  readonly detail: string | null
  readonly constraint: string | null
  readonly table: string | null
  readonly column: string | null
  constructor(f: ServerErrorFields) {
    const storage = pgStorageKind(f.sqlstate, f.message)
    super(storage ? `PostgreSQL ${f.sqlstate}: ${f.message} [${STORAGE_LABEL[storage]}]` : f.message, storage)
    this.sqlstate = f.sqlstate
    this.kind = pgStatementKind(f.sqlstate)
    this.severity = f.severity ?? null
    // the server's DETAIL carries the row's values ("Key (handle)=(...) already exists"); SQLite never had them, and a message may be logged
    this.detail = null
    this.constraint = f.constraint ?? null
    this.table = f.table ?? null
    this.column = f.column ?? null
  }
}

/** What is added to a storage fault's message. Each holds the words server/incidents.ts storageErrorKind() looks for. */
const STORAGE_LABEL: Record<StorageKind, string> = {
  full: 'no space left on the database\'s disk',
  io: 'cannot write: treated as a disk I/O error',
}

/**
 * PostgreSQL's error classes onto today's storage-fault kinds (PostgreSQL 17, Appendix A, "PostgreSQL Error Codes").
 *   full: 53100 disk_full.
 *   io:   58030 io_error, 58P01 undefined_file, XX001 data_corrupted, XX002 index_corrupted (the storage gave an error or
 *         wrong data), and 25006 read_only_sql_transaction (the server will not write: a standby, or a volume that went
 *         read-only), which is SQLite's SQLITE_READONLY case.
 * The server reports a file error by the operating system's error where it has no class of its own, so the two texts
 * that mean the same are read as well.
 */
export function pgStorageKind(sqlstate: string, message: string): StorageKind | null {
  if (sqlstate === '53100') return 'full'
  if (sqlstate === '58030' || sqlstate === '58P01' || sqlstate === 'XX001' || sqlstate === 'XX002' || sqlstate === '25006') return 'io'
  if (/no space left on device/i.test(message)) return 'full'
  if (/read-only file system|input\/output error/i.test(message)) return 'io'
  return null
}

function pgStatementKind(sqlstate: string): StatementErrorKind {
  switch (sqlstate) {
    case '23505': return 'unique'
    case '23503': return 'foreign-key'
    case '23502': return 'not-null'
    case '23514': return 'check'
    case 'P0001': return 'trigger'      // RAISE EXCEPTION: how the append-only rules refuse on Postgres
    case '55P03': return 'busy'         // lock_not_available: a lock wait passed lock_timeout
    case '57014': return 'limit'        // query_canceled: statement_timeout
    case '25P03': case '25P04': return 'limit' // the server ended an idle or over-long transaction
  }
  if (sqlstate.startsWith('22') || sqlstate === '42804' || sqlstate === '42846') return 'datatype'
  if (sqlstate === '42601') return 'syntax'
  return 'other'
}

/**
 * The same word for the same refusal on either engine, for code and tests that must not read an engine's message.
 * SQLite: the extended result code node:sqlite puts in `errcode` (https://sqlite.org/rescode.html). null: not a refusal
 * of these kinds (a programming error, say).
 */
export function dbErrorKind(e: unknown): StatementErrorKind | null {
  if (e instanceof DbStatementError) return e.kind
  const code = (e as { errcode?: unknown } | null)?.errcode
  if (typeof code !== 'number') return null
  switch (code) {
    case 2067: case 1555: case 2579: return 'unique'   // SQLITE_CONSTRAINT_UNIQUE, _PRIMARYKEY, _ROWID
    case 787: return 'foreign-key'                      // SQLITE_CONSTRAINT_FOREIGNKEY
    case 1299: return 'not-null'                        // SQLITE_CONSTRAINT_NOTNULL
    case 275: return 'check'                            // SQLITE_CONSTRAINT_CHECK
    case 1811: return 'trigger'                         // SQLITE_CONSTRAINT_TRIGGER: RAISE(ABORT, ...)
    case 3091: return 'datatype'                        // SQLITE_CONSTRAINT_DATATYPE: a STRICT table refused the type
  }
  const primary = code & 0xff
  if (primary === 5 || primary === 6) return 'busy'     // SQLITE_BUSY, SQLITE_LOCKED
  if (primary === 20) return 'datatype'                 // SQLITE_MISMATCH
  if (primary === 1) return 'syntax'                    // SQLITE_ERROR: bad SQL, a missing table or column
  return 'other'
}

/** What crosses the thread boundary for an error: plain data, rebuilt into the classes above on the calling thread. */
export type ErrorWire =
  | { type: 'unreachable'; reason: UnreachableReason; message: string; sqlstate: string | null }
  | { type: 'commit-unknown'; reason: 'lost' | 'timeout'; message: string }
  | { type: 'statement'; fields: ServerErrorFields }
  | { type: 'refused-statement'; reason: string; message: string }
  | { type: 'refused-value'; reason: string; message: string }
  | { type: 'range'; message: string }
  | { type: 'engine'; reason: string; message: string }

/** node:sqlite's own error for an INTEGER outside the safe range: the same class and code on Postgres. */
export function outOfRange(message: string): RangeError {
  return Object.assign(new RangeError(message), { code: 'ERR_OUT_OF_RANGE' })
}

export function fromWire(w: ErrorWire): Error {
  switch (w.type) {
    case 'unreachable': return new DbUnreachable(w.reason, w.message, w.sqlstate)
    case 'commit-unknown': return new DbCommitUnknown(w.reason, w.message)
    case 'statement': return new DbStatementError(w.fields)
    case 'refused-statement': return new DbStatementRefused(w.reason, w.message)
    case 'refused-value': return new DbValueRefused(w.reason, w.message)
    case 'range': return outOfRange(w.message)
    case 'engine': return new DbEngineFault(w.reason, w.message)
  }
}

export function toWire(e: unknown): ErrorWire {
  if (e instanceof DbUnreachable) return { type: 'unreachable', reason: e.reason, message: e.storageKind ? stripLabel(e.message, e.storageKind) : e.message, sqlstate: e.sqlstate }
  if (e instanceof DbEngineFault) return { type: 'engine', reason: e.reason, message: e.message }
  if (e instanceof DbCommitUnknown) return { type: 'commit-unknown', reason: e.reason, message: e.message }
  if (e instanceof DbStatementError) return { type: 'statement', fields: { sqlstate: e.sqlstate, message: rawMessage(e), severity: e.severity, detail: e.detail, constraint: e.constraint, table: e.table, column: e.column } }
  if (e instanceof DbStatementRefused) return { type: 'refused-statement', reason: e.reason, message: e.message }
  if (e instanceof DbValueRefused) return { type: 'refused-value', reason: e.reason, message: e.message }
  if (e instanceof RangeError && (e as { code?: unknown }).code === 'ERR_OUT_OF_RANGE') return { type: 'range', message: e.message }
  return { type: 'engine', reason: 'internal', message: e instanceof Error ? `${e.name}: ${e.message}` : String(e) }
}
const stripLabel = (message: string, kind: StorageKind): string => { const suffix = ` [${STORAGE_LABEL[kind]}]`; return message.endsWith(suffix) ? message.slice(0, message.length - suffix.length) : message }
/** The server's own message of a DbStatementError, without what the constructor adds for a storage fault. */
function rawMessage(e: DbStatementError): string {
  if (!e.storageKind) return e.message
  const prefix = `PostgreSQL ${e.sqlstate}: `, suffix = ` [${STORAGE_LABEL[e.storageKind]}]`
  return e.message.startsWith(prefix) && e.message.endsWith(suffix) ? e.message.slice(prefix.length, e.message.length - suffix.length) : e.message
}
