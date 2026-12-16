/**
 * Room to start (R17 hygiene, M1). The supervisor's wallet-service archive and the database's migration (with its sealed copy)
 * stop the start when the disk is full; that was the 30 Nov outage. Before each, free space is measured on every folder it writes
 * to. Short, and retention on: the backups are pruned and the check made again. Still short: the start stops (it never skips the
 * archive or the copy), and the reason names the disk, its free space and what is needed.
 */
import { spawn } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { SCHEMA_VERSION } from './core.ts'
import { liveDbBytes } from './backup-guard.ts'
import { MB, readSpace, type SpaceReader } from './disk-space.ts'

/** Spare room beyond what the step writes. */
export const START_MARGIN_BYTES = 64 * MB

export interface RoomOptions {
  /** What is about to be written: "the wallet-service archive", "the migration's sealed copy". */
  what: string
  folders: string[]
  neededBytes: number
  retention: boolean
  prune: () => { deleted: number }
  read?: SpaceReader
  log: (line: string) => void
}

function shortFolder(o: RoomOptions): { folder: string; freeBytes: number } | null {
  const read = o.read ?? readSpace
  for (const folder of o.folders) { const free = read(folder).freeBytes; if (free < o.neededBytes) return { folder, freeBytes: free } }
  return null
}

export function roomForStart(o: RoomOptions): { ok: boolean; reason?: string } {
  let s = shortFolder(o)
  if (s && o.retention) {
    const r = o.prune()
    o.log(`not enough room for ${o.what}; retention pruned ${r.deleted} file${r.deleted === 1 ? '' : 's'}; checking again`)
    s = shortFolder(o)
  }
  if (!s) return { ok: true }
  return { ok: false, reason: `Not enough room on the disk for ${o.what}: ${Math.floor(s.freeBytes / MB)} MB free where ${s.folder} is, ${Math.ceil(o.neededBytes / MB)} MB needed. ${o.retention ? 'Retention had already removed what it may.' : 'Backup retention is off (QED_BACKUP_RETENTION=off).'} The step is not skipped, because skipping it would remove a protection; free space or remove older files from that disk, then start again.` }
}

/** The files the wallet service's archive takes (scripts/deploy/supervise.ts archiveWallet reads the same list). */
export const WALLET_FILES = ['rail.db', 'rail.db-wal', 'rail.db-shm', 'rail/master.key', 'rail/master.key.sealed', 'rail/cosigner.key', 'rail/cosigner.key.sealed', 'rail/keyring.json', 'rail/cosigner-state.json', 'rail/anvil-state.hex']
export const walletBytes = (railData: string): number => WALLET_FILES.reduce((n, f) => { const p = join(railData, f); try { return existsSync(p) ? n + statSync(p).size : n } catch { return n } }, 0)

/** Whether opening the database would migrate it (and so seal a copy first): it exists and is not at this build's schema. Unreadable counts as pending. */
export function migrationPending(dbPath: string): boolean {
  if (!existsSync(dbPath)) return false
  let d: DatabaseSync | null = null
  try {
    d = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 })
    const v = (d.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string } | undefined)?.value
    return v !== SCHEMA_VERSION
  } catch { return true } finally { try { d?.close() } catch { /* closed */ } }
}
/** What the migration writes: a snapshot and the sealed copy, each about the live pages. */
export const migrationBytes = (dbPath: string): number => 2 * liveDbBytes(dbPath) + START_MARGIN_BYTES

/** The wallet archive writes the sealed copies of the wallet files: their size plus the margin (never twice: it must not refuse what fits). */
export const walletNeededBytes = (bytes: number): number => bytes + START_MARGIN_BYTES
/** R17 (ADR-6 A5, review round 3): a restore's checkpoint check opens the backup in a scratch folder: its plaintext size, and the margin. */
export const restoreCheckBytes = (plaintextBytes: number): number => plaintextBytes + START_MARGIN_BYTES

/**
 * The exit code of scripts/start-room.ts that means "measured short", shared by the helper and the supervisor. Node exits with 1 on
 * an uncaught exception or a failed import, so 1 can never mean a shortage; 75 (EX_TEMPFAIL) is a code nothing in a crash produces.
 */
export const ROOM_SHORT_EXIT_CODE = 75

/** How a helper process ended, and what it printed. */
export interface HelperResult { code: number | null; signal: string | null; timedOut: boolean; error: string | null; out: string }
/** The helper's seconds before the supervisor stops waiting for it. */
export const HELPER_TIMEOUT_MS = 60_000

