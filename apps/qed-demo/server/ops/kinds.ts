/**
 * What each four-eyes kind checks and does (R17 OPS; docs/handoff/r17/ops-console.md, "Sensitive actions"). A kind's EFFECT belongs to the
 * lane that owns what it touches: the outbox's settlement to ADAPTERS, compensations to LEDGER, holds and cases to RISK. A kind whose module
 * is not on `claude/r14` yet answers `available` with that reason, and no proposal of it can be made: nothing is faked.
 *
 * Every handler is asked twice: when the proposal is made, and again inside the approval's transaction, so an approval carries out only
 * what is still true (the operator still enrolled, the role still not held, ...).
 */
import { AppError, bad, type Db } from '../core.ts'
import type { Ctx } from '../types.ts'
import { type OperatorDirectory, standing } from './access.ts'
import { syncOperatorCredential } from './outbox-console.ts'
import { CLAIM_DUTY_MET, CLAIM_RECLASSIFY } from './claims.ts'
import { ASSISTED_RECOVERY } from './recovery.ts'
import { DESIGNATIONS, type Designation, endGrants, GRANTABLE, type GrantableRole, grantsOf, type Kind, type OpsSettings, recordGrant } from './roles.ts'

export interface KindDeps { dir: OperatorDirectory; settings: OpsSettings; ctx?: Ctx }
export interface Validated {
  target: string
  params: Record<string, unknown>
  /** One plain sentence of what approving will do. */
  summary: string
  /** The household (workspace) the action is about, whose members may neither propose nor approve it. */
  concerned: string | null
  /** The operator the action is about, who may neither propose nor approve it. */
  about: string | null
}
export interface KindHandler {
  /** null when this build can carry the kind out; otherwise why it cannot (and whose module brings it). */
  available(db: Db, deps: KindDeps): string | null
  validate(db: Db, deps: KindDeps, target: string, params: Record<string, unknown>, now: number): Validated
  /** Carries the approved action out, inside the approval's transaction. Returns the outcome in plain words. */
  apply(db: Db, deps: KindDeps, p: { id: string; target: string; params: Record<string, unknown> }, now: number): string
}

const operatorTarget = (target: string): string => {
  const m = /^operator:([A-Za-z0-9_.:-]{1,80})$/.exec(target)
  if (!m) throw bad('Name the operator by person id: operator:<person id>.', { target: 'operator:<person id>' })
  return m[1]!
}
const roleParam = (v: unknown): GrantableRole => {
  if (typeof v !== 'string' || !(GRANTABLE as readonly string[]).includes(v)) throw bad(`A role is one of: ${GRANTABLE.join(', ')}. Admin comes only from the owner's configuration.`, { role: 'support, finance or compliance' })
  return v as GrantableRole
}

const notYet = (what: string, lane: string): KindHandler => ({
  available: () => `${what} arrives with the ${lane} lane's module, which is not in this build yet.`,
  validate: () => { throw new AppError(409, 'not_in_this_build', `${what} arrives with the ${lane} lane's module, which is not in this build yet.`) },
  apply: () => { throw new AppError(409, 'not_in_this_build', `${what} arrives with the ${lane} lane's module, which is not in this build yet.`) },
})

