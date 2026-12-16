/**
 * The operator console's roles (R17 OPS; docs/handoff/r17/ops-console.md, "Roles"). ONE table says what each role sees, what it does
 * alone and which four-eyes kinds it may propose or approve. Nothing else in the console decides who may do what.
 *
 * O-22 (the lead's decision, 10 Dec): an operation that can only REDUCE what can move needs exactly what today's emergency stop needs (an
 * approver's session), never less and never a passkey; anything that can RAISE what can move needs a signed approval. Every action here
 * declares its direction, and server/ops/roles.r17-ops.test.ts holds the table to that rule: what reduces is done alone, what raises is
 * four eyes, and nothing that reduces is ever four eyes. Four eyes is the operators' own control; it is never a household's approval.
 *
 * The admin role comes ONLY from the owner's configuration (`QED_OPS_ADMINS`, person ids). Every other role is a grant made under four
 * eyes by two admins and kept in `ops_roles`. Nobody is an operator by role alone: server/ops/access.ts also asks the money mode's
 * enrolment and a passed identity check.
 */
import { type Db, newId } from '../core.ts'
import { type ProposalDoc, provenDoc } from './proof.ts'

export const ROLES = ['support', 'finance', 'compliance', 'admin'] as const
export type OpsRole = typeof ROLES[number]
/** The roles a grant can give: admin comes from the owner's configuration only. */
export const GRANTABLE = ['support', 'finance', 'compliance'] as const
export type GrantableRole = typeof GRANTABLE[number]
/** RR-7.4: officers a reporting entity names, recorded as a designation on a compliance grant with the owner's appointment reference. */
export const DESIGNATIONS = ['principal-officer', 'designated-director'] as const
export type Designation = typeof DESIGNATIONS[number]

/** What can be looked at. Each view that shows personal data is audited with the reason the operator typed. */
export const VIEWS = ['proposals', 'households', 'claims', 'claim-detail', 'outbox', 'breaks', 'cases', 'holds', 'operators', 'audit', 'recovery'] as const
export type View = typeof VIEWS[number]

/** What moves money, or what can move, in which direction (O-22). `none`: records a fact and changes nothing that can move. */
export type Direction = 'reduces' | 'raises' | 'none'

/** What one operator does alone. Each of these reduces what can move, or changes nothing that can. */
export const ACTS = {
  'pause-household': { direction: 'reduces', by: ['support'], what: 'Pause what QED does on its own for a household; protective selling keeps running' },
  // Only the steps that touch no clock: what changes a claim's clocks or marks a duty met is four eyes (claim-reclassify, claim-duty-met).
  'claim-step': { direction: 'none', by: ['support', 'finance', 'compliance'], what: 'Record a step of a claim that touches no clock and meets no duty: passed to the partner, or a note' },
  'place-hold': { direction: 'reduces', by: ['compliance'], what: 'Place a debit hold on a household (the RISK lane\'s hold: debits only; credits still land)' },
  'withdraw-proposal': { direction: 'none', by: ['support', 'finance', 'compliance', 'admin'], what: 'Withdraw an open proposal (its proposer, or an admin)' },
} as const satisfies Record<string, { direction: Direction; by: readonly OpsRole[]; what: string }>
export type Act = keyof typeof ACTS

