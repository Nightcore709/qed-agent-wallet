/**
 * Resolving an `operator` row (R17, round 4). An operator row is where the framework stops: the provider may or may not have acted and no statement or lookup
 * can say. It must not stay there forever (it blocks the household's deletion and, counted wrongly, readiness), so two people may resolve it to what the evidence
 * shows: `settled` (it happened), `failed` (it did not: its ledger entry is reversed) or `returned` (it happened and came back). FOUR EYES, verified HERE and nowhere else: each of the two steps is a
 * passkey ASSERTION by an enrolled operator's credential (the `operator_credentials` the OPS lane's enrolment fills), checked inside this module against the stored public key
 * and the server's own challenge (the same WebAuthn check an approval gets: approval-proof.ts assertionProblem). The operator is the person OF THE VERIFIED CREDENTIAL; no
 * caller names who proposed or approved, and none supplies a verifier. A different person must approve than proposed, and an operator who belongs to the row's household
 * is refused. The OPS console only collects the assertions and shows the screens.
 * Evidence is references only (a statement line, a provider reference, a ticket): never a name or free text. Nothing here sends anything to a provider.
 */
import { createHash } from 'node:crypto'
import { audit, type Db, newId } from './core.ts'
import { assertionProblem, expectedRelyingParty } from './approval-proof.ts'
import { LostClaim, moveRow, type OutboxRow, reverseCallEntry } from './outbox.ts'
import { membership } from './workspaces.ts'
import { assertionOrigins, previousRpIdHashes } from './origin-switch.ts'
import { canonical } from '../shared/sha256.ts'

export type Resolution = 'settled' | 'failed' | 'returned'
export class ResolutionRefused extends Error { readonly code: string; constructor(code: string, message: string) { super(message); this.name = 'ResolutionRefused'; this.code = code } }

/** A WebAuthn assertion as the browser returns it (base64url): the credential, the authenticator data, the client data and the signature. */
export interface Assertion { credentialId: string; authenticatorData: string; clientDataJSON: string; signature: string }

/** A proposal nobody approves lapses after this long, and stops blocking its row. */
export const PROPOSAL_LIFE_MS = 24 * 3_600_000
const REF = /^[A-Za-z0-9][A-Za-z0-9_.:-]{3,79}$/
const CODE = /^[a-z][a-z-]{2,59}$/
export interface Evidence { statementRef?: string; providerRef?: string; ticket?: string }
const sha = (t: string): Buffer => createHash('sha256').update(t).digest()
const b64u = (s: unknown): Buffer | null => (typeof s === 'string' && s.length > 0 && /^[A-Za-z0-9_-]+={0,2}$/.test(s) ? Buffer.from(s, 'base64url') : null)

export function resolutionHash(r: { id: string; outboxId: string; to: string; reason: string; evidence: Evidence; proposedBy: string }): string { return createHash('sha256').update(canonical(r)).digest('hex') }
/** What the PROPOSER's passkey signs (the console asks the browser to sign this challenge). */
export const proposalChallenge = (p: { outboxId: string; to: string; reason: string; evidence: Evidence }): Uint8Array => new Uint8Array(sha(`qed/outbox-resolution/propose/v1\n${canonical(p)}`))
/** What the APPROVER's passkey signs. */
export const approvalChallengeFor = (resolutionHashHex: string): Uint8Array => new Uint8Array(sha(`qed/outbox-resolution/approve/v1\n${resolutionHashHex}`))

/**
 * The operator a verified assertion belongs to: the credential must be an enrolled, unrevoked operator credential, and the assertion must verify over `challenge`
 * for this installation's relying party. Returns the person, or throws. This is the ONLY way a person is named in this module.
 */
