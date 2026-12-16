/**
 * The Indian desks' settlement calendar (R15-FA-18). The exchange's CLEARING holidays for 2026 were read first-hand on 28 Nov 2026
 * (docs/research/lead/20261128-india-holidays-first-hand.md); the table in server/securities.ts must equal that note's rows. Nothing after
 * 31 Dec 2026 is stated as a holiday or as a settlement day: it is an estimate that counts weekdays only, and says so. The
 * government-securities desk's own lists were not read, so it estimates too.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { IN_CALENDAR, IN_CLEARING_HOLIDAYS_2026, settlementBasis, settlementDate } from './securities.ts'

const MONTHS: Record<string, string> = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12' }
// The workspace's own record is not in the published copy (tooling/scripts/release.sh publishes apps/qed-demo): this runs where it is.
const HAS_NOTE = existsSync(join(import.meta.dirname, '..', '..', '..', IN_CALENDAR.source))
describe.skipIf(!HAS_NOTE)('the table equals the note it was read into', () => {
  it('has exactly the twenty clearing holidays of the lead\'s note, in order', () => {
    const md = readFileSync(join(import.meta.dirname, '..', '..', '..', IN_CALENDAR.source), 'utf8')
    const section = md.slice(md.indexOf('## NSE clearing holidays'), md.indexOf('## What this allows'))
    const rows = [...section.matchAll(/^\| \d+ \| (\d{2})-([A-Z][a-z]{2})-(\d{4}) \|/gm)].map((m) => `${m[3]}-${MONTHS[m[2]!]}-${m[1]}`)
    expect(rows).toHaveLength(20)
    expect([...IN_CLEARING_HOLIDAYS_2026]).toEqual(rows)
    expect(IN_CALENDAR.read).toBe('2026-11-28')
  })
})
describe('T+1 on the paper exchange', () => {
  it('skips weekends and 2026 clearing holidays: a sale on Thu 24 Dec 2026 settles on Mon 28 Dec (25 Dec is a holiday)', () => {
    expect(settlementDate('2026-12-24', 1)).toBe('2026-12-28')
    expect(settlementDate('2026-11-27', 1)).toBe('2026-11-30') // Friday to Monday
    expect(settlementDate('2026-02-18', 1)).toBe('2026-02-20') // 19 Feb is a clearing holiday on which the exchange trades
    expect(settlementDate('2026-11-23', 1)).toBe('2026-11-25') // 24 Nov: Guru Nanak Jayanti
  })
  it('after 31 Dec 2026 it counts weekdays only and says it is an estimate; it never names a 2027 holiday', () => {
    expect(settlementDate('2027-01-25', 1)).toBe('2027-01-26')
    const b = settlementBasis('2027-01-25', 1, 'exchange')
    expect(b.estimate).toBe(true); expect(b.text).toMatch(/estimate/); expect(b.text).toMatch(/2027 list/); expect(b.text).toMatch(/weekdays only/)
    expect(b.text).not.toMatch(/Republic|26 Jan/)
    expect(settlementBasis('2026-12-31', 1, 'exchange').estimate).toBe(true) // it settles in 2027
  })
  it('inside 2026 it is dated, from the exchange\'s list read on 28 Nov 2026, which it may amend', () => {
    const b = settlementBasis('2026-12-24', 1, 'exchange')
    expect(b.estimate).toBe(false); expect(b.text).toMatch(/clearing holidays for 2026/); expect(b.text).toMatch(/28 Nov 2026/); expect(b.text).toMatch(/amend/)
  })
  it('the government-securities desk estimates, weekdays only, and says a Reserve Bank or CCIL holiday moves it a working day (R17 H-WORDS3)', () => {
    expect(settlementDate('2026-12-24', 1, 'gsec')).toBe('2026-12-25')
    const b = settlementBasis('2026-12-24', 1, 'gsec')
    expect(b.estimate).toBe(true); expect(b.text).toMatch(/Reserve Bank or CCIL holiday/); expect(b.text).toMatch(/weekdays only/); expect(b.text).not.toMatch(/NOT VERIFIED/)
  })
})

describe.skipIf(!HAS_NOTE)('the exchange desk\'s trading holidays (R15-FA-23)', () => {
  it('the table equals the sixteen rows of the lead\'s note, dates and descriptions as published', async () => {
    const { IN_TRADING_HOLIDAYS_2026 } = await import('./securities.ts')
    const md = readFileSync(join(import.meta.dirname, '..', '..', '..', IN_CALENDAR.source), 'utf8')
    const section = md.slice(md.indexOf('## NSE trading holidays'), md.indexOf('## NSE clearing holidays'))
    const rows = [...section.matchAll(/^\| \d+ \| (\d{2})-([A-Z][a-z]{2})-(\d{4}) \| \w+ \| (.+?) \|$/gm)].map((m) => [`${m[3]}-${MONTHS[m[2]!]}-${m[1]}`, m[4]!])
    expect(rows).toHaveLength(16)
    expect(IN_TRADING_HOLIDAYS_2026.map((r) => [...r])).toEqual(rows)
  })
  it('the exchange is shut on a listed weekday and opens on the next open one; the government desk and later years are weekday-only, said plainly', async () => {
    const { sessionOf, closedText } = await import('./securities.ts')
    const { istInstant } = await import('./core.ts')
    const { makeKit } = await import('./testkit.ts')
    const k = makeKit()
    const etf = k.inst('xchg:NIFTYBEES'), bill = k.inst('gsec:TB91')
    const s = sessionOf(etf, istInstant('2026-12-25', '10:30'))
    expect(s.open).toBe(false); expect(s.holiday).toBe('Christmas')
    expect(new Date(s.nextOpenAt! + 19_800_000).toISOString().slice(0, 16)).toBe('2026-12-28T09:15') // Friday holiday, then the weekend
    expect(closedText(etf, istInstant('2026-12-25', '10:30'))).toMatch(/trading holiday \(Christmas\)/)
    expect(sessionOf(bill, istInstant('2026-12-25', '10:30')).open).toBe(true) // its lists were not read (NOT VERIFIED)
    expect(sessionOf(etf, istInstant('2027-01-26', '10:30')).open).toBe(true) // nothing is known for 2027: a weekday is open
    expect(sessionOf(etf, istInstant('2026-11-24', '10:30')).open).toBe(false)
  })
})
