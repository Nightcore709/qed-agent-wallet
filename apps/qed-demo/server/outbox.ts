/**
 * The outbox (R17, ADR-3 section 3, amendments A1 and A2; ADR-2 decisions 1, 7 and 9). A call that moves money, or reaches an outside rail,
 * broker, card processor or identity provider, never happens inside a request. The flow calls `writeOutbox` INSIDE its own database
 * transaction, the one that writes its ledger entry and its register row, so that the intent exists exactly when the books say it does.
 * The worker (server/outbox-worker.ts, a process of its own) makes the call later.
 *
 * This module is for the request path: it imports no adapter (an import-boundary test holds that). It owns the row's shape, the one
 * function that writes a row, the request's hash, the approval binding that the worker re-proves before EVERY call, and the settling
 * of an in-doubt row by a statement.
 */
import { DEBIT_HOLD_WORDS, refusesDebit } from './cases/debit-hold.ts' // R17 RISK hook
import { createHash } from 'node:crypto'
import { audit, type Db, newId, parse } from './core.ts'
import { approvalProof, type ApprovalForProof } from './approval-proof.ts'
import { consumeApproval } from './approvals.ts'
import { bindingFor } from './outbox-bindings.ts'
import './outbox-readers.ts'
import { readerFor, spendExecution, termsProblem, AuthorityRefused } from './outbox-authorities.ts'
import { FINAL_STATES, IllegalMove, isLegalMove, type OutboxState } from './outbox-states.ts'
import { personalFieldIn } from './party-records.ts'
import { requestFieldProblem } from './recordings.ts'
import { post, type EntryInput } from './ledger.ts'
import { canSign, membership } from './workspaces.ts'
import { storeMode } from './mode.ts'
import { portById } from './ports/index.ts'
import { isIdempotencyKey } from './ports/common.ts'
import type { StatementLine } from './ports/statement.ts'
import { canonical } from '../shared/sha256.ts'

export type { OutboxState }
export interface OutboxRow {
  id: string; user_id: string; port: string; provider: string; operation: string; idempotency_key: string; request_json: string; request_hash: string
  authority: 'approval' | 'protective' | 'standing'; direction: 'protective' | 'raising'; lane: 'protective' | 'normal'; object_ref: string | null
  sale_flag: number; approval_id: string | null; actor_id: string | null; authority_id: string | null; execution_id: string | null; authority_kind: string | null; payee_key: string | null
  economic_id: string | null; ledger_entry_id: string | null; register_id: string | null; written_mode: string; state: OutboxState
  provider_ref: string | null; outcome_json: string | null; error: string | null; attempts: number; not_sent: number; next_attempt_at: number
  claimed_by: string; claimed_at: number; in_doubt_since: number | null; settled_by: string | null; created_at: number; updated_at: number
}

/** A request in QED's words, as JSON: every exact amount is `{ instrument, exponent, minor }` with `minor` a decimal string. */
export type RequestJson = null | boolean | number | string | RequestJson[] | { [k: string]: RequestJson }
const isAmountLike = (v: unknown): v is { instrument: string; exponent: number; minor: bigint } =>
  typeof v === 'object' && v !== null && typeof (v as { minor?: unknown }).minor === 'bigint' && typeof (v as { instrument?: unknown }).instrument === 'string' && Number.isInteger((v as { exponent?: unknown }).exponent)
/** The request as JSON: an `Amount` (a bigint) becomes its exact decimal string; a bare bigint or a non-finite number is refused. */
export function toRequestJson(v: unknown): RequestJson {
  if (v === null || typeof v === 'boolean' || typeof v === 'string') return v as RequestJson
  if (typeof v === 'number') { if (!Number.isFinite(v)) throw new Error('A request holds no number that is not finite.'); return v }
  if (typeof v === 'bigint') throw new Error('A bare bigint is not a request value: money is an Amount.')
  if (Array.isArray(v)) return v.map(toRequestJson)
  if (isAmountLike(v)) return { instrument: v.instrument, exponent: v.exponent, minor: v.minor.toString() }
  if (typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined).map(([k, x]) => [k, toRequestJson(x)]))
  throw new Error('A request holds only JSON values and exact amounts.')
}
const isAmountJson = (v: unknown): v is { instrument: string; exponent: number; minor: string } =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).sort().join() === 'exponent,instrument,minor' && typeof (v as { minor: unknown }).minor === 'string' && /^-?\d+$/.test((v as { minor: string }).minor) && typeof (v as { instrument: unknown }).instrument === 'string' && Number.isInteger((v as { exponent: unknown }).exponent)
/** The inverse: each `{ instrument, exponent, minor }` becomes an `Amount` again. */
export function fromRequestJson(v: RequestJson): unknown {
  if (Array.isArray(v)) return v.map(fromRequestJson)
  if (isAmountJson(v)) return Object.freeze({ instrument: v.instrument, exponent: v.exponent, minor: BigInt(v.minor) })
  if (typeof v === 'object' && v !== null) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fromRequestJson(x)]))
  return v
}


