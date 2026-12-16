/**
 * The console's side of resolving an operator outbox row (R17 OPS, item 9; docs/handoff/r17/ops-console.md, "Outbox rows").
 *
 * The four eyes themselves, and the check of both passkey assertions, are server/outbox-resolution.ts's and nobody else's: this module only
 *   - ENROLS: writes into `operator_credentials` exactly what that module verifies against (the person, the credential id and the COSE public
 *     key copied from the person's own passkey), for a person who stands as an operator and holds the finance role, and revokes it when they
 *     no longer do (`syncOperatorCredential`, called when a role is granted or removed);
 *   - SHOWS the rows that wait for an operator and the resolutions proposed for them (finance), without a name or contact;
 *   - COLLECTS the assertions: it makes the challenge (the module's own), asks the operator's enrolled passkey to sign it, and hands the
 *     assertion back to the module, which decides. A refusal of the module is shown as its words.
 * Every look and every step is a row of the operators' audit chain.
 */
import { AppError, type Db, notFound, parse } from '../core.ts'
import { beginReauth, finishReauth } from '../passkeys.ts'
import { approvalChallengeFor, approveResolution, type Evidence, type Resolution, proposalChallenge, proposeResolution, ResolutionRefused } from '../outbox-resolution.ts'
import { type Operator, requireSees, standing } from './access.ts'
import { appendOps } from './audit-chain.ts'
import { assertionFrom } from './proof.ts'
import { mayApprove, mayPropose, rolesOf } from './roles.ts'
import type { KindDeps } from './kinds.ts'
import type { OpsReq } from './http.ts'

/**
 * Makes `operator_credentials` say what is true now of one person: enrolled with their console passkey when they stand as an operator with the
 * finance role (the role that resolves rows), revoked otherwise. The key is copied from the person's own passkey, which must be theirs, in force
 * and able to approve. Idempotent; returns whether the person is enrolled afterwards.
 */
export function syncOperatorCredential(db: Db, deps: KindDeps, personId: string, now: number): boolean {
  return db.tx(() => {
    const st = standing(db, deps.dir, deps.settings, personId)
    const op = st.operator
    const wanted = op !== null && rolesOf(db, deps.settings, personId).includes('finance') ? op.credentialId : null
    const c = wanted === null ? undefined : db.get<{ person_id: string; public_key: Uint8Array; removed_at: number | null; suspended_at: number | null; authority: string }>('SELECT person_id, public_key, removed_at, suspended_at, authority FROM webauthn_credentials WHERE id = ?', wanted)
    const ok = wanted !== null && !!c && c.person_id === personId && c.removed_at === null && c.suspended_at === null && c.authority === 'full'
    if (!ok) {
      db.run('UPDATE operator_credentials SET revoked_at = ? WHERE person_id = ? AND revoked_at = 0', now, personId)
      return false
    }
    // any other credential of this person stops counting; this one is enrolled (or enrolled again, with the key as it is now)
    db.run('UPDATE operator_credentials SET revoked_at = ? WHERE person_id = ? AND revoked_at = 0 AND credential_id <> ?', now, personId, wanted)
    const have = db.get<{ person_id: string }>('SELECT person_id FROM operator_credentials WHERE credential_id = ?', wanted)
    if (have && have.person_id !== personId) throw new AppError(409, 'credential_taken', 'That passkey is recorded for another operator.')
    if (have) db.run('UPDATE operator_credentials SET public_key = ?, revoked_at = 0 WHERE credential_id = ?', c!.public_key, wanted)
    else db.run('INSERT INTO operator_credentials (credential_id, person_id, public_key, enrolled_at, revoked_at) VALUES (?, ?, ?, ?, 0)', wanted, personId, c!.public_key, now)
    return true
  })
}

const refused = (e: unknown): never => {
  if (e instanceof ResolutionRefused) throw new AppError(e.code === 'not_operator' || e.code === 'same_person' || e.code === 'own_household' ? 403 : 409, e.code, e.message)
  throw e
}

interface RowOut { id: string; port: string; operation: string; household: string; mode: string; direction: string; attempts: number; since: number; error: string | null; providerRef: string | null; resolution: ResolutionOut | null }
interface ResolutionOut { id: string; to: Resolution; reason: string; evidence: Evidence; proposedBy: string; proposedAt: number; hash: string; mine: boolean }

