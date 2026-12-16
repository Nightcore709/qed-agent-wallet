/**
 * Two small durable-file tools for state that must survive a crash and a second process (R17 identity lane): a write that is never in place (a temp file in the same folder,
 * flushed, then renamed over the target, mode 0600 on every write), and a lock file so that one writer at a time changes a file across processes. A lock whose holder has died, or
 * that is older than `staleMs`, is taken over. Nothing here knows what the files hold.
 */
import { closeSync, fsyncSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'

let seq = 0
/** Replace `path` with `text` atomically, mode 0600. A failed write leaves the old file and no temp file. */
export function writeAtomic(path: string, text: string): void {
  const body = String(text) // before any file exists: a value that cannot be written leaves nothing behind
  const tmp = `${path}.${process.pid}.${++seq}.tmp`
  try {
    writeFileSync(tmp, body, { mode: 0o600 })
    const fd = openSync(tmp, 'r'); try { fsyncSync(fd) } finally { closeSync(fd) }
    renameSync(tmp, path)
  } catch (e) { try { unlinkSync(tmp) } catch { /* nothing to remove */ } throw e }
}

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' } }
const nap = (ms: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) }

/**
 * Run `fn` holding the lock `<path>.lock`; throws "busy" when another live writer holds it past `waitMs`.
 *
 * A lock whose holder is dead or too old is taken over, and only ONE process may do that: the takeover itself is serialised by a second lock file (`<path>.lock.takeover`,
 * made with "wx"), and under it the lock is read again and removed only if it is still the stale one that was seen. Without that, two processes that both saw the same
 * stale lock could each remove it, and the second would remove the first one's fresh lock, so that both hold it. A lock file whose content cannot be read yet is only the
 * holder's write in progress, and is given two seconds before it counts as torn. A lock is released only by its own holder.
 */
export function withFileLock<T>(path: string, fn: () => T, o: { waitMs?: number; staleMs?: number } = {}): T {
  const lock = `${path}.lock`, gate = `${lock}.takeover`, deadline = Date.now() + (o.waitMs ?? 2000), stale = o.staleMs ?? 30_000
  const mine = JSON.stringify({ pid: process.pid, at: Date.now(), n: ++seq })
  const isStale = (): boolean | 'gone' => {
    let text: string
    try { text = readFileSync(lock, 'utf8') } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'gone' : false }
    try {
      const h = JSON.parse(text) as { pid?: unknown; at?: unknown }
      return typeof h.pid !== 'number' || !alive(h.pid) || typeof h.at !== 'number' || Date.now() - h.at > stale
    } catch { try { return Date.now() - statSync(lock).mtimeMs > 2000 } catch { return 'gone' } } // torn: only if it has stayed so
  }
  for (;;) {
    try { const fd = openSync(lock, 'wx', 0o600); try { writeFileSync(fd, mine) } finally { closeSync(fd) }; break } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      if (isStale() === true) {
        let g = -1
        try { g = openSync(gate, 'wx', 0o600) } catch (e2) {
          if ((e2 as NodeJS.ErrnoException).code !== 'EEXIST') throw e2
          try { if (Date.now() - statSync(gate).mtimeMs > 10_000) unlinkSync(gate) } catch { /* released meanwhile */ } // a takeover that died holding the gate
        }
        if (g >= 0) {
          try { if (isStale() === true) { try { unlinkSync(lock) } catch { /* gone already */ } } } finally { closeSync(g); try { unlinkSync(gate) } catch { /* gone already */ } }
          continue
        }
      }
      if (Date.now() >= deadline) throw new Error('The file is busy: another writer holds its lock.')
      nap(10)
    }
  }
  try { return fn() } finally {
    try { if (readFileSync(lock, 'utf8') === mine) unlinkSync(lock) } catch { /* already gone or taken over */ }
  }
}