export type Authority =
  | { kind: 'approval'; approvalId: string }
  /** A reduction (a freeze, a revoke, a cancel) by an APPROVER of the household: no approval is spent. `ref` makes the key (8 to 100 characters: the stop's own id). `session` is the writer's session, and `/api/stop`'s own rule applies (O-22): a session opened with a passkey that signs in only, with no fresh passkey confirmation, cannot. */
  | { kind: 'protective'; actorId: string; ref: string; session: { signinOnly?: boolean; stepUpFresh?: boolean } }
  /** One execution of a standing authority (an instruction, a mandate, an agent's budget): spends one execution and debits the meter in this transaction. */
  | { kind: 'standing'; authorityKind: string; authorityId: string; executionId: string }

export interface OutboxInput {
  userId: string
  port: string
  provider: string
  operation: string
  /** The request in QED's words, without the idempotency key (the key is DERIVED from the authority). A person only as a `party:` reference. */
  request: unknown
  authority: Authority
  /** The provider's object this call acts on (a card, a mandate, a payment): the lane never lets an opposite kind of call on it block a protective one. */
  objectRef?: string | null
  economicId?: string | null
  registerId?: string | null
}

export class OutboxError extends Error { readonly code: string; constructor(code: string, message: string) { super(message); this.name = 'OutboxError'; this.code = code } }
/** The row moved, or its claim did, between a read and a write: the writer leaves it alone. */
export class LostClaim extends Error { constructor() { super('lost the claim'); this.name = 'LostClaim' } }

/**
 * Whether a call is PROTECTIVE: the port declares the operation so, and (where the port says it is so only sometimes) QED's OWN record of the order says the call is not
 * the exception. The record is the row that placed the order; the cancel's own request is never asked.
 */
export function isProtectiveCall(db: Pick<Db, 'get'>, userId: string, provider: string, port: { protective?: readonly string[]; protectiveLookup?: Readonly<Record<string, { placedBy: string; refField: string; flagField: string }>> }, operation: string, requestJson: unknown): boolean {
  if (port.protective?.includes(operation) !== true) return false
  const look = port.protectiveLookup?.[operation]
  if (!look) return true
  const ref = typeof requestJson === 'object' && requestJson !== null ? (requestJson as Record<string, unknown>)[look.refField] : undefined
  if (typeof ref !== 'string') return false
  const placed = db.get<{ sale_flag: number }>('SELECT sale_flag FROM outbox WHERE user_id = ? AND provider = ? AND operation = ? AND provider_ref = ?', userId, provider, look.placedBy, ref)
  return placed !== undefined && placed.sale_flag === 0 // no record of the order, or a protective sale: not protective
}

/** The idempotency key an authority derives for its one call: never chosen by the caller. */
export function keyOfAuthority(a: { authority: string; approval_id: string | null; authority_id: string | null; execution_id: string | null; protectiveRef?: string }): string {
  if (a.authority === 'approval') return `qed.${a.approval_id}`
  if (a.authority === 'standing') return `qed.s.${a.authority_id}.${a.execution_id}`
  return `qed.p.${a.protectiveRef ?? ''}`
}
/** Kept for the approval case. */
export const keyOfApproval = (approvalId: string): string => `qed.${approvalId}`

/** The hash the worker recomputes: it covers everything that says what is asked and for whom, and the money mode. */
export function outboxRequestHash(r: { port: string; provider: string; operation: string; idempotency_key: string; user_id: string; written_mode: string; request_json: string }): string {
  return createHash('sha256').update(canonical({ port: r.port, provider: r.provider, operation: r.operation, key: r.idempotency_key, user: r.user_id, mode: r.written_mode, request: parse<RequestJson>(r.request_json, null) })).digest('hex')
}

/** The sum of the positive postings of an entry, per asset and per instrument, in minor units (what the entry moves). */
export function entryMoved(db: Pick<Db, 'all'>, entryId: string): Map<string, bigint> {
  const out = new Map<string, bigint>()
  for (const p of db.all<{ instrument_id: string | null; asset_id: string; amount_text: string }>('SELECT instrument_id, asset_id, amount_text FROM postings WHERE entry_id = ?', entryId)) {
    const v = BigInt(p.amount_text)
    if (v > 0n) for (const k of new Set([p.asset_id, p.instrument_id].filter((x): x is string => !!x))) out.set(k, (out.get(k) ?? 0n) + v)
  }
  return out
}