function verifiedOperator(db: Db, a: Assertion, challenge: Uint8Array): { personId: string; credentialId: string } {
  const c = db.get<{ person_id: string; public_key: Uint8Array; revoked_at: number }>('SELECT person_id, public_key, revoked_at FROM operator_credentials WHERE credential_id = ?', typeof a?.credentialId === 'string' ? a.credentialId : '')
  if (!c || c.revoked_at > 0) throw new ResolutionRefused('not_operator', 'That passkey is not an enrolled operator\'s.')
  const ad = b64u(a.authenticatorData), cd = b64u(a.clientDataJSON), sig = b64u(a.signature)
  if (!ad || !cd || !sig) throw new ResolutionRefused('no_assertion', 'There is no passkey assertion to check.')
  const rp = expectedRelyingParty(db)
  const why = assertionProblem(c.public_key, { authenticatorData: ad, clientDataJSON: cd, signature: sig }, { challenge, origins: assertionOrigins(rp), rpIdHash: sha(rp.id), previousRpIdHashes: previousRpIdHashes(rp) })
  if (why) throw new ResolutionRefused('no_assertion', `The operator's passkey assertion does not verify: ${why}`)
  return { personId: c.person_id, credentialId: a.credentialId }
}
/** An operator who belongs to the household a row is for does not resolve it: they are not a second pair of eyes. */
function outsideHousehold(db: Db, row: OutboxRow, personId: string): void {
  if (personId === row.user_id || membership(db, row.user_id, personId)) throw new ResolutionRefused('own_household', 'An operator who belongs to this household cannot resolve its call.')
}

export function proposeResolution(db: Db, i: { outboxId: string; to: Resolution; reason: string; evidence: Evidence; assertion: Assertion }, now: number): { id: string; hash: string; proposedBy: string } {
  const row = db.get<OutboxRow>('SELECT * FROM outbox WHERE id = ?', i.outboxId)
  if (!row) throw new ResolutionRefused('not_found', 'There is no such call.')
  if (row.state !== 'operator') throw new ResolutionRefused('not_operator_row', 'Only a call that waits for an operator is resolved here.')
  if (!['settled', 'failed', 'returned'].includes(i.to)) throw new ResolutionRefused('bad_target', 'A call is resolved to settled, failed or returned.')
  if (typeof i.reason !== 'string' || !CODE.test(i.reason) || /\d{6,}/.test(i.reason)) throw new ResolutionRefused('bad_reason', 'The reason is a short lower-case code (letters and hyphens).')
  const ev = Object.entries(i.evidence ?? {}).filter(([, v]) => v !== undefined)
  if (!ev.length) throw new ResolutionRefused('no_evidence', 'A resolution needs evidence: a statement line, a provider reference or a ticket.')
  for (const [k, v] of ev) if (!['statementRef', 'providerRef', 'ticket'].includes(k) || typeof v !== 'string' || !REF.test(v)) throw new ResolutionRefused('bad_evidence', 'Evidence is references only: a statement line, a provider reference or a ticket.')
  const op = verifiedOperator(db, i.assertion, proposalChallenge({ outboxId: i.outboxId, to: i.to, reason: i.reason, evidence: i.evidence }))
  outsideHousehold(db, row, op.personId)
  if (db.get('SELECT 1 FROM outbox_resolutions WHERE outbox_id = ? AND approved_at = 0 AND withdrawn_at = 0 AND proposed_at > ?', i.outboxId, now - PROPOSAL_LIFE_MS)) throw new ResolutionRefused('already_proposed', 'A resolution of this call is already waiting for its second operator.')
  const id = newId('res', now)
  const hash = resolutionHash({ id, outboxId: i.outboxId, to: i.to, reason: i.reason, evidence: i.evidence, proposedBy: op.personId })
  db.tx(() => {
    db.run('INSERT INTO outbox_resolutions (id, outbox_id, to_state, reason, evidence_json, proposed_by, proposed_credential, proposed_at, resolution_hash, approved_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)', id, i.outboxId, i.to, i.reason, JSON.stringify(i.evidence), op.personId, op.credentialId, now, hash)
    audit(db, now, row.user_id, 'operator', 'outbox.resolution.proposed', i.outboxId, { resolution: id, to: i.to, reason: i.reason, evidence: i.evidence, by: op.personId })
  })
  return { id, hash, proposedBy: op.personId }
}

