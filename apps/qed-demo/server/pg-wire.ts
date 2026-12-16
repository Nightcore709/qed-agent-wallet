/**
 * What passes between the calling thread (server/pg-bridge.ts) and the Postgres engine's worker thread
 * (server/pg-worker.ts): the shared buffer's slots, the requests and the replies. Types and constants only.
 */
import type { MessagePort } from 'node:worker_threads'
import type { ErrorWire } from './db-errors.ts'
import type { PgLimits } from './db-limits.ts'
import type { DbValue } from './db-values.ts'

/** Slots of the shared Int32Array. The worker writes them; the calling thread waits on `reply` and reads the rest. */
export const SLOT = {
  /** Raised by one after every reply is posted: what the calling thread sleeps on. */
  reply: 0,
  /** Whether the WRITE connection is up (STATE). Per connection: a lost read connection must not stop a transaction on the write one. */
  write: 1,
  /** The commit gate of the request in flight (GATE): see claimCommit and abandonRequest. */
  gate: 2,
  /** 1 once the worker has stopped by itself (an error of its own): the calling thread stops waiting at once. */
  dead: 3,
  /** Whether the READ connection is up (STATE). */
  read: 4,
} as const
export const SLOTS = 8
export const STATE = { starting: 0, up: 1, down: 2, closed: 3 } as const

/**
 * The commit gate (M2). One request is in flight at a time. Before it is posted the calling thread opens the gate. The worker
 * CLAIMS the gate before it sends COMMIT, and the calling thread ABANDONS it when its wait runs out. Whichever comes first
 * wins, by compare-and-swap, so the two can never disagree about whether a COMMIT may have been sent:
 *   claimed first     the COMMIT may be on the wire: a missing answer is an unknown outcome (DbCommitUnknown);
 *   abandoned first   the worker's claim fails, it sends no COMMIT and rolls back: nothing is committed (DbUnreachable).
 */
export const GATE = { open: 0, claimed: 1, abandoned: 2, done: 3 } as const
export const openGate = (view: Int32Array): void => { Atomics.store(view, SLOT.gate, GATE.open) }
/** The worker: may it send COMMIT? True once, and only if the caller has not given up. */
export const claimCommit = (view: Int32Array): boolean => Atomics.compareExchange(view, SLOT.gate, GATE.open, GATE.claimed) === GATE.open
/** The worker: COMMIT was answered, whichever way (the reply follows). */
export const commitAnswered = (view: Int32Array): void => { Atomics.store(view, SLOT.gate, GATE.done) }
/** The calling thread: gives up. What it learns is what to call the missing answer. */
export function abandonRequest(view: Int32Array): 'abandoned' | 'claimed' | 'done' {
  const was = Atomics.compareExchange(view, SLOT.gate, GATE.open, GATE.abandoned)
  return was === GATE.claimed ? 'claimed' : was === GATE.done ? 'done' : 'abandoned'
}

/** TLS for the connection. The server's certificate is always verified against `ca`: there is no way to switch that off. */
export interface PgTls { ca: string; cert?: string; key?: string; servername?: string }
export interface PgConnect {
  host: string
  port: number
  user: string
  password: string
  database: string
  ssl: false | PgTls
  /** The role the READ connection logs in as: one that can only SELECT (server/db-limits.ts READ_ROLE_SQL). Without it the read connection uses `user`, which is only for a development server. */
  read?: { user: string; password: string }
  /** application_name, with '-read' or '-write' added, as pg_stat_activity will show it. */
  application: string
}
export interface WorkerData { view: Int32Array; port: MessagePort; connect: PgConnect; limits: PgLimits }

/**
 * Where a statement runs.
 *   read   proven read-only, outside a transaction: the read connection, no lock.
 *   auto   a write outside db.tx: the write connection, in a transaction of its own that holds the writer lock.
 *   tx     anything inside db.tx: the write connection, inside the open transaction, in a savepoint of its own.
 */
export type Route = 'read' | 'auto' | 'tx'

export type RequestBody =
  /** `types`: the parameters' types from a describe call (a statement without them is described by the worker itself); `one`: a proven read that wants a single row. */
  | { op: 'statement'; route: Route; text: string; params: unknown[]; head: string; exact: boolean; types?: number[]; one?: boolean }
  /** What the server infers for each parameter of a statement: a call of its own, so that it is never part of a deadline. */
  | { op: 'describe'; route: Route; text: string }
  | { op: 'script'; route: 'auto' | 'tx'; text: string }
  | { op: 'maintenance'; text: string }
  | { op: 'begin' } | { op: 'commit' } | { op: 'rollback' } | { op: 'ping' } | { op: 'close' }
  | { op: 'savepoint' | 'release' | 'rollback-to'; name: string }
/**
 * `tx`: the transaction the caller believes is open (0 when none). A worker that holds a transaction the caller no longer
 * has rolls it back itself before it does anything else, so a ROLLBACK that could not be delivered never leaves the
 * writer lock held (M4). `budgetMs`: the milliseconds within which the worker may START a COMMIT, counted on the worker's own monotonic
 * clock from the moment it receives the request. R17 PG5: it was an epoch deadline taken from the caller's Date.now and read on the
 * worker's, so a caller whose clock is held still (a test of the day's start) or a wall clock that steps made a COMMIT in time look late.
 */
export type Request = RequestBody & { id: number; tx: number; budgetMs: number }

export interface StatementResult {
  columns: string[]
  rows: DbValue[][]
  changes: number
  /** For tests and diagnosis: which connection served it, whether the writer lock was held, and the backend's pid. */
  connection: 'read' | 'write'
  /** Whether the writer lock was HELD when the statement ran (asked of the server, not inferred from the route). */
  locked: boolean
  pid: number
}
export interface Pids { read: number; write: number; serverVersionNum: number }

export type Reply =
  | { id: number; ok: true; result?: StatementResult; pids?: Pids; types?: number[] }
  | { id: number; ok: false; error: ErrorWire }
/** Sent without being asked, whenever the state changes: `id` 0 marks it as not a reply. */
export interface StatusNote { id: 0; write: number; read: number; message: string }
