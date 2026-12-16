/**
 * ADR-6 decision 9 with amendments A5 and A6: signed checkpoints of the hash chains.
 *
 *   What is signed: the installation's id and mode, a sequence number, the time, the chains that changed since the
 *     checkpoint before (each chain's id, length and head; a daily checkpoint lists every chain), the SHA-256 of the sorted
 *     list of every chain's id, length and head, the sealed copies made since the one before, the SHA-256 of the signed
 *     bytes of the checkpoint before and, in a daily one, of the daily one before it, and the days with no daily one.
 *     Hourly: the composite signature under `qed/checkpoint/v1`. The first of each day (UTC) is the daily one: the
 *     composite under `qed/checkpoint-daily/v1` with SLH-DSA-SHA2-192s beside it, each by a key of its own (A1).
 *   The signer recomputes every chain from its rows (server/receipts.ts verifyChain, the backup's own check) and REFUSES
 *     a chain whose rows do not follow from each other, and a chain that does not extend what it last signed: shorter than
 *     the signed length, or with another hash at that length. Nothing is signed then; the refusal names the chains.
 *   The mark (the last signed lengths and heads, the sequence, the hashes of the last checkpoint and the last daily one)
 *     and the log of every checkpoint's hash are kept in the signing folder, which the database's writers cannot reach,
 *     written by atomic replacement. Each checkpoint is also written to `<backups>/checkpoints/`, under names the backups'
 *     patterns do not match, and leaves the machine with the off-site push (server/offsite.ts planFiles).
 *   A6: nothing waits on a checkpoint. A refused or failed one is recorded beside the backups and raises an incident; it
 *     never stops a backup. A late one (older than two intervals) is an incident in every mode.
 *   A5: a restore fetches the off-site set itself (restoreCheck): it verifies every checkpoint's signatures and links,
 *     compares the set with the local log, and checks that the restored chains extend the newest checkpoint signed at or
 *     before the backup's time. In `live` it refuses to finish without the set; in `paper` and `sandbox` it warns and
 *     records the warning.
 *
 * Chain ids carry no person's id: `receipts/` and the first 32 hex digits of the SHA-256 of the household's id.
 * Covered in this build: every household's receipt chain in the database. The wallet service's decision records and the
 * other registers of decision 9 join through ChainSource; they are not read yet.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { canonical } from '../shared/sha256.ts'
import { Db } from './core.ts'
import { replacePrivateFile } from './keys.ts'
import { PqError, verifyRecord, type SignaturePurpose } from './pq.ts'
import { verifyChain } from './receipts.ts'
import type { Installation, KeyStatement, PurposeSigner } from './signing-keys.ts'

const sha256 = (s: string | Buffer): string => createHash('sha256').update(s).digest('hex')
export interface ChainState { id: string; length: number; head: string }
/** A reading of every chain at one moment: the chains that hold, the ones that do not, and each chain's head at a length. */
export interface ChainReading { chains: ChainState[]; broken: { id: string; brokenAt: number | null }[]; headAt(id: string, length: number): string | null; close(): void }

/**
 * Every household's receipt chain in the database, read through the shared database layer (server/core.ts Db, ADR-4's
 * port: no direct opener and no SQLite-only construct). No read transaction is needed for soundness: receipts are
 * append-only, so a chain read a moment later is longer, never different below what was read; and a row rewritten between
 * two of these reads makes one of them refuse.
 */
