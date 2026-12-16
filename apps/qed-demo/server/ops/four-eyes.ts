/**
 * Four eyes for operators' sensitive actions (R17 OPS; docs/handoff/r17/ops-console.md, "Sensitive actions: four eyes").
 *
 * A proposal is a document the SERVER makes (kind, target, parameters, a plain summary, the reason, the proposer, the times, the store's
 * money mode) and its SHA-256 hash. Two different enrolled operators sign the SAME hash with a WebAuthn assertion, each with the passkey
 * recorded at their enrolment:
 *   propose  challenge = SHA-256("qed/ops/v1/propose\n" id "\n" hash)   (the proposer's fresh step-up)
 *   approve  challenge = SHA-256("qed/ops/v1/approve\n" id "\n" hash)   (then the effect runs in the same transaction)
 * The two challenges differ, so a proposer's assertion can never stand for an approval.
 *
 * Refused: one person in both places, or two accounts whose identity checks are of one person; a member of the household concerned, or the
 * operator the action is about; a role that may not propose or approve the kind; a document changed after it was signed; a proposal past
 * 24 hours; an assertion made over another challenge or by another passkey; a proposer who no longer stands (removed, unenrolled).
 *
 * Both assertions are kept, and `proposalProof` verifies them again from the stored bytes on every read. Every step is a row of the
 * operators' audit chain. Four eyes is the operators' own control: it is never a household's approval (O-22), so no kind moves money a
 * household has not signed for.
 */
import { AppError, bad, type Db, j, newId, notFound, parse } from '../core.ts'
import { storeMode } from '../mode.ts'
import { sha256hex } from '../receipts.ts'
import { canonical } from '../../shared/sha256.ts'
import { appendOps } from './audit-chain.ts'
import { concerned, type Operator, standing } from './access.ts'
import { handlerOf, type KindDeps } from './kinds.ts'
import { type Assertion, assertionWhy, docOf, opsChallenge, proposalProof, type ProposalDoc, proposalRow, type ProposalRow, type ProposalState } from './proof.ts'
import { isKind, type Kind, KINDS, mayApprove, mayPropose, type OpsRole, rolesOf } from './roles.ts'

export const PROPOSAL_TTL_MS = 24 * 3600_000
export { assertionFrom, assertionWhy, opsChallenge, proposalProof, proposalRow } from './proof.ts'
export type { Assertion, ProposalDoc, ProposalRow, ProposalState, Step } from './proof.ts'
export interface Draft { id: string; body: string; hash: string; challenge: Uint8Array; doc: ProposalDoc }

import { reasonOf } from './reason.ts'
export { reasonOf }
/** Builds the document of a proposal for the proposer to sign. Nothing is stored until the signature comes back (`submitProposal`). */
export function draftProposal(db: Db, deps: KindDeps, op: Operator, input: { kind: unknown; target: unknown; params?: unknown; why: unknown }, now: number): Draft {
  if (!isKind(input.kind)) throw bad('That is not a kind of action the console knows.', { kind: Object.keys(KINDS).join(', ') })
  const kind = input.kind
  if (!mayPropose(op.roles, kind)) throw new AppError(403, 'not_permitted', 'Your console roles may not propose this.')
  const h = handlerOf(kind)
  const unavailable = h.available(db, deps)
  if (unavailable) throw new AppError(409, 'not_in_this_build', unavailable)
  const why = reasonOf(input.why)
  const params = input.params && typeof input.params === 'object' && !Array.isArray(input.params) ? (input.params as Record<string, unknown>) : {}
  const v = h.validate(db, deps, typeof input.target === 'string' ? input.target : '', params, now)
  if (v.about === op.personId) throw new AppError(403, 'concerned', 'An operator never proposes an action about themselves.')
  if (v.concerned !== null && concerned(db, op.personId, v.concerned)) throw new AppError(403, 'concerned', 'An operator never acts on a household they belong to.')
  const id = newId('opp', now)
  const role = op.roles.find((r) => (KINDS[kind].proposes as readonly OpsRole[]).includes(r))!
  const doc: ProposalDoc = { v: 1, id, kind, target: v.target, params: v.params, summary: v.summary, why, proposer: op.personId, proposerRole: role, createdAt: now, expiresAt: now + PROPOSAL_TTL_MS, mode: storeMode(db), concerned: v.concerned, about: v.about }
  const body = canonical(doc), hash = sha256hex(body)
  return { id, body, hash, challenge: opsChallenge('propose', id, hash), doc }
}

