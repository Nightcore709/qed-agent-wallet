/**
 * Calendars, sessions and settlement dates for the China and Hong Kong paper desk. Pure: it takes an instant and answers.
 *
 * What is covered. The mainland public holidays of 2026 are from the research file (State Council notice, S20, Verified). Hong
 * Kong's closures are known for one date only (25 Dec 2026, a closure notice, Verified), and half days follow a Verified rule
 * (no afternoon session on the eves of Christmas and New Year). The 2027 calendars are not published or not readable
 * (research rows 31, 85, 132), so any date in 2027 is refused with that reason, never treated as open. Hong Kong dates before
 * 28 Nov 2026 and 28 Dec 2026 are "not modelled": the file does not say, and the desk does not guess.
 * Hong Kong and Shanghai are both UTC+8 with no daylight saving; the zone below is Hong Kong's.
 */
import { zonedInstant, zonedParts } from '../zone.ts'
import { CONFIG, type RuleStatus } from './rules.ts'
import type { RouteId } from './identity.ts'

export const ZONE = 'Asia/Hong_Kong'
export type OrderType = 'limit' | 'at-auction' | 'at-auction-limit' | 'enhanced-limit' | 'special-limit'
export type Market = 'mainland' | 'hk'

const expand = (range: string): string[] => {
  const m = /^(\d{4})-(\d{2})-(\d{2})\.\.(\d{2})$/.exec(range)
  if (!m) return [range]
  const out: string[] = []
  for (let d = Number(m[3]); d <= Number(m[4]); d++) out.push(`${m[1]}-${m[2]}-${String(d).padStart(2, '0')}`)
  return out
}
const expandMonthSpan = (from: string, to: string): string[] => { const out: string[] = []; for (let d = from; d <= to; d = addDays(d, 1)) out.push(d); return out }
export function addDays(date: string, n: number): string { const t = new Date(`${date}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10) }
const weekday = (date: string): number => new Date(`${date}T00:00:00Z`).getUTCDay()

/** Mainland public holidays 2026 on which the exchanges are closed: the research file's State Council ranges (Verified). */
export const MAINLAND_HOLIDAYS_2026: ReadonlySet<string> = new Set([...expand('2026-01-01..03'), ...expandMonthSpan('2026-02-15', '2026-02-23'), ...expand('2026-05-01..05'), ...expandMonthSpan('2026-10-01', '2026-10-07')])
/** The one Hong Kong closure the file gives for the rest of 2026. */
export const HK_CLOSED: Readonly<Record<string, string>> = { '2026-12-25': 'Christmas Day' }
/** Hong Kong half days, from the Verified rule: no Extended Morning or Afternoon session on the eves of Christmas and New Year. */
export const HK_HALF_DAYS: Readonly<Record<string, string>> = { '2026-12-24': 'Christmas Eve', '2026-12-31': 'New Year\'s Eve' }
export const HK_NOT_MODELLED: Readonly<Record<string, string>> = { '2026-12-28': 'the research file does not say whether Hong Kong is open on the weekday after Boxing Day' }
export const COVER = { mainlandFrom: '2026-01-01', hkFrom: '2026-11-28', to: '2026-12-31' } as const
export const CALENDAR_NOTE = 'Calendars: mainland 2026 public holidays from the State Council notice (Verified); 25 Dec 2026 closed in both directions (Verified); 24 and 31 Dec are Hong Kong half days (Verified rule). 2027 is not published or not readable, so QED refuses orders dated into it. Settlement banks\' calendar: QED\'s reading.'

let fixtureOpenAfterEnd = false
/** Test stacks only (cn-hk-api.ts, QED_TEST_STACK=1 and QED_TEST_CNHK_CALENDAR_OPEN=1): days after the calendar's end are ordinary weekdays, so a browser journey does not depend on the date it is run. Never in production. */
export const setTestCalendarFixture = (on: boolean): void => { fixtureOpenAfterEnd = on }
export type DayWhy = 'open' | 'weekend' | 'holiday' | 'calendar-ends' | 'not-modelled'
export interface DayInfo { open: boolean; why: DayWhy; label: string | null; half: boolean }
export function dayInfo(date: string, market: Market): DayInfo {
  const from = market === 'mainland' ? COVER.mainlandFrom : COVER.hkFrom
  if (date > COVER.to && fixtureOpenAfterEnd) { const w0 = weekday(date); return w0 === 0 || w0 === 6 ? { open: false, why: 'weekend', label: null, half: false } : { open: true, why: 'open', label: 'test calendar fixture', half: false } }
  if (date > COVER.to) return { open: false, why: 'calendar-ends', label: 'the calendar QED holds ends on 31 Dec 2026; 2027 is not published or not readable', half: false }
  if (date < from) return { open: false, why: 'not-modelled', label: market === 'hk' ? 'Hong Kong closures before 28 Nov 2026 were not read' : 'before the calendar QED holds', half: false }
  const w = weekday(date)
  if (w === 0 || w === 6) return { open: false, why: 'weekend', label: null, half: false }
  if (market === 'mainland' && MAINLAND_HOLIDAYS_2026.has(date)) return { open: false, why: 'holiday', label: 'a mainland public holiday', half: false }
  if (market === 'hk' && HK_CLOSED[date]) return { open: false, why: 'holiday', label: HK_CLOSED[date]!, half: false }
  if (market === 'hk' && HK_NOT_MODELLED[date]) return { open: false, why: 'not-modelled', label: HK_NOT_MODELLED[date]!, half: false }
  return { open: true, why: 'open', label: null, half: market === 'hk' && !!HK_HALF_DAYS[date] }
}
/** Northbound: both markets open. A Hong Kong half-day is open for settlement but not modelled for entering orders. */
export function marketFor(route: RouteId): Market[] { return route === 'hk-direct' ? ['hk'] : route === 'cn-domestic' ? ['mainland'] : ['mainland', 'hk'] }
export function routeDay(date: string, route: RouteId): DayInfo & { entryHalfDay: boolean } {
  let worst: DayInfo = { open: true, why: 'open', label: null, half: false }
  for (const m of marketFor(route)) { const d = dayInfo(date, m); if (!d.open) return { ...d, entryHalfDay: false }; worst = { ...worst, half: worst.half || d.half } }
  return { ...worst, entryHalfDay: route !== 'hk-direct' && worst.half }
}
/** The next day after `date` (exclusive) on which the route's market(s) are open for settlement, or null when the calendar ends. */
export function nextOpenDay(date: string, route: RouteId): string | null {
  for (let d = addDays(date, 1), k = 0; k < 20; d = addDays(d, 1), k++) { const i = routeDay(d, route); if (i.open) return d; if (i.why === 'calendar-ends' || i.why === 'not-modelled') return null }
  return null
}
export interface Settlement { securitiesDate: string; cashDate: string | null; securitiesRule: string; cashRule: string }
/** Northbound: securities on T, cash on T+1. Hong Kong: both on T+2. A date is null when it falls past the calendar QED holds. */
export function settlementDates(tradeDate: string, route: RouteId): Settlement {
  if (route === 'hk-direct') {
    const d1 = nextOpenDay(tradeDate, route), d2 = d1 && nextOpenDay(d1, route)
    return { securitiesDate: d2 ?? '', cashDate: d2, securitiesRule: 'T+2 (Hong Kong)', cashRule: 'T+2 (Hong Kong)' }
  }
  return { securitiesDate: tradeDate, cashDate: nextOpenDay(tradeDate, route), securitiesRule: 'T (Northbound: securities settle on the trade day)', cashRule: 'T+1 (Northbound: cash the next day both markets are open)' }
}
/** The first date a lot bought on `tradeDate` may be sold: the next trading day for A-shares (T+1), the same day in Hong Kong. */
export function sellableFrom(tradeDate: string, route: RouteId): string | null {
  if (route === 'hk-direct') return tradeDate
  // a lot dated before the Hong Kong calendar QED holds begins is sellable from the first date it covers (the earlier days are not modelled)
  return tradeDate < COVER.hkFrom ? COVER.hkFrom : nextOpenDay(tradeDate, route)
}

export interface Phase { id: string; label: string; from: number; to: number; enter: boolean; cancel: boolean; fills: boolean; types: OrderType[]; status: RuleStatus; note: string }
const hm = (m: number): string => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
export const clock = hm
const T = (h: number, m: number): number => h * 60 + m
const NB_ENTRY: Phase = { id: 'entry', label: 'Order entry before the open', from: 0, to: 0, enter: true, cancel: true, fills: false, types: ['limit'], status: 'Verified', note: 'Northbound takes orders from 09:10 (Hong Kong time); nothing matches until continuous trading.' }
/** The phases of a route's trading day, in minutes of the day in Hong Kong time. */
export function phases(route: RouteId, half = false): Phase[] {
  const P = (p: Omit<Phase, 'from' | 'to'> & { from: number; to: number }): Phase => p
  if (route === 'hk-direct') {
    const out: Phase[] = [
      P({ id: 'pre-open-input', label: 'Pre-opening: order input', from: T(9, 0), to: T(9, 15), enter: true, cancel: true, fills: false, types: ['at-auction', 'at-auction-limit'], status: 'Hypothesis', note: 'Only at-auction and at-auction limit orders are taken (Verified); the 09:15 boundary is QED\'s reading.' }),
      P({ id: 'pre-open-locked', label: 'Pre-opening: no entry or cancellation', from: T(9, 15), to: T(9, 30), enter: false, cancel: false, fills: false, types: [], status: 'Hypothesis', note: 'Matching and blocking before the open; the sub-times are QED\'s reading.' }),
      P({ id: 'morning', label: 'Continuous trading (morning)', from: T(9, 30), to: T(12, 0), enter: true, cancel: true, fills: true, types: ['limit'], status: 'Verified', note: 'Continuous trading.' }),
    ]
    if (!half) {
      if (CONFIG.hkExtendedMorning === 'continuous') out.push(P({ id: 'extended', label: 'Continuous trading (12:00-13:00)', from: T(12, 0), to: T(13, 0), enter: true, cancel: true, fills: true, types: ['limit'], status: 'Conflict', note: 'HKEX lists it as continuous; a press report says the lunch break remains. Sources differ.' }))
      else out.push(P({ id: 'lunch', label: 'Lunch break', from: T(12, 0), to: T(13, 0), enter: false, cancel: false, fills: false, types: [], status: 'Conflict', note: 'HKEX lists 12:00-13:00 as continuous; a press report says the lunch break remains. The desk treats it as closed. Sources differ.' }))
      out.push(P({ id: 'afternoon', label: 'Continuous trading (afternoon)', from: T(13, 0), to: T(16, 0), enter: true, cancel: true, fills: true, types: ['limit'], status: 'Verified', note: 'Continuous trading.' }))
      out.push(P({ id: 'cas', label: 'Closing auction session', from: T(16, 0), to: T(16, 10), enter: false, cancel: false, fills: false, types: [], status: 'Hypothesis', note: 'The desk takes no orders in the closing auction session.' }))
    } else out.push(P({ id: 'cas-half', label: 'Half-day closing auction session', from: T(12, 0), to: T(12, 10), enter: false, cancel: false, fills: false, types: [], status: 'Hypothesis', note: 'Not modelled.' }))
    return out
  }
  return [
    P({ ...NB_ENTRY, id: 'entry-am', from: T(9, 10), to: T(9, 15) }),
    P({ id: 'opening-call', label: 'Opening call auction', from: T(9, 15), to: T(9, 20), enter: true, cancel: true, fills: false, types: ['limit'], status: 'Verified', note: 'Orders are held; a cancellation is still accepted.' }),
    P({ id: 'opening-call-nocancel', label: 'Opening call auction: no cancellation', from: T(9, 20), to: T(9, 25), enter: true, cancel: false, fills: false, types: ['limit'], status: 'Verified', note: 'A cancellation is refused 09:20-09:25.' }),
    P({ ...NB_ENTRY, id: 'entry-open', label: 'Matched, waiting for the open', from: T(9, 25), to: T(9, 30), status: 'Hypothesis', note: 'Entry and cancellation are not restricted in the file for 09:25-09:30; nothing fills until 09:30.' }),
    P({ id: 'morning', label: 'Continuous trading (morning)', from: T(9, 30), to: T(11, 30), enter: true, cancel: true, fills: true, types: ['limit'], status: 'Verified', note: 'Continuous trading.' }),
    P({ id: 'lunch', label: 'Lunch break', from: T(11, 30), to: T(12, 55), enter: false, cancel: false, fills: false, types: [], status: 'Verified', note: 'No order entry 11:30-12:55.' }),
    P({ ...NB_ENTRY, id: 'entry-pm', label: 'Order entry before the afternoon', from: T(12, 55), to: T(13, 0), status: 'Verified' }),
    P({ id: 'afternoon', label: 'Continuous trading (afternoon)', from: T(13, 0), to: T(14, 57), enter: true, cancel: true, fills: true, types: ['limit'], status: 'Verified', note: 'Continuous trading.' }),
    P({ id: 'closing-call', label: 'Closing call auction', from: T(14, 57), to: T(15, 0), enter: true, cancel: false, fills: false, types: ['limit'], status: 'Verified', note: 'A cancellation is refused 14:57-15:00.' }),
  ]
}
export interface SessionState { date: string; minutes: number; day: ReturnType<typeof routeDay>; phase: Phase | null; closedWhy: string | null; code: 'open' | 'market-closed' | 'calendar-ends' | 'not-modelled'; nextOpenAt: number | null }
/** What the route is doing at `now`: the phase (null when closed) and, when closed, why and when it next opens. */
export function sessionAt(route: RouteId, now: number): SessionState {
  const t = zonedParts(now, ZONE)
  const day = routeDay(t.date, route)
  const base = { date: t.date, minutes: t.minutes, day }
  const nextOpen = (from: string): number | null => { const n = nextOpenDay(from, route); return n ? zonedInstant(n, route === 'hk-direct' ? '09:00' : '09:10', ZONE) : null }
  if (!day.open) {
    const code = day.why === 'calendar-ends' ? 'calendar-ends' : day.why === 'not-modelled' ? 'not-modelled' : 'market-closed'
    const why = day.why === 'weekend' ? 'It is the weekend.' : day.why === 'holiday' ? `The market is closed today: ${day.label}.` : `Not modelled for this date: ${day.label}.`
    return { ...base, phase: null, closedWhy: why, code, nextOpenAt: day.why === 'calendar-ends' ? null : nextOpen(t.date) }
  }
  if (day.entryHalfDay) return { ...base, phase: null, closedWhy: `Not modelled: today is a Hong Kong half-day (${HK_HALF_DAYS[t.date]}) and the file does not give Northbound's hours on it.`, code: 'not-modelled', nextOpenAt: nextOpen(t.date) }
  const list = phases(route, day.half)
  const p = list.find((x) => t.minutes >= x.from && t.minutes < x.to) ?? null
  if (p) return { ...base, phase: p, closedWhy: null, code: 'open', nextOpenAt: null }
  const first = list[0]!.from, last = list[list.length - 1]!.to
  const nextAt = t.minutes < first ? zonedInstant(t.date, hm(first), ZONE) : nextOpen(t.date)
  const phaseNow = list.find((x) => x.from > t.minutes)
  return { ...base, phase: null, code: 'market-closed', closedWhy: t.minutes >= last ? `The market has closed for today (${route === 'hk-direct' ? 'Hong Kong' : 'Northbound'} orders run ${hm(first)} to ${hm(last)} Hong Kong time).` : `Between sessions: ${phaseNow ? `the next is ${phaseNow.label} at ${hm(phaseNow.from)}` : 'closed'}.`, nextOpenAt: nextAt }
}
/** When a day order placed at `now` ends: the close of continuous trading for Hong Kong (16:00), the close of the closing call for Northbound (15:00). */
export function dayEnd(route: RouteId, date: string): number { return zonedInstant(date, route === 'hk-direct' ? '16:00' : '15:00', ZONE) }
