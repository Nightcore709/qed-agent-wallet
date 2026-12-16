/**
 * The operators' audit log (R17 OPS; docs/handoff/r17/ops-console.md, "The audit log"). Every console action and every view of personal
 * data is ONE row of the existing `audit` table, whose triggers (audit_no_update, audit_no_delete) already keep it append-only. A row is
 * written with actor 'ops' and NO household id, so no household's export, deletion or access log ever reads one (no tipping off).
 *
 * The rows form a hash chain. Each row's detail carries its number, the previous row's hash, and its own hash over (number, previous hash,
 * time, action, subject, who, role, why, data). The head (number and hash) is kept in `meta` and moved by compare-and-swap in the same
 * transaction as the row: a writer whose head moved meanwhile is refused and writes nothing, so two writers can never extend one head.
 *
 * `verifyOpsAudit` recomputes everything and names each fault: a row altered, a gap, a row written outside this module, two rows on one
 * head, a head that does not match the last row. Limit, said plainly: a writer who holds the database could rebuild the whole chain;
 * signed checkpoints (ADR-6, ruling 5) would stop that, and they are not built here.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { AppError, type Db, j, parse } from '../core.ts'
import { sha256hex } from '../receipts.ts'
import { canonical } from '../../shared/sha256.ts'

export const OPS_ACTOR = 'ops'
const HEAD_KEY = 'ops.audit.head'
const GENESIS = '0'.repeat(64)
const WHY_MAX = 300
/** A signed checkpoint is made at every this-many rows, once the rows since the last one verify. */
export const CHECKPOINT_EVERY = 1000
/** A view checks at most this many rows after the checkpoint; more means the checkpoint has fallen behind, which is itself reported. */
export const TAIL_MAX = 5000
/** Rows read per query when the chain is walked: the walk never holds the log in memory. */
const BATCH = 2000
const CHECKPOINT_KEY = 'ops.audit.checkpoint'
const CHECKPOINT_KEY_KEY = 'ops.audit.key'

export interface OpsEntry {
  /** The operator's person id. */
  who: string
  /** The role they acted in. */
  role: string
  /** What happened, without the `ops.` prefix: `household.view`, `proposal.open`, ... */
  action: string
  /** What it was about: `household:<id>`, `proposal:<id>`, `operator:<person id>`, ... */
  subject: string | null
  /** Why, in the operator's words (or the console's fixed words for a routine view). */
  why: string
  data?: Record<string, unknown>
}
export interface OpsRow { id: number; ts: number; action: string; subject: string | null; seq: number; prev: string; hash: string; who: string; role: string; why: string; data: Record<string, unknown>; ip: string | null }
interface Head { seq: number; hash: string }

export const opsRowHash = (x: { seq: number; prev: string; ts: number; action: string; subject: string | null; who: string; role: string; why: string; data: Record<string, unknown> }): string =>
  sha256hex(`qed/ops-audit/v1\n${canonical(x)}`)

const readHead = (db: Pick<Db, 'get'>): { raw: string | null; head: Head } => {
  const raw = db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', HEAD_KEY)?.value ?? null
  return { raw, head: raw === null ? { seq: 0, hash: GENESIS } : parse<Head>(raw, { seq: -1, hash: '' }) }
}

/**
 * Appends one row and moves the head, in one transaction (inside the caller's, when there is one). Refused, writing nothing, when the head
 * moved after it was read: the request fails and is tried again by the operator.
 */
export function appendOps(db: Db, e: OpsEntry, now: number, ip: string | null): { seq: number; hash: string } {
  const why = e.why.trim().slice(0, WHY_MAX)
  if (!why) throw new AppError(400, 'reason_needed', 'Give a reason: every console action and every view of a person\'s data records why.')
  if (!e.who || !e.role) throw new Error('An entry of the operators\' log names who acted and in which role.')
  return db.tx(() => {
    db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING', HEAD_KEY, j({ seq: 0, hash: GENESIS }))
    const { raw, head } = readHead(db)
    if (raw === null || head.seq < 0) throw new Error('The operators\' log has a head that cannot be read.')
    const seq = head.seq + 1, action = `ops.${e.action}`, data = e.data ?? {}
    const hash = opsRowHash({ seq, prev: head.hash, ts: now, action, subject: e.subject, who: e.who, role: e.role, why, data })
    if (db.run('UPDATE meta SET value = ? WHERE key = ? AND value = ?', j({ seq, hash }), HEAD_KEY, raw).changes !== 1) {
      throw new AppError(409, 'audit_moved', 'Another operator\'s action was recorded at the same moment. Nothing was done; try again.')
    }
    db.run('INSERT INTO audit (ts, user_id, actor, action, subject, detail_json, ip) VALUES (?, NULL, ?, ?, ?, ?, ?)', now, OPS_ACTOR, action, e.subject, j({ v: 1, seq, prev: head.hash, hash, who: e.who, role: e.role, why, data }), ip)
    const id = db.get<{ id: number }>('SELECT id FROM audit WHERE actor = ? ORDER BY id DESC LIMIT 1', OPS_ACTOR)!.id
    if (seq % CHECKPOINT_EVERY === 0) sealCheckpoint(db, { id, seq, hash }) // the rows since the last checkpoint are checked here, once, never at a view
    return { seq, hash }
  })
}