/** Words in a request that would RAISE what can move: a protective call carries none (an amount, a limit, a cap). */
const RAISING_KEYS = /^(amount|limit|limits|max\w*|cap|raise|increase|budget|quota)$/i
export function raisingFieldIn(v: unknown, path = ''): string | null {
  if (Array.isArray(v)) { for (const x of v) { const f = raisingFieldIn(x, path); if (f) return f }; return null }
  if (typeof v === 'object' && v !== null) {
    if ('minor' in (v as object) && 'instrument' in (v as object)) return path || 'an amount'
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) { if (RAISING_KEYS.test(k)) return `${path}${k}`; const f = raisingFieldIn(x, `${path}${k}.`); if (f) return f }
  }
  return null
}

const requestAmount = (requestJson: string): { instrument: string; minor: bigint } | null => {
  const r = fromRequestJson(parse<RequestJson>(requestJson, null)) as { amount?: { instrument?: unknown; minor?: unknown } } | null
  return r?.amount && typeof r.amount.minor === 'bigint' && typeof r.amount.instrument === 'string' ? { instrument: r.amount.instrument, minor: r.amount.minor } : null
}

/**
 * The write of one row, in the CALLER's transaction (it throws when none is open). `entryId` is the household entry made INSIDE this call (writeMovement): only
 * that function can supply it, so an entry cannot be an old one or another household's. See writeOutbox and writeMovement.
 */