export function readReceiptChains(dbPath: string): ChainReading {
  if (!existsSync(dbPath)) throw new PqError('pq_key', `there is no database at ${dbPath} to read the chains of`)
  const db = new Db(dbPath)
  try {
    const users = db.all<{ user_id: string }>('SELECT DISTINCT user_id FROM receipts ORDER BY user_id').map((r) => r.user_id)
    const byId = new Map<string, string>()
    const chains: ChainState[] = [], broken: ChainReading['broken'] = []
    for (const u of users) {
      const id = receiptChainId(u)
      byId.set(id, u)
      const c = verifyChain(db, u)
      if (c.ok) chains.push({ id, length: c.count, head: c.head }); else broken.push({ id, brokenAt: c.brokenAt })
    }
    return {
      chains: chains.sort((x, y) => x.id.localeCompare(y.id)), broken,
      headAt: (id, length) => {
        const u = byId.get(id)
        if (u === undefined || length < 1) return null
        return db.get<{ hash: string }>('SELECT hash FROM receipts WHERE user_id = ? AND seq = ?', u, length)?.hash ?? null
      },
      close: () => { db.close() },
    }
  } catch (e) { db.close(); throw e }
}
export const receiptChainId = (userId: string): string => `receipts/${sha256(userId).slice(0, 32)}`
/** The SHA-256 of the sorted list of every chain's id, length and head. */
export const chainsHash = (chains: readonly ChainState[]): string => sha256(canonical([...chains].sort((a, b) => a.id.localeCompare(b.id)).map((c) => [c.id, c.length, c.head])))

// ---------------------------------------------------------------------------------------------- the mark and the log
export interface Mark {
  format: 'qed-checkpoint-mark/1'
  installation: string
  sequence: number
  lastHash: string | null
  lastAt: string | null
  lastDaily: { sequence: number; hash: string; day: string } | null
  chains: Record<string, { length: number; head: string }>
  /** The sealed copies already named by a checkpoint. */
  copies: string[]
  /** Set by a restore that passed its check: named once by the next checkpoint. */
  restored?: { backup: string; at: string; lostRows: number } | null
}
const MARK = 'checkpoint-mark.json', LOG = 'checkpoint-log.json'
export function readMark(signingDir: string, installation: string): Mark {
  const p = join(signingDir, MARK)
  if (!existsSync(p)) return { format: 'qed-checkpoint-mark/1', installation, sequence: 0, lastHash: null, lastAt: null, lastDaily: null, chains: {}, copies: [] }
  const m = JSON.parse(readFileSync(p, 'utf8')) as Mark
  if (m.format !== 'qed-checkpoint-mark/1' || m.installation !== installation) throw new PqError('pq_key', `${p} is not this installation's checkpoint mark`)
  return m
}
export interface LogEntry { sequence: number; kind: 'hourly' | 'daily'; at: string; hash: string; file: string }
export function readLog(signingDir: string): LogEntry[] {
  const p = join(signingDir, LOG)
  return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as { entries: LogEntry[] }).entries : []
}

// ---------------------------------------------------------------------------------------------- planning one checkpoint
export interface CheckpointBody {
  format: 'qed-checkpoint/1'
  installation: string; mode: string
  sequence: number; at: string; kind: 'hourly' | 'daily'
  /** True when `chains` lists every chain: a daily checkpoint, the first one, and the first after a restore. */
  full: boolean
  /** The chains that changed since the checkpoint before, or every chain when `full`. */
  chains: ChainState[]
  all: string; count: number
  copies: string[]
  previous: string | null
  previousDaily: string | null
  gapDays: string[]
  /** Set when the checkpoint before is older than two intervals (A6): the gap it carries. */
  late: { since: string; ms: number } | null
  restored: { backup: string; at: string; lostRows: number } | null
}
export interface CheckpointFile { body: CheckpointBody; purpose: SignaturePurpose; keys: { composite: string; slh: string | null }; signatures: { composite: string; slh: string | null } }
export const signedBytes = (b: CheckpointBody): Buffer => Buffer.from(canonical({ checkpoint: 'qed-checkpoint/1', body: b }), 'utf8')
export const checkpointHash = (b: CheckpointBody): string => sha256(signedBytes(b))
const day = (iso: string): string => iso.slice(0, 10)
function daysBetween(from: string, to: string): string[] {
  const out: string[] = []
  for (let t = Date.parse(`${from}T00:00:00Z`) + 86_400_000; t < Date.parse(`${to}T00:00:00Z`); t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10))
  return out
}

/**
 * The rule of decision 9: every chain holds, and every chain the mark knows is at least as long as signed and has the
 * signed head at the signed length. Returns the checkpoint to sign, or the refusals naming each chain.
 */
