/** The newest backup's time, and the status file the supervisor keeps of it for the service (server/metrics.ts). No imports beyond node's own: the supervisor loads this. */
import { chmodSync, existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** The newest backup's snapshot time, from its manifest (`snapshotAtMs`), else the file's own time. Null when there is none. */
export function newestBackupMs(backupDir: string | null | undefined): number | null {
  if (!backupDir || !existsSync(backupDir)) return null
  let best: number | null = null
  for (const f of readdirSync(backupDir)) {
    if (!f.endsWith('.manifest.json')) continue
    let ms: number | null = null
    try { const m = JSON.parse(readFileSync(join(backupDir, f), 'utf8')) as { snapshotAtMs?: number }; if (typeof m.snapshotAtMs === 'number') ms = m.snapshotAtMs } catch { /* fall back to the file time */ }
    if (ms === null) { try { ms = statSync(join(backupDir, f)).mtimeMs } catch { continue } }
    if (best === null || ms > best) best = ms
  }
  return best
}

/** What the supervisor writes after every backup, and at start: the newest snapshot's time, atomically, readable by the service's group. */
export function writeBackupStatus(file: string, backupDir: string, now: number = Date.now()): void {
  const tmp = `${file}.${process.pid}.partial`
  writeFileSync(tmp, JSON.stringify({ newestSnapshotAtMs: newestBackupMs(backupDir), writtenAt: now }), { mode: 0o640 })
  chmodSync(tmp, 0o640) // the supervisor runs under umask 077: the mode above would have been 0600, unreadable by the API's group
  renameSync(tmp, file)
}