function writeRow(db: Db, i: OutboxInput, now: number, entryId: string | null): string {
  if (!db.inTransaction) throw new OutboxError('no_transaction', 'The outbox row is written in the same transaction as the ledger entry and the register row: none is open.')
  const port = portById(i.port)
  if (!port) throw new OutboxError('unknown_port', `There is no port "${i.port}".`)
  if (port.queued === false) throw new OutboxError('not_queued', `The ${i.port} port is not queued in the outbox.`)
  if (!port.changes.includes(i.operation)) throw new OutboxError('not_a_change', `"${i.operation}" is not a method of the ${i.port} port that changes something; only a change is queued.`)
  if (!/^[a-z][a-z0-9-]{1,40}$/.test(i.provider)) throw new OutboxError('bad_provider', 'A provider id is lower-case letters, digits and hyphens.')
  const moving = port.moving?.includes(i.operation) === true
  const reqJson = toRequestJson(i.request)
  const protective = isProtectiveCall(db, i.userId, i.provider, port, i.operation, reqJson)
  const direction = protective ? 'protective' : 'raising'
  const bad = personalFieldIn(reqJson)
  if (bad) throw new OutboxError('personal_data', `The request carries a person's own data ("${bad}"): an outbox row is kept for good, so it names a deletable record ("party:<id>") instead.`)
  const fieldBad = requestFieldProblem(i.port, reqJson, { db, userId: i.userId, provider: i.provider })
  if (fieldBad) throw new OutboxError(/does not exist for this household|no record of at/.test(fieldBad) ? 'unrecorded_reference' : 'field_not_allowed', fieldBad)
  const request_json = JSON.stringify(reqJson)
  const a = i.authority
  let approval_id: string | null = null, actor_id: string | null = null, authority_id: string | null = null, execution_id: string | null = null, payee_key: string | null = null
  let ap: (ApprovalForProof & { cancelled_at: number | null; consumed_at: number | null }) | undefined
  if (a.kind === 'approval') {
    ap = db.get('SELECT * FROM approvals WHERE id = ?', a.approvalId)
    if (!ap || ap.user_id !== i.userId) throw new OutboxError('no_approval', 'The call needs the owner\'s approval of this household, and there is none by that id.')
    approval_id = a.approvalId
  } else if (a.kind === 'protective') {
    if (!protective) throw new OutboxError('not_protective', `${i.operation} can raise what can move${port.protectiveLookup?.[i.operation] ? ' (cancelling a protective sale raises exposure, and QED has no record that this order is not one)' : ''}: it needs a signed approval, not an approver's say-so.`)
    // O-22 means exactly what /api/stop needs, session rule included: a sign-in-only session with no fresh passkey confirmation cannot
    if (a.session.signinOnly && !a.session.stepUpFresh) throw new OutboxError('authority_restricted', 'This session was opened with a passkey that signs in only, so it cannot write a protective call. Confirm with your passkey first.')
    const m = membership(db, i.userId, a.actorId)
    if (!m || !canSign(m.role)) throw new OutboxError('not_permitted', 'A protective call needs an approver of this household, as stopping does.')
    const raising = raisingFieldIn(reqJson)
    if (raising) throw new OutboxError('raises', `A protective call carries nothing that could raise what can move ("${raising}").`)
    if (!/^[A-Za-z0-9_.-]{8,100}$/.test(a.ref)) throw new OutboxError('bad_key', 'A protective call\'s reference is 8 to 100 characters of letters, digits and _ . -')
    actor_id = a.actorId
  } else {
    if (!requestAmount(request_json)) throw new OutboxError('amount_required', 'A call under a standing authority states its amount.')
    authority_id = a.authorityId; execution_id = a.executionId
    payee_key = readerFor(a.authorityKind, i.port)?.payeeKey?.(db, i.userId, fromRequestJson(reqJson)) ?? null
    if (!/^[A-Za-z0-9_-]{4,60}$/.test(a.authorityId) || !/^[A-Za-z0-9_-]{4,60}$/.test(a.executionId)) throw new OutboxError('bad_key', 'An authority\'s and an execution\'s ids are 4 to 60 characters of letters, digits, _ and -')
  }
  const idempotency_key = keyOfAuthority({ authority: a.kind, approval_id, authority_id, execution_id, protectiveRef: a.kind === 'protective' ? a.ref : undefined })
  if (!isIdempotencyKey(idempotency_key)) throw new OutboxError('bad_key', 'The authority cannot make an idempotency key.')
  // for a placing call that a port's protective cancel is judged by, the flag it was placed with (from the signed request) is recorded with the row
  const placing = Object.values(port.protectiveLookup ?? {}).find((l) => l.placedBy === i.operation)
  const sale_flag = placing && (reqJson as Record<string, unknown>)?.[placing.flagField] === true ? 1 : 0
  if (placing && typeof (reqJson as Record<string, unknown>)?.[placing.flagField] !== 'boolean') throw new OutboxError('field_required', `${i.operation} states ${placing.flagField} (a protective sale or not): a later cancel is judged by it.`)
  const mode = storeMode(db)
  const base = { port: i.port, provider: i.provider, operation: i.operation, idempotency_key, user_id: i.userId, written_mode: mode, request_json }
  const request_hash = outboxRequestHash(base)
  const have = db.get<OutboxRow>('SELECT * FROM outbox WHERE provider = ? AND idempotency_key = ?', i.provider, idempotency_key)
  if (have) {
    if (have.request_hash !== request_hash || have.ledger_entry_id !== entryId) throw new OutboxError('approval_spent', 'This authority already authorised a different call: one approval, or one execution, pays once.')
    return have.id
  }
  if (moving) {
    if (!entryId) throw new OutboxError('entry_required', `${i.operation} moves money: it is written with writeMovement, which posts the ledger entry in the same call.`)
    const want = requestAmount(request_json)
    if (!want) throw new OutboxError('amount_required', `${i.operation} moves money: its request states the amount.`)
    if (entryMoved(db, entryId).get(want.instrument) !== want.minor) throw new OutboxError('amount_differs', 'The request\'s amount is not what the ledger entry moves.')
  }
  const id = newId('obx', now)
  const rule = a.kind === 'approval' ? bindingFor(ap!.purpose, i.port) : undefined
  if (a.kind === 'approval') {
    if (!rule) throw new OutboxError('no_binding', `No rule says what an approval for "${ap!.purpose}" authorises on the ${i.port} port, so none authorises this call.`)
    const prospective = { id, ...base, request_hash, approval_id, economic_id: i.economicId ?? null, ledger_entry_id: entryId, state: 'pending', created_at: now } as unknown as OutboxRow
    const why = rule(ap!, prospective)
    if (why) throw new OutboxError('not_authorised', `The approval does not authorise this call: ${why}.`)
    consumeApproval(db, i.userId, a.approvalId, ap!.subject, ap!.doc_hash, now) // spent here, in this transaction: confirmed, not withdrawn, not used, within five minutes, proven by passkey
  }
  db.tx(() => db.run(`INSERT INTO outbox (id, user_id, port, provider, operation, idempotency_key, request_json, request_hash, authority, direction, lane, object_ref, approval_id, actor_id, authority_id, execution_id, authority_kind, payee_key, sale_flag, economic_id, ledger_entry_id, register_id, written_mode, state, next_attempt_at, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
  id, i.userId, i.port, i.provider, i.operation, idempotency_key, request_json, request_hash, a.kind, direction, protective ? 'protective' : 'normal', i.objectRef ?? null, approval_id, actor_id, authority_id, execution_id, a.kind === 'standing' ? a.authorityKind : null, payee_key, sale_flag, i.economicId ?? null, entryId, i.registerId ?? null, mode, now, now, now))
  logMove(db, id, null, 'pending', '', 'written', now)
  if (a.kind === 'standing') {
    try { spendExecution(db, i.port, i.userId, { authorityId: a.authorityId, kind: a.authorityKind, executionId: a.executionId, amount: requestAmount(request_json)! }, fromRequestJson(reqJson), id, now) } catch (e) { if (e instanceof AuthorityRefused) throw new OutboxError(e.code, e.message); throw e }
  }
  audit(db, now, i.userId, 'outbox', a.kind === 'approval' ? 'outbox.approval-spent' : a.kind === 'standing' ? 'outbox.execution-spent' : 'outbox.protective', id, { approvalId: approval_id, authorityId: authority_id, executionId: execution_id, actorId: actor_id, port: i.port, provider: i.provider, operation: i.operation })
  return id
}

/** An operation that does NOT move money (a freeze, a revoke, a consent, a card, a session): in the caller's transaction. A moving operation is refused here: it is written with writeMovement. */
export function writeOutbox(db: Db, i: OutboxInput, now: number): string {
  if (portById(i.port)?.moving?.includes(i.operation)) throw new OutboxError('entry_required', `${i.operation} moves money: it is written with writeMovement, which posts the ledger entry in the same call.`)
  return writeRow(db, i, now, null)
}

/**
 * THE ONE FUNCTION where the ledger entry, the authority and the outbox row meet for a call that MOVES MONEY (review B1, M6, round 3). It posts the household's
 * ledger entry ITSELF (the LEDGER lane's register row is written beside it, by the same caller, in the same transaction) and writes the row with that entry's
 * id: so the entry is of this household (it is posted for `userId`), made in this very transaction (it exists because this call made it; `post` is idempotent by its
 * `ref`, so a repeat returns the same entry), unused by any other call (UNIQUE(ledger_entry_id)), and the request's `amount` is checked against what it moves.
 * For an `approval` authority it also spends the approval; for a `standing` one it spends the execution and debits the meter; both in this transaction.
 * Returns the row's id and the entry's.
 */
/** Operations that bring money BACK to the household: never held. Every other moving operation (a payout, a send, a pay, a debit, a fill, an escrow hold) is outward. */
const RETURNING: ReadonlySet<string> = new Set(['refund', 'returnPayment'])
const heldOutward = (db: Db, userId: string, operation: string): boolean => !RETURNING.has(operation) && refusesDebit(db, userId) !== null

export function writeMovement(db: Db, i: OutboxInput & { entry: EntryInput }, now: number): { id: string; entryId: string } {
  if (heldOutward(db, i.userId, i.operation)) throw new OutboxError('payment_not_sent', DEBIT_HOLD_WORDS) // R17 RISK (round 3, item 1): a debit hold stops every outward movement
  if (!db.inTransaction) throw new OutboxError('no_transaction', 'The outbox row is written in the same transaction as the ledger entry and the register row: none is open.')
  if (i.entry.userId !== i.userId) throw new OutboxError('entry_not_household', 'The ledger entry is of another household.')
  if (!portById(i.port)?.moving?.includes(i.operation)) throw new OutboxError('not_moving', `${i.operation} does not move money: it is written with writeOutbox.`)
  const { entry, ...rest } = i
  const e = post(db, entry)
  return { id: writeRow(db, rest, now, e.id), entryId: e.id }
}

export const outboxRow = (db: Pick<Db, 'get'>, id: string): OutboxRow | undefined => db.get<OutboxRow>('SELECT * FROM outbox WHERE id = ?', id)

// ------------------------------------------------------------------------------------------------ moving a row (the one writer) and its log

/** One line of the append-only log, in the caller's transaction. */
export function logMove(db: Db, outboxId: string, from: string | null, to: string, by: string, detail: string, now: number): void {
  db.tx(() => {
    const seq = (db.get<{ s: number }>('SELECT COALESCE(MAX(seq), 0) + 1 AS s FROM outbox_log WHERE outbox_id = ?', outboxId)?.s ?? 1)
    db.run('INSERT INTO outbox_log (id, seq, outbox_id, at, from_state, to_state, claimed_by, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', newId('olg', now), seq, outboxId, now, from, to, by, detail.slice(0, 300))
  })
}

/**
 * The ONE writer of a row's state: a compare-and-swap on the state AND the claimer (so a claim taken away, or a row moved by another worker, changes nothing
 * and says so), refusing an illegal pair BEFORE it writes, and logging every move in the same transaction.
 */
export function moveRow(db: Db, cur: Pick<OutboxRow, 'id' | 'state' | 'claimed_by' | 'claimed_at'>, set: Record<string, string | number | null>, now: number, by: string): void {
  const to = (typeof set.state === 'string' ? set.state : cur.state) as OutboxState
  if (!isLegalMove(cur.state, to)) throw new IllegalMove(cur.state, to)
  const cols = Object.keys(set)
  db.tx(() => {
    const r = db.run(`UPDATE outbox SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ? AND state = ? AND claimed_by = ? AND claimed_at = ?`, ...cols.map((c) => set[c]!), now, cur.id, cur.state, cur.claimed_by, cur.claimed_at)
    if (r.changes !== 1) throw new LostClaim()
    if (to !== cur.state) logMove(db, cur.id, cur.state, to, by, typeof set.error === 'string' ? set.error : '', now)
  })
}

/**
 * A call that will never be sent keeps no ledger entry: the entry written with it is REVERSED, by a reversing entry (the same lines, negated) in the same
 * transaction as the move that ends the call. Idempotent by its own `ref`. Returns the reversing entry's id, or null when the row had no entry.
 */
export function reverseCallEntry(db: Db, row: Pick<OutboxRow, 'user_id' | 'ledger_entry_id'>, now: number, why: string): string | null {
  if (!row.ledger_entry_id) return null
  const e = db.get<{ kind: string; ref: string; user_id: string }>('SELECT kind, ref, user_id FROM entries WHERE id = ? AND user_id = ?', row.ledger_entry_id, row.user_id)
  if (!e) return null
  const lines = db.all<{ code: string; amount_text: string }>('SELECT a.code AS code, p.amount_text AS amount_text FROM postings p JOIN accounts a ON a.id = p.account_id WHERE p.entry_id = ?', row.ledger_entry_id)
  return post(db, { userId: row.user_id, ts: now, kind: e.kind, ref: `reverse:${e.ref}`, memo: `reversal of ${e.ref}: ${why}`.slice(0, 200), lines: lines.map((l) => ({ account: l.code, amount: -BigInt(l.amount_text) })) }).id
}

/**
 * The owner withdraws a call: an UNSENT row (pending) moves to `cancelled`; once it is sending, in doubt or finished, it is too late and the answer says so
 * plainly. `none`: no call was written for this approval.
 */
export function cancelCallOf(db: Db, userId: string, approvalId: string, now: number): 'cancelled' | 'too_late' | 'finished' | 'none' {
  const row = db.get<OutboxRow>('SELECT * FROM outbox WHERE approval_id = ? AND user_id = ?', approvalId, userId)
  if (!row) return 'none'
  if (row.state === 'cancelled') return 'cancelled'
  if (row.state === 'pending') {
    // the move and the reversal of its entry are ONE transaction; a worker that claimed the row first makes the move a LostClaim, which the caller answers as too late (409)
    try { db.tx(() => { moveRow(db, row, { state: 'cancelled', error: 'withdrawn by the owner before it was sent' }, now, 'owner'); reverseCallEntry(db, row, now, 'withdrawn before it was sent') }) } catch (e) { if (e instanceof LostClaim) return 'too_late'; throw e }
    return 'cancelled'
  }
  return FINAL_STATES.includes(row.state) && !['accepted', 'settled'].includes(row.state) ? 'finished' : 'too_late'
}

/** A standing authority was revoked: its unsent rows move to cancelled (a row already sending or in doubt is the worker's to settle). Returns the ids. */
export function cancelUnsentForAuthority(db: Db, authorityId: string, now: number): string[] {
  const out: string[] = []
  db.tx(() => {
    for (const row of db.all<OutboxRow>("SELECT * FROM outbox WHERE authority_id = ? AND state = 'pending'", authorityId)) { moveRow(db, row, { state: 'cancelled', error: 'the authority was revoked before it was sent' }, now, 'authority'); reverseCallEntry(db, row, now, 'the authority was revoked'); out.push(row.id) }
  })
  return out
}

// ------------------------------------------------------------------------------------------------ what the worker proves before a call

/**
 * Whether the row may be sent, proven afresh from the AUTHORITY and not from the row: its hash and key, the store's mode, no personal data, a ledger entry of
 * this household of the request's amount for a money-moving operation, the append-only log (a row already accepted is never sent), the port table's own direction;
 * then by authority: `approval` (spent by THIS row, not withdrawn, proven by passkey, the binding names this row), `protective` (the actor is still an approver and
 * the operation is still declared protective and carries nothing that raises), `standing` (the authority unrevoked and proven, every term met, the execution's own
 * record in the meter). Returns null when it may be sent, else a fixed reading of why not.
 */
export function reproveRow(db: Db, row: OutboxRow, sendNow?: number): string | null {
  if (outboxRequestHash(row) !== row.request_hash) return 'the row was changed after it was written: its hash no longer matches'
  const key = keyOfAuthority({ authority: row.authority, approval_id: row.approval_id, authority_id: row.authority_id, execution_id: row.execution_id, protectiveRef: row.idempotency_key.replace(/^qed\.p\./, '') })
  if (row.idempotency_key !== key) return 'the row\'s idempotency key is not the one its authority derives'
  if (row.written_mode !== storeMode(db)) return `the row was written in ${row.written_mode} mode and this store is ${storeMode(db)}`
  const port = portById(row.port)
  if (!port || !port.changes.includes(row.operation)) return 'the port does not declare this operation a change'
  if ((isProtectiveCall(db, row.user_id, row.provider, port, row.operation, parse<unknown>(row.request_json, null)) ? 'protective' : 'raising') !== row.direction) return 'the row\'s direction is not the port\'s'
  if (personalFieldIn(parse<unknown>(row.request_json, null))) return 'the request carries a person\'s own data'
  if (db.get("SELECT 1 FROM outbox_log WHERE outbox_id = ? AND to_state IN ('accepted', 'settled')", row.id)) return 'the log shows this call was already accepted by the provider'
  if (port.moving?.includes(row.operation)) {
    if (heldOutward(db, row.user_id, row.operation)) return DEBIT_HOLD_WORDS // R17 RISK (round 3, item 1): the worker re-proves before any call, so a hold placed after the row was written stops it too
    if (!row.ledger_entry_id) return 'the call moves money and names no ledger entry'
    if (!db.get('SELECT 1 FROM entries WHERE id = ? AND user_id = ?', row.ledger_entry_id, row.user_id)) return 'the ledger entry the row belongs to does not exist for this household'
    const want = requestAmount(row.request_json)
    if (!want || entryMoved(db, row.ledger_entry_id).get(want.instrument) !== want.minor) return 'the ledger entry does not move the request\'s amount'
  } else if (row.ledger_entry_id && !db.get('SELECT 1 FROM entries WHERE id = ? AND user_id = ?', row.ledger_entry_id, row.user_id)) return 'the ledger entry the row belongs to does not exist for this household'
  if (row.authority === 'protective') {
    if (row.direction !== 'protective') return 'a protective authority cannot send a call that can raise what can move'
    const m = row.actor_id ? membership(db, row.user_id, row.actor_id) : undefined
    if (!m || !canSign(m.role)) return 'the person who wrote it is no longer an approver of this household'
    if (raisingFieldIn(parse<unknown>(row.request_json, null))) return 'a protective call carries something that could raise what can move'
    return null
  }
  if (row.authority === 'standing') return standingProblem(db, row, sendNow ?? row.created_at)
  const a = db.get<ApprovalForProof & { cancelled_at: number | null; consumed_at: number | null }>('SELECT * FROM approvals WHERE id = ?', row.approval_id ?? '')
  if (!a || a.user_id !== row.user_id) return 'there is no approval of this household by that id'
  if (a.cancelled_at !== null) return 'the approval was withdrawn'
  if (a.consumed_at === null || a.consumed_at !== row.created_at) return 'the approval was not spent by this very row'
  if (db.get<{ n: number }>('SELECT COUNT(*) n FROM outbox WHERE approval_id = ?', row.approval_id ?? '')!.n !== 1) return 'more than one row claims this approval'
  const proof = approvalProof(db, a)
  if (!proof.ok) return proof.detail
  const rule = bindingFor(a.purpose, row.port)
  if (!rule) return `no rule says what an approval for "${a.purpose}" authorises on the ${row.port} port, so none authorises this call`
  const why = rule(a, row)
  if (why) return `the approval does not authorise this call: ${why}`
  return null
}

function standingProblem(db: Db, row: OutboxRow, sendNow: number): string | null {
  const ex = db.get<{ outbox_id: string; minor: string; instrument: string }>('SELECT outbox_id, minor, instrument FROM authority_executions WHERE authority_id = ? AND execution_id = ?', row.authority_id ?? '', row.execution_id ?? '')
  if (!ex || ex.outbox_id !== row.id) return 'the execution\'s own record is missing or is another row\'s'
  const want = requestAmount(row.request_json)
  if (!want || want.instrument !== ex.instrument || want.minor.toString() !== ex.minor) return 'the execution\'s record is for another amount'
  const reader = readerFor(row.authority_kind ?? '', row.port)
  const r = reader?.read(db, row.authority_id ?? '')
  if (!r) return 'the authority cannot be read'
  if (r.userId !== row.user_id) return 'the authority is another household\'s'
  const payeeKey = reader?.payeeKey?.(db, row.user_id, fromRequestJson(parse<RequestJson>(row.request_json, null))) ?? null
  if (payeeKey !== row.payee_key) return 'the payee the request is for is not the one recorded when it was written'
  return termsProblem(db, r, { authorityId: row.authority_id ?? '', kind: row.authority_kind ?? '', executionId: row.execution_id ?? '', amount: want, payeeKey }, row.created_at, true, sendNow)
}

// ------------------------------------------------------------------------------------------------ settling an in-doubt row from a statement

/** How long an in-doubt row of a provider with no lookup waits for a statement that covers it before it goes to an operator. */
export const STATEMENT_WAIT_MS = 3 * 86_400_000

/** A move that is only made if the row is still where it was read: false when it is not (another writer got there first). */
function tryMove(db: Db, row: OutboxRow, set: Record<string, string | number | null>, now: number): boolean {
  try { moveRow(db, row, set, now, 'statement'); return true } catch (e) { if (e instanceof LostClaim) return false; throw e }
}

/** The direction an operation's money moves in the provider's account: collections and debits arrive, everything else leaves. */
const DIRECTION: Readonly<Record<string, 'in' | 'out'>> = { collect: 'in', debit: 'in' }

/**
 * A statement settles an in-doubt row (amendment A2): a line that carries the row's idempotency key as QED's reference proves that the provider acted, IF it
 * is the same money in the same direction in the same account: its amount equals the request's (instrument and minor units), its direction is the
 * operation's, and the statement is of the account the caller expects. A line that carries the key and differs in any of these is not a settlement: the row
 * goes to an operator with the difference named. Nothing is sent.
 */
export function settleFromStatement(db: Db, provider: string, st: { account: string; lines: readonly StatementLine[] }, expect: { account: string }, now: number): { settled: string[]; operator: string[] } {
  const out = { settled: [] as string[], operator: [] as string[] }
  db.tx(() => {
    for (const row of db.all<OutboxRow>("SELECT * FROM outbox WHERE provider = ? AND state = 'in_doubt'", provider)) {
      const line = st.lines.find((l) => l.qedReference === row.idempotency_key)
      if (!line) continue
      const req = fromRequestJson(parse<RequestJson>(row.request_json, null)) as { amount?: { instrument?: string; minor?: bigint } }
      // a RETURN line carries the payout's own key, and means the opposite of paid: it never settles the row as done, it settles it as returned (same amount, money coming back)
      if (line.kind === 'return') {
        const same = !!req.amount && line.amount.instrument === req.amount.instrument && line.amount.minor === req.amount.minor && st.account === expect.account && line.direction !== (DIRECTION[row.operation] ?? 'out')
        if (tryMove(db, row, same ? { state: 'returned', provider_ref: line.reference, settled_by: 'statement', error: 'the provider returned it' } : { state: 'operator', error: 'a return line carries this call\'s reference but not its amount, account or direction' }, now)) (same ? out.settled : out.operator).push(row.id)
        continue
      }
      const problems: string[] = []
      if (st.account !== expect.account) problems.push('the statement is of another account')
      if (line.direction !== (DIRECTION[row.operation] ?? 'out')) problems.push('the line moves money the other way')
      if (!req.amount || line.amount.instrument !== req.amount.instrument || line.amount.minor !== req.amount.minor) problems.push('the line\'s amount is not the request\'s')
      if (problems.length) { if (tryMove(db, row, { state: 'operator', error: `the statement carries this call's reference but ${problems.join(' and ')}` }, now)) out.operator.push(row.id); continue }
      if (tryMove(db, row, { state: 'settled', provider_ref: line.reference, settled_by: 'statement', error: null }, now)) out.settled.push(row.id)
    }
  })
  return out
}

/** The statement for `provider` covered up to `coveredUntil` and carried no line for these rows: what a statement cannot settle goes to an operator. */
export function escalateUnsettled(db: Db, provider: string, coveredUntil: number, now: number): string[] {
  const out: string[] = []
  db.tx(() => {
    for (const row of db.all<OutboxRow>("SELECT * FROM outbox WHERE provider = ? AND state = 'in_doubt' AND in_doubt_since > 0 AND in_doubt_since <= ?", provider, coveredUntil)) {
      if (tryMove(db, row, { state: 'operator', error: 'the provider\'s statement covers this call and carries no line for it' }, now)) out.push(row.id)
    }
  })
  return out
}