/** Finance: the rows that wait for an operator, with a resolution proposed for each, if one is. No name, no contact, no request body. */
export function outboxRows(db: Db, op: Operator, now: number, ip: string | null): { rows: RowOut[] } {
  requireSees(op, 'outbox')
  appendOps(db, { who: op.personId, role: op.roles.join('+'), action: 'outbox.list', subject: null, why: 'Viewed the outbox rows waiting for an operator' }, now, ip)
  const rows = db.all<{ id: string; port: string; operation: string; user_id: string; written_mode: string; direction: string; attempts: number; created_at: number; error: string | null; provider_ref: string | null }>(`SELECT id, port, operation, user_id, written_mode, direction, attempts, created_at, error, provider_ref FROM outbox WHERE state = 'operator' ORDER BY created_at, id LIMIT 200`)
  return { rows: rows.map((r) => {
    const p = db.get<{ id: string; to_state: Resolution; reason: string; evidence_json: string; proposed_by: string; proposed_at: number; resolution_hash: string }>('SELECT id, to_state, reason, evidence_json, proposed_by, proposed_at, resolution_hash FROM outbox_resolutions WHERE outbox_id = ? AND approved_at = 0 AND withdrawn_at = 0 ORDER BY proposed_at DESC LIMIT 1', r.id)
    return { id: r.id, port: r.port, operation: r.operation, household: r.user_id, mode: r.written_mode, direction: r.direction, attempts: r.attempts, since: r.created_at, error: r.error, providerRef: r.provider_ref,
      resolution: p ? { id: p.id, to: p.to_state, reason: p.reason, evidence: parse<Evidence>(p.evidence_json, {}), proposedBy: p.proposed_by, proposedAt: p.proposed_at, hash: p.resolution_hash, mine: p.proposed_by === op.personId } : null }
  }) }
}

const REPAIR = (): AppError => new AppError(403, 'credential_not_enrolled', 'Your passkey is not enrolled for resolving calls. Ask an admin to check your finance role.')
/** Whether this operator's console passkey is the one enrolled for resolving rows (it must be: the module checks the same table). */
function enrolled(db: Db, op: Operator, now: number, deps: KindDeps): void {
  if (!syncOperatorCredential(db, deps, op.personId, now)) throw REPAIR()
}
const target = (v: unknown): Resolution => (v === 'settled' || v === 'failed' || v === 'returned' ? v : ((): never => { throw new AppError(400, 'bad_target', 'A call is resolved to settled, failed or returned.', { to: 'settled, failed or returned' }) })())
const evidenceOf = (v: unknown): Evidence => {
  const e = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  return { ...(typeof e.statementRef === 'string' ? { statementRef: e.statementRef.trim() } : {}), ...(typeof e.providerRef === 'string' ? { providerRef: e.providerRef.trim() } : {}), ...(typeof e.ticket === 'string' ? { ticket: e.ticket.trim() } : {}) }
}

