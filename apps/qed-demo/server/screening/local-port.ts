/**
 * The Screening port over the local engine (engine.ts) and ONE list file source. Shared by the two list adapters (the UK and OFAC adapters). Sanctions only:
 * a request for politically-exposed-person or adverse-media screening is refused, never answered "clear". A list held longer than the limit refuses (a stale
 * list never screens); a refresh that fails leaves the held list in use only inside that limit. Results are not stored at a provider (there is none): the flow
 * that asked stores what it received, and `getResult` answers only for a screening made by this process recently.
 */
import { createHash } from 'node:crypto'
import { CallFailure, NotFound } from '../ports/common.ts'
import type { ScreenResult, ScreeningPort } from '../ports/screening.ts'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { withFileLock, writeAtomic } from '../durable-file.ts'
import { log } from '../log.ts'
import { assertFresh, DEFAULT_MAX_LIST_AGE_MS, publishedLimitMs, screenName, type ListSet } from './engine.ts'

export const REFRESH_EVERY_MS = 6 * 3_600_000
const held = new Map<string, ListSet>()
const recent = new Map<string, ScreenResult>()
/** A refresh may not shrink the list by more than 20 per cent of the LARGEST list ever held (not of the latest, so 19 per cent steps cannot ratchet it down). */
export const MAX_SHRINK = 0.2
export function refreshAcceptable(held: ListSet, fresh: ListSet, largest: number = held.entries.length): boolean { return fresh.entries.length >= Math.max(largest, held.entries.length) * (1 - MAX_SHRINK) }
/** After a rejected or failed refresh the file is not asked for again for this long: a bad file is not fetched on every screening. */
export const BACKOFF_MS = 3_600_000
const largestEver = new Map<string, number>()
const OVERRIDE_EXTRA_MS = 7 * 86_400_000
/**
 * The state file keeps, per list, the largest size ever held and the publisher's own page date. It is written by rename under a lock, so a restart cannot forget it. A file that is
 * missing or unreadable is NEVER read as "no history": a read of it refuses (a missing file only for a first run the operator names), because a guard read as zero would take a
 * file cut to a quarter.
 */
interface StateFile { largest: Record<string, number>; publisher: Record<string, string> }
const refuseState = (why: string): never => { throw new CallFailure('refused', `The list state file ${why}: the list is not taken, and nothing is screened against a guard that cannot be read.`) }
function readState(path: string): StateFile | null {
  if (!existsSync(path)) return null
  let j: unknown
  try { j = JSON.parse(readFileSync(path, 'utf8')) } catch { return refuseState('cannot be read') }
  if (typeof j !== 'object' || j === null || Array.isArray(j)) return refuseState('is not an object')
  const o = j as { largest?: unknown; publisher?: unknown }
  const largest = o.largest ?? {}, publisher = o.publisher ?? {}
  if (typeof largest !== 'object' || largest === null || Array.isArray(largest) || Object.values(largest).some((v) => typeof v !== 'number' || !Number.isFinite(v) || v < 0)) return refuseState('holds sizes that are not numbers')
  if (typeof publisher !== 'object' || publisher === null || Array.isArray(publisher) || Object.values(publisher).some((v) => typeof v !== 'string')) return refuseState('holds dates that are not text')
  return { largest: largest as Record<string, number>, publisher: publisher as Record<string, string> }
}
/** Change the state file under its lock; `change` sees what is there (or nothing) and returns what to write. */
function changeState(path: string, change: (cur: StateFile) => StateFile): void {
  withFileLock(path, () => { writeAtomic(path, JSON.stringify(change(readState(path) ?? { largest: {}, publisher: {} }))) })
}
/** The largest size held for this list, from memory and from the file. Without a first-run flag a file with no entry for the list refuses. */
function persistedLargest(path: string | null, key: string, init: boolean): number {
  if (!path) return 0
  const st = readState(path)
  const v = st?.largest[key]
  if (v === undefined) { if (!init) refuseState('has no record of this list (a first read needs the setting listStateInit set to first-run)'); return 0 }
  return v
}
function persistLargest(path: string | null, key: string, n: number): void {
  if (!path) return
  changeState(path, (cur) => ((cur.largest[key] ?? 0) < n ? { ...cur, largest: { ...cur.largest, [key]: n } } : cur))
}