type RawRow = { id: number; ts: number; action: string; subject: string | null; detail_json: string; ip: string | null }
const rowOf = (r: RawRow): OpsRow => {
  const d = parse<Partial<Omit<OpsRow, 'id' | 'ts' | 'action' | 'subject' | 'ip'>>>(r.detail_json, {})
  return { id: r.id, ts: r.ts, action: r.action, subject: r.subject, seq: Number(d.seq ?? -1), prev: String(d.prev ?? ''), hash: String(d.hash ?? ''), who: String(d.who ?? ''), role: String(d.role ?? ''), why: String(d.why ?? ''), data: d.data ?? {}, ip: r.ip }
}
/** Every row of the operators' log, oldest first (the console pages through it; nothing else reads it). */
export function opsAuditRows(db: Pick<Db, 'all'>, opts: { after?: number; limit?: number } = {}): OpsRow[] {
  return db.all<RawRow>('SELECT id, ts, action, subject, detail_json, ip FROM audit WHERE actor = ? AND id > ? ORDER BY id LIMIT ?', OPS_ACTOR, opts.after ?? 0, opts.limit ?? 100_000).map(rowOf)
}
/** The rows about one subject (`dispute:<id>`, `household:<id>`, ...), of one action when given, oldest first. */
export function opsRowsAbout(db: Pick<Db, 'all'>, subject: string, action?: string): OpsRow[] {
  return (action === undefined
    ? db.all<RawRow>('SELECT id, ts, action, subject, detail_json, ip FROM audit WHERE actor = ? AND subject = ? ORDER BY id', OPS_ACTOR, subject)
    : db.all<RawRow>('SELECT id, ts, action, subject, detail_json, ip FROM audit WHERE actor = ? AND subject = ? AND action = ? ORDER BY id', OPS_ACTOR, subject, action)).map(rowOf)
}

/** The newest rows first, a page at a time: `before` is the id of the oldest row of the page already shown. */
export function opsAuditPage(db: Pick<Db, 'all'>, opts: { before?: number; limit?: number } = {}): { rows: OpsRow[]; next: number | null } {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200)
  const rows = db.all<RawRow>('SELECT id, ts, action, subject, detail_json, ip FROM audit WHERE actor = ? AND id < ? ORDER BY id DESC LIMIT ?', OPS_ACTOR, opts.before && opts.before > 0 ? opts.before : Number.MAX_SAFE_INTEGER, limit + 1).map(rowOf)
  const more = rows.length > limit
  const page = more ? rows.slice(0, limit) : rows
  return { rows: page, next: more ? page.at(-1)!.id : null }
}

// ------------------------------------------------------------------------------------------------ checking the chain

export interface ChainReport { ok: boolean; rows: number; head: Head; problems: string[]; /** The chain was verified from this number on (0: from the first row). */ checkedFrom: number; /** The last signed checkpoint's number, or 0. */ checkpoint: number }
interface Checkpoint { id: number; seq: number; hash: string; sig: string }

/**
 * A checkpoint says: the chain up to this row was verified, and had this hash. It is signed (HMAC-SHA-256 under a key made for this
 * installation, kept in `meta`) so that a checkpoint row written or edited by hand does not count. Limit, said plainly: the key sits in the
 * same database, so this stops a stray or stale checkpoint, not a writer who holds the database; a key held outside it is ADR-6's.
 */
