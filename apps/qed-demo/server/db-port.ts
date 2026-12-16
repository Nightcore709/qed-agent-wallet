/**
 * The database port (R17, ADR-4 decision 1; docs/handoff/r17/ADR-4-production-database.md): what every SQL call site is
 * handed. Two engines implement it. SqliteDb (server/core.ts) is the code QED has always run, unchanged: node:sqlite, one
 * file or one in-memory database. PgDb (server/pg-db.ts) is PostgreSQL behind the same synchronous methods.
 *
 * What a caller may rely on, on both engines (the value contract, decision 3 with amendment A2; server/db-values.ts and
 * server/db-value-contract.test.ts prove it type by type):
 *   - a 64-bit integer is a number inside the safe range and an ERR_OUT_OF_RANGE error outside it; the INTEGER copies
 *     of postings, balances and holds (BIG_AMOUNT_COLUMNS) are bigint when read through exactAll, and nowhere else;
 *   - an exact amount is canonical integer text; text is a string; a blob is a Uint8Array; NULL is null; a flag is the
 *     integer 0 or 1; a real number is a number; a row is an object with no prototype, its keys in column order.
 *
 * Transactions: tx(fn) takes the one writer lock at once (BEGIN IMMEDIATE on SQLite; on Postgres a transaction that
 * holds the installation's advisory lock) and nests through savepoints. A statement that fails inside a transaction
 * leaves the transaction usable, as on SQLite.
 */
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import type { Row } from './core.ts'

export interface Db {
  /**
   * SQLite's own handle, for the few places that need it (a VACUUM INTO in two tests). Only the SQLite engine has one:
   * the Postgres engine throws DbEngineOnly. A new use is a new SQLite-only construct (server/db-ratchet-constructs.test.ts).
   */
  readonly raw: DatabaseSync
  /** The file (or ':memory:') on SQLite; on Postgres a description of the connection with no secret in it. */
  readonly path: string
  run(sql: string, ...params: SQLInputValue[]): { changes: number }
  get<T = Row>(sql: string, ...params: SQLInputValue[]): T | undefined
  all<T = Row>(sql: string, ...params: SQLInputValue[]): T[]
  exec(sql: string): void
  /** Whether a transaction is open on this connection (a request's, or one a function opened). */
  readonly inTransaction: boolean
  /** A write that survives the rollback of the transaction it ran in (a rate limit's count): see SqliteDb.keep. */
  keep(fn: () => void): void
  /** Run fn in one write transaction. Nested calls join the outer transaction through savepoints. */
  tx<T>(fn: () => T): T
  close(): void
}

/**
 * The INTEGER columns that hold amounts above 2^53 by design (amendment A2): a copy of amount_text, up to 2^63 - 1, NULL
 * past 64 bits. A plain read of one above the safe range is an error on both engines; exactAll (server/db-values.ts)
 * reads them as bigint on both. Readers of money use amount_text.
 */
export const BIG_AMOUNT_COLUMNS: Readonly<Record<string, readonly string[]>> = { postings: ['amount'], balances: ['amount'], holds: ['amount'] }