/** Stores a proposal signed by its proposer. The document is the one the server drafted (kept server-side between the two steps). */
export function submitProposal(db: Db, deps: KindDeps, op: Operator, draft: { id: string; body: string; hash: string }, a: Assertion, now: number, ip: string | null = null): ProposalRow {
  const doc = parse<ProposalDoc | null>(draft.body, null)
  if (!doc || sha256hex(draft.body) !== draft.hash || canonical(doc) !== draft.body || doc.id !== draft.id) throw new AppError(409, 'changed', 'The proposal is not the one that was drafted. Nothing was stored.')
  if (doc.proposer !== op.personId) throw new AppError(403, 'not_permitted', 'A proposal is signed by the operator who drafted it.')
  if (now > doc.expiresAt) throw new AppError(409, 'expired', 'That draft has expired. Draft it again.')
  if (!mayPropose(op.roles, doc.kind)) throw new AppError(403, 'not_permitted', 'Your console roles may not propose this.')
  const why = assertionWhy(db, op.personId, op.credentialId, a, opsChallenge('propose', doc.id, draft.hash))
  if (why) throw new AppError(403, 'signature_refused', `That signature does not count: ${why}.`)
  return db.tx(() => {
    // asked again, in the transaction that stores it: what was true at the draft must still be
    const v = handlerOf(doc.kind).validate(db, deps, doc.target, doc.params, now)
    if (v.target !== doc.target || canonical(v.params) !== canonical(doc.params)) throw new AppError(409, 'changed', 'What the proposal is about has changed since it was drafted. Draft it again.')
    if (v.about === op.personId || (v.concerned !== null && concerned(db, op.personId, v.concerned))) throw new AppError(403, 'concerned', 'An operator never proposes an action about themselves or a household they belong to.')
    db.run(`INSERT INTO ops_proposals (id, kind, target, body, doc_hash, proposer_id, proposer_assertion, state, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`, doc.id, doc.kind, doc.target, draft.body, draft.hash, op.personId, j(a), now, doc.expiresAt)
    appendOps(db, { who: op.personId, role: doc.proposerRole, action: 'proposal.open', subject: `proposal:${doc.id}`, why: doc.why, data: { kind: doc.kind, target: doc.target, hash: draft.hash } }, now, ip)
    return proposalRow(db, doc.id)!
  })
}

/** Why this operator may not approve this proposal now, or null. */
export function approvalProblem(db: Db, deps: KindDeps, approver: Operator, p: ProposalRow, now: number): string | null {
  const doc = docOf(p)
  if (!doc) return 'its document cannot be read'
  if (p.state !== 'open') return `it is ${p.state}, not open`
  if (now > doc.expiresAt) return 'it has expired' // the signed document's time: the column beside it is not signed and counts for nothing
  if (approver.personId === p.proposer_id) return 'one operator never both proposes and approves'
  const proposer = standing(db, deps.dir, deps.settings, p.proposer_id)
  if (!proposer.operator) return 'its proposer no longer stands as an operator'
  if (proposer.operator.subject === approver.subject) return 'its proposer and you are one person by your identity checks'
  if (!mayPropose(rolesOf(db, deps.settings, p.proposer_id), doc.kind)) return 'its proposer no longer holds a role that may propose it'
  if (!mayApprove(approver.roles, doc.kind)) return 'your console roles may not approve this kind'
  if (doc.about === approver.personId) return 'it is about you'
  if (doc.concerned !== null && concerned(db, approver.personId, doc.concerned)) return 'you belong to the household it concerns'
  if (doc.concerned !== null && concerned(db, p.proposer_id, doc.concerned)) return 'its proposer belongs to the household it concerns'
  return null
}

