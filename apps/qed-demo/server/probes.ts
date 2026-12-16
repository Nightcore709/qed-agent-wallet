/**
 * Liveness and readiness of the API process (docs/DEPLOY.md, "Health and readiness"). Distinct from the product's
 * readiness page (server/readiness.ts, GET /api/readiness), which says why this build is not ready for real money.
 *
 *   GET /api/live    the process answers. Nothing else is checked: a platform restarts a process that does not.
 *   GET /api/ready   it can serve: the database answers, it is at this build's schema (no other build migrated it under
 *                    this process), the engine's heartbeat is fresh (server/engine.ts), and the API is not draining for a
 *                    shutdown. The wallet service is reported beside them; it gates readiness only when
 *                    QED_READY_REQUIRES_WALLET=1, because everything but the blockchain wallet works without it.
 *                    R17 G-START (O-26): and the movement register can take a write: a store with books from before the
 *                    register is not ready until `node server/main.ts migrate` has recorded its cut-over, nor while the engine
 *                    still holds its passes for that reason.
 *   GET /api/health  kept as before for the scripts and the interface (the engine's status), reduced under a public
 *                    origin to what a stranger may see (PRODUCTION.md section 10, ASVS 13.4.5).
 *
 * Under a public origin the answers carry check names and booleans only; locally they say why.
 */
import { egressFetch } from './egress.ts'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { type Db, SCHEMA_VERSION } from './core.ts'
import { engineStatus } from './engine.ts'
import { engineAgrees } from './approval-proof.ts'
import type { RelyingParty } from './passkeys.ts'
import { watchOutbox } from './outbox-health.ts'
import { storeMode } from './mode.ts'
import { cutoverRecorded } from './cutover.ts'
import { incidentOpen } from './incidents.ts'

export type WalletState = 'up' | 'down' | 'not configured'
export interface Check { name: 'database' | 'schema' | 'engine' | 'register' | 'accepting' | 'wallet' | 'approval-origins' | 'outbox'; ok: boolean; gating: boolean; detail: string }
export interface ReadyReport { ready: boolean; checks: Check[] }

/** The readiness of one API process. Never throws: a check that cannot run is a failed check. */
export function readinessReport(o: { db: Db; now: number; draining: boolean; wallet: WalletState; requireWallet: boolean; rp?: RelyingParty }): ReadyReport {
  const checks: Check[] = []
  let dbOk = false
  try { dbOk = o.db.get<{ one: number }>('SELECT 1 AS one')?.one === 1; checks.push({ name: 'database', ok: dbOk, gating: true, detail: dbOk ? 'answers' : 'no answer' }) } catch (e) {
    checks.push({ name: 'database', ok: false, gating: true, detail: `does not answer (${e instanceof Error ? e.name : 'error'})` })
  }
  if (dbOk) {
    let have: string | undefined
    try { have = o.db.get<{ value: string }>(`SELECT value FROM meta WHERE key = 'schema_version'`)?.value } catch { have = undefined }
    checks.push({ name: 'schema', ok: have === SCHEMA_VERSION, gating: true, detail: have === SCHEMA_VERSION ? `version ${have}, this build's` : `the database is at version ${have ?? 'none'}; this build is at ${SCHEMA_VERSION}` })
    let engine: Check
    try {
      const e = engineStatus(o.db, o.now)
      const age = e.ageMs === null ? null : Math.round(e.ageMs / 1000)
      engine = { name: 'engine', ok: e.running, gating: true, detail: e.running ? `heartbeat ${age} s old` : e.lastBeat === null ? 'no engine has run on this database' : `not running (last heartbeat ${age} s ago)` }
    } catch (e) { engine = { name: 'engine', ok: false, gating: true, detail: `heartbeat unreadable (${e instanceof Error ? e.name : 'error'})` } }
    checks.push(engine)
    checks.push(registerCheck(o.db))
    // R15 (F-1), D-223 as the reviewer refined it: the engine refuses an approval signed for another relying party or origin
    // than its own, so an installation whose engine has reported one that DIFFERS from the API's can approve nothing and is
    // not ready. Before any engine has reported (a rolling start) it is said, not failed, so a slow start is no restart loop.
    if (o.rp) {
      const e = engineAgrees(o.db, o.rp)
      checks.push({ name: 'approval-origins', ok: e.agrees !== false, gating: true, detail: e.agrees === true ? `the engine and the API accept approvals from ${o.rp.origins.join(', ')}` : e.agrees === null ? `no engine has reported the origins it accepts approvals from yet (a rolling start, or an engine of an earlier build); the API accepts them from ${o.rp.origins.join(', ')} (${o.rp.id})` : `the engine accepts approvals from ${e.engine?.origins.join(', ') ?? 'nothing'} (relying party ${e.engine?.id ?? 'none'}), the API from ${o.rp.origins.join(', ')} (${o.rp.id}): no approval can be carried out: give the engine and the API the same QED_PUBLIC_ORIGIN, QED_RP_ID and QED_WEB_PORT, then restart the engine` })
    }
  } else {
    checks.push({ name: 'schema', ok: false, gating: true, detail: 'not checked: the database does not answer' })
    checks.push({ name: 'engine', ok: false, gating: true, detail: 'not checked: the database does not answer' })
  }
  // R17 ADAPTERS (review M4): the outbox's own figures; shown, never gating, and only where the outbox is in use
  try {
    // watched FROM HERE as well as by the worker: a dead worker opens no incident of its own, so the API's readiness opens it (the incident is the same key)
    const h = watchOutbox(o.db, o.now)
    // in sandbox and live a worker that is dead or stuck makes QED not ready: money calls would wait for no one. In paper nothing moves, so it is shown only.
    if (h.used) checks.push({ name: 'outbox', ok: h.problems.length === 0, gating: storeMode(o.db) !== 'paper' && h.gatingProblems.length > 0, detail: `${h.pending} pending, ${h.inDoubt} in doubt, ${h.operator} with an operator; oldest ${h.oldestAgeSeconds} s; worker heartbeat ${h.heartbeatAgeSeconds === null ? 'never' : `${h.heartbeatAgeSeconds} s old`}${h.problems.length ? `: ${h.problems.join('; ')}` : ''}` })
  } catch { /* a store without the table (an older schema) reports nothing */ }
  checks.push({ name: 'accepting', ok: !o.draining, gating: true, detail: o.draining ? 'draining for a shutdown: no new work is accepted' : 'accepting requests' })
  checks.push({ name: 'wallet', ok: o.wallet === 'up', gating: o.requireWallet, detail: o.wallet === 'up' ? 'the wallet service answers ready' : o.wallet === 'down' ? 'the wallet service does not answer ready; the blockchain wallet is unavailable' : 'no wallet service is configured' })
  return { ready: checks.every((c) => c.ok || !c.gating), checks }
}