export function planCheckpoint(mark: Mark, reading: Pick<ChainReading, 'chains' | 'broken' | 'headAt'>, o: { installation: Installation; now: Date; copies: string[]; intervalMs: number }): { ok: true; body: CheckpointBody } | { ok: false; refusals: string[] } {
  const refusals: string[] = reading.broken.map((b) => `chain ${b.id}: its rows do not follow from each other (broken at ${b.brokenAt ?? '?'}); nothing is signed over it`)
  const now = new Map(reading.chains.map((c) => [c.id, c]))
  for (const [id, s] of Object.entries(mark.chains)) {
    if (reading.broken.some((b) => b.id === id)) continue
    const c = now.get(id)
    if (!c || c.length < s.length) refusals.push(`chain ${id}: it has ${c?.length ?? 0} rows where ${s.length} were signed (rows were cut off, or an older copy was put back)`)
    else if (reading.headAt(id, s.length) !== s.head) refusals.push(`chain ${id}: its row ${s.length} no longer has the head that was signed (an earlier row was rewritten, or an older copy was put back)`)
  }
  if (refusals.length) return { ok: false, refusals }
  const at = o.now.toISOString()
  const daily = mark.lastDaily === null || day(at) > mark.lastDaily.day
  const changed = reading.chains.filter((c) => { const s = mark.chains[c.id]; return !s || s.length !== c.length || s.head !== c.head })
  const full = daily || mark.sequence === 0 || !!mark.restored
  const named = new Set(mark.copies)
  const late = mark.lastAt && lateness(mark, o.now, o.intervalMs).late ? { since: mark.lastAt, ms: o.now.getTime() - Date.parse(mark.lastAt) } : null
  return {
    ok: true,
    body: {
      format: 'qed-checkpoint/1', installation: o.installation.id, mode: o.installation.mode, sequence: mark.sequence + 1, at, kind: daily ? 'daily' : 'hourly',
      full, chains: full ? reading.chains : changed, all: chainsHash(reading.chains), count: reading.chains.length,
      copies: o.copies.filter((c) => !named.has(c)).sort(), previous: mark.lastHash,
      previousDaily: daily ? (mark.lastDaily?.hash ?? null) : null,
      gapDays: daily && mark.lastDaily ? daysBetween(mark.lastDaily.day, day(at)) : [],
      late, restored: mark.restored ?? null,
    },
  }
}
const purposeOf = (b: CheckpointBody): SignaturePurpose => (b.kind === 'daily' ? 'qed/checkpoint-daily/v1' : 'qed/checkpoint/v1')
/** Signs through the purpose's signer: the composite's halves wherever their custodians hold them, SLH-DSA beside it on a daily one. */
export async function signCheckpoint(body: CheckpointBody, signer: Pick<PurposeSigner, 'purpose' | 'composite' | 'slh' | 'sign'>): Promise<CheckpointFile> {
  const purpose = purposeOf(body)
  if (signer.purpose !== purpose) throw new PqError('pq_purpose', `a ${body.kind} checkpoint is signed under "${purpose}", not with the signer for "${signer.purpose}"`)
  const s = await signer.sign(signedBytes(body))
  return { body, purpose, keys: { composite: signer.composite.keyId, slh: signer.slh?.keyId ?? null }, signatures: { composite: s.composite.toString('base64'), slh: s.slh ? s.slh.toString('base64') : null } }
}
export const checkpointFileName = (b: CheckpointBody): string => `cp-${String(b.sequence).padStart(8, '0')}-${b.at.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}-${b.kind}.json`
export const CHECKPOINT_FILE = /^cp-\d{8}-\d{8}T\d{6}Z-(hourly|daily)\.json$/

/**
 * Writes the checkpoint beside the backups, then the log and the mark (the mark last: it is what the next checkpoint is
 * checked against). The statements are copied beside the checkpoints, so that they travel with them (they are public).
 */