const checkpointKey = (db: Db): Buffer => db.tx(() => {
  db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING', CHECKPOINT_KEY_KEY, randomBytes(32).toString('hex'))
  return Buffer.from(db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', CHECKPOINT_KEY_KEY)!.value, 'hex')
})
/** Stores a signed checkpoint. */
const storeCheckpoint = (db: Db, c: { id: number; seq: number; hash: string }): void => {
  const key = checkpointKey(db)
  db.tx(() => { db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', CHECKPOINT_KEY, j({ ...c, sig: signCheckpoint(key, c) })) })
}
const signCheckpoint = (key: Buffer, c: Omit<Checkpoint, 'sig'>): string => createHmac('sha256', key).update(`qed/ops-audit-checkpoint/v1\n${c.id}\n${c.seq}\n${c.hash}`).digest('hex')
function readCheckpoint(db: Pick<Db, 'get'>): Checkpoint | null {
  const raw = db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', CHECKPOINT_KEY)?.value
  const c = raw ? parse<Partial<Checkpoint>>(raw, {}) : {}
  return typeof c.id === 'number' && typeof c.seq === 'number' && typeof c.hash === 'string' && typeof c.sig === 'string' ? { id: c.id, seq: c.seq, hash: c.hash, sig: c.sig } : null
}
/** Whether a stored checkpoint carries this installation's signature (a missing key means no checkpoint was ever sealed here). */
function checkpointSigned(db: Pick<Db, 'get'>, c: Checkpoint): boolean {
  const k = db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', CHECKPOINT_KEY_KEY)?.value
  if (!k) return false
  const want = Buffer.from(signCheckpoint(Buffer.from(k, 'hex'), c), 'hex'), got = Buffer.from(c.sig, 'hex')
  return want.length === got.length && timingSafeEqual(want, got)
}

interface Position { id: number; seq: number; hash: string }
/** Walks the rows after `from` in batches, naming every fault. Returns where it ended. */
function walk(db: Pick<Db, 'all'>, from: Position, problems: string[], lastId: number = Number.MAX_SAFE_INTEGER): Position {
  let at = from, due = from.seq
  for (;;) {
    const batch = db.all<RawRow>('SELECT id, ts, action, subject, detail_json, ip FROM audit WHERE actor = ? AND id > ? AND id <= ? ORDER BY id LIMIT ?', OPS_ACTOR, at.id, lastId, BATCH).map(rowOf)
    if (!batch.length) return at
    for (const r of batch) {
      due++
      if (r.seq !== due) problems.push(`row ${r.id} is number ${r.seq} where ${due} was due`)
      if (r.prev !== at.hash) problems.push(`row ${r.id} does not follow the row before it`)
      if (!r.action.startsWith('ops.')) problems.push(`row ${r.id} is not an operator's action`)
      if (r.hash !== opsRowHash({ seq: r.seq, prev: r.prev, ts: r.ts, action: r.action, subject: r.subject, who: r.who, role: r.role, why: r.why, data: r.data })) problems.push(`row ${r.id} was altered: its hash does not match what it says`)
      at = { id: r.id, seq: due, hash: r.hash }
    }
  }
}
const GENESIS_AT: Position = { id: 0, seq: 0, hash: GENESIS }

/** Seals a checkpoint at `at` when every row since the last one verifies; otherwise leaves the last one in place (the view then says it is behind). */
function sealCheckpoint(db: Db, at: Position): void {
  const report = verifyOpsAudit(db, { upTo: at })
  if (report.ok) storeCheckpoint(db, { id: at.id, seq: at.seq, hash: at.hash })
}
/** Verifies the whole chain now, from the first row, and seals a checkpoint at its end (for a log that has none, or after a repair is explained). */
export function sealOpsAudit(db: Db): ChainReport {
  return db.tx(() => {
    const report = verifyOpsAudit(db, { full: true })
    const last = db.get<{ id: number }>('SELECT id FROM audit WHERE actor = ? ORDER BY id DESC LIMIT 1', OPS_ACTOR)
    if (report.ok && last) storeCheckpoint(db, { id: last.id, seq: report.head.seq, hash: report.head.hash })
    return report
  })
}

/**
 * Recomputes the chain and compares it with the head. Every fault is named; none is repaired. By default it starts from the last signed
 * checkpoint (the row it names must still be there with that hash) and reads at most TAIL_MAX rows after it, so a view costs the same on a log
 * of a hundred rows and of a million; `full` walks from the first row, in batches, whatever the length. `upTo` stops at a row (the one being
 * sealed). A checkpoint that does not verify is reported and the walk starts from the first row instead.
 */
export function verifyOpsAudit(db: Pick<Db, 'all' | 'get'>, opts: { full?: boolean; upTo?: Position } = {}): ChainReport {
  const problems: string[] = []
  const { head } = readHead(db)
  const ck = opts.full ? null : readCheckpoint(db)
  let from = GENESIS_AT, checkpoint = 0
  if (ck) {
    const row = db.get<RawRow>('SELECT id, ts, action, subject, detail_json, ip FROM audit WHERE actor = ? AND id = ?', OPS_ACTOR, ck.id)
    if (!checkpointSigned(db, ck)) problems.push('the signed checkpoint does not carry this installation\'s signature, so it is not used')
    else if (!row || rowOf(row).hash !== ck.hash || rowOf(row).seq !== ck.seq) problems.push(`the row the signed checkpoint (number ${ck.seq}) names is missing or changed`)
    else { from = { id: ck.id, seq: ck.seq, hash: ck.hash }; checkpoint = ck.seq }
  }
  const tail = head.seq - from.seq
  if (!opts.full && !opts.upTo && tail > TAIL_MAX) {
    problems.push(`${tail} rows follow the last signed checkpoint (number ${from.seq}), more than a view checks: a full check is needed`)
    return { ok: false, rows: head.seq, head, problems, checkedFrom: from.seq, checkpoint }
  }
  const nulls = db.get<{ n: number }>('SELECT COUNT(user_id) n FROM audit WHERE actor = ? AND id > ?', OPS_ACTOR, from.id)?.n ?? 0 // COUNT(column) counts the rows that name one
  if (nulls > 0) problems.push(`${nulls} row${nulls === 1 ? '' : 's'} of the operators' log name${nulls === 1 ? 's' : ''} a household`)
  const end = walk(db, from, problems, opts.upTo?.id)
  if (!opts.upTo && (head.seq !== end.seq || head.hash !== end.hash)) problems.push(`the chain's head (number ${head.seq}) does not match its last row (number ${end.seq} of ${end.seq})`)
  return { ok: problems.length === 0, rows: end.seq, head, problems, checkedFrom: from.seq, checkpoint }
}
