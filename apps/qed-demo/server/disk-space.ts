/**
 * Free space on a file system, and the low-disk warning (R17 hygiene). The public site's 5 GB volume filled on 30 Nov and was
 * at 196 MB free on 10 Dec, with nothing looking at it. Two readers share this file: the free-space check before every backup
 * (server/backup-guard.ts) and the engine's once-a-minute low-disk warning (DiskWatch below, `disk` in the operators' health).
 */
import { dirname, resolve } from 'node:path'
import { readSpace, type Space, type SpaceReader } from './space-reader.ts'
import type { Db } from './core.ts'
import { incidentOpen, openIncident, resolveIncident } from './incidents.ts'

export const MB = 1024 * 1024
/** Warn when free space is under this fraction of the file system, or under the floor below, whichever is higher. QED_LOW_DISK_PERCENT sets the fraction (1 to 90). */
export const LOW_DISK_FRACTION = 0.2
/** Warn when under this many bytes are free, however large the disk is. */
export const LOW_DISK_FLOOR_BYTES = 1024 * MB
/** The warning is written to the log and re-checked at most this often. */
export const LOW_DISK_EVERY_MS = 60_000
export const LOW_DISK_INCIDENT = 'disk-low'

export type { Space, SpaceReader } from './space-reader.ts'

export { readSpace, realSpace, setSpaceReader } from './space-reader.ts'

export function lowDiskFraction(env: Record<string, string | undefined> = process.env): number {
  const v = env.QED_LOW_DISK_PERCENT
  if (v === undefined || v === '') return LOW_DISK_FRACTION
  if (!/^\d{1,2}$/.test(v) || Number(v) < 1 || Number(v) > 90) throw new Error('QED_LOW_DISK_PERCENT must be a whole number from 1 to 90: the share of the disk that must stay free')
  return Number(v) / 100
}

export interface DiskStatus { freeMb: number; totalMb: number; freePercent: number; low: boolean; belowFraction: boolean; belowFloor: boolean }
/** The figures for one reading. `low` is true when free space is under the fraction or under the floor. */
export function diskStatus(space: Space, fraction = LOW_DISK_FRACTION, floorBytes = LOW_DISK_FLOOR_BYTES): DiskStatus {
  const belowFraction = space.totalBytes > 0 && space.freeBytes < space.totalBytes * fraction
  const belowFloor = space.freeBytes < floorBytes
  return { freeMb: Math.floor(space.freeBytes / MB), totalMb: Math.floor(space.totalBytes / MB), freePercent: space.totalBytes > 0 ? Math.round((1000 * space.freeBytes) / space.totalBytes) / 10 : 0, low: belowFraction || belowFloor, belowFraction, belowFloor }
}

/**
 * The engine's low-disk warning on the data folder's file system. `check(now)` reads at most once a minute; when the disk is low
 * it opens the incident `disk-low` (one open at a time) and writes one log line; when it is fine again the incident closes.
 * A failed read is not a warning (the disk may be fine); it is left to the storage-fault path, which already handles a full disk.
 */
export class DiskWatch {
  private lastAt = -Infinity
  private lastStatus: DiskStatus | null = null
  private readonly db: Db
  private readonly path: string
  private readonly read: SpaceReader
  private readonly log: (line: string) => void
  private readonly fraction: number
  private readonly floorBytes: number
  constructor(o: { db: Db; path: string; read?: SpaceReader; log?: (line: string) => void; fraction?: number; floorBytes?: number }) {
    this.db = o.db; this.path = o.path; this.read = o.read ?? readSpace; this.log = o.log ?? (() => {})
    this.fraction = o.fraction ?? LOW_DISK_FRACTION; this.floorBytes = o.floorBytes ?? LOW_DISK_FLOOR_BYTES
  }
  get status(): DiskStatus | null { return this.lastStatus }
  check(now: number): DiskStatus | null {
    if (now - this.lastAt < LOW_DISK_EVERY_MS) return this.lastStatus
    this.lastAt = now
    let st: DiskStatus
    try { st = diskStatus(this.read(this.path), this.fraction, this.floorBytes) } catch { return this.lastStatus }
    const was = this.lastStatus
    this.lastStatus = st
    if (st.low) {
      const why = st.belowFloor && st.belowFraction ? 'under both the share and the floor' : st.belowFloor ? `under the floor of ${Math.floor(this.floorBytes / MB)} MB` : `under ${Math.round(this.fraction * 100)}% of the disk`
      const detail = `${st.freeMb} MB free of ${st.totalMb} MB (${st.freePercent}%), ${why}`
      this.log(`low disk: ${detail}`)
      openIncident(this.db, now, { key: LOW_DISK_INCIDENT, source: 'disk', title: 'The disk QED keeps its records on is running low', detail })
    } else if (was?.low || (was === null && incidentOpen(this.db, LOW_DISK_INCIDENT))) { // a restarted engine closes what the one before it left open
      resolveIncident(this.db, now, LOW_DISK_INCIDENT, `Free space is back to ${st.freeMb} MB (${st.freePercent}%).`)
    }
    return st
  }
}

/** The operators' health figure: free space where the database lives, or null when it cannot be read (a failed read never fails the health answer). */
export function diskReading(dbPath: string, read: SpaceReader = readSpace): DiskStatus | null {
  try { return diskStatus(read(dirname(resolve(dbPath))), lowDiskFraction()) } catch { return null }
}
