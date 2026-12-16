import { describe, expect, it } from 'vitest'
import { notifyClockWords } from './notify-clock.ts'

// R17 DELTA-G D-03 (Major): the notification settings say on which clock the quiet hours and the digest run. The server runs
// them on the household's own zone (server/notify.ts inQuiet and nextAt, from household.ts householdZone; G-LAST), so the
// caption names that zone, the one the page's foot names, never India's for a household on another zone.
describe('notifyClockWords (D-03)', () => {
  it('a household on India time reads India time', () => {
    expect(notifyClockWords('Asia/Kolkata')).toBe('On India time, your household\'s home time zone')
  })
  it('a New York or Hong Kong household reads its own zone', () => {
    expect(notifyClockWords('America/New_York')).toBe("On New York time, your household's home time zone")
    expect(notifyClockWords('Asia/Hong_Kong')).toBe("On Hong Kong time, your household's home time zone")
  })
})