export function commitCheckpoint(signingDir: string, backupDir: string, file: CheckpointFile, reading: Pick<ChainReading, 'chains'>, copies: string[], statements: KeyStatement[]): string {
  const dir = join(backupDir, 'checkpoints')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const name = checkpointFileName(file.body)
  replacePrivateFile(join(dir, name), Buffer.from(`${JSON.stringify(file, null, 1)}\n`, 'utf8'))
  replacePrivateFile(join(dir, 'statements.json'), Buffer.from(`${JSON.stringify({ format: 'qed-key-statements/1', statements }, null, 1)}\n`, 'utf8'))
  const hash = checkpointHash(file.body)
  const log = [...readLog(signingDir), { sequence: file.body.sequence, kind: file.body.kind, at: file.body.at, hash, file: name }]
  replacePrivateFile(join(signingDir, LOG), Buffer.from(`${JSON.stringify({ format: 'qed-checkpoint-log/1', entries: log })}\n`, 'utf8'))
  const prev = readMark(signingDir, file.body.installation)
  const mark: Mark = {
    format: 'qed-checkpoint-mark/1', installation: file.body.installation, sequence: file.body.sequence, lastHash: hash, lastAt: file.body.at,
    lastDaily: file.body.kind === 'daily' ? { sequence: file.body.sequence, hash, day: day(file.body.at) } : prev.lastDaily,
    chains: Object.fromEntries(reading.chains.map((c) => [c.id, { length: c.length, head: c.head }])), copies: [...new Set([...prev.copies, ...copies])].sort(), restored: null,
  }
  replacePrivateFile(join(signingDir, MARK), Buffer.from(`${JSON.stringify(mark)}\n`, 'utf8'))
  return name
}

/** A6: is the newest checkpoint late (older than two intervals)? */
export function lateness(mark: Pick<Mark, 'lastAt'>, now: Date, intervalMs: number): { late: boolean; ageMs: number | null } {
  if (!mark.lastAt) return { late: true, ageMs: null }
  const ageMs = now.getTime() - Date.parse(mark.lastAt)
  return { late: ageMs > 2 * intervalMs, ageMs }
}
/** The interval: the backup interval, and at most an hour (decision 9). */
export const checkpointIntervalMs = (backupEveryMin: number): number => (backupEveryMin > 0 ? Math.min(backupEveryMin, 60) : 60) * 60_000

// ---------------------------------------------------------------------------------------------- verifying a set (A5)
export interface SetCheck { ok: boolean; problems: string[]; newest: CheckpointBody | null; state: Map<string, ChainState> | null }
/**
 * Verifies a set of checkpoint files under the statements in force for their keys: both halves of every composite, the
 * SLH-DSA signature of every daily one, each one naming the one before it, the daily chain, every day covered once or
 * named as a gap; then replays the chains from the newest daily one, checking each step's hash of every chain.
 */
