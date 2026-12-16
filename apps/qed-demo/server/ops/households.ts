/**
 * A household, as an operator may see it, and the one thing support does to it alone (R17 OPS; docs/handoff/r17/ops-console.md, "Least
 * data" and "Roles").
 *
 * The look-up finds the household an operator is helping, by an exact handle, an exact e-mail address or an exact id: never a partial
 * search, so it cannot be used to browse. Each household found is a row of the operators' audit chain with the reason the operator typed.
 * What comes back is the projection for the caller's role and nothing more: no balance, no history, no case, no hold reason, no passkey,
 * no code. The e-mail address is masked.
 *
 * Pausing (O-22): what only reduces what can move needs what today's emergency stop needs, an approver's session, never a passkey. Support
 * pauses what QED does on its own for a household, at its request or to protect it; protective selling keeps running (server/runner.ts
 * setStop keeps a pause that is already stricter, and never loosens one). Only the household resumes, from its own screen, with its own
 * passkey: the console has no resume.
 */
import { AppError, bad, type Db, notFound } from '../core.ts'
import { maskAddress } from '../delivery.ts'
import { getProfile, jurisdictionOf } from '../household.ts'
import { householdHome } from '../home-currency.ts'
import { storeMode } from '../mode.ts'
import { setStop } from '../runner.ts'
import type { Ctx } from '../types.ts'
import { concerned, type Operator, requireDoes, requireSees } from './access.ts'
import { appendOps } from './audit-chain.ts'
import { reasonOf } from './reason.ts'

interface UserRow { id: string; handle: string; display_name: string; kind: string; created_at: number; email: string | null; stop_at: number | null; stop_reason: string | null; stop_protective: number }
export interface HouseholdView {
  household: string; name: string; handle: string; email: string | null; kind: string
  homeCurrency: string; country: string; mode: string; since: number
  paused: { since: number; protectiveSellingKept: boolean } | null
  openClaims: number
}

/** The reserved ledger owner (ADR-2 decision 11) is a row of a kind of its own: only these two kinds are households an operator can find or act on. */
const HOUSEHOLD_KINDS: readonly string[] = ['person', 'business']
const COLS = 'id, handle, display_name, kind, created_at, email, stop_at, stop_reason, stop_protective'
function find(db: Db, q: string): UserRow[] {
  const s = q.trim()
  if (s.length < 3 || s.length > 120) throw bad('Look up a household by its exact handle, e-mail address or id.', { q: 'An exact handle, e-mail address or id.' })
  const byId = db.all<UserRow>(`SELECT ${COLS} FROM users WHERE id = ?`, s)
  if (byId.length) return byId
  // an address has something before and after its @; "@handle" is a handle written as people write one
  if (/^[^@\s]+@[^@\s]+$/.test(s)) return db.all<UserRow>(`SELECT ${COLS} FROM users WHERE email_key = ? ORDER BY created_at LIMIT 10`, s.toLowerCase())
  return db.all<UserRow>(`SELECT ${COLS} FROM users WHERE LOWER(handle) = LOWER(?)`, s.replace(/^@/, '').toLowerCase())
}

function viewOf(db: Db, u: UserRow): HouseholdView {
  const p = getProfile(db, u.id)
  return {
    household: u.id, name: u.display_name, handle: u.handle, email: u.email ? maskAddress('email', u.email) : null, kind: u.kind,
    homeCurrency: householdHome(db, u.id), country: jurisdictionOf(p), mode: storeMode(db), since: u.created_at,
    paused: u.stop_at === null ? null : { since: u.stop_at, protectiveSellingKept: u.stop_protective === 1 },
    openClaims: db.get<{ n: number }>(`SELECT COUNT(*) n FROM disputes WHERE user_id = ? AND state = 'open'`, u.id)?.n ?? 0,
  }
}

/** Support and compliance. Every household found is recorded with the reason. */
export function lookUp(db: Db, op: Operator, q: unknown, why: unknown, now: number, ip: string | null): HouseholdView[] {
  requireSees(op, 'households')
  const reason = reasonOf(why)
  const found = find(db, typeof q === 'string' ? q : '').filter((u) => HOUSEHOLD_KINDS.includes(u.kind) && !u.handle.startsWith('erased-'))
  const role = op.roles.filter((r) => r === 'support' || r === 'compliance').join('+')
  if (!found.length) appendOps(db, { who: op.personId, role, action: 'household.lookup', subject: null, why: reason, data: { found: 0 } }, now, ip)
  return found.map((u) => {
    appendOps(db, { who: op.personId, role, action: 'household.lookup', subject: `household:${u.id}`, why: reason, data: { found: found.length } }, now, ip)
    return viewOf(db, u)
  })
}

export const PAUSE_WORDS = {
  'at-request': 'Paused by QED support at your request',
  protect: 'Paused by QED support to protect your account',
} as const
export type PauseWhy = keyof typeof PAUSE_WORDS

/** Support, alone (O-22: it only reduces what can move). Protective selling keeps running; a pause already in force is never loosened. */
export function pauseHousehold(ctx: Ctx, op: Operator, householdId: string, input: { because: unknown; why: unknown }, now: number, ip: string | null): HouseholdView {
  requireDoes(op, 'pause-household')
  const reason = reasonOf(input.why)
  if (input.because !== 'at-request' && input.because !== 'protect') throw bad('Say why QED is paused: at the household\'s request, or to protect it.', { because: 'at-request or protect' })
  const u = ctx.db.get<UserRow>(`SELECT ${COLS} FROM users WHERE id = ?`, householdId)
  if (!u || !HOUSEHOLD_KINDS.includes(u.kind) || u.handle.startsWith('erased-')) throw notFound('That household')
  if (concerned(ctx.db, op.personId, householdId)) throw new AppError(403, 'concerned', 'An operator never acts on a household they belong to from the console. Pause it from its own screen.')
  const held = setStop(ctx, householdId, PAUSE_WORDS[input.because], true)
  appendOps(ctx.db, { who: op.personId, role: 'support', action: 'household.pause', subject: `household:${householdId}`, why: reason, data: { because: input.because, already: held.already, protectiveSellingKept: held.keptProtective } }, now, ip)
  return viewOf(ctx.db, ctx.db.get<UserRow>(`SELECT ${COLS} FROM users WHERE id = ?`, householdId)!)
}