/** The second operator approves, by an assertion over the resolution's hash. The approver is the person of the verified credential, a DIFFERENT person from the proposer. */
export function approveResolution(db: Db, i: { id: string; assertion: Assertion }, now: number): { approvedBy: string } {
  const r = db.get<{ id: string; outbox_id: string; to_state: Resolution; reason: string; evidence_json: string; proposed_by: string; proposed_at: number; resolution_hash: string; approved_at: number; withdrawn_at: number }>('SELECT * FROM outbox_resolutions WHERE id = ?', i.id)
  if (!r) throw new ResolutionRefused('not_found', 'There is no such resolution.')
  if (r.approved_at > 0) throw new ResolutionRefused('already_approved', 'This resolution was already approved.')
  if (r.withdrawn_at > 0) throw new ResolutionRefused('withdrawn', 'The proposer took this resolution back.')
  if (now - r.proposed_at > PROPOSAL_LIFE_MS) throw new ResolutionRefused('expired', 'This proposal lapsed: nobody approved it in time. Propose it again.')
  const evidence = JSON.parse(r.evidence_json) as Evidence
  if (resolutionHash({ id: r.id, outboxId: r.outbox_id, to: r.to_state, reason: r.reason, evidence, proposedBy: r.proposed_by }) !== r.resolution_hash) throw new ResolutionRefused('changed', 'The resolution was changed after it was proposed.')
  const op = verifiedOperator(db, i.assertion, approvalChallengeFor(r.resolution_hash))
  if (op.personId === r.proposed_by) throw new ResolutionRefused('same_person', 'A resolution is approved by a different operator than the one who proposed it.')
  const row = db.get<OutboxRow>('SELECT * FROM outbox WHERE id = ?', r.outbox_id)
  if (!row || row.state !== 'operator') throw new ResolutionRefused('not_operator_row', 'The call no longer waits for an operator.')
  outsideHousehold(db, row, op.personId)
  try {
    db.tx(() => {
      moveRow(db, row, { state: r.to_state, settled_by: 'operator', error: `resolved by two operators: ${r.reason}`, ...(evidence.providerRef ? { provider_ref: evidence.providerRef } : {}) }, now, 'operator')
      if (r.to_state === 'failed') reverseCallEntry(db, row, now, 'resolved as not made, by two operators')
      db.run('UPDATE outbox_resolutions SET approved_by = ?, approved_at = ?, approval_ref = ? WHERE id = ?', op.personId, now, op.credentialId, r.id)
      audit(db, now, row.user_id, 'operator', 'outbox.resolution.approved', r.outbox_id, { resolution: r.id, to: r.to_state, proposedBy: r.proposed_by, approvedBy: op.personId })
    })
  } catch (e) { if (e instanceof LostClaim) throw new ResolutionRefused('moved', 'The call moved while it was being resolved.'); throw e }
  return { approvedBy: op.personId }
}

/** What the PROPOSER's passkey signs to take a proposal back. */
export const withdrawChallenge = (resolutionHashHex: string): Uint8Array => new Uint8Array(sha(`qed/outbox-resolution/withdraw/v1\n${resolutionHashHex}`))
/** The proposer takes a proposal back (so it no longer blocks its row), by their own passkey assertion. Only the proposer may; an approved one cannot be withdrawn. */
export function withdrawProposal(db: Db, i: { id: string; assertion: Assertion }, now: number): void {
  const r = db.get<{ outbox_id: string; proposed_by: string; resolution_hash: string; approved_at: number; withdrawn_at: number }>('SELECT outbox_id, proposed_by, resolution_hash, approved_at, withdrawn_at FROM outbox_resolutions WHERE id = ?', i.id)
  if (!r) throw new ResolutionRefused('not_found', 'There is no such resolution.')
  if (r.approved_at > 0) throw new ResolutionRefused('already_approved', 'This resolution was already approved.')
  if (r.withdrawn_at > 0) throw new ResolutionRefused('withdrawn', 'The proposer already took this resolution back.')
  const op = verifiedOperator(db, i.assertion, withdrawChallenge(r.resolution_hash))
  if (op.personId !== r.proposed_by) throw new ResolutionRefused('not_proposer', 'Only the operator who proposed a resolution takes it back.')
  db.tx(() => {
    db.run('UPDATE outbox_resolutions SET withdrawn_at = ? WHERE id = ? AND approved_at = 0', now, i.id)
    audit(db, now, db.get<{ user_id: string }>('SELECT user_id FROM outbox WHERE id = ?', r.outbox_id)?.user_id ?? null, 'operator', 'outbox.resolution.withdrawn', r.outbox_id, { resolution: i.id, by: op.personId })
  })
}
