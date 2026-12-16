/**
 * R17 LEDGER lane: the register's part of the engine's pass (server/engine.ts calls `registerTick` once a pass; it never throws).
 * - the house books, projected from the register on every pass (ADR-2 decision 2, A4; the supervisor's lag check is A5's);
 * - the register's and the house books' own checks, once an hour: an incident while either fails, closed when both pass again
 *   (the review of stage 1, item 4). `main.ts verify` prints the same checks and fails on them;
 * - the paper rail's and the crypto desk's statements of each closed day, reconciled once a day, a bounded few each minute
 *   (decision 9: "daily reconciliation … with breaks shown to operators"; the operations lane shows the breaks).
 */
import type { Db } from './core.ts'
import { type HouseBreak, houseLag, projectHouseBooks, verifyHouseBooks } from './house-books.ts'
import { incidentOpen, openIncident, resolveIncident } from './incidents.ts'
import { type RegisterBreak, verifyRegister } from './movements.ts'
import { dailyStatements, type reconcileStatement } from './statement-recon.ts'

export const REGISTER_INCIDENT = 'register-verify'
export const VERIFY_EVERY_MS = 3_600_000
export const STATEMENTS_EVERY_MS = 60_000
export const STATEMENTS_PER_PASS = 10

export interface Checks { ok: boolean; register: RegisterBreak[]; house: HouseBreak[]; behind: number; lines: string[] }
/**
 * The register's checks and the house books', as `main.ts verify` prints them. House books that are only behind the register
 * (the engine projects them on its pass) are said loudly (NOT COMPARED) while the per-household comparison is skipped, and do not fail a restored copy that no engine has run on; a projection
 * that stopped on an event is a failure.
 */
export function registerChecks(db: Db, now: number): Checks {
  const register = verifyRegister(db)
  const lag = houseLag(db, now)
  const all = verifyHouseBooks(db, now)
  const behindOnly = lag.behind > 0 && lag.stalled === null
  const house = behindOnly ? all.filter((b) => b.check !== 'caught-up') : all
  const lines = [
    `register: ${register.length ? `${register.length} break(s)` : 'consistent'}`, ...register.map((b) => `  ${b.check}: ${b.detail}`),
    `house books: ${house.length ? `${house.length} break(s)` : behindOnly ? `NOT COMPARED: ${lag.behind} register step(s) not yet projected, so the per-household comparison did not run; run it again once the engine has projected them` : 'consistent'}`, ...house.map((b) => `  ${b.check}: ${b.detail}`),
  ]
  return { ok: register.length === 0 && house.length === 0, register, house, behind: lag.behind, lines }
}

const cadence = new WeakMap<Db, { verify: number; statements: number }>()

/** What one hourly check found, as its incident records it: the number of breaks and the first three in words (null: none). */
export interface ChecksVerdict { count: number; why: string | null }
export function checksVerdict(r: Checks): ChecksVerdict {
  return r.ok ? { count: 0, why: null } : { count: r.register.length + r.house.length, why: [...r.register, ...r.house].slice(0, 3).map((b) => `${b.check}: ${b.detail}`).join(' | ') }
}
/** A check that could not run is a failed check: it is said, never taken for a pass. */
export const failedChecks = (e: unknown): ChecksVerdict => ({ count: 1, why: `the checks could not run: ${e instanceof Error ? e.message : String(e)}` })
/** An incident while the checks fail, closed when they pass again. Never throws. */
export function recordChecks(db: Db, now: number, v: ChecksVerdict): void {
  try {
    if (v.why !== null) { if (!incidentOpen(db, REGISTER_INCIDENT)) openIncident(db, now, { key: REGISTER_INCIDENT, source: 'reconciliation', title: 'The record of movements or QED\'s own books do not verify', detail: v.why.slice(0, 400), affected: { differences: v.count } }) }
    else if (incidentOpen(db, REGISTER_INCIDENT)) resolveIncident(db, now, REGISTER_INCIDENT, 'The record of movements and QED\'s own books verify again.', { differences: 0 })
  } catch { /* the store refuses even this (a full disk): the engine's own storage fault reports it */ }
}

/**
 * R17 round I (I-ENGINE): somewhere other than the caller's thread to run the hourly checks, which read the whole register and
 * house books (about 33 s at 10,000 households: on the engine's own thread they held its loop that long). The engine registers
 * its checker thread here (server/register-checker.ts); with none registered they run here, as before.
 */
export interface ChecksRunner {
  /** Start a check as of `now`; false while the last one is still running (asked again at the next pass). */
  request(now: number): boolean
  /** Record, on `db` and inside the caller's pass, what a finished check found (recordChecks); a check that compared nothing is made due again (checksDueAgain). */
  settle(db: Db): void
}
const runners = new WeakMap<Db, ChecksRunner>()
export function runChecksElsewhere(db: Db, runner: ChecksRunner | null): void { if (runner) runners.set(db, runner); else runners.delete(db) }
/** The hourly check is due at the next pass: one that compared nothing (the house books behind in its snapshot), or whose result could not be kept. */
export function checksDueAgain(db: Db): void { const c = cadence.get(db); if (c) c.verify = Number.NEGATIVE_INFINITY }

/** The register's work on one engine pass. Never throws: a failure is an incident, and the next pass tries again. */
export function registerTick(db: Db, now: number, o: { reconcile?: typeof reconcileStatement } = {}): void {
  projectHouseBooks(db, now) // never throws: a stall is recorded and the lag check alarms (A5)
  const c = cadence.get(db) ?? { verify: Number.NEGATIVE_INFINITY, statements: Number.NEGATIVE_INFINITY }
  cadence.set(db, c)
  const elsewhere = runners.get(db)
  if (elsewhere) { try { elsewhere.settle(db) } catch { checksDueAgain(db) } }
  if (now - c.verify >= VERIFY_EVERY_MS && houseLag(db, now).behind === 0) { // checked when the house books have caught up; a lag is the lag check's
    if (elsewhere) { if (elsewhere.request(now)) c.verify = now }
    else {
      c.verify = now
      let v: ChecksVerdict
      try { v = checksVerdict(registerChecks(db, now)) } catch (e) { v = failedChecks(e) }
      recordChecks(db, now, v)
    }
  }
  if (now - c.statements >= STATEMENTS_EVERY_MS) {
    c.statements = now
    let why: string | null = null
    try {
      const r = dailyStatements(db, now, { limit: STATEMENTS_PER_PASS, ...(o.reconcile ? { reconcile: o.reconcile } : {}) })
      if (r.failed.length) why = `${r.failed.length} statement(s) could not be reconciled: ${r.failed.slice(0, 3).map((f) => `${f.statementId}: ${f.why}`).join(' | ')}`
    } catch (e) { why = e instanceof Error ? e.message : String(e) }
    try {
      if (why !== null) { if (!incidentOpen(db, 'daily-statements')) openIncident(db, now, { key: 'daily-statements', source: 'reconciliation', title: 'The day\'s statements could not be reconciled', detail: why.slice(0, 400) }) }
      else if (incidentOpen(db, 'daily-statements')) resolveIncident(db, now, 'daily-statements', 'The day\'s statements reconcile again.')
    } catch { /* as above */ }
  }
}
