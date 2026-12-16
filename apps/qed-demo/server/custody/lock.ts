/**
 * A lease lock (R17 CUSTODY round 5), for the pin writer and a connection's rotation. NOT a process-id check: a process id can be reused, so "that process is gone" proves nothing.
 * The lock is a file made with O_EXCL; it is a LEASE: while the file is younger than the lease nobody takes it, whatever became of its holder; past the lease it is taken over by
 * RENAMING it away (an atomic step that only one contender wins) and then creating a fresh one with O_EXCL. The holder's random nonce is in the file, and `release` removes the file
 * only if it still holds that nonce, so a holder whose lease was taken over never deletes its successor's lock. Holders are short (a pin line, a token rotation: milliseconds).
 */
import { randomBytes } from 'node:crypto'
import { closeSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from 'node:fs'

export const LEASE_MS = 30_000
export function acquireLock(path: string, o: { leaseMs?: number; now?: () => number } = {}): { release(): void } | null {
  const lease = o.leaseMs ?? LEASE_MS, now = o.now ?? Date.now
  const nonce = randomBytes(12).toString('hex')
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = openSync(path, 'wx', 0o600)
      try { writeSync(fd, nonce) } finally { closeSync(fd) }
      return { release() { try { if (readFileSync(path, 'utf8') === nonce) unlinkSync(path) } catch { /* gone or taken over */ } } }
    } catch (e) {
      if ((e as { code?: string }).code !== 'EEXIST') return null
      let age: number
      try { age = now() - statSync(path).mtimeMs } catch { continue } // vanished between the two calls: try again
      if (age <= lease) return null
      const away = `${path}.stale-${nonce}`
      try { renameSync(path, away); unlinkSync(away) } catch { /* another contender won the rename */ }
    }
  }
  return null
}