/**
 * Approves and carries out a proposal, in one transaction. If the effect is refused (what it was about changed), the proposal is recorded as
 * refused with the reason and the approver's signature, and nothing else changes.
 */
export function approveProposal(db: Db, deps: KindDeps, approver: Operator, id: string, a: Assertion, now: number, ip: string | null = null): { state: ProposalState; outcome: string } {
  const p = proposalRow(db, id)
  if (!p) throw notFound('That proposal')
  const unsound = proposalProof(db, p)
  if (unsound.length) throw new AppError(409, 'proposal_unsound', `That proposal does not prove itself: ${unsound.join('; ')}.`)
  const problem = approvalProblem(db, deps, approver, p, now)
  if (problem) throw new AppError(p.state === 'open' && now <= (docOf(p)?.expiresAt ?? 0) ? 403 : 409, 'cannot_approve', `You cannot approve it: ${problem}.`)
  const why = assertionWhy(db, approver.personId, approver.credentialId, a, opsChallenge('approve', p.id, p.doc_hash))
  if (why) throw new AppError(403, 'signature_refused', `That signature does not count: ${why}.`)
  const doc = docOf(p)!
  const role = approver.roles.find((r) => (KINDS[doc.kind].approves as readonly OpsRole[]).includes(r))!
  try {
    return db.tx(() => {
      // asked again before this proposal counts as applied, so that it is never part of the state it is checked against
      const h = handlerOf(doc.kind)
      const v = h.validate(db, deps, doc.target, doc.params, now)
      if (v.target !== doc.target || canonical(v.params) !== canonical(doc.params)) throw new AppError(409, 'changed', 'What the proposal is about has changed since it was proposed.')
      if (db.run(`UPDATE ops_proposals SET approver_id = ?, approver_assertion = ?, state = 'applied', decided_at = ?, decided_by = ? WHERE id = ? AND state = 'open'`, approver.personId, j(a), now, approver.personId, p.id).changes !== 1) throw new AppError(409, 'not_open', 'That proposal was decided meanwhile.')
      const outcome = h.apply(db, deps, { id: p.id, target: doc.target, params: doc.params }, now)
      db.run('UPDATE ops_proposals SET outcome = ? WHERE id = ?', outcome, p.id)
      appendOps(db, { who: approver.personId, role, action: 'proposal.applied', subject: `proposal:${p.id}`, why: `Approved: ${doc.summary}`, data: { kind: doc.kind, target: doc.target, hash: p.doc_hash, outcome } }, now, ip)
      return { state: 'applied' as const, outcome }
    })
  } catch (e) {
    if (!(e instanceof AppError) || e.code === 'not_open' || e.code === 'audit_moved') throw e
    const outcome = e.message
    db.tx(() => {
      if (db.run(`UPDATE ops_proposals SET approver_id = ?, approver_assertion = ?, state = 'refused', outcome = ?, decided_at = ?, decided_by = ? WHERE id = ? AND state = 'open'`, approver.personId, j(a), outcome, now, approver.personId, p.id).changes !== 1) throw new AppError(409, 'not_open', 'That proposal was decided meanwhile.')
      appendOps(db, { who: approver.personId, role, action: 'proposal.refused', subject: `proposal:${p.id}`, why: `Approved, but refused when carried out: ${outcome}`.slice(0, 300), data: { kind: doc.kind, target: doc.target, hash: p.doc_hash } }, now, ip)
    })
    return { state: 'refused', outcome }
  }
}