/** The helper's own `no room` line in its output (a JSON line with event "no room"): its reason, or null when there is none. */
export function noRoomLine(out: string): string | null {
  for (const l of out.split('\n')) {
    if (!l.startsWith('{')) continue
    try { const o = JSON.parse(l) as { svc?: unknown; event?: unknown; reason?: unknown }; if (o.svc === 'room' && o.event === 'no room' && typeof o.reason === 'string') return o.reason } catch { /* not a line of ours */ }
  }
  return null
}

/**
 * Only a measured shortage stops the start, and it is recognised by BOTH the dedicated exit code (ROOM_SHORT_EXIT_CODE) AND the helper's
 * own `no room` line. Anything else (exit 1 from a crash or a failed import, a missing helper, a signal, a spawn error, exit 2, a
 * timeout) is a warning naming the cause: the archive or the migration that follows still refuses by itself if space truly lacks.
 */
export function roomDecision(r: HelperResult): { stop: boolean; reason?: string; warn?: string } {
  if (r.timedOut) return { stop: false, warn: `the room check did not answer in ${HELPER_TIMEOUT_MS / 1000} s` }
  if (r.error) return { stop: false, warn: `the room check could not run: ${r.error}` }
  if (r.signal) return { stop: false, warn: `the room check was ended by signal ${r.signal}` }
  if (r.code === 0) return { stop: false }
  const reason = noRoomLine(r.out)
  if (r.code === ROOM_SHORT_EXIT_CODE && reason !== null) return { stop: true, reason }
  return { stop: false, warn: `the room check failed (exit ${r.code}, ${r.code === ROOM_SHORT_EXIT_CODE ? 'without its no-room line' : 'not the shortage code'})` }
}

/** After the helper exits, how long to wait for its output pipes to close before finishing with what was read (a grandchild may hold them open). */
export const HELPER_CLOSE_GRACE_MS = 2_000

/**
 * Runs a helper process with a time limit, collecting its output (lines also go to `onData`). Never rejects. It finishes on `'close'`
 * (the process ended AND its stdio streams closed, so the last line, the helper's own `no room`, is read), with the code and signal
 * `'exit'` reported; if a grandchild keeps the pipes open, a grace timer started at `'exit'` finishes it after HELPER_CLOSE_GRACE_MS.
 * The time limit kills the helper, and the same grace then applies.
 */
export function runHelperProcess(file: string, args: string[], o: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; onData?: (stream: 'out' | 'err', text: string) => void } = {}): Promise<HelperResult> {
  return new Promise((resolve) => {
    let out = '', timedOut = false, done = false
    let timer: NodeJS.Timeout | null = null, grace: NodeJS.Timeout | null = null
    let ended: { code: number | null; signal: string | null } | null = null
    let c: ReturnType<typeof spawn>
    const finish = (r: Omit<HelperResult, 'out' | 'timedOut'>): void => {
      if (done) return
      done = true
      if (timer) clearTimeout(timer)
      if (grace) clearTimeout(grace)
      const snapshot = out
      try { c?.stdout?.destroy(); c?.stderr?.destroy() } catch { /* already closed */ }
      resolve({ ...r, timedOut, out: snapshot })
    }
    // R17 (ADR-6 A3, review round 3): a helper is never given the key-encryption key's pipe, so it never gets its name
    const env = { ...(o.env ?? process.env) }
    delete env.QED_KEK_FD
    try { c = spawn(file, args, { cwd: o.cwd, env, stdio: ['ignore', 'pipe', 'pipe'] }) } catch (e) { return resolve({ code: -1, signal: null, timedOut: false, error: e instanceof Error ? e.message : String(e), out }) }
    if (o.timeoutMs && o.timeoutMs > 0) timer = setTimeout(() => { timedOut = true; c.kill('SIGKILL') }, o.timeoutMs)
    c.stdout!.on('data', (d: Buffer) => { if (done) return; out += d.toString(); o.onData?.('out', d.toString()) })
    c.stderr!.on('data', (d: Buffer) => { if (done) return; out += d.toString(); o.onData?.('err', d.toString()) })
    c.on('exit', (code, signal) => {
      ended = { code, signal }
      grace = setTimeout(() => finish({ code, signal, error: null }), HELPER_CLOSE_GRACE_MS)
    })
    c.on('close', (code, signal) => finish({ code: ended?.code ?? code, signal: ended?.signal ?? signal, error: null }))
    c.on('error', (e) => finish({ code: -1, signal: null, error: e.message }))
  })
}