/** The sensitive actions: one operator proposes, a different one approves, each with a passkey assertion over the action's hash. */
export const KINDS = {
  'grant-role': { direction: 'none', proposes: ['admin'], approves: ['admin'], owner: 'OPS', what: 'Enrol an operator into the console: grant a role' },
  'remove-operator': { direction: 'none', proposes: ['admin'], approves: ['admin'], owner: 'OPS', what: 'Remove an operator from the console: end a role, or all of them' },
  'assisted-recovery': { direction: 'raises', proposes: ['support'], approves: ['support', 'compliance'], owner: 'OPS', what: 'Operator-assisted account recovery (switched off until the owner turns it on)' },
  'claim-reclassify': { direction: 'none', proposes: ['support', 'compliance'], approves: ['support', 'compliance'], owner: 'OPS', what: 'Reclassify a claim: the clocks of the kind reported stay, and may grow' },
  'claim-duty-met': { direction: 'none', proposes: ['support', 'compliance'], approves: ['support', 'compliance'], owner: 'OPS', what: 'Record that the partner met a duty of a claim (a provisional credit, a decision), with the partner\'s reference' },
  'outbox-settle': { direction: 'raises', proposes: ['finance'], approves: ['finance'], owner: 'ADAPTERS', what: 'Settle by hand an outbox call that is in doubt: record what the provider did' },
  'compensation': { direction: 'raises', proposes: ['finance'], approves: ['finance'], owner: 'LEDGER', what: 'A ledger compensation: corrects QED\'s own books or credits a household; never debits one' },
  'release-hold': { direction: 'raises', proposes: ['compliance'], approves: ['compliance'], owner: 'RISK', what: 'Release a debit hold' },
  'close-case': { direction: 'raises', proposes: ['compliance'], approves: ['compliance'], owner: 'RISK', what: 'Close a suspicious-activity case' },
} as const satisfies Record<string, { direction: Direction; proposes: readonly OpsRole[]; approves: readonly OpsRole[]; owner: 'OPS' | 'ADAPTERS' | 'LEDGER' | 'RISK'; what: string }>
export type Kind = keyof typeof KINDS
export const isKind = (k: unknown): k is Kind => typeof k === 'string' && Object.hasOwn(KINDS, k)

/** What each role sees (least data: server/ops/households.ts projects a household for the caller's role). */
export const SEES: Readonly<Record<OpsRole, readonly View[]>> = {
  support: ['proposals', 'households', 'claims', 'claim-detail', 'recovery'],
  finance: ['proposals', 'claims', 'outbox', 'breaks'],
  compliance: ['proposals', 'households', 'claims', 'claim-detail', 'cases', 'holds', 'audit', 'recovery'],
  // operators only (ops-console.md, "Least data"): an admin does not see a household's recovery cases, claims or look-ups
  admin: ['proposals', 'operators', 'audit'],
}

export const sees = (roles: readonly OpsRole[], v: View): boolean => roles.some((r) => SEES[r].includes(v))
export const does = (roles: readonly OpsRole[], a: Act): boolean => roles.some((r) => (ACTS[a].by as readonly OpsRole[]).includes(r))
export const mayPropose = (roles: readonly OpsRole[], k: Kind): boolean => roles.some((r) => (KINDS[k].proposes as readonly OpsRole[]).includes(r))
export const mayApprove = (roles: readonly OpsRole[], k: Kind): boolean => roles.some((r) => (KINDS[k].approves as readonly OpsRole[]).includes(r))

// ------------------------------------------------------------------------------------------------ the owner's settings

export interface OpsSettings {
  /** Person ids that hold the admin role (QED_OPS_ADMINS). Each must also be listed, enrolled and identity-checked to act. */
  readonly admins: readonly string[]
  /** Operator-assisted recovery (O-5): off unless QED_OPS_RECOVERY is exactly `on`, in every mode. */
  readonly recovery: boolean
}
/** Read from the environment the owner controls. Person ids are kept exactly as written (they are not handles: O-19). */
export function opsSettings(env: NodeJS.ProcessEnv = process.env): OpsSettings {
  const admins = [...new Set((env.QED_OPS_ADMINS ?? '').split(',').map((s) => s.trim()).filter(Boolean))]
  return { admins, recovery: env.QED_OPS_RECOVERY === 'on' }
}

// ------------------------------------------------------------------------------------------------ the grants

export interface Grant { id: string; personId: string; role: GrantableRole; designation: Designation | null; appointment: string | null; grantedAt: number; grantedBy: string }
interface GrantRow { id: string; person_id: string; role: string; designation: string | null; appointment: string | null; granted_at: number; granted_by: string }
const grantOf = (r: GrantRow): Grant => ({ id: r.id, personId: r.person_id, role: r.role as GrantableRole, designation: (r.designation as Designation | null) ?? null, appointment: r.appointment, grantedAt: r.granted_at, grantedBy: r.granted_by })

/**
 * A grant counts only while the approved four-eyes proposal it names still proves itself (server/ops/proof.ts): two different operators'
 * passkey assertions over the document that gave exactly this role to exactly this person; and while no removal that proves itself was
 * signed after it (by the signed creation times, never a row's own dates). So a role row written or edited by hand gives nobody anything:
 * not a new row, not a removed row edited back, not a new row naming an old grant. (All of it lives in one database: this stops a stray
 * or forged row, not someone who can also write passkey rows.)
 */