/** Withdraws an open proposal: its proposer, or an admin. It changes nothing that can move. */
export function withdrawProposal(db: Db, op: Operator, id: string, why: unknown, now: number, ip: string | null = null): ProposalRow {
  const reason = reasonOf(why)
  const p = proposalRow(db, id)
  if (!p) throw notFound('That proposal')
  if (p.proposer_id !== op.personId && !op.roles.includes('admin')) throw new AppError(403, 'not_permitted', 'Only its proposer or an admin withdraws a proposal.')
  return db.tx(() => {
    if (db.run(`UPDATE ops_proposals SET state = 'withdrawn', outcome = ?, decided_at = ?, decided_by = ? WHERE id = ? AND state = 'open'`, reason, now, op.personId, id).changes !== 1) throw new AppError(409, 'not_open', 'That proposal is not open.')
    appendOps(db, { who: op.personId, role: p.proposer_id === op.personId ? (docOf(p)?.proposerRole ?? 'admin') : 'admin', action: 'proposal.withdraw', subject: `proposal:${id}`, why: reason, data: { kind: p.kind } }, now, ip)
    return proposalRow(db, id)!
  })
}

/** Marks open proposals past their time as expired, each with its row in the chain. */
export function expireProposals(db: Db, now: number): number {
  // the signed document's time decides, never the unsigned column: read in code, from the open proposals (there are few)
  const due = db.all<{ id: string; kind: string; body: string }>(`SELECT id, kind, body FROM ops_proposals WHERE state = 'open' ORDER BY created_at`).filter((p) => now > (docOf(p)?.expiresAt ?? 0))
  let n = 0
  for (const p of due) db.tx(() => {
    if (db.run(`UPDATE ops_proposals SET state = 'expired', decided_at = ? WHERE id = ? AND state = 'open'`, now, p.id).changes !== 1) return
    appendOps(db, { who: 'qed', role: 'system', action: 'proposal.expire', subject: `proposal:${p.id}`, why: 'Not approved within 24 hours', data: { kind: p.kind } }, now, null)
    n++
  })
  return n
}

export interface ProposalView {
  id: string; kind: Kind; what: string; target: string; summary: string; why: string; proposer: string; createdAt: number; expiresAt: number
  state: ProposalState; outcome: string | null; approver: string | null; decidedAt: number | null; hash: string
  /** Whether both stored signatures verify again now; the reasons when not. */
  proof: string[]
  mine: boolean
  /** Why you may not approve it, or null when you may. */
  cannotApprove: string | null
}
export function viewOf(db: Db, deps: KindDeps, viewer: Operator, p: ProposalRow, now: number): ProposalView {
  const doc = docOf(p)
  return {
    id: p.id, kind: p.kind as Kind, what: isKind(p.kind) ? KINDS[p.kind].what : p.kind, target: p.target, summary: doc?.summary ?? '', why: doc?.why ?? '', proposer: p.proposer_id,
    createdAt: doc?.createdAt ?? p.created_at, expiresAt: doc?.expiresAt ?? p.expires_at, state: p.state, outcome: p.outcome, approver: p.approver_id, decidedAt: p.decided_at, hash: p.doc_hash,
    proof: proposalProof(db, p), mine: p.proposer_id === viewer.personId, cannotApprove: approvalProblem(db, deps, viewer, p, now),
  }
}
/** The proposals an operator may see: those of the kinds their roles propose or approve, newest first. */
export function proposalsFor(db: Db, deps: KindDeps, viewer: Operator, now: number, opts: { open?: boolean } = {}): ProposalView[] {
  expireProposals(db, now)
  const kinds = (Object.keys(KINDS) as Kind[]).filter((k) => mayPropose(viewer.roles, k) || mayApprove(viewer.roles, k))
  if (!kinds.length) return []
  const rows = db.all<ProposalRow>(`SELECT * FROM ops_proposals WHERE kind IN (${kinds.map(() => '?').join(', ')})${opts.open ? ` AND state = 'open'` : ''} ORDER BY created_at DESC, id DESC LIMIT 200`, ...kinds)
  return rows.map((p) => viewOf(db, deps, viewer, p, now))
}