export function verifyCheckpointSet(files: CheckpointFile[], statements: KeyStatement[], o: { installation?: string } = {}): SetCheck {
  const problems: string[] = []
  const sorted = [...files].sort((a, b) => a.body.sequence - b.body.sequence)
  const keyFor = (id: string): KeyStatement | undefined => statements.find((s) => s.keyId === id)
  let prev: CheckpointFile | null = null, prevDaily: CheckpointFile | null = null
  for (const f of sorted) {
    const b = f.body, name = `checkpoint ${b.sequence}`
    if (o.installation && b.installation !== o.installation) problems.push(`${name} is another installation's (${b.installation})`)
    if (f.purpose !== purposeOf(b)) problems.push(`${name} is a ${b.kind} checkpoint signed under "${f.purpose}"`)
    const c = keyFor(f.keys.composite), s = f.keys.slh ? keyFor(f.keys.slh) : undefined
    if (!c || c.purpose !== f.purpose || c.installation !== b.installation) problems.push(`${name}: no statement of this installation for its composite key ${f.keys.composite} under "${f.purpose}"`)
    else if (f.keys.slh && (!s || s.purpose !== f.purpose || s.installation !== b.installation)) problems.push(`${name}: no statement of this installation for its SLH-DSA key ${f.keys.slh} under "${f.purpose}"`)
    else {
      try {
        const ok = verifyRecord({ composite: Buffer.from(c.publicKey, 'base64'), slh: s ? Buffer.from(s.publicKey, 'base64') : null }, signedBytes(b), { composite: Buffer.from(f.signatures.composite, 'base64'), slh: f.signatures.slh ? Buffer.from(f.signatures.slh, 'base64') : null }, f.purpose)
        if (!ok) problems.push(`${name}: its signature does not verify`)
      } catch (e) { problems.push(`${name}: ${(e as Error).message}`) }
    }
    if (prev) {
      if (b.sequence !== prev.body.sequence + 1) problems.push(`checkpoints ${prev.body.sequence + 1} to ${b.sequence - 1} are missing`)
      else if (b.previous !== checkpointHash(prev.body)) problems.push(`${name} does not name checkpoint ${prev.body.sequence} as the one before it`)
    } else if (b.sequence !== 1 && b.previous === null) problems.push(`${name} names no checkpoint before it`)
    if (b.kind === 'daily') {
      if (prevDaily && day(b.at) === day(prevDaily.body.at)) problems.push(`${name} is a second daily checkpoint for ${day(b.at)}`)
      if (prevDaily) {
        if (b.previousDaily !== checkpointHash(prevDaily.body)) problems.push(`${name} does not name the daily checkpoint ${prevDaily.body.sequence} before it (a daily checkpoint was taken out)`)
        const expected = daysBetween(day(prevDaily.body.at), day(b.at))
        if (canonical(expected) !== canonical(b.gapDays)) problems.push(`${name}: the days between it and the daily one before it are not all named as gaps`)
      }
      prevDaily = f
    } else if (prevDaily && day(b.at) > day(prevDaily.body.at)) problems.push(`${name} is the first of ${day(b.at)} and is not a daily checkpoint (a day with no daily one)`)
    prev = f
  }
  // the chains, replayed from the newest checkpoint that lists every chain
  const state = replay(sorted, problems)
  return { ok: problems.length === 0, problems, newest: sorted.at(-1)?.body ?? null, state }
}

/** Every chain's state after the last file, replayed from the newest file that lists every chain; each step's hash checked. */
function replay(sorted: CheckpointFile[], problems: string[]): Map<string, ChainState> | null {
  const start = [...sorted].reverse().find((f) => f.body.full)
  if (!start) { if (sorted.length) problems.push('the set holds no checkpoint that lists every chain to start from'); return null }
  const state = new Map(start.body.chains.map((c) => [c.id, c]))
  for (const f of sorted.filter((x) => x.body.sequence >= start.body.sequence)) {
    if (f !== start) for (const c of f.body.chains) state.set(c.id, c)
    if (chainsHash([...state.values()]) !== f.body.all) problems.push(`checkpoint ${f.body.sequence}: the chains it lists do not give the hash of every chain it signed`)
  }
  return state
}

export interface RestoreCheck { ok: boolean; refused: boolean; problems: string[]; warnings: string[]; against: number | null; lostRows: number }
/**
 * A5: what a restore asks of the checkpoints. `set` is what was fetched from off the machine (null: none could be
 * fetched); `log` is the local log (empty on a new host). The restored chains must extend the newest checkpoint signed at
 * or before the backup's time; rows signed after it are named as lost. `strict` (a mode whose start checks the preflight:
 * `live`) refuses on any problem and without a set; otherwise problems are warnings the restore records.
 */
