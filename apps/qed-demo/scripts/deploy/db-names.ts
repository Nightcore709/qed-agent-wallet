/** The database's file names beside it, and the check that none is a link. No imports beyond node's: the supervisor and its test load this. */
import { lstatSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

/** Suffixes of every file the services make beside the database. The list ends with the outbox worker's lock (`<db>.outbox-lock`). */
export const DB_SUFFIXES = ['', '-wal', '-shm', '-journal', '.engine-lock', '.engine-lock-journal', '.outbox-lock-journal', '.outbox-lock'] as const
export const dbNames = (dbPath: string): string[] => DB_SUFFIXES.map((x) => basename(dbPath) + x)
/** A link anywhere among the database's names stops the start (R15): the API's user may make names in that folder. */
export function plantedLinks(dbPath: string, lstat: typeof lstatSync = lstatSync): string[] {
  const found: string[] = []
  for (const n of dbNames(dbPath)) {
    const p = join(dirname(dbPath), n)
    try { if (lstat(p).isSymbolicLink()) found.push(`${p} (a symbolic link with a database's name)`) } catch { /* absent */ }
  }
  return found
}
