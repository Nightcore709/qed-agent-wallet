/**
 * R17 round 3, the interface queue's item 4 (currency parity), and R17 G-SETUP: the household's home zone is this device's, sent at
 * set-up, and Safeguards changes it from the list of zones. The list is the browser's own, with India under its current name.
 */
import { describe, expect, it } from 'vitest'
import { isZone } from '../../shared/zone.ts'
import { zoneChoices, zonesDiffer, zoneTimeWords, zoneWords } from './zone-choice.ts'

describe('the time-zone question at set-up', () => {
  const list = zoneChoices(['Africa/Abidjan', 'Asia/Calcutta', 'Europe/London', 'America/New_York', 'Not/AZone', 'UTC'], 'Europe/Berlin')
  it('India first, under its current name (Intl\'s list still says Asia/Calcutta), each zone once, the rest in order', () => {
    expect(list.map((z) => z.value)).toEqual(['Asia/Kolkata', 'Africa/Abidjan', 'America/New_York', 'Europe/Berlin', 'Europe/London', 'UTC'])
    expect(list[0]).toEqual({ value: 'Asia/Kolkata', label: 'India Standard Time' })
  })
  it('the device\'s own zone is offered even when the list lacks it; a name the runtime does not know is never offered', () => {
    expect(list.some((z) => z.value === 'Europe/Berlin')).toBe(true)
    expect(list.some((z) => z.value === 'Not/AZone')).toBe(false)
    expect(list.every((z) => isZone(z.value))).toBe(true)
  })
  it('names are read as words: underscores as spaces', () => {
    expect(list.find((z) => z.value === 'America/New_York')?.label).toBe('America/New York')
    expect(zoneWords('Asia/Calcutta')).toBe('India Standard Time')
  })
  it('an engine with no list still offers India and the device\'s zone', () => {
    expect(zoneChoices([], 'America/Chicago').map((z) => z.value)).toEqual(['Asia/Kolkata', 'America/Chicago'])
    expect(zoneChoices([], null).map((z) => z.value)).toEqual(['Asia/Kolkata'])
  })
  it('R17 G-SETUP: a zone in a sentence: India time, a city\'s time, or a zone with no place by its name', () => {
    expect(zoneTimeWords('Asia/Kolkata')).toBe('India time')
    expect(zoneTimeWords('Asia/Calcutta')).toBe('India time')
    expect(zoneTimeWords('Europe/London')).toBe('London time')
    expect(zoneTimeWords('America/New_York')).toBe('New York time')
    expect(zoneTimeWords('America/Argentina/Buenos_Aires')).toBe('Buenos Aires time')
    expect(zoneTimeWords('UTC')).toBe('UTC')
    expect(zoneTimeWords('Etc/UTC')).toBe('UTC')
  })
  it('R17 G-SETUP: the device differs from the home zone only when it names another zone', () => {
    expect(zonesDiffer('Europe/London', 'Asia/Kolkata')).toBe(true)
    expect(zonesDiffer('Asia/Calcutta', 'Asia/Kolkata')).toBe(false)
    expect(zonesDiffer(null, 'Asia/Kolkata')).toBe(false)
  })
})
