/**
 * What the outbox reports about itself (R17, ADR-3 A1, review M4). Nothing else reads the worker's heartbeat or counts its rows. The readiness page shows
 * these figures (a check that never gates readiness: QED answers while a provider is late), the platform lane's metrics read the same function
 * (`qed_outbox_depth`, `qed_outbox_oldest_age_seconds`), and the worker opens an incident when a threshold is passed and resolves it when the figures recover.
 */
import type { Db } from './core.ts'
import { incidentOpen, openIncident, resolveIncident } from './incidents.ts'

export const OUTBOX_HEARTBEAT_STALE_S = 60
export const OUTBOX_OLDEST_ALARM_S = 600
export const OUTBOX_INCIDENT_KEY = 'outbox-stuck'

export interface OutboxHealth {
  /** Whether any row exists or a worker has ever reported: a store that never used the outbox reports nothing. */
  used: boolean
  pending: number; sending: number; inDoubt: number; operator: number
  /** Rows still being worked: pending, sending and in doubt (`qed_outbox_depth`). An `operator` row is counted by itself: it waits for people, and readiness does not wait for it. */
  depth: number
  /** The age of the oldest of those (`qed_outbox_oldest_age_seconds`); 0 when none. */
  oldestAgeSeconds: number
  /** Seconds since the worker last reported; null when none ever has. */
  heartbeatAgeSeconds: number | null
  /** Providers whose adapter could not be built (read from the worker's last beat) while calls wait for them. */
  blockedProviders: string[]
  /** What makes QED not READY: a dead or stale worker with work waiting, or calls waiting on an adapter that cannot be built. */
  gatingProblems: string[]
  /** Operators enrolled to resolve an operator row (the OPS lane enrols them). */
  operatorsEnrolled: number
  /** Everything worth an incident: the gating problems, an old unfinished call, an operator row. */
  problems: string[]
}

export function outboxHealth(db: Pick<Db, 'get'>, now: number): OutboxHealth {
  const c = (s: string): number => db.get<{ n: number }>('SELECT COUNT(*) n FROM outbox WHERE state = ?', s)?.n ?? 0
  const pending = c('pending'), sending = c('sending'), inDoubt = c('in_doubt'), operator = c('operator')
  const depth = pending + sending + inDoubt
  const oldest = db.get<{ t: number | null }>("SELECT MIN(created_at) t FROM outbox WHERE state IN ('pending', 'sending', 'in_doubt')")?.t ?? null
  const hb = db.get<{ beat_at: number }>("SELECT beat_at FROM heartbeats WHERE service = 'outbox-worker'")
  const heartbeatAgeSeconds = hb ? Math.max(0, Math.round((now - hb.beat_at) / 1000)) : null
  const oldestAgeSeconds = oldest === null ? 0 : Math.max(0, Math.round((now - oldest) / 1000))
  const used = hb !== undefined || (db.get('SELECT 1 FROM outbox LIMIT 1') !== undefined)
  const blockedProviders = (() => { try { const j = JSON.parse(db.get<{ detail_json: string }>("SELECT detail_json FROM heartbeats WHERE service = 'outbox-worker'")?.detail_json ?? '{}') as { broken?: string[] }; return (j.broken ?? []).filter((p) => db.get("SELECT 1 FROM outbox WHERE provider = ? AND state IN ('pending', 'in_doubt') AND created_at < ?", p, now - OUTBOX_OLDEST_ALARM_S * 1000)) } catch { return [] } })()
  const problems: string[] = [], gatingProblems: string[] = []
  if (blockedProviders.length) gatingProblems.push(`calls have waited more than ${Math.round(OUTBOX_OLDEST_ALARM_S / 60)} minutes for ${blockedProviders.join(', ')}, whose adapter cannot be built`)
  if (depth > 0 && (heartbeatAgeSeconds === null || heartbeatAgeSeconds > OUTBOX_HEARTBEAT_STALE_S)) gatingProblems.push(heartbeatAgeSeconds === null ? 'calls are waiting and no worker has ever reported' : `calls are waiting and the worker last reported ${heartbeatAgeSeconds} s ago`)
  if (oldest !== null && oldestAgeSeconds > OUTBOX_OLDEST_ALARM_S) problems.push(`the oldest unfinished call is ${Math.round(oldestAgeSeconds / 60)} minutes old`)
  const enrolled = db.get<{ n: number }>('SELECT COUNT(*) n FROM operator_credentials WHERE revoked_at = 0')?.n ?? 0
  if (operator > 0) problems.push(`${operator} call${operator === 1 ? '' : 's'} need an operator`)
  // with no operator enrolled nobody CAN resolve such a call: say so, and say what it blocks (the household's deletion stays blocked while money may be in flight)
  if (operator > 0 && enrolled === 0) problems.push(`${operator} call${operator === 1 ? '' : 's'} wait${operator === 1 ? 's' : ''} for operators and none is enrolled yet: the household${operator === 1 ? '' : 's'} concerned cannot be deleted until ${operator === 1 ? 'it is' : 'they are'} resolved`)
  problems.unshift(...gatingProblems)
  return { used, pending, sending, inDoubt, operator, depth, oldestAgeSeconds, heartbeatAgeSeconds, blockedProviders, gatingProblems, operatorsEnrolled: enrolled, problems }
}

/** The incident that names operator rows nobody can resolve. */
export const OPERATOR_ROWS_INCIDENT_KEY = 'outbox-operator-rows-unresolvable'

/** Opens the incident when the figures pass a threshold and resolves it when they recover. Called by the worker on every beat and by nothing else. */
export function watchOutbox(db: Db, now: number): OutboxHealth {
  const h = outboxHealth(db, now)
  if (h.problems.length && !incidentOpen(db, OUTBOX_INCIDENT_KEY)) openIncident(db, now, { key: OUTBOX_INCIDENT_KEY, source: 'readiness', title: 'Calls to outside providers are stuck', detail: h.problems.join('; ') })
  else if (!h.problems.length && incidentOpen(db, OUTBOX_INCIDENT_KEY)) resolveIncident(db, now, OUTBOX_INCIDENT_KEY, 'The outbox recovered.')
  const waiting = h.operator > 0 && h.operatorsEnrolled === 0
  if (waiting && !incidentOpen(db, OPERATOR_ROWS_INCIDENT_KEY)) {
    const ids = db.all<{ id: string; user_id: string }>("SELECT id, user_id FROM outbox WHERE state = 'operator' ORDER BY created_at LIMIT 10")
    openIncident(db, now, { key: OPERATOR_ROWS_INCIDENT_KEY, source: 'readiness', title: 'Calls wait for operators, and none is enrolled', detail: `${h.operator} call(s) wait for an operator and no operator is enrolled, so they cannot be resolved: ${ids.map((x) => x.id).join(', ')}. Deleting the household of each stays blocked until it is resolved (money may be in flight).` })
  } else if (!waiting && incidentOpen(db, OPERATOR_ROWS_INCIDENT_KEY)) resolveIncident(db, now, OPERATOR_ROWS_INCIDENT_KEY, h.operator > 0 ? 'Operators are enrolled.' : 'No call waits for an operator.')
  return h
}
