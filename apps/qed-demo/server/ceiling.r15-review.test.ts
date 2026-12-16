/**
 * R15 FIN-B review of the ceiling counted in the household's own zone (claude/r15-x02 2e30ed8b, merged 15fb6093), 29 Nov 2026. The dangerous
 * direction only: a ceiling printed in the signed terms that is LOWER than what the engine's limits allow (the engine counts calendar months and
 * calendar days in the household's zone: policy.ts within-month-limit and within-day-limit, at monthStart and dayStart). A same-model-family
 * reviewer's test; a FINDING fails until fixed. Pure functions, no database, no network.
 *
 *   npx vitest run server/ceiling.r15-review.test.ts --maxWorkers=2
 */
import { describe, expect, it } from 'vitest'
import { ceilingPaise } from './programs.ts'
import { zonedInstant, zonedParts } from '../shared/zone.ts'
import type { Authority } from './types.ts'

const auth = (o: Partial<Authority>): Authority => ({ maxPerRun: 100_000, maxPerDay: null, maxPerMonth: 100_000_000, expiresAt: 0, runMode: 'auto', noticeSec: 0, maxSlippageBps: 100, maxRuns: null, ...o } as Authority)
/** What the engine allows at most: one maxPerDay for each calendar day (in the zone) the authority touches, from now to its end. */
function calendarDays(now: number, end: number, zone: string): number {
  const seen = new Set<string>()
  for (let t = now; t <= end; t += 15 * 60_000) { const p = zonedParts(t, zone); seen.add(`${p.y}-${p.m}-${p.d}`) }
  const e = zonedParts(end, zone); seen.add(`${e.y}-${e.m}-${e.d}`)
  return seen.size
}

describe('the signed ceiling is never lower than what the engine allows', () => {
  it('FINDING CE-1 (Medium): a day limit across a 23-hour day (New York, the clocks go forward on 14 March 2027): the ceiling counts every calendar day touched', () => {
    const zone = 'America/New_York'
    const now = zonedInstant('2027-03-13', '23:30', zone), end = zonedInstant('2027-03-16', '00:30', zone) // 48 hours of clock time
    const a = auth({ maxPerDay: 100_000, expiresAt: end })
    const days = calendarDays(now, end, zone)
    expect(days).toBe(4) // 13, 14 (23 hours), 15 and 16 March
    expect(ceilingPaise(a, now, zone), `the engine's day limit allows ${days} x 1,000 = ${days * 100_000}`).toBeGreaterThanOrEqual(days * 100_000)
  })
  it('the same span without a clock change: the ceiling covers the four days', () => {
    const zone = 'Asia/Kolkata'
    const now = zonedInstant('2027-03-13', '23:30', zone), end = zonedInstant('2027-03-16', '00:30', zone)
    expect(ceilingPaise(auth({ maxPerDay: 100_000, expiresAt: end }), now, zone)).toBeGreaterThanOrEqual(calendarDays(now, end, zone) * 100_000)
  })
  it('month ends in zones ahead of and behind IST: with the household\'s zone the months counted are the engine\'s months', () => {
    for (const zone of ['America/Los_Angeles', 'America/New_York', 'Asia/Tokyo', 'Pacific/Auckland', 'Asia/Kolkata']) {
      const now = zonedInstant('2026-11-30', '23:00', zone), end = zonedInstant('2027-01-01', '00:00', zone) // ends exactly at midnight in the zone
      const months = 3 // November (the last hour), December, and 1 January 00:00 (the engine counts a run at the end instant in January)
      expect(ceilingPaise(auth({ maxPerMonth: 100_000, expiresAt: end }), now, zone), zone).toBeGreaterThanOrEqual(months * 100_000)
    }
  })
  it('FINDING CE-2 (Low): outside any household context the ambient zone is Asia/Kolkata, so for a New York household at its month end the ceiling is a month short', () => {
    const zone = 'America/New_York'
    const now = zonedInstant('2026-11-30', '22:00', zone), end = zonedInstant('2027-01-15', '12:00', zone) // 30 Nov in New York is already 1 Dec in IST
    const a = auth({ maxPerMonth: 100_000, expiresAt: end })
    // the callers that take the ambient zone (views.ts programSummary; programs.ts the approval's size) are right inside a request (api.ts withHome);
    // any caller outside one (a script, a report, a test of the engine) counts on the IST calendar
    expect(ceilingPaise(a, now), 'the ambient zone, as views.ts and the approval size call it').toBe(ceilingPaise(a, now, zone))
  })
})
