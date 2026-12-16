/**
 * The free-space check before a backup (R17 hygiene). A backup writes a snapshot of the database (VACUUM INTO, in the data
 * folder) and then the sealed copy (in the backup folder): about twice the size of the newest backup. The public site's volume
 * filled up on 30 Nov, and on 10 Dec it held 43 hourly backups with 196 MB free, the next one not fitting.
 *
 * Before a backup, on the file system of the backup folder (and of the snapshot's folder when that is another one): if free
 * space is under twice the newest backup plus BACKUP_MARGIN_BYTES, the backup is REFUSED with a plain reason, and the incident
 * `backup-space` is opened (one at a time); a later backup that succeeds closes it. Where retention is on, the old backups are
 * pruned first (the rule of server/backup-retention.ts, never the newest three, never a migration copy, a before-restore copy,
 * a damaged-* folder or a wallet-service archive) and the check is made once more. A refused backup stops nothing: this runs in
 * the backup's own process, which exits with the reason, and the supervisor logs it and goes on.
 */
import { existsSync, readdirSync, statSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import type { Db } from './core.ts'
import { incidentOpen, openIncident, resolveIncident } from './incidents.ts'
import { MB, readSpace, type SpaceReader } from './disk-space.ts'

/** Spare room beyond twice the larger of the newest backup and the database's live pages. QED_BACKUP_MARGIN_MB sets it. */
export const BACKUP_MARGIN_BYTES = 256 * MB
export function backupMarginBytes(env: Record<string, string | undefined> = process.env): number {
  const v = env.QED_BACKUP_MARGIN_MB
  if (v === undefined || v === '') return BACKUP_MARGIN_BYTES
  if (!/^\d{1,9}$/.test(v)) throw new Error('QED_BACKUP_MARGIN_MB must be a whole number of megabytes')
  return Number(v) * MB
}

/**
 * What a VACUUM INTO snapshot of the database takes: its live pages, (page_count - freelist_count) x page_size, not the file's size
 * (thinning leaves the file large on purpose, with free pages inside). 0 when it cannot be read.
 */
export function liveDbBytes(dbPath: string): number {
  if (!existsSync(dbPath)) return 0
  let d: DatabaseSync | null = null
  try {
    d = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 })
    const n = (sql: string): number => Number((d!.prepare(sql).get() as Record<string, number | bigint>)[sql.replace('PRAGMA ', '')])
    return Math.max(0, n('PRAGMA page_count') - n('PRAGMA freelist_count')) * n('PRAGMA page_size')
  } catch { try { return statSync(dbPath).size } catch { return 0 } } finally { try { d?.close() } catch { /* closed */ } }
}
export const BACKUP_SPACE_INCIDENT = 'backup-space'
const BACKUP_FILE = /^bk-\d{8}T\d{6}Z-[0-9a-f]{6}\.(qedbak|manifest\.json)$/

/** Refused for lack of space. */
export class SpaceRefused extends Error {
  readonly code = 'insufficient_space'
  constructor(message: string) { super(message); this.name = 'SpaceRefused' }
}

/** The size of the newest backup's files (the sealed file and its manifest). */
export function newestBackupBytes(backupDir: string, dbBytes: number): number {
  if (!existsSync(backupDir)) return dbBytes
  const ids = new Map<string, number>()
  for (const n of readdirSync(backupDir)) {
    if (!BACKUP_FILE.test(n)) continue
    try { ids.set(n.slice(0, 'bk-00000000T000000Z-abcdef'.length), (ids.get(n.slice(0, 'bk-00000000T000000Z-abcdef'.length)) ?? 0) + statSync(join(backupDir, n)).size) } catch { /* removed while reading */ }
  }
  const newest = [...ids.keys()].sort().at(-1) // ids sort by their time
  return newest ? ids.get(newest)! : dbBytes
}
/** What one backup takes: the larger of the newest backup and the live database (a restored or grown database is bigger than the last backup). */
export const sizeOfNext = (backupDir: string, dbBytes: number): number => Math.max(newestBackupBytes(backupDir, 0), dbBytes)

export interface SpaceCheck { ok: boolean; neededBytes: number; newestBytes: number; reason: string | null }

export function backupSpaceCheck(o: { backupDir: string; tempDir: string; dbBytes: number; read?: SpaceReader; marginBytes?: number }): SpaceCheck {
  const read = o.read ?? readSpace
  const newest = sizeOfNext(o.backupDir, o.dbBytes)
  const margin = o.marginBytes ?? BACKUP_MARGIN_BYTES
  const needed = 2 * newest + margin
  for (const folder of [...new Set([o.backupDir, o.tempDir])]) {
    const free = read(folder).freeBytes
    if (free < needed) {
      return { ok: false, neededBytes: needed, newestBytes: newest, reason: `Not enough free space for a backup: ${Math.floor(free / MB)} MB free where ${folder} is, ${Math.ceil(needed / MB)} MB needed (twice the larger of the newest backup and the live database, ${Math.ceil(newest / MB)} MB, and ${margin / MB} MB to spare). No backup was made and the services keep running.` }
    }
  }
  return { ok: true, neededBytes: needed, newestBytes: newest, reason: null }
}

export interface GuardOptions<T> {
  backupDir: string
  tempDir: string
  dbBytes: number
  read?: SpaceReader
  marginBytes?: number
  /** Retention is on (backup-retention.ts retentionOn): prune and try once more when the first check refuses. */
  retention: boolean
  prune: () => { deleted: number }
  create: () => T
  /** Where the incident is recorded; null when the database cannot be opened here (the refusal stands without it). */
  db: Db | null
  now: () => number
  log: (line: string) => void
}

export function guardedBackup<T>(o: GuardOptions<T>): T {
  let c = backupSpaceCheck(o)
  if (!c.ok && o.retention) {
    const r = o.prune()
    o.log(`not enough free space for a backup; retention pruned ${r.deleted} file${r.deleted === 1 ? '' : 's'}; checking again`)
    c = backupSpaceCheck(o)
  }
  if (!c.ok) {
    const reason = `${c.reason}${o.retention ? ' Retention had already removed what it may.' : ' Backup retention is off (QED_BACKUP_RETENTION=off, or a local installation): turn it on or free some space.'} Free space or remove older backups, then the next backup goes ahead.`
    if (o.db) openIncident(o.db, o.now(), { key: BACKUP_SPACE_INCIDENT, source: 'backup', title: 'A backup was refused: the disk is too full', detail: reason.slice(0, 400) })
    throw new SpaceRefused(reason)
  }
  const made = o.create()
  if (o.db && incidentOpen(o.db, BACKUP_SPACE_INCIDENT)) resolveIncident(o.db, o.now(), BACKUP_SPACE_INCIDENT, 'A backup was made: there is room again.')
  return made
}
