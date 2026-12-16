/**
 * What the API itself notices for the incident log (R13, RE6): its own failed writes (a full disk, an I/O error), and
 * the engine's heartbeat going stale, which is the readiness of the engine as the API sees it. Everything else is
 * recorded where it happens (server/engine.ts).
 */
import { AppError, type Db } from './core.ts'
import { CUTOVER_INCIDENT_TITLE } from './cutover.ts'
import { engineStatus } from './engine.ts'
import { flushHeld, incidentOpen, incidentsView, type IncidentSource, type IncidentView, isOperatorFault, openIncident, OPERATOR_FAULT_WORDS, probeStorage, resolveIncident, storageErrorKind, storageMessage } from './incidents.ts'
import { log } from './log.ts'
import { CutoverRefusal } from './movements.ts'

const failed = new WeakMap<Db, number>()
const probedAt = new WeakMap<Db, number>()

/** A request could not be saved. Opens (or adds to) the API's incident, and returns what to tell the person. */
export function apiStorageFailure(db: Db, now: number, kind: 'full' | 'io', what: string): string {
  const n = (failed.get(db) ?? 0) + 1
  failed.set(db, n)
  openIncident(db, now, {
    key: 'api-storage', source: 'api', title: kind === 'full' ? 'The disk is full: requests could not be saved' : 'The disk reported an error: requests could not be saved',
    detail: `${what} could not be saved; the request was rolled back and changed nothing.`, affected: { failedRequests: n },
  })
  return storageMessage(kind)
}

// R17 G-START (O-26): the person's words and the test of an operator fault live in server/incidents.ts (the engine uses them too)
export { isOperatorFault, OPERATOR_FAULT_WORDS }

const operatorFaults = new WeakMap<Db, number>()
/**
 * A request met such a fault and was rolled back whole. The operator's detail (the error's message, with its fix) goes to the log and
 * the incident: for the cut-over, the engine's own incident, which its first pass that finds the mark closes; for any other refusal,
 * the API's. Returns what to tell the person.
 */
export function apiOperatorFault(db: Db, now: number, e: AppError, what: string): string {
  const n = (operatorFaults.get(db) ?? 0) + 1
  operatorFaults.set(db, n)
  const cutover = e instanceof CutoverRefusal
  log('api', 'error', cutover ? 'register write refused: the cut-over is not recorded' : 'register write refused', { code: e.code, route: what, detail: e.message })
  const detail = `${what} was refused and changed nothing: ${e.message}`
  openIncident(db, now, cutover
    ? { key: 'engine-cutover', source: 'api', title: CUTOVER_INCIDENT_TITLE, detail, affected: { failedRequests: n } }
    : { key: 'api-register', source: 'api', title: 'QED could not save a change to money because of a fault on its side', detail, affected: { failedRequests: n } })
  return OPERATOR_FAULT_WORDS
}

/** The API's recovery: once a write succeeds again, what was held is written and the incident closed. At most one probe every 5 s. */
export function recoverStorage(db: Db, now: number): void {
  if (!incidentOpen(db, 'api-storage')) return
  if (now - (probedAt.get(db) ?? 0) < 5000) return
  probedAt.set(db, now)
  const err = probeStorage(db)
  if (err) { if (!storageErrorKind(err)) throw err; return }
  try { flushHeld(db) } catch { return }
  resolveIncident(db, now, 'api-storage', `A write succeeded again. ${failed.get(db) ?? 0} request${failed.get(db) === 1 ? '' : 's'} could not be saved meanwhile and changed nothing.`, { failedRequests: failed.get(db) ?? 0 })
  failed.delete(db)
}

/**
 * What a signed-in person is given of one incident (R17 G-WORDS): the plain fields. Its events carry the operator's detail, commands
 * included (server/engine.ts cutoverReady): they stay in the record and the log, never sent to a person.
 */
export type PersonIncident = Omit<IncidentView, 'events'>
const forPerson = ({ events: _operatorDetail, ...plain }: IncidentView): PersonIncident => plain

/**
 * R17 H-DEMO5 (DELTA-H2 N-02): what is the operator's alone. A warning about the machine itself (the disk running low, a backup)
 * changes nothing about anyone's money while it lasts; the fault it warns of, if it comes, opens an incident of its own that a
 * person does see (the disk full and requests not saved, 'api-storage'). Every other source reaches money and is shown; the
 * operator's view (incidentsView, the incidents table) keeps every incident.
 */
const OPERATOR_ONLY: ReadonlySet<IncidentSource> = new Set<IncidentSource>(['disk', 'backup'])
const affectsMoney = (i: IncidentView): boolean => !OPERATOR_ONLY.has(i.source)

/** The incidents for Protect (GET /api/incidents): the API's own fault checked first, and the engine's heartbeat read. A person's view only: what affects their money. */
export function incidentsFor(db: Db, now: number): { open: PersonIncident[]; recent: PersonIncident[] } {
  recoverStorage(db, now)
  try {
    const e = engineStatus(db, now)
    if (e.lastBeat !== null && !e.running) {
      const due = db.get<{ n: number }>(`SELECT COUNT(*) n FROM programs WHERE state = 'active' AND next_due_at IS NOT NULL AND next_due_at BETWEEN ? AND ?`, e.lastBeat, now)?.n ?? 0
      openIncident(db, e.lastBeat, { key: 'engine-down', source: 'readiness', title: 'QED’s engine is not running', detail: `Its last heartbeat was at ${new Date(e.lastBeat).toISOString()}. Nothing is watched or carried out while it is down.`, affected: { missedRuns: due } })
    } else if (e.running && incidentOpen(db, 'engine-down')) resolveIncident(db, now, 'engine-down', 'The engine is running again.')
  } catch { /* the incident log is never the reason a page fails */ }
  const { open, recent } = incidentsView(db)
  return { open: open.filter(affectsMoney).map(forPerson), recent: recent.filter(affectsMoney).map(forPerson) }
}