/**
 * What an adapter needs of its settings when it reads a list from the real address: a floor from a MEASURED read (never below the list's own floor), a state file for the
 * largest size under the app's data directory (the persistent volume when hosted), and, for a first run only, the flag listStateInit=first-run. The simulator needs none.
 */
export function listGuards(settings: Readonly<Record<string, string>>, baseUrl: string, o: { defaultFloor?: number }): { minEntries: number; statePath: string | null; stateInit: boolean } {
  const init = settings.listStateInit === 'first-run'
  // exactly a loopback host: the host ends at the port, the path or the end (never "localhost.evil.example" or "localhost@evil.example")
  if (/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?(?:\/|$)/.test(baseUrl)) return { minEntries: 1, statePath: settings.listState ?? null, stateInit: true }
  const floor = o.defaultFloor ?? 1
  const n = settings.minEntries !== undefined ? Number(settings.minEntries) : o.defaultFloor
  if (n === undefined || !Number.isInteger(n) || n < 1) throw new CallFailure('refused', 'A list read from its real address needs the setting minEntries: the floor, set from a measured read of the list (a whole number): nothing was read.')
  if (n < floor) throw new CallFailure('refused', `The setting minEntries (${n}) is below this list's own floor (${floor}): nothing was read.`)
  if (!settings.listState) throw new CallFailure('refused', 'A list read from its real address needs the setting listState (a file path), so that the largest size survives a restart: nothing was read.')
  const data = process.env.QED_DATA_DIR
  const at = resolve(settings.listState)
  if (!data || !at.startsWith(resolve(data) + sep)) throw new CallFailure('refused', 'The setting listState must be a file under the app\'s data directory (QED_DATA_DIR), which is the persistent volume when hosted: nothing was read.')
  return { minEntries: n, statePath: settings.listState, stateInit: init }
}

/**
 * An operator's override of the own-date limit: named, reasoned, for ONE list version, ending within seven days, and never past the limit plus seven days of the list's own age.
 * Every screening it permits is appended to a file beside the state file (`<state>.overrides.jsonl`, mode 0600, never rewritten): an audit that a restart cannot lose.
 * It never excuses a list QED could not read.
 */
export interface FreshnessOverride { readonly by: string; readonly reason: string; readonly until: number; readonly version: string }
function readOverride(settings: Readonly<Record<string, string>>, now: number): FreshnessOverride | null {
  if (settings.overrideBy === undefined && settings.overrideReason === undefined && settings.overrideUntil === undefined && settings.overrideVersion === undefined) return null
  const until = Date.parse(settings.overrideUntil ?? '')
  if (!settings.overrideBy || settings.overrideBy.length > 60) throw new CallFailure('refused', 'A freshness override names who made it: it is not in force.')
  if (!settings.overrideReason || settings.overrideReason.length < 20 || settings.overrideReason.length > 300) throw new CallFailure('refused', 'A freshness override gives its reason, 20 characters or more: it is not in force.')
  if (!settings.overrideVersion || settings.overrideVersion.length > 200) throw new CallFailure('refused', 'A freshness override names the list version it is for: it is not in force.')
  if (!Number.isFinite(until) || until <= now || until > now + OVERRIDE_EXTRA_MS) throw new CallFailure('refused', 'A freshness override ends within the next seven days: it is not in force.')
  return { by: settings.overrideBy, reason: settings.overrideReason, until, version: settings.overrideVersion }
}
function auditOverride(statePath: string, rec: Record<string, unknown>): void {
  const file = `${statePath}.overrides.jsonl`
  withFileLock(file, () => appendFileSync(file, `${JSON.stringify(rec)}\n`, { mode: 0o600 }))
}