/** Step one of proposing: the operator's passkey is asked to sign the module's own challenge for exactly these terms. */
export async function proposeBegin(r: OpsReq, op: Operator, deps: KindDeps): Promise<unknown> {
  if (!mayPropose(op.roles, 'outbox-settle')) throw new AppError(403, 'not_permitted', 'Your console roles may not propose this.')
  enrolled(r.db, op, r.now, deps)
  const row = r.db.get('SELECT 1 FROM outbox WHERE id = ? AND state = ?', r.params[0] ?? '', 'operator')
  if (!row) throw notFound('That call')
  const terms = { outboxId: r.params[0]!, to: target(r.body.to), reason: typeof r.body.reason === 'string' ? r.body.reason.trim() : '', evidence: evidenceOf(r.body.evidence) }
  return beginReauth(r.db, r.rp, op.personId, 'approval', proposalChallenge(terms), { ops: 'outbox-propose', ...terms }, r.now, [op.credentialId])
}
/** Step two: the assertion goes to the module, which verifies it against the enrolled key and stores the proposal. */
export async function proposeFinish(r: OpsReq, firstOp: Operator, deps: KindDeps, again: () => Operator): Promise<unknown> {
  const done = await finishReauth(r.db, r.rp, r.session, 'approval', { challengeId: r.body.challengeId, response: r.body.response }, r.now, r.ip)
  const op = again() // the roles as they are after the passkey prompt
  const c = done.context as { ops?: string; outboxId?: string; to?: Resolution; reason?: string; evidence?: Evidence }
  if (c.ops !== 'outbox-propose' || !c.outboxId || !c.to || typeof c.reason !== 'string' || !c.evidence) throw new AppError(409, 'wrong_challenge', 'That signature was not made for a resolution.')
  if (!mayPropose(op.roles, 'outbox-settle') || op.personId !== firstOp.personId) throw new AppError(403, 'not_permitted', 'Your console roles may not propose this.')
  enrolled(r.db, op, r.now, deps)
  try {
    return r.db.tx(() => {
      const out = proposeResolution(r.db, { outboxId: c.outboxId!, to: c.to!, reason: c.reason!, evidence: c.evidence!, assertion: assertionFrom(r.body.response) }, r.now)
      if (out.proposedBy !== op.personId) throw new AppError(403, 'not_permitted', 'The signature is not yours.')
      appendOps(r.db, { who: op.personId, role: 'finance', action: 'outbox.propose', subject: `outbox:${c.outboxId}`, why: `Proposed to resolve as ${c.to}: ${c.reason}`, data: { resolution: out.id, to: c.to, hash: out.hash } }, r.now, r.ip)
      return out
    })
  } catch (e) { return refused(e) }
}

/** Step one of approving: the module's approval challenge over the resolution's own hash. */
export async function approveBeginRes(r: OpsReq, op: Operator, deps: KindDeps): Promise<unknown> {
  if (!mayApprove(op.roles, 'outbox-settle')) throw new AppError(403, 'not_permitted', 'Your console roles may not approve this.')
  enrolled(r.db, op, r.now, deps)
  const res = r.db.get<{ resolution_hash: string; proposed_by: string }>('SELECT resolution_hash, proposed_by FROM outbox_resolutions WHERE id = ? AND approved_at = 0 AND withdrawn_at = 0', r.params[0] ?? '')
  if (!res) throw notFound('That resolution')
  if (res.proposed_by === op.personId) throw new AppError(403, 'same_person', 'A resolution is approved by a different operator than the one who proposed it.')
  return beginReauth(r.db, r.rp, op.personId, 'approval', approvalChallengeFor(res.resolution_hash), { ops: 'outbox-approve', id: r.params[0], hash: res.resolution_hash }, r.now, [op.credentialId])
}
export async function approveFinish(r: OpsReq, firstOp: Operator, deps: KindDeps, again: () => Operator): Promise<unknown> {
  const done = await finishReauth(r.db, r.rp, r.session, 'approval', { challengeId: r.body.challengeId, response: r.body.response }, r.now, r.ip)
  const op = again()
  const c = done.context as { ops?: string; id?: string }
  if (c.ops !== 'outbox-approve' || c.id !== (r.params[0] ?? '')) throw new AppError(409, 'wrong_challenge', 'That signature was not made to approve this resolution.')
  if (!mayApprove(op.roles, 'outbox-settle') || op.personId !== firstOp.personId) throw new AppError(403, 'not_permitted', 'Your console roles may not approve this.')
  enrolled(r.db, op, r.now, deps)
  try {
    return r.db.tx(() => {
      const row = r.db.get<{ outbox_id: string; to_state: string }>('SELECT outbox_id, to_state FROM outbox_resolutions WHERE id = ?', c.id ?? '')
      const out = approveResolution(r.db, { id: c.id!, assertion: assertionFrom(r.body.response) }, r.now)
      appendOps(r.db, { who: op.personId, role: 'finance', action: 'outbox.approve', subject: `outbox:${row?.outbox_id ?? 'unknown'}`, why: `Approved resolving the call as ${row?.to_state ?? 'resolved'}`, data: { resolution: c.id, approvedBy: out.approvedBy } }, r.now, r.ip)
      return { state: 'applied', approvedBy: out.approvedBy }
    })
  } catch (e) { return refused(e) }
}
