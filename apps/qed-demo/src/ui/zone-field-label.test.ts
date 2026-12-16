import { describe, expect, it } from 'vitest'
import { zoneFieldWords } from './zone-choice.ts'

// R17 DELTA-G D-04: a time field's label names the zone in words ("At (New York time)"), never a raw zone name
// ("At (America/New_York)"); the rupee home keeps "At (IST)".
describe('zoneFieldWords (D-04)', () => {
  it('names a zone in words', () => {
    expect(zoneFieldWords('America/New_York')).toBe('New York time')
    expect(zoneFieldWords('Asia/Hong_Kong')).toBe('Hong Kong time')
  })
  it('keeps IST for India', () => {
    expect(zoneFieldWords('Asia/Kolkata')).toBe('IST')
    expect(zoneFieldWords('Asia/Calcutta')).toBe('IST')
  })
})