const backedOff = new Map<string, { at: number; why: CallFailure | null }>()
/** Read from the publisher's own page by a preflight job, and kept beside the largest size: the date the port holds the file against. */
export async function recordPublisherDate(o: { statePath: string; cacheKey: string; now: () => number; fetchPage: () => Promise<string>; parse: (html: string) => number | null }): Promise<void> {
  const t = o.parse(await o.fetchPage())
  if (t === null || !Number.isFinite(t) || t > o.now() + 3_600_000) throw new CallFailure('refused', 'The publisher\'s page gave no readable date, or one in the future: nothing was recorded.')
  changeState(o.statePath, (cur) => ({ ...cur, publisher: { ...cur.publisher, [o.cacheKey]: new Date(t).toISOString() } }))
}
export const forgetHeldLists = (): void => { held.clear(); recent.clear(); largestEver.clear(); backedOff.clear() }
const id = (prefix: string, s: string): string => `${prefix}_${createHash('sha256').update(s).digest('hex').slice(0, 24)}`

/** Content a list must have whatever its size: every entry has an id and at least one name. */
function checkContent(set: ListSet): void {
  const seen = new Set<string>()
  for (const e of set.entries) {
    if (typeof e.ref !== 'string' || e.ref.length === 0) throw new CallFailure('refused', `A ${set.listId} list entry has no id: the file is not taken.`)
    if (e.names.length === 0 || e.names.some((n) => typeof n.text !== 'string' || n.text.trim().length === 0)) throw new CallFailure('refused', `A ${set.listId} list entry has no name: the file is not taken.`)
    if (seen.has(e.ref)) throw new CallFailure('refused', `A ${set.listId} list names one entry twice: the file is not taken.`)
    seen.add(e.ref)
  }
}

