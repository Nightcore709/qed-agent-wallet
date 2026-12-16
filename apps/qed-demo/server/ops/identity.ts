/**
 * An operator's identity check (R17 OPS; RR-8.2; ADR-1 amendment A5): an operator is enrolled into the console only after a passed check
 * through the Identity port, and two operators must be two people.
 *
 * Where the result comes from. Only the outbox worker may import an adapter (ADR-3 A7), so a check is started and read by the IDENTITY
 * lane's check flow, which calls `recordOperatorCheck` when a check of a person on the owner's operator list ends. That flow is not on
 * `claude/r14` yet: until it is, nothing in the running application records a check, nobody can be enrolled, and the console is closed to
 * everyone (it fails closed). In paper and sandbox the port's provider is its simulator.
 *
 * What is kept: the provider, its check reference, the state, the tier and when; NO name, birth date, document or image. Two people are
 * told apart by `subject`, an HMAC of the verified legal name and date of birth under a key made for this installation alone, which says
 * whether two checks are of one person and nothing else.
 *
 * The port's words below (states, tiers, attributes) are those of `server/ports/identity.ts` on `claude/r17-adapters`; this module imports
 * them from there once the framework is on `claude/r14`.
 */
import { createHmac, randomBytes } from 'node:crypto'
import { type Db, newId } from '../core.ts'
import { canonical } from '../../shared/sha256.ts'

export type CheckState = 'created' | 'in-progress' | 'verified' | 'rejected' | 'expired' | 'needs-review' | 'unknown'
export type IdentityTier = 'basic' | 'document' | 'document-and-liveness'
export interface VerifiedAttribute { readonly name: 'legal-name' | 'date-of-birth' | 'address' | 'tax-id' | 'bank-account-holder'; readonly value: string; readonly verifiedAt: number }
/** An operator's check must reach a document and a liveness check. */
export const OPERATOR_TIER: IdentityTier = 'document-and-liveness'
const TIERS: readonly IdentityTier[] = ['basic', 'document', 'document-and-liveness']
const STATES: readonly CheckState[] = ['created', 'in-progress', 'verified', 'rejected', 'expired', 'needs-review', 'unknown']

export interface CheckOutcome { provider: string; checkRef: string; state: CheckState; tier: IdentityTier; attributes: readonly VerifiedAttribute[]; decidedAt: number }

const SALT_KEY = 'ops.identity.key'
const norm = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()

/** The fingerprint of one person, or null when the check gives no legal name and date of birth to make it from. */
function subjectOf(db: Db, attributes: readonly VerifiedAttribute[]): string | null {
  const name = attributes.find((a) => a.name === 'legal-name')?.value
  const born = attributes.find((a) => a.name === 'date-of-birth')?.value?.trim()
  if (!name || !norm(name) || !born || !/^\d{4}-\d{2}-\d{2}$/.test(born)) return null
  const key = db.tx(() => {
    db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING', SALT_KEY, randomBytes(32).toString('hex'))
    return db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', SALT_KEY)!.value
  })
  return createHmac('sha256', Buffer.from(key, 'hex')).update(`qed/ops-identity/v1\n${canonical({ name: norm(name), born })}`).digest('hex')
}

/** Why a check is kept: an operator's; a household's first one (written by the identity flow); the new one an assisted recovery needs. */
export type Purpose = 'operator' | 'onboarding' | 'recovery'

/**
 * Records how a person's identity check ended, for one purpose. Keeps no attribute, only the fingerprint of a verified check. Returns
 * the fingerprint (null unless verified with a name and a date of birth) and whether it counts at the strongest tier.
 */
export function recordIdentityCheck(db: Db, personId: string, purpose: Purpose, o: CheckOutcome, now: number): { id: string; subject: string | null; counts: boolean } {
  if (!TIERS.includes(o.tier) || !STATES.includes(o.state)) throw new Error('An identity check is recorded in the Identity port\'s own states and tiers.')
  if (!o.provider || !o.checkRef) throw new Error('An identity check is recorded with its provider and the provider\'s reference.')
  const subject = o.state === 'verified' ? subjectOf(db, o.attributes) : null
  const id = newId('opi', now)
  db.tx(() => { db.run('INSERT INTO ops_identity (id, person_id, purpose, provider, check_ref, state, tier, subject, decided_at, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', id, personId, purpose, o.provider.slice(0, 60), o.checkRef.slice(0, 120), o.state, o.tier, subject, o.decidedAt, now) })
  return { id, subject, counts: o.state === 'verified' && o.tier === OPERATOR_TIER && subject !== null }
}
/** An operator's check (RR-8.2). Called by the identity flow when a check of a person on the owner's operator list ends, and by tests. */
export const recordOperatorCheck = (db: Db, personId: string, o: CheckOutcome, now: number): { id: string; counts: boolean } => recordIdentityCheck(db, personId, 'operator', o, now)

/**
 * The fingerprint on record for a person before a moment: their earliest verified check for onboarding (or, for an operator, as an
 * operator), recorded before `before`. null when there is none: such an account cannot be recovered with an operator's help.
 */
export function subjectOnRecord(db: Pick<Db, 'get'>, personId: string, before: number): string | null {
  return db.get<{ subject: string }>(`SELECT subject FROM ops_identity WHERE person_id = ? AND purpose IN ('onboarding', 'operator') AND state = 'verified' AND COALESCE(subject, '') <> '' AND recorded_at < ? ORDER BY recorded_at, id LIMIT 1`, personId, before)?.subject ?? null
}

export interface IdentityStanding { verified: boolean; subject: string | null; provider: string | null; checkRef: string | null; state: CheckState | null; tier: IdentityTier | null; decidedAt: number | null; why: string | null }
/** The person's standing as an operator: their newest operator check decides (a later rejection ends an earlier pass). */
export function operatorIdentity(db: Pick<Db, 'get'>, personId: string): IdentityStanding {
  const r = db.get<{ provider: string; check_ref: string; state: string; tier: string; subject: string | null; decided_at: number }>(`SELECT provider, check_ref, state, tier, subject, decided_at FROM ops_identity WHERE person_id = ? AND purpose = 'operator' ORDER BY recorded_at DESC, id DESC LIMIT 1`, personId)
  if (!r) return { verified: false, subject: null, provider: null, checkRef: null, state: null, tier: null, decidedAt: null, why: 'no identity check has been recorded for this person' }
  const base = { subject: r.subject, provider: r.provider, checkRef: r.check_ref, state: r.state as CheckState, tier: r.tier as IdentityTier, decidedAt: r.decided_at }
  const why = r.state !== 'verified' ? `the newest identity check is ${r.state}` : r.tier !== OPERATOR_TIER ? 'the newest identity check did not include a document and a liveness check' : r.subject === null ? 'the newest identity check gave no verified name and date of birth' : null
  return { verified: why === null, ...base, subject: why === null ? r.subject : null, why }
}
