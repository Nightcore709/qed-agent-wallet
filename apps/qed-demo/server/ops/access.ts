/**
 * Who may use the operator console (R17 OPS; docs/handoff/r17/ops-console.md, "Who is an operator"). A person, never a household role, with
 * ALL of:
 *   1. listed by the owner by person id (the money mode's operator list) and enrolled with a passkey: the MONEY-MODE lane's stage 2 (server/operators.ts),
 *      read through `OperatorDirectory`, never copied;
 *   2. a passed identity check at the operator tier (server/ops/identity.ts);
 *   3. at least one console role (server/ops/roles.ts);
 *   4. a session opened with a passkey that can approve and is still in force (IN-088: privileged users sign in with more than one factor).
 * Anything less is refused with the same words, which say nothing about the console to someone who is not on the owner's list.
 */
import { AppError, type Db } from '../core.ts'
import type { Session } from '../auth.ts'
import { operatorIdentity } from './identity.ts'
import { type Act, type Designation, does, grantsOf, type OpsRole, type OpsSettings, rolesOf, sees, type View } from './roles.ts'

export interface Enrolment { credentialId: string | null; enrolledAt: number }
/** Who the money mode lists and enrols. The console asks nothing else about enrolment. */
export interface OperatorDirectory {
  /** Whether the owner's operator list (the money mode's setting) names this person id. */
  listed(personId: string): boolean
  /** The person's enrolment, with the passkey recorded at it; null when not enrolled. */
  enrolment(db: Db, personId: string): Enrolment | null
}
/** A build without the money mode's stage 2 lists and enrols nobody: the console is then closed to everyone. */
export const NOBODY: OperatorDirectory = { listed: () => false, enrolment: () => null }

export interface Operator {
  personId: string
  roles: OpsRole[]
  /** The passkey recorded at enrolment: the only one that signs a proposal or an approval. */
  credentialId: string
  /** The identity check's fingerprint: two operators who share one are one person. */
  subject: string
  designations: Designation[]
}
export type Missing = 'listed' | 'enrolled' | 'identity' | 'role'
export interface Standing { operator: Operator | null; missing: Missing[]; identityWhy: string | null }

/** Whether this person stands as an operator now, and if not, what is missing. Does not look at any session. */
export function standing(db: Db, dir: OperatorDirectory, settings: OpsSettings, personId: string): Standing {
  const missing: Missing[] = []
  if (!personId || !dir.listed(personId)) missing.push('listed')
  const e = personId ? dir.enrolment(db, personId) : null
  if (!e || !e.credentialId) missing.push('enrolled')
  const id = operatorIdentity(db, personId)
  if (!id.verified || !id.subject) missing.push('identity')
  const roles = rolesOf(db, settings, personId)
  if (!roles.length) missing.push('role')
  if (missing.length) return { operator: null, missing, identityWhy: id.why }
  const designations = grantsOf(db, personId).map((g) => g.designation).filter((d): d is Designation => d !== null)
  return { operator: { personId, roles, credentialId: e!.credentialId!, subject: id.subject!, designations }, missing: [], identityWhy: null }
}

const CLOSED = (): AppError => new AppError(403, 'not_an_operator', 'This is QED\'s operator console. It is open only to QED\'s operators.')

/** Whether the session was opened with a passkey that can still approve: not one that signs in only, not removed or suspended since. */
export function passkeySession(db: Pick<Db, 'get'>, s: Session, personId: string): boolean {
  if (s.authMethod !== 'passkey' || s.signinOnly === true || !s.credentialId) return false
  const c = db.get<{ person_id: string; removed_at: number | null; suspended_at: number | null; authority: string }>('SELECT person_id, removed_at, suspended_at, authority FROM webauthn_credentials WHERE id = ?', s.credentialId)
  return !!c && c.person_id === personId && c.removed_at === null && c.suspended_at === null && c.authority === 'full'
}

/** The operator acting on this request, or the refusal. Every console route asks this first. */
export function requireOperator(db: Db, dir: OperatorDirectory, settings: OpsSettings, s: Session, personId: string): Operator {
  const st = standing(db, dir, settings, personId)
  if (!st.operator) throw CLOSED()
  if (!passkeySession(db, s, personId)) throw new AppError(403, 'passkey_session_needed', 'The operator console opens only in a session signed in with a passkey that can approve. Sign out, then sign in with your passkey.')
  return st.operator
}

export function requireSees(op: Operator, v: View): void {
  if (!sees(op.roles, v)) throw new AppError(403, 'not_permitted', 'Your console roles do not include this view.')
}
export function requireDoes(op: Operator, a: Act): void {
  if (!does(op.roles, a)) throw new AppError(403, 'not_permitted', 'Your console roles do not include this action.')
}

/** Whether this person belongs to the household (workspace) concerned: their own, or one they are a member of in any role. */
export function concerned(db: Pick<Db, 'get'>, personId: string, workspaceId: string): boolean {
  return personId === workspaceId || !!db.get('SELECT 1 FROM memberships WHERE workspace_id = ? AND person_id = ? AND removed_at IS NULL', workspaceId, personId)
}
