/**
 * The Calendar port over data files (R17, ADR-3 section 2): holidays and cut-off times per market, as JSON files in server/calendars (beside the code: `data/` is the runtime folder, gitignored and a volume in production) with their source and the day
 * it was read. Reading a file is the whole of it: no network, no clock. FAILS CLOSED: a day outside a file's coverage is refused (never answered "open" from the
 * weekend alone), so a payment is not dated by a calendar that does not know the day.
 *
 * The PAPER flavour (`paperCalendar`) wraps today's calendars (server/calendars.ts) unchanged: the same answers, in the port's words.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CALENDARS, isBusinessDay } from './calendars.ts'
import { audit, type Db, emit } from './core.ts'
import { CallFailure, type DateText } from './ports/common.ts'
import type { CalendarPort } from './ports/calendar.ts'
import { zonedInstant } from '../shared/zone.ts'

export interface CalendarFile {
  readonly id: string; readonly name: string; readonly zone: string; readonly weekend: readonly number[]; readonly saturdaysOff?: readonly number[]
  readonly coverage: { readonly from: DateText; readonly to: DateText }
  readonly holidays: readonly { readonly day: DateText; readonly name: string }[]
  readonly cutOff: { readonly local: string; readonly zone: string; readonly words: string } | null
  readonly sources: readonly { readonly url: string; readonly readOn: DateText; readonly words: string }[]
}
const DAY = /^\d{4}-\d{2}-\d{2}$/
const HERE = dirname(fileURLToPath(import.meta.url))
export const CALENDAR_DIR = join(HERE, 'calendars')

const real = (d: string): boolean => DAY.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d

/** Validates one file: a calendar that cites no source, or lists a holiday outside its own coverage, is refused when loaded. */
export function parseCalendarFile(text: string, name = 'a calendar file'): CalendarFile {
  const f = JSON.parse(text) as CalendarFile
  const bad = (why: string): never => { throw new Error(`${name}: ${why}`) }
  if (!/^[A-Z][A-Z0-9-]{1,15}$/.test(f.id)) bad('the market id is capital letters')
  if (!Array.isArray(f.sources) || f.sources.length === 0 || f.sources.some((s) => !/^https:\/\//.test(s.url) || !real(s.readOn) || !s.words)) bad('every calendar cites its pages with the day each was read')
  if (!real(f.coverage?.from) || !real(f.coverage?.to) || f.coverage.from > f.coverage.to) bad('coverage is two dates')
  if (!Array.isArray(f.weekend) || f.weekend.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) bad('the weekend is weekdays 0 to 6')
  const seen = new Set<string>()
  for (const h of f.holidays) {
    if (!real(h.day) || !h.name) bad(`holiday ${JSON.stringify(h.day)} is not a date with a name`)
    if (h.day < f.coverage.from || h.day > f.coverage.to) bad(`holiday ${h.day} is outside the coverage`)
    if (seen.has(h.day)) bad(`holiday ${h.day} appears twice`)
    seen.add(h.day)
  }
  if (f.cutOff && !/^([01]\d|2[0-3]):[0-5]\d$/.test(f.cutOff.local)) bad('the cut-off is HH:MM')
  return f
}

export function loadCalendarFiles(dir: string = CALENDAR_DIR): Readonly<Record<string, CalendarFile>> {
  const out: Record<string, CalendarFile> = {}
  for (const n of readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) { const f = parseCalendarFile(readFileSync(join(dir, n), 'utf8'), n); if (out[f.id]) throw new Error(`${n}: market ${f.id} is in two files`); out[f.id] = f }
  return out
}

const weekdayOf = (d: string): number => new Date(`${d}T00:00:00Z`).getUTCDay()

export function calendarFromFiles(files: Readonly<Record<string, CalendarFile>> = loadCalendarFiles()): CalendarPort {
  const get = (market: string): CalendarFile => { const f = Object.hasOwn(files, market) ? files[market] : undefined; if (!f) throw new CallFailure('refused', `No calendar is held for ${market}.`); return f }
  const covered = (f: CalendarFile, day: string): void => {
    if (!real(day)) throw new CallFailure('refused', 'A day is YYYY-MM-DD.')
    if (day < f.coverage.from || day > f.coverage.to) throw new CallFailure('refused', `The ${f.id} calendar covers ${f.coverage.from} to ${f.coverage.to}: ${day} is not known, so it is not answered.`)
  }
  const open = (f: CalendarFile, day: string): boolean => {
    covered(f, day)
    const wd = weekdayOf(day)
    if (f.weekend.includes(wd)) return false
    if (wd === 6 && f.saturdaysOff?.includes(Math.ceil(Number(day.slice(8, 10)) / 7))) return false
    return !f.holidays.some((h) => h.day === day)
  }
  return {
    isOpen: async (market, day) => open(get(market), day),
    async cutOff(market, day) {
      const f = get(market)
      if (!open(f, day)) return null
      if (!f.cutOff) return null
      return { at: zonedInstant(day, f.cutOff.local, f.cutOff.zone), zone: f.cutOff.zone }
    },
    async holidays(market, year) {
      const f = get(market)
      if (!Number.isInteger(year) || year < Number(f.coverage.from.slice(0, 4)) || year > Number(f.coverage.to.slice(0, 4))) throw new CallFailure('refused', `The ${f.id} calendar does not cover ${year}.`)
      return f.holidays.filter((h) => h.day.startsWith(`${year}-`)).map((h) => ({ day: h.day, name: h.name }))
    },
  }
}

/** The paper flavour: today's calendars, unchanged, in the port's words (`IN` carries the paper bank's cited November and synthetic remainder). */
export function paperCalendar(): CalendarPort {
  const get = (m: string) => { const c = Object.hasOwn(CALENDARS, m) ? CALENDARS[m] : undefined; if (!c) throw new CallFailure('refused', `No calendar is held for ${m}.`); return c }
  return {
    isOpen: async (m, day) => isBusinessDay(get(m), day),
    cutOff: async () => null,
    async holidays(m, year) { const c = get(m); return Object.entries(c.holidays).filter(([d]) => d.startsWith(`${year}-`)).sort(([a], [b]) => a.localeCompare(b)).map(([day, name]) => ({ day, name })) },
  }
}

export const INCIDENT_LEAD_DAYS = 30
export interface CoverageStatus { readonly market: string; readonly coverageEnds: DateText; readonly daysLeft: number; readonly state: 'ok' | 'ending' | 'lapsed' }
/** How far each calendar reaches from `now`: `ending` inside INCIDENT_LEAD_DAYS of its last covered day, `lapsed` past it (the calendar then refuses every later day). */
export function calendarCoverage(now: number, files: Readonly<Record<string, CalendarFile>> = loadCalendarFiles()): CoverageStatus[] {
  return Object.values(files).map((f) => {
    const daysLeft = Math.floor((Date.parse(`${f.coverage.to}T23:59:59Z`) - now) / 86_400_000)
    return { market: f.id, coverageEnds: f.coverage.to, daysLeft, state: daysLeft < 0 ? 'lapsed' as const : daysLeft <= INCIDENT_LEAD_DAYS ? 'ending' as const : 'ok' as const }
  }).sort((a, b) => a.market.localeCompare(b.market))
}
/**
 * Raises one operator incident per market and state (once: a row in the audit trail says it was raised) when a calendar's coverage ends within 30 days or has ended,
 * so the data is renewed before a payment is dated by a calendar that cannot answer. The engine calls this on its daily tick (the wiring is the lead's).
 */
export function raiseCalendarIncidents(db: Db, now: number, files: Readonly<Record<string, CalendarFile>> = loadCalendarFiles()): string[] {
  const raised: string[] = []
  for (const c of calendarCoverage(now, files)) {
    if (c.state === 'ok') continue
    const subject = `${c.market}:${c.coverageEnds}:${c.state}`
    db.tx(() => {
      if (db.get('SELECT 1 FROM audit WHERE action = ? AND subject = ?', 'calendar.coverage-incident', subject)) return
      audit(db, now, null, 'calendar', 'calendar.coverage-incident', subject, { market: c.market, coverageEnds: c.coverageEnds, state: c.state })
      emit(db, now, null, 'operator-alert', { kind: 'calendar-coverage', market: c.market, coverageEnds: c.coverageEnds, state: c.state, why: c.state === 'lapsed' ? `The ${c.market} calendar ended on ${c.coverageEnds}: its days are refused until it is renewed from the official source.` : `The ${c.market} calendar ends on ${c.coverageEnds} (${c.daysLeft} days): renew it from the official source.` })
      raised.push(subject)
    })
  }
  return raised
}
