/**
 * The supervisor's check that QED's own books keep up with the record of movements (R17 LEDGER lane, ADR-2 amendment A5).
 *
 *   node scripts/house-books-lag.ts [--db <database>] [--limit-s <seconds>]
 *
 * The engine builds the house books (server/house-books.ts); this check is run by the supervisor (scripts/deploy/supervise.ts,
 * once a minute), not by the engine, so the alarm is heard when the engine is stopped, fenced by another engine, or in its
 * storage-fault state. It reads the register and the projection's cursor, opens the incident `house-books-lag` when the
 * books are more than the limit behind or stopped on a step they cannot post, and resolves it when they have caught up. It
 * migrates nothing and writes nothing else.
 *
 * Exit 0: within the limit. 1: behind or stopped (one JSON line says how far). 2: the database could not be read.
 */
import { existsSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { Db, loadConfig } from '../server/core.ts'
import { checkHouseLag, HOUSE_LAG_LIMIT_MS } from '../server/house-books.ts'

const { values: v } = parseArgs({ options: { db: { type: 'string' }, 'limit-s': { type: 'string' } } })
const path = v.db ?? loadConfig().dbPath
const limitMs = v['limit-s'] !== undefined ? Number(v['limit-s']) * 1000 : HOUSE_LAG_LIMIT_MS
const line = (level: 'info' | 'error', msg: string, fields: Record<string, unknown> = {}): void => { process.stdout.write(`${JSON.stringify({ svc: 'house-books', level, msg, ...fields })}\n`) }

if (!existsSync(path) || !Number.isFinite(limitMs) || limitMs < 0) { line('error', 'no database to check, or a limit that is not a number of seconds', { path }); process.exit(2) }
let db: Db | null = null
try {
  db = new Db(path) // no migration: the API and the engine own the schema
  try { db.get('SELECT ord FROM house_cursor WHERE id = 1') } catch { line('info', 'this database has no register yet'); process.exit(0) }
  const l = checkHouseLag(db, Date.now(), limitMs)
  line(l.alarm ? 'error' : 'info', l.alarm ? 'QED\'s own books are behind the record of movements' : 'QED\'s own books are up to date with the record of movements', { behind: l.behind, lagSeconds: Math.round(l.lagMs / 1000), stalled: l.stalled })
  process.exitCode = l.alarm ? 1 : 0
} catch (e) {
  line('error', 'the lag check could not read the database', { reason: e instanceof Error ? e.message : String(e) })
  process.exitCode = 2
} finally { db?.close() }