const HANDLERS: Record<Kind, KindHandler> = {
  'grant-role': {
    available: () => null,
    validate(db, deps, target, params) {
      const person = operatorTarget(target)
      const role = roleParam(params.role)
      const designation = params.designation === undefined || params.designation === null ? null : params.designation
      if (designation !== null && (typeof designation !== 'string' || !(DESIGNATIONS as readonly string[]).includes(designation))) throw bad(`A designation is one of: ${DESIGNATIONS.join(', ')}.`, { designation: 'principal-officer or designated-director' })
      if (designation !== null && role !== 'compliance') throw bad('A designation goes with the compliance role only.', { designation: 'Only with compliance.' })
      const appointment = typeof params.appointment === 'string' ? params.appointment.trim() : ''
      if (designation !== null && (appointment.length < 4 || appointment.length > 120)) throw bad('A designation names the owner\'s appointment reference (4 to 120 characters).', { appointment: 'The owner\'s appointment reference.' })
      // enrolment into the console comes only after the money mode's enrolment and a passed identity check (RR-8.2)
      const st = standing(db, deps.dir, deps.settings, person)
      const lacking = st.missing.filter((m) => m !== 'role')
      if (lacking.length) throw new AppError(409, 'not_standing', `That person cannot be given a role yet: ${lacking.map((m) => ({ listed: 'the owner\'s list does not name them', enrolled: 'they have not enrolled with a passkey', identity: `their identity check has not passed (${st.identityWhy ?? 'none recorded'})`, role: '' })[m]).join('; ')}.`)
      if (grantsOf(db, person).some((g) => g.role === role)) throw new AppError(409, 'already_held', `That operator already holds the ${role} role.`)
      return { target: `operator:${person}`, params: { role, designation, appointment: designation ? appointment : null }, summary: `Give operator ${person} the ${role} role${designation ? ` as ${designation.replace('-', ' ')} (appointment ${appointment})` : ''}.`, concerned: null, about: person }
    },
    apply(db, deps, p, now) {
      const person = operatorTarget(p.target)
      recordGrant(db, { personId: person, role: roleParam(p.params.role), designation: (p.params.designation as Designation | null) ?? null, appointment: (p.params.appointment as string | null) ?? null, proposalId: p.id }, now)
      // the grant must count by the rule every reader uses (roles.ts): a removal of this operator signed after this proposal was drafted ends it
      if (!grantsOf(db, person).some((g) => g.grantedBy === p.id)) throw new AppError(409, 'superseded', 'A removal of this operator, signed after this proposal was drafted, ends what it would give. Draft it again.')
      syncOperatorCredential(db, deps, person, now) // the finance role enrols the console passkey for resolving outbox rows
      return `Operator ${person} now holds the ${String(p.params.role)} role.`
    },
  },
  'remove-operator': {
    available: () => null,
    validate(db, deps, target, params) {
      const person = operatorTarget(target)
      const role = params.role === undefined || params.role === null ? null : roleParam(params.role)
      const held = grantsOf(db, person)
      if (role !== null && !held.some((g) => g.role === role)) throw new AppError(409, 'not_held', `That operator does not hold the ${role} role by a grant.`)
      if (role === null && !held.length) throw new AppError(409, 'not_held', deps.settings.admins.includes(person) ? 'That operator holds only the admin role, which comes from the owner\'s configuration (QED_OPS_ADMINS) and is ended there.' : 'That operator holds no role to end.')
      return { target: `operator:${person}`, params: { role }, summary: role ? `End operator ${person}'s ${role} role.` : `Remove operator ${person} from the console: end every role granted to them.`, concerned: null, about: person }
    },
    apply(db, deps, p, now) {
      const person = operatorTarget(p.target)
      const n = endGrants(db, person, (p.params.role as GrantableRole | null) ?? null, p.id, now)
      if (n === 0) throw new AppError(409, 'not_held', 'There was no role in force to end.')
      syncOperatorCredential(db, deps, person, now) // without the finance role the passkey no longer resolves outbox rows
      return `${n} role${n === 1 ? '' : 's'} of operator ${person} ended.`
    },
  },
  'assisted-recovery': ASSISTED_RECOVERY,
  'claim-reclassify': CLAIM_RECLASSIFY,
  'claim-duty-met': CLAIM_DUTY_MET,
  // resolved through the console's Outbox page with the outbox module's own two signatures (server/ops/outbox-console.ts), never as an ops proposal
  'outbox-settle': { available: () => 'A call that waits for an operator is resolved from the Outbox page, with its own two signatures.', validate: () => { throw new AppError(409, 'not_here', 'A call that waits for an operator is resolved from the Outbox page.') }, apply: () => { throw new AppError(409, 'not_here', 'A call that waits for an operator is resolved from the Outbox page.') } },
  'compensation': notYet('A ledger compensation', 'LEDGER'),
  'release-hold': notYet('Releasing a debit hold', 'RISK'),
  'close-case': notYet('Closing a suspicious-activity case', 'RISK'),
}

export const handlerOf = (k: Kind): KindHandler => HANDLERS[k]