export function restoreCheck(o: { set: CheckpointFile[] | null; statements: KeyStatement[]; log: LogEntry[]; restored: Pick<ChainReading, 'chains' | 'broken' | 'headAt'>; backupAt: string; installation?: string; strict: boolean }): RestoreCheck {
  const problems: string[] = [], warnings: string[] = []
  if (o.set === null || o.set.length === 0) {
    const p = 'the off-site checkpoint set could not be fetched or is empty: nothing shows that the restored chains are the ones that were signed'
    return o.strict ? { ok: false, refused: true, problems: [p], warnings, against: null, lostRows: 0 } : { ok: false, refused: false, problems: [], warnings: [p], against: null, lostRows: 0 }
  }
  const v = verifyCheckpointSet(o.set, o.statements, o.installation ? { installation: o.installation } : {})
  problems.push(...v.problems)
  const local = new Map(o.log.map((e) => [e.sequence, e.hash]))
  for (const f of o.set) { const h = local.get(f.body.sequence); if (h !== undefined && h !== checkpointHash(f.body)) problems.push(`checkpoint ${f.body.sequence} off the machine differs from the local log`) }
  if (!o.log.length) warnings.push('this host has no checkpoint log of its own (a new host): the set was checked against itself only')
  // the state at the newest checkpoint at or before the backup, replayed
  const sorted = [...o.set].sort((a, b) => a.body.sequence - b.body.sequence)
  const before = sorted.filter((f) => f.body.at <= o.backupAt)
  const target = before.at(-1) ?? null
  let lostRows = 0
  if (!target) warnings.push('no checkpoint was signed at or before the backup\'s time')
  else {
    const state = replay(before, problems)
    if (state) {
      const now = new Map(o.restored.chains.map((c) => [c.id, c]))
      for (const b of o.restored.broken) problems.push(`restored chain ${b.id}: its rows do not follow from each other`)
      for (const s of state.values()) {
        const c = now.get(s.id)
        if (!c || c.length < s.length) problems.push(`restored chain ${s.id} has ${c?.length ?? 0} rows where checkpoint ${target.body.sequence} signed ${s.length}`)
        else if (o.restored.headAt(s.id, s.length) !== s.head) problems.push(`restored chain ${s.id}: row ${s.length} is not the row checkpoint ${target.body.sequence} signed`)
      }
      if (v.state) for (const s of v.state.values()) { const c = now.get(s.id); if (c && s.length > c.length) lostRows += s.length - c.length; else if (!c) lostRows += s.length }
      if (lostRows) warnings.push(`${lostRows} rows signed after the backup are not in it and are lost by this restore`)
    }
  }
  const refused = o.strict && problems.length > 0
  return { ok: problems.length === 0, refused, problems: o.strict ? problems : [], warnings: o.strict ? warnings : [...warnings, ...problems], against: target?.body.sequence ?? null, lostRows }
}

/** After a restore whose check passed: the mark follows the restored chains, and the next checkpoint names the restore. */
export function markRestored(signingDir: string, installation: string, restored: Pick<ChainReading, 'chains'>, backup: string, at: Date, lostRows: number): void {
  const prev = readMark(signingDir, installation)
  const mark: Mark = { ...prev, chains: Object.fromEntries(restored.chains.map((c) => [c.id, { length: c.length, head: c.head }])), restored: { backup, at: at.toISOString(), lostRows } }
  replacePrivateFile(join(signingDir, MARK), Buffer.from(`${JSON.stringify(mark)}\n`, 'utf8'))
}

/** The checkpoint files in a folder (a backup folder's `checkpoints/`, or a fetched set). */
export function readCheckpointFiles(dir: string): CheckpointFile[] {
  return existsSync(dir) ? readdirSync(dir).filter((n) => CHECKPOINT_FILE.test(n)).sort().map((n) => JSON.parse(readFileSync(join(dir, n), 'utf8')) as CheckpointFile) : []
}
/** The statements in force for the checkpoint keys, from a statements file. */
export const checkpointStatements = (all: KeyStatement[]): KeyStatement[] => all.filter((s) => s.purpose === 'qed/checkpoint/v1' || s.purpose === 'qed/checkpoint-daily/v1')
/** The time a backup id names (bk-YYYYMMDDTHHMMSSZ-xxxxxx), as ISO 8601, or null. */
export function backupIdTime(id: string): string | null {
  const m = /^bk-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-[0-9a-f]{6}$/.exec(id)
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.999Z` : null
}
