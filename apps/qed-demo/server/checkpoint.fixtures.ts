/**
 * For the checkpoint tests (ADR-6 decision 9): a writer of the database file, which is what the checkpoints guard
 * against. It drops the receipts' append-only triggers, changes rows, and has the schema put the triggers back, so that
 * nothing in the database itself shows it. Through the shared database layer (server/core.ts), as the other tests that
 * drop these triggers do. Never used by the product.
 */
import type { SQLInputValue } from 'node:sqlite'
import { Db, openDb } from './core.ts'

export interface Writer { run(sql: string, ...p: SQLInputValue[]): void; all<T>(sql: string, ...p: SQLInputValue[]): T[]; get<T>(sql: string, ...p: SQLInputValue[]): T | undefined }
export function asWriter(path: string, fn: (d: Writer) => void): void {
  const d = new Db(path)
  try {
    d.exec('DROP TRIGGER IF EXISTS receipts_no_update; DROP TRIGGER IF EXISTS receipts_no_delete')
    fn({ run: (sql, ...p) => { d.run(sql, ...p) }, all: <T>(sql: string, ...p: SQLInputValue[]) => d.all(sql, ...p) as T[], get: <T>(sql: string, ...p: SQLInputValue[]) => d.get(sql, ...p) as T | undefined })
  } finally { d.close() }
  openDb(path).close() // the schema's own CREATE TRIGGER IF NOT EXISTS puts both back
}