const proven = (db: Pick<Db, 'get'>, g: Grant, removals: readonly ProposalDoc[]): boolean => {
  const doc = provenDoc(db, g.grantedBy, 'grant-role', `operator:${g.personId}`)
  if (!doc || doc.params.role !== g.role || (doc.params.designation ?? null) !== g.designation || (doc.params.appointment ?? null) !== g.appointment) return false
  // a tie counts as removed: a grant of that role cannot be drafted until the removal before it has been approved
  return !removals.some((r) => r.createdAt >= doc.createdAt && (r.params.role === null || r.params.role === undefined || r.params.role === g.role))
}
/** The applied removals about one person that prove themselves. */
const provenRemovals = (db: Pick<Db, 'all' | 'get'>, personId: string): ProposalDoc[] =>
  db.all<{ id: string }>("SELECT id FROM ops_proposals WHERE kind = 'remove-operator' AND target = ? AND state = 'applied'", `operator:${personId}`)
    .map((r) => provenDoc(db, r.id, 'remove-operator', `operator:${personId}`)).filter((d): d is ProposalDoc => d !== null)
/** The grants in force for one person, each proven. */
export function grantsOf(db: Pick<Db, 'all' | 'get'>, personId: string): Grant[] {
  const rows = db.all<GrantRow>('SELECT id, person_id, role, designation, appointment, granted_at, granted_by FROM ops_roles WHERE person_id = ? AND removed_at IS NULL ORDER BY granted_at, id', personId).map(grantOf)
  if (!rows.length) return []
  const removals = provenRemovals(db, personId)
  return rows.filter((g) => proven(db, g, removals))
}
/** Every grant in force, each proven, for the operators' view. */
export function allGrants(db: Pick<Db, 'all' | 'get'>): Grant[] {
  const removals = new Map<string, ProposalDoc[]>()
  const of = (personId: string): ProposalDoc[] => { let r = removals.get(personId); if (!r) { r = provenRemovals(db, personId); removals.set(personId, r) } return r }
  return db.all<GrantRow>('SELECT id, person_id, role, designation, appointment, granted_at, granted_by FROM ops_roles WHERE removed_at IS NULL ORDER BY person_id, granted_at, id').map(grantOf).filter((g) => proven(db, g, of(g.personId)))
}

/** The roles one person holds: admin from the owner's list, the rest from grants in force. Standing is server/ops/access.ts's question, not this one. */
export function rolesOf(db: Pick<Db, 'all' | 'get'>, settings: OpsSettings, personId: string): OpsRole[] {
  const out = new Set<OpsRole>(grantsOf(db, personId).map((g) => g.role))
  if (settings.admins.includes(personId)) out.add('admin')
  return ROLES.filter((r) => out.has(r))
}

/** Records a grant. Called only by an approved proposal of the kind grant-role (server/ops/kinds.ts), inside its transaction. */
export function recordGrant(db: Db, g: { personId: string; role: GrantableRole; designation: Designation | null; appointment: string | null; proposalId: string }, now: number): string {
  const id = newId('opr', now)
  db.tx(() => { db.run('INSERT INTO ops_roles (id, person_id, role, designation, appointment, granted_at, granted_by) VALUES (?, ?, ?, ?, ?, ?, ?)', id, g.personId, g.role, g.designation, g.appointment, now, g.proposalId) })
  return id
}
/** Ends grants in force (one role, or all of them). Called only by an approved proposal of the kind remove-operator. Returns how many ended. */
export function endGrants(db: Db, personId: string, role: GrantableRole | null, proposalId: string, now: number): number {
  return db.tx(() => role === null
    ? db.run('UPDATE ops_roles SET removed_at = ?, removed_by = ? WHERE person_id = ? AND removed_at IS NULL', now, proposalId, personId).changes
    : db.run('UPDATE ops_roles SET removed_at = ?, removed_by = ? WHERE person_id = ? AND role = ? AND removed_at IS NULL', now, proposalId, personId, role).changes)
}
