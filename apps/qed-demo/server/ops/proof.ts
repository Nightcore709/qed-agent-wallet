/**
 * The proof of a four-eyes proposal (R17 OPS), with nothing else in it, so that the roles (server/ops/roles.ts) and the four-eyes engine
 * (server/ops/four-eyes.ts) can both ask it without importing one another.
 *
 * A proposal proves itself when its document matches its hash and its columns; its proposer's stored passkey assertion verifies over the
 * propose challenge; and its approver's, if any, over the approve challenge, by a different person. The two challenges differ, so a
 * proposer's assertion can never stand for an approval.
 */
import { type Db, parse } from '../core.ts'
import { assertionProblem, expectedRelyingParty } from '../approval-proof.ts'
import { sha256hex } from '../receipts.ts'
import type { Kind, OpsRole } from './roles.ts'

export type Step = 'propose' | 'approve'
/** The challenge one step signs: the step, the proposal's id and its document's hash, and nothing else. */
export const opsChallenge = (step: Step, id: string, hash: string): Uint8Array => new Uint8Array(Buffer.from(sha256hex(`qed/ops/v1/${step}\n${id}\n${hash}`), 'hex'))

export interface ProposalDoc {
  v: 1; id: string; kind: Kind; target: string; params: Record<string, unknown>; summary: string; why: string
  proposer: string; proposerRole: OpsRole; createdAt: number; expiresAt: number; mode: string; concerned: string | null; about: string | null
}
/** A WebAuthn assertion as the browser gave it (base64url), kept so it can be verified again from these bytes alone. */
export interface Assertion { credentialId: string; authenticatorData: string; clientDataJSON: string; signature: string }
export type ProposalState = 'open' | 'applied' | 'refused' | 'withdrawn' | 'expired'
export interface ProposalRow {
  id: string; kind: string; target: string; body: string; doc_hash: string; proposer_id: string; proposer_assertion: string
  approver_id: string | null; approver_assertion: string | null; state: ProposalState; outcome: string | null
  created_at: number; expires_at: number; decided_at: number | null; decided_by: string | null
}

/** The assertion from the browser's AuthenticationResponseJSON, as stored. */
export function assertionFrom(response: unknown): Assertion {
  const r = (response ?? {}) as { id?: unknown; response?: { authenticatorData?: unknown; clientDataJSON?: unknown; signature?: unknown } }
  const s = (v: unknown): string => (typeof v === 'string' ? v : '')
  return { credentialId: s(r.id), authenticatorData: s(r.response?.authenticatorData), clientDataJSON: s(r.response?.clientDataJSON), signature: s(r.response?.signature) }
}

/**
 * Why this assertion does not count as `personId`'s signature over `challenge`, or null when it does: made by the passkey recorded at the
 * person's enrolment (`credentialId`), which belongs to them; over exactly this challenge, for this installation's relying party, at an
 * origin it accepts, with the user present and verified. `inForce` (every new signature, and every open proposal): the passkey can also
 * still approve and is neither removed nor suspended. A decided proposal's signatures are proved as they were made.
 */
export function assertionWhy(db: Pick<Db, 'get'>, personId: string, credentialId: string, a: Assertion, challenge: Uint8Array, inForce = true): string | null {
  if (a.credentialId !== credentialId) return 'it was made by another passkey than the one recorded at enrolment'
  const c = db.get<{ person_id: string; public_key: Uint8Array; removed_at: number | null; suspended_at: number | null; authority: string }>('SELECT person_id, public_key, removed_at, suspended_at, authority FROM webauthn_credentials WHERE id = ?', credentialId)
  if (!c || c.person_id !== personId) return 'its passkey is not this operator\'s'
  if (inForce && (c.removed_at !== null || c.suspended_at !== null)) return 'its passkey has been removed or suspended'
  if (inForce && c.authority !== 'full') return 'its passkey signs in only'
  const b = (s: string): Buffer | null => (/^[A-Za-z0-9_-]+={0,2}$/.test(s) ? Buffer.from(s, 'base64url') : null)
  const ad = b(a.authenticatorData), cd = b(a.clientDataJSON), sig = b(a.signature)
  if (!ad || !cd || !sig) return 'it is malformed'
  const rp = expectedRelyingParty(db as Db)
  return assertionProblem(new Uint8Array(c.public_key), { authenticatorData: ad, clientDataJSON: cd, signature: sig }, { challenge, origins: rp.origins, rpIdHash: Buffer.from(sha256hex(rp.id), 'hex') })
}

export const docOf = (p: Pick<ProposalRow, 'body'>): ProposalDoc | null => parse<ProposalDoc | null>(p.body, null)
export const proposalRow = (db: Pick<Db, 'get'>, id: string): ProposalRow | undefined => db.get<ProposalRow>('SELECT * FROM ops_proposals WHERE id = ?', id)

/**
 * Why the stored proposal does not prove itself, or an empty list: its document matches its hash and its columns; the proposer's stored
 * assertion verifies over the propose challenge; the approver's, if any, over the approve challenge, by a different person.
 */
export function proposalProof(db: Pick<Db, 'get'>, p: ProposalRow): string[] {
  const out: string[] = []
  const doc = docOf(p)
  if (!doc || sha256hex(p.body) !== p.doc_hash) return ['its document does not match its hash']
  if (doc.id !== p.id || doc.kind !== p.kind || doc.target !== p.target || doc.proposer !== p.proposer_id) out.push('its document does not match its record')
  const open = p.state === 'open'
  const pa = parse<Assertion | null>(p.proposer_assertion, null)
  const pw = pa ? assertionWhy(db, p.proposer_id, pa.credentialId, pa, opsChallenge('propose', p.id, p.doc_hash), open) : 'there is no proposer\'s signature'
  if (pw) out.push(`the proposer's signature does not count: ${pw}`)
  if (p.approver_id !== null) {
    if (p.approver_id === p.proposer_id) out.push('one person both proposed and approved it')
    const aa = parse<Assertion | null>(p.approver_assertion ?? '', null)
    const aw = aa ? assertionWhy(db, p.approver_id, aa.credentialId, aa, opsChallenge('approve', p.id, p.doc_hash), false) : 'there is no approver\'s signature'
    if (aw) out.push(`the approver's signature does not count: ${aw}`)
  }
  return out
}

/**
 * The document of an applied proposal of `kind` about `target` that proves itself (two signatures, by two people), or null: what a role
 * grant rests on (server/ops/roles.ts), and later a hold's release and a case's closing, so that a row written by hand gives nothing.
 */
export function provenDoc(db: Pick<Db, 'get'>, proposalId: string, kind: Kind, target: string): ProposalDoc | null {
  const p = proposalRow(db, proposalId)
  if (!p || p.state !== 'applied' || p.kind !== kind || p.target !== target || p.approver_id === null) return null
  const doc = docOf(p)
  return doc && proposalProof(db, p).length === 0 ? doc : null
}
