/**
 * Round 5 counterexamples (the round 4 review): each one is a listed person who must never be screened as clear. Written first, seen failing, then fixed.
 */
import { describe, expect, it } from 'vitest'
import { assertFresh, combineOutcomes, parseEuList, parseUkList, parseUnList, screenName, type ListSet } from './engine.ts'
import { EU_XML, UK_CSV, UN_XML } from '../../sim/sanctions-fixtures.ts'

const NOW = Date.UTC(2026, 11, 10, 8, 0, 0)
const set = (names: string[], extra: Partial<ListSet> = {}): ListSet => ({ listId: 'uk', version: 'uk:t', fetchedAt: NOW, publishedAt: NOW, ...extra, entries: [{ listId: 'uk', ref: 'L1', kind: 'individual', names: names.map((text) => ({ text, weak: false })), dobs: [], regime: null }] })
const outcome = (listed: string, q: string): string => screenName([set([listed])], { name: q, dateOfBirth: null }).outcome

describe('item 1: whole words pair before an initial does', () => {
  it.each([['Ali Ahmed', 'A Ahmed'], ['Syed Shah', 'S Shah'], ['Ahmed Ali', 'A Ahmed'], ['Mohamed Ali Hassan', 'M Hassan'], ['Hassan Ali', 'Ali H']])('%s is not cleared for %s', (listed, q) => {
    expect(outcome(listed, q)).not.toBe('clear')
    expect(outcome(q, listed)).not.toBe('clear')
  })
})

describe('item 2: joined articles', () => {
  it.each([['Kamil al-Zawir', 'Kamil Alzawir'], ['Abd al-Rahman Hassan', 'Abdulrahman Hassan'], ['Abdul Rahman Hassan', 'Abdulrahman Hassan'], ['Kamil el-Zawir', 'Kamil Zawir'], ['Kamil Zawir', 'Kamil Ulzawir']])('%s is not cleared for %s', (listed, q) => {
    expect(outcome(listed, q)).not.toBe('clear')
    expect(outcome(q, listed)).not.toBe('clear')
  })
  it('a different person with an article is still clear', () => {
    expect(outcome('Kamil al-Zawir', 'Jonas Berglund')).toBe('clear')
  })
})

describe('item 3: a list with no readable, current date of its own refuses', () => {
  const ukWith = (date: string): string => UK_CSV.replaceAll(/\d{2}\/\d{2}\/2026,/g, `${date},`)
  it('a dateless list set does not pass', () => {
    expect(() => assertFresh([set(['A B'], { publishedAt: null })], NOW)).toThrow(/own newest date/)
    expect(() => assertFresh([set(['A B'], { publishedAt: Number.NaN })], NOW)).toThrow(/own newest date/)
  })
  it('a date in the future refuses', () => {
    expect(() => assertFresh([set(['A B'], { publishedAt: NOW + 2 * 86_400_000 })], NOW)).toThrow(/future|own newest date/)
  })
  it.each(['9/12/2026', '12/13/2026', '31/02/2026', '2026-12-09', 'yesterday'])('UK file whose dates read %s is refused whole', (d) => {
    const bad = (): ListSet => parseUkList(ukWith(d), NOW)
    // refused at parse, or left undated and refused by the freshness check: never accepted
    let refused = false
    try { assertFresh([bad()], NOW) } catch { refused = true }
    expect(refused).toBe(true)
  })
  it('one unreadable row among good ones refuses the file', () => {
    const rows = UK_CSV.split('\n'); const i = rows.findIndex((r) => /TST0003/.test(r))
    rows[i] = rows[i]!.replace(/\d{2}\/\d{2}\/2026,/, '12/13/2026,')
    let refused = false
    try { assertFresh([parseUkList(rows.join('\n'), NOW)], NOW) } catch { refused = true }
    expect(refused).toBe(true)
  })
  it('a UK file dated 31/12/2099 refuses', () => {
    expect(() => assertFresh([parseUkList(ukWith('31/12/2099'), NOW)], NOW)).toThrow()
  })
  it('UN and EU files with no date attribute refuse', () => {
    expect(() => assertFresh([parseUnList(UN_XML.replace(/\sdateGenerated="[^"]*"/, ''), NOW)], NOW)).toThrow(/own newest date/)
    expect(() => assertFresh([parseEuList(EU_XML.replace(/\sgenerationDate="[^"]*"/, ''), NOW)], NOW)).toThrow(/own newest date/)
  })
})

describe('item 7: nothing to combine is not clear', () => {
  it('refuses an empty list of outcomes', () => { expect(() => combineOutcomes([])).toThrow(/nothing|no screening/i) })
})