export function localScreening(o: { cacheKey: string; /** the adapter's settings: publisherUpdated (the publisher's own page date, ISO), overrideBy, overrideReason, overrideUntil */ settings?: Readonly<Record<string, string>>; /** where the largest size is kept across restarts */ statePath?: string | null; /** a first run: a state file with no record of this list is allowed once */ stateInit?: boolean; load: () => Promise<ListSet>; now: () => number; maxAgeMs?: number; /** the smallest list worth taking at all, from the list's published or observed size */ minEntries?: number; backoffMs?: number }): ScreeningPort {
  const maxAge = o.maxAgeMs ?? DEFAULT_MAX_LIST_AGE_MS, backoff = o.backoffMs ?? BACKOFF_MS, floor = o.minEntries ?? 1
  async function lists(): Promise<ListSet> {
    const have = held.get(o.cacheKey), now = o.now()
    if (have && now - have.fetchedAt < REFRESH_EVERY_MS) return have
    const b = backedOff.get(o.cacheKey)
    if (b && now - b.at < backoff) { if (have) return have; throw b.why ?? new CallFailure('refused', 'The last read of this sanctions list was refused, and it is not asked for again yet.') }
    try {
      const fresh = await o.load()
      checkContent(fresh)
      if (fresh.entries.length < floor) throw new CallFailure('refused', `The ${fresh.listId} list has ${fresh.entries.length} entries, fewer than the ${floor} floor for a whole list: the file is not taken.`)
      const largest = Math.max(largestEver.get(o.cacheKey) ?? 0, persistedLargest(o.statePath ?? null, o.cacheKey, o.stateInit ?? false))
      // a file with far fewer entries than the largest list ever held is a truncated or wrong file: it is not taken, and the held list keeps its age (so it goes stale, never silently replaced)
      if (have && !refreshAcceptable(have, fresh, largest)) { backedOff.set(o.cacheKey, { at: now, why: null }); return have }
      if (!have && largest > 0 && fresh.entries.length < largest * (1 - MAX_SHRINK)) throw new CallFailure('refused', `The ${fresh.listId} list has far fewer entries than the largest list held before: the file is not taken.`)
      held.set(o.cacheKey, fresh); largestEver.set(o.cacheKey, Math.max(largest, fresh.entries.length)); persistLargest(o.statePath ?? null, o.cacheKey, fresh.entries.length); backedOff.delete(o.cacheKey)
      return fresh
    } catch (e) {
      backedOff.set(o.cacheKey, { at: now, why: e instanceof CallFailure ? e : null })
      if (have) return have
      throw e
    }
  }
  return {
    async screen(req) {
      if (req.lists.length === 0 || req.lists.some((l) => l !== 'sanctions')) throw new CallFailure('refused', 'The local engine screens sanctions lists only: politically-exposed-person and adverse-media screening are not offered here, and are never answered clear.')
      const set = await lists()
      const now = o.now()
      const settings = o.settings ?? {}
      const ov = readOverride(settings, now)
      // an override is for ONE version of the list; it lifts the own-date limit by at most seven days, never more, and the read-time limit stands
      const limit = publishedLimitMs(set.listId)
      const applies = ov !== null && ov.version === set.version
      const needed = applies && set.publishedAt !== null && Number.isFinite(set.publishedAt) && now - set.publishedAt > limit
      if (needed && !o.statePath) throw new CallFailure('refused', 'A freshness override needs the state file, so that its use is recorded in the audit file: it is not applied.')
      assertFresh([set], now, maxAge, applies ? limit + OVERRIDE_EXTRA_MS : undefined)
      // the publisher's own page date: set by hand, or written by the preflight beside the state file; a page newer than the file means QED holds an old file
      const stored = o.statePath ? readState(o.statePath)?.publisher[o.cacheKey] : undefined
      const pageText = settings.publisherUpdated ?? stored
      if (pageText !== undefined) {
        const page = Date.parse(pageText)
        if (!Number.isFinite(page)) throw new CallFailure('refused', 'The publisher\'s page date is not a date: nothing was screened.')
        if (set.publishedAt !== null && Math.floor(page / 86_400_000) > Math.floor(set.publishedAt / 86_400_000)) throw new CallFailure('refused', `The publisher's page is newer than the ${set.listId} file QED holds: it is an old file and does not screen.`)
      }
      const overridden = needed && ov !== null
      if (overridden) {
        auditOverride(o.statePath!, { at: now, list: set.listId, version: set.version, by: ov.by, reason: ov.reason, until: new Date(ov.until).toISOString() })
        log('screening', 'warn', 'a freshness override let a list screen', { list: set.listId, by: ov.by, until: new Date(ov.until).toISOString() })
      }
      const r = screenName([set], { name: req.subject.name, dateOfBirth: req.subject.dateOfBirth })
      const listsVersion = overridden ? `${set.version}+override` : set.version
      // the id names the list, its version, the person and the key: the same key for another list or version is another screening, so a recent result can never be read for the wrong one
      const out: ScreenResult = { screeningId: id('scr', JSON.stringify([set.listId, listsVersion, req.subject.name, req.subject.dateOfBirth, req.idempotencyKey])), outcome: r.outcome, listsVersion, screenedAt: now, hits: r.hits.map((h) => ({ listId: h.listId, entryRef: h.entryRef, matchedName: h.matchedName, basis: h.basis })) }
      if (recent.size > 2000) recent.delete(recent.keys().next().value as string)
      recent.set(out.screeningId, out)
      return out
    },
    // The engine holds no subject, so it keeps nobody under watch: an id returned here could be taken for "watched". Refused by name; the caller re-screens on each new `listsVersion`.
    async watch() { throw new CallFailure('refused', 'The local sanctions engine holds no subjects, so it cannot keep anyone under watch: re-screen on each new listsVersion.') },
    async getResult(screeningId) { const r = recent.get(screeningId); if (!r) throw new NotFound('screening by that id (it is not stored: the flow keeps its own result)'); return r },
  }
}
