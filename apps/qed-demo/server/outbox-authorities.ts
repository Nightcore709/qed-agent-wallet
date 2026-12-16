/**
 * Standing authorities (R17, round 3; the proposed ADR-3 amendment in server/adapters/README.md): a signed instruction, a mandate or an agent's budget lets
 * a flow make MANY calls, each one an EXECUTION. A row may spend one execution: unique on (authority id, execution id); the authority's meter (the amount and
 * count of its period) is checked and debited in the SAME transaction as the row; the re-proof, before every call, requires the authority unrevoked and proven,
 * every term still met, and the execution's own record in the meter; revoking the authority moves its unsent rows to cancelled.
 *
 * A kind of authority is READ here through a reader that a port lane registers (one line, in server/outbox-bindings.ts) and that reads the authority's own
 * signed document through the closed list of document versions (server/document-versions.ts); the framework never reads a signed document itself.
 */
import type { Db } from './core.ts'
import { PORTS } from './ports/index.ts'

export interface AuthorityTerms {
  /** The most one call may move, in minor units of `instrument`. */
  perCall: bigint
  /** The most one period may move, and how many calls, or null for no cap on that. */
  perPeriod: bigint | null
  maxCalls: number | null
  instrument: string
  /** The period the authority's own terms define a call to fall in ('2026-12', 'all'). */
  periodOf(now: number): string
  /** The payees or services the authority names; null when it names none (any). Checked against the call's `payeeKey`. */
  allowed: readonly string[] | null
  expiresAt: number | null
}
export interface AuthorityReading {
  userId: string
  /** Revoked, replaced or ended. */
  revoked: boolean
  /** Whether the signed terms are proven (a passkey over exactly these terms); a fixed reading of why not, else null. */
  problem: string | null
  terms: AuthorityTerms
}
export interface AuthorityReader {
  read(db: Db, authorityId: string): AuthorityReading | null
  /** The payee or service a request is FOR, derived from the request itself (never named by the caller): what the authority's `allowed` list is checked against. */
  payeeKey?(db: Db, userId: string, request: unknown): string | null
}
const readers = new Map<string, AuthorityReader>()
const keyOf = (kind: string, port: string): string => `${kind}|${port}`
/** A port lane registers how an authority of `kind` is read for `port`. Never twice. */
export function registerAuthorityReader(kind: string, port: string, r: AuthorityReader): void {
  if (!PORTS.some((p) => p.id === port)) throw new Error(`There is no ${port} port.`)
  if (readers.has(keyOf(kind, port))) throw new Error(`An authority reader for ${kind} on the ${port} port is already registered.`)
  readers.set(keyOf(kind, port), r)
}
export const readerFor = (kind: string, port: string): AuthorityReader | undefined => readers.get(keyOf(kind, port))

export class AuthorityRefused extends Error { readonly code: string; constructor(code: string, message: string) { super(message); this.name = 'AuthorityRefused'; this.code = code } }

/** What a call asks of an authority. */
export interface Execution { authorityId: string; kind: string; executionId: string; amount: { instrument: string; minor: bigint }; payeeKey: string | null }

/** Check every term against the reading and the meter, and debit the meter. Throws AuthorityRefused; call inside the transaction that writes the row. */
export function spendExecution(db: Db, port: string, userId: string, e0: Omit<Execution, 'payeeKey'>, request: unknown, outboxId: string, now: number): string | null {
  const reader = readerFor(e0.kind, port)
  const e: Execution = { ...e0, payeeKey: reader?.payeeKey?.(db, userId, request) ?? null }
  if (!reader) throw new AuthorityRefused('no_reader', `No reader says how a ${e.kind} authority is read on the ${port} port, so none authorises this call.`)
  const a = reader.read(db, e.authorityId)
  if (!a || a.userId !== userId) throw new AuthorityRefused('no_authority', 'There is no such authority for this household.')
  const why = termsProblem(db, a, e, now, false, now)
  if (why) throw new AuthorityRefused('terms', why)
  const period = a.terms.periodOf(now)
  db.tx(() => {
    if (db.get('SELECT 1 FROM authority_executions WHERE authority_id = ? AND execution_id = ?', e.authorityId, e.executionId)) throw new AuthorityRefused('execution_spent', 'This execution of the authority was already spent.')
    db.run('INSERT INTO authority_executions (authority_id, execution_id, outbox_id, period, minor, instrument, at) VALUES (?, ?, ?, ?, ?, ?, ?)', e.authorityId, e.executionId, outboxId, period, e.amount.minor.toString(), e.amount.instrument, now)
    // ONE conditional UPDATE: the caps are tested in the statement that debits, so a burst cannot overspend (nor under PostgreSQL's concurrent writers)
    if (e.amount.minor > BigInt(Number.MAX_SAFE_INTEGER)) throw new AuthorityRefused('terms', 'the amount is beyond what the meter counts')
    const add = Number(e.amount.minor), capAmount = a.terms.perPeriod === null ? Number.MAX_SAFE_INTEGER : Number(a.terms.perPeriod), capCount = a.terms.maxCalls ?? Number.MAX_SAFE_INTEGER
    db.run('INSERT INTO authority_meter (authority_id, period, uses, minor, instrument) VALUES (?, ?, 0, 0, ?) ON CONFLICT (authority_id, period) DO NOTHING', e.authorityId, period, e.amount.instrument)
    const r = db.run('UPDATE authority_meter SET uses = uses + 1, minor = minor + ? WHERE authority_id = ? AND period = ? AND uses + 1 <= ? AND minor + ? <= ?', add, e.authorityId, period, capCount, add, capAmount)
    if (r.changes !== 1) throw new AuthorityRefused('terms', 'the authority\'s count or amount for this period is used up')
  })
  return e.payeeKey
}

/** The first term not met, or null. `afterDebit`: the meter already holds this execution (the re-proof), so the caps are checked against what it holds. */
export function termsProblem(db: Db, a: AuthorityReading, e: Execution, now: number, afterDebit: boolean, expiryAt: number = now): string | null {
  if (a.revoked) return 'the authority was revoked'
  if (a.problem) return a.problem
  const t = a.terms
  if (t.expiresAt !== null && expiryAt > t.expiresAt) return 'the authority expired'
  if (e.amount.instrument !== t.instrument) return 'the call is in another currency than the authority'
  if (e.amount.minor <= 0n || e.amount.minor > t.perCall) return 'the amount is above what one call may move under the authority'
  if (t.allowed && (e.payeeKey === null || !t.allowed.includes(e.payeeKey))) return 'the payee is not one the authority names'
  const m = db.get<{ uses: number; minor: number }>('SELECT uses, minor FROM authority_meter WHERE authority_id = ? AND period = ?', e.authorityId, t.periodOf(now))
  const uses = (m?.uses ?? 0) + (afterDebit ? 0 : 1), used = BigInt(m?.minor ?? 0) + (afterDebit ? 0n : e.amount.minor)
  if (t.maxCalls !== null && uses > t.maxCalls) return 'the authority\'s count for this period is used up'
  if (t.perPeriod !== null && used > t.perPeriod) return 'the authority\'s amount for this period is used up'
  return null
}