/**
 * R17 G-START (O-26): whether the movement register can take a write and the engine can run its passes. A store with books from before
 * the register has no cut-over until migrate records it (server/cutover.ts): until then every change to money is refused and the engine
 * runs no pass (server/engine.ts cutoverReady). One primary-key read once the mark is there; without it, one indexed look. The detail is
 * the operator's, with the fix; under a public origin only the name and the result are shown.
 */
function registerCheck(db: Db): Check {
  const name = 'register', gating = true
  try {
    if (cutoverRecorded(db)) {
      return incidentOpen(db, 'engine-cutover')
        ? { name, ok: false, gating, detail: 'the cut-over is recorded; the engine still holds its passes, and resumes them at its next pass (which closes the incident engine-cutover)' }
        : { name, ok: true, gating, detail: 'the cut-over is recorded' }
    }
    if (!db.get('SELECT 1 x FROM entries e WHERE NOT EXISTS (SELECT 1 FROM movement_events v WHERE v.entry_id = e.id) LIMIT 1')) return { name, ok: true, gating, detail: 'no books from before the register (its first write records the cut-over)' }
    return { name, ok: false, gating, detail: 'the store holds books from before the movement register and its cut-over is not recorded: every change to money is refused and the engine runs no pass. Fix: run `node server/main.ts migrate` once, as the keys\' user and with the API\'s settings (the supervisor runs it on every start); it records the cut-over and the opening baseline, and the API and the engine take it up without a restart' }
  } catch (e) { return { name, ok: false, gating, detail: `unreadable (${e instanceof Error ? e.name : 'error'})` } }
}

/** What a stranger may see: the verdict and each check's name and result, no detail. */
export function publicReport(r: ReadyReport): { ready: boolean; checks: Record<string, boolean> } {
  return { ready: r.ready, checks: Object.fromEntries(r.checks.map((c) => [c.name, c.ok])) }
}

/**
 * The wallet service's own readiness (its GET /health, which needs no token), asked at most every `everyMs` and with a
 * short timeout so that a probe never waits on it. "not configured": no bearer token file, so this API never uses it.
 */
export function walletProbe(o: { dbPath: string; env?: NodeJS.ProcessEnv; everyMs?: number; timeoutMs?: number }): () => Promise<WalletState> {
  const env = o.env ?? process.env
  const tokenFile = env.QED_RAIL_TOKEN_FILE ?? join(dirname(o.dbPath), 'rail.token')
  // the same rule as server/rail.ts: the wallet service is asked only on this machine's loopback address
  let url: string | null = null
  try { const u = new URL(env.QED_RAIL_URL ?? 'http://127.0.0.1:5176'); if (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) url = `${u.origin}/health` } catch { url = null }
  let last: { at: number; state: WalletState } | null = null
  return async () => {
    const now = Date.now()
    if (last && now - last.at < (o.everyMs ?? 5_000)) return last.state
    let state: WalletState
    if (!existsSync(tokenFile)) state = 'not configured'
    else if (url === null) state = 'down'
    else {
      try { state = (await egressFetch('probes', url, { signal: AbortSignal.timeout(o.timeoutMs ?? 1_000), redirect: 'error' })).status === 200 ? 'up' : 'down' } catch { state = 'down' }
    }
    last = { at: now, state }
    return state
  }
}
