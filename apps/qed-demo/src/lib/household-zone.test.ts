/**
 * R17, the lead's decision D-c: every time a household reads is in its own zone (profile.timeZone; India's when it has none), with
 * the zone named; a market's or a rail's own hours (NSE, a fund's cut-off, the bank's cut-off, an Indian venue's trading day) stay
 * in that market's zone and say so; and no "India time" is left on a time that is not India's market or rail.
 *
 * London is the household here: 23:30 UTC on 1 July 2026 is 00:30 on 2 July in London (BST) and 05:00 on 2 July in India.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { zonedParts } from '../../shared/zone.ts'
import { fmt, setDisplayZone, zoneEndOfDay, zoneHour, zoneInstant, zoneLongDay, zoneShort } from './core.ts'
import { atTime, nearDay } from './words.ts'
import { standsUntilLine } from './order-expiry.ts'
import { pointTime, timeTicks, when } from '../ui/timechart.tsx'
import { say } from '../screens/Bounties.tsx'
import { plain } from '../screens/Vault.tsx'

const SUMMER = Date.parse('2026-07-01T23:30:00Z')
afterEach(() => setDisplayZone(null))

describe('a time is written in the household\'s zone, with the zone named', () => {
  it('India\'s, as before, until the household has another', () => {
    expect(zoneShort(SUMMER)).toBe('IST')
    expect(fmt.dayTimeZone(SUMMER)).toBe('2 Jul, 05:00 IST')
    expect(fmt.timeZone(SUMMER, true)).toBe('05:00:00 IST')
    expect(zoneHour(SUMMER)).toBe(5)
  })

  it('London\'s for a London household, through daylight saving', () => {
    setDisplayZone('Europe/London')
    expect(zoneShort(SUMMER)).toBe('BST')
    expect(zoneShort(Date.parse('2026-12-01T12:00:00Z'))).toBe('GMT')
    expect(fmt.dayTimeZone(SUMMER)).toBe('2 Jul, 00:30 BST')
    expect(fmt.timeZone(SUMMER, true)).toBe('00:30:00 BST')
    expect(zoneLongDay(SUMMER)).toBe('Thursday 2 July')
    expect(zoneHour(SUMMER)).toBe(0)
  })

  it('a date and a time typed in a form are read in the household\'s zone (a bill\'s due time, an authority\'s last day)', () => {
    expect(zoneInstant('2026-07-02', '10:00')).toBe(Date.parse('2026-07-02T04:30:00Z'))
    expect(zoneEndOfDay('2027-03-10')).toBe(Date.parse('2027-03-10T18:29:00Z'))
    setDisplayZone('Europe/London')
    expect(zoneInstant('2026-07-02', '10:00')).toBe(Date.parse('2026-07-02T09:00:00Z'))
    expect(zoneEndOfDay('2027-03-10')).toBe(Date.parse('2027-03-10T23:59:00Z'))
    expect(zoneEndOfDay('2026-07-02')).toBe(Date.parse('2026-07-02T22:59:00Z'))
  })

  it('"today", "tomorrow" and a time in a sentence are the household\'s days', () => {
    const now = Date.parse('2026-07-01T22:00:00Z') // 23:00 on 1 July in London, 03:30 on 2 July in India
    expect(nearDay(SUMMER, now)).toBe('Today')
    expect(atTime(SUMMER, now)).toBe('05:00')
    setDisplayZone('Europe/London')
    expect(nearDay(SUMMER, now)).toBe('Tomorrow')
    expect(atTime(SUMMER, now)).toBe('00:30 tomorrow')
    expect(nearDay(Date.parse('2026-07-04T12:00:00Z'), now)).toBe('Sat 4 Jul')
  })

  it('the wallet\'s and the bounties\' words name the household\'s zone, never India\'s for a London household', () => {
    setDisplayZone('Europe/London')
    expect(say('Ends at 2026-07-01T23:30:00Z.')).toBe('Ends at 2 Jul, 00:30:00 BST.')
    expect(plain('Valid until 2026-07-01T23:30:00Z')).toContain('2 Jul, 00:30 BST')
    expect(plain('Valid until 2026-07-01T23:30:00Z')).not.toContain('IST')
  })
})

describe('a chart\'s time axis and readings', () => {
  it('a recorded time is the household\'s: London midnights mark London\'s days', () => {
    setDisplayZone('Europe/London')
    const ticks = timeTicks(Date.parse('2026-06-28T12:00:00Z'), Date.parse('2026-07-04T12:00:00Z'), 8, 'Europe/London')
    expect(ticks.length).toBeGreaterThan(3)
    for (const k of ticks) expect(zonedParts(k.t, 'Europe/London').hm).toBe('00:00')
    expect(ticks.map((k) => k.label)).toContain('Thu 2')
    expect(when(SUMMER, false)).toBe('2 Jul, 00:30')
  })

  it('over a day, round hours in the household\'s zone', () => {
    const ticks = timeTicks(Date.parse('2026-07-01T20:10:00Z'), Date.parse('2026-07-02T08:10:00Z'), 6, 'Europe/London')
    for (const k of ticks) expect(zonedParts(k.t, 'Europe/London').minutes % 60).toBe(0)
    expect(ticks.find((k) => k.major)).toMatchObject({ t: Date.parse('2026-07-01T23:00:00Z'), label: 'Thu 2 Jul' })
  })

  it('a published value\'s day stays its publisher\'s: a fund\'s NAV for 2 July reads 2 July in Los Angeles too', () => {
    setDisplayZone('America/Los_Angeles')
    expect(when(pointTime('2026-07-02'), true)).toBe('Thu 2 Jul 2026')
  })
})

describe('an Indian venue\'s day is India\'s, and says so', () => {
  it('a resting order that stands for the day ends at India\'s midnight, named as India\'s, on India\'s date', () => {
    setDisplayZone('Europe/London')
    const expiresAt = Date.parse('2026-07-02T18:30:00Z') // midnight beginning 3 July in India
    const line = standsUntilLine({ kind: 'order', state: 'working', params: { type: 'limit', validity: { kind: 'day', expiresAt } } } as never)
    expect(line).toBe('Stands until the end of 2 Jul 2026 (midnight IST)')
  })
})

// ------------------------------------------------------------------------------------------------ the rule, held for every file

/**
 * Where the interface may still say "India time" (or IST), or work a day out in India's zone: India's markets and rails only,
 * each named with its reason. Any other line that does is a time shown in India's zone to a household that may keep another.
 */
const INDIA_OK: Record<string, { phrases: string[]; why: string }> = {
  'src/ui/prices.ts': { phrases: ['IST', '19_800_000', '+05:30', 'India time'], why: 'an Indian venue\'s day and a desk\'s hours: a published value holds from the start of its Indian day; NSE and the bond desk keep India\'s hours' },
  'src/ui/zone-choice.ts': { phrases: ['India Standard Time', 'India time', "'IST'"], why: 'zoneFieldWords labels a time field "IST" only for a household whose own zone is India\'s, as the rupee home always read (R17 DELTA-G D-04); the zone list names India\'s zone, India Standard Time, as one choice among the zones, and a sentence names it "India time" only when it is the household\'s or the device\'s zone (R17 G-SETUP); it puts no time in India\'s zone (R17 lead, at merge)' },
  'src/ui/timechart.tsx': { phrases: ['DEFAULT_ZONE'], why: 'a published value\'s day (a fund\'s NAV, a bill, a bond, a reference rate) is its Indian publisher\'s' },
  'src/screens/Holdings.tsx': { phrases: ['India time cut-off', 'India time, weekdays', 'Until the end of today, India time', 'Stands until this date, India time', 'At this time, India time'], why: 'a fund\'s cut-off, NSE\'s and the bond desk\'s hours, and an Indian venue\'s order day, which the server reads in India\'s zone (server/validity.ts)' },
  'src/screens/PriceRecord.tsx': { phrases: ['India time cut-off'], why: 'a fund\'s NAV cut-off' },
  'src/lib/fund-stages.ts': { phrases: ['India time cut-off'], why: 'a fund\'s NAV cut-off' },
  'src/screens/Abroad.tsx': { phrases: ['IST'], why: 'an Indian bank\'s cut-off for a payment abroad, and India\'s financial year' },
  'src/lib/us-sale.ts': { phrases: ['Asia/Kolkata'], why: 'the market a sale is made on keeps its own day (New York or India)' },
  'src/lib/order-expiry.ts': { phrases: ['Asia/Kolkata', 'IST'], why: 'an Indian venue\'s order day ends at India\'s midnight (server/validity.ts)' },
  'src/ui/earn-terms.tsx': { phrases: ['19_800_000', 'India time'], why: 'paper escrow\'s days are India\'s (server/escrow.ts reads a delivery date as the end of that day in India)' },
  'src/ui/india-rules.tsx': { phrases: ['India Standard Time'], why: 'said only to a household whose zone is India\'s' },
  'src/screens/UsReturns.tsx': { phrases: ['Asia/Kolkata'], why: 'the day a rupee reference rate is stated for is India\'s' },
  'src/lib/core.ts': { phrases: ['India Standard Time', 'IST'], why: 'the names of India\'s zone, for a household that keeps it' },
  'src/screens/judge-view.ts': { phrases: ['IST', '+05:30'], why: 'a recorded run\'s own time, written on India\'s clock, is read as the instant it names (then said in the reader\'s zone)' },
}
const SIGNS = /India time|India's clock|India Standard Time|\bIST\b|Asia\/Kolkata|19_800_000|\+05:30/

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(n) && !/\.test\.tsx?$/.test(n) ? [p] : [] })
}

describe('no time is put in India\'s zone, or called India\'s, outside India\'s markets and rails', () => {
  const app = join(import.meta.dirname, '..', '..')
  it('each line that does is in a file and a phrase named above, with its reason', () => {
    const found: string[] = []
    for (const f of files(join(app, 'src'))) {
      const rel = relative(app, f)
      readFileSync(f, 'utf8').split('\n').forEach((l, i) => {
        const t = l.trim()
        if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || !SIGNS.test(l)) return
        const ok = INDIA_OK[rel]
        const left = ok ? ok.phrases.reduce((s, p) => s.split(p).join(''), l) : l
        if (SIGNS.test(left)) found.push(`${rel}:${i + 1}: ${t.slice(0, 140)}`)
      })
    }
    expect(found).toEqual([])
  })

  it('every file named above still says what it is named for', () => {
    for (const [rel, { phrases }] of Object.entries(INDIA_OK)) {
      const text = readFileSync(join(app, rel), 'utf8')
      expect(`${rel}: ${phrases.some((p) => text.includes(p))}`).toBe(`${rel}: true`)
    }
  })
})
