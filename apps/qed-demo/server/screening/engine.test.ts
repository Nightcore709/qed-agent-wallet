/**
 * The local screening engine over invented list files in the two documented formats. It holds what matters for a household's money: an identical name is never
 * missed, word order and accents do not hide a name, a stale list never says clear, a file that is not the format refuses whole, and what is only similar goes to a person.
 */
import { describe, expect, it } from 'vitest'
import { assertFresh, combineOutcomes, DEFAULT_MAX_LIST_AGE_MS, DEFAULT_MAX_PUBLISHED_AGE_MS, publishedLimitMs, jaroWinkler, nameScore, wordMatch, parseCsv, parseEuList, parseOfacList, parseUkList, parseUnList, screenName, soundex, tokens, type ListSet } from './engine.ts'
import { refreshAcceptable } from './local-port.ts'
import { EU_XML, OFAC_ALT_CSV, OFAC_SDN_CSV, UK_CSV, UN_XML } from '../../sim/sanctions-fixtures.ts'

const NOW = Date.UTC(2026, 11, 10, 8, 0, 0)
const uk = parseUkList(UK_CSV, NOW), ofac = parseOfacList(OFAC_SDN_CSV, OFAC_ALT_CSV, NOW)
const ofacDated = parseOfacList(OFAC_SDN_CSV, OFAC_ALT_CSV, NOW, Date.UTC(2026, 11, 9)) // the date the publisher gives (Last-Modified)
const screen = (name: string, dob: string | null = null, sets = [uk, ofac]) => screenName(sets, { name, dateOfBirth: dob })

describe('the files', () => {
  it('reads the UK list by its documented headings, grouping the names of one designation, with partial birth dates as years', () => {
    expect(uk.entries.map((e) => e.ref)).toEqual(['TST0001', 'TST0002', 'TST0003', 'TST0004'])
    const a = uk.entries[0]!
    expect(a).toMatchObject({ kind: 'individual', dobs: ['1971-03-14'], regime: 'Test Regime One' })
    expect(a.names.map((n) => [n.text, n.weak])).toEqual([['Zorvan Kalidreth', false], ['Z Kalidreth', true], ['Zorvan Kalidret', false]])
    expect(uk.entries[2]!.dobs).toEqual(['1966'])
    expect(uk.entries[1]!.kind).toBe('entity')
    expect(uk.version).toMatch(/^uk:2026-12-09:[0-9a-f]{12}$/)
  })
  it('reads the OFAC legacy files: "LAST, First" names, "-0-" as empty, dates from the remarks, aliases from alt.csv, a former name weaker', () => {
    expect(ofac.entries.map((e) => [e.ref, e.kind])).toEqual([['9001', 'individual'], ['9002', 'entity'], ['9003', 'ship']])
    expect(ofac.entries[0]).toMatchObject({ dobs: ['1969-08-22'], regime: 'TEST-PROGRAM' })
    expect(ofac.entries[0]!.names.map((n) => [n.text, n.weak])).toEqual([['MORVELDT  Casimir Orlo', false], ['MORVELT  Casimir', false], ['ORLO  Casimir', true]])
    expect(ofac.version).toMatch(/^ofac:[0-9a-f]{12}$/)
  })
  it('refuses a file that is not the format, whole: nothing half-read is screened against', () => {
    expect(() => parseUkList('a,b,c\n1,2,3\n', NOW)).toThrow(/documented field headings/)
    expect(() => parseOfacList('1,2,3\n', '', NOW)).toThrow(/not the 12 of the legacy/)
    expect(() => parseOfacList(OFAC_SDN_CSV, '1,2\n', NOW)).toThrow(/5 of the legacy/)
    expect(() => parseOfacList('x,NAME,individual,P,-0-,-0-,-0-,-0-,-0-,-0-,-0-,-0-\n', '', NOW)).toThrow(/no entity number/)
    expect(() => parseCsv('"never closed,1\n')).toThrow(/not closed/)
    expect(() => parseCsv('x'.repeat(41_000_000))).toThrow(/far larger/)
  })
  it('parses quotes, doubled quotes and line breaks inside a field', () => { expect(parseCsv('a,"b ""c"" \nd",e\n')).toEqual([['a', 'b "c" \nd', 'e']]) })
})

describe('matching', () => {
  it('the same name is a match for a listed entity, whatever the case, accents, punctuation or word order', () => {
    for (const n of ['Quillfarrow Trading Company Limited', 'QUILLFARROW TRADING COMPANY LIMITED', 'Company Limited, Quillfarrow Trading', 'Quíllfarrow  Tráding Company Ltd.'.replace('Ltd.', 'Limited')]) expect(screen(n).outcome, n).toBe('match')
  })
  it('a listed person is a match when the name is the same and the birth date agrees (a full date, or the year of a partial one)', () => {
    expect(screen('Zorvan Kalidreth', '1971-03-14').outcome).toBe('match')
    expect(screen('Kalidreth Zorvan', '1971-03-14').outcome).toBe('match')
    expect(screen('Ilsabet Venmarsh', '1966-07-01').outcome).toBe('match')
    expect(screen('Casimir Orlo Morveldt', '1969-08-22').outcome).toBe('match')
  })
  it('the same name with no birth date, or one that disagrees, is a possible match for a person to review, never clear', () => {
    expect(screen('Zorvan Kalidreth').outcome).toBe('possible-match')
    const d = screen('Zorvan Kalidreth', '1990-01-01')
    expect(d.outcome).toBe('possible-match')
    expect(d.hits[0]).toMatchObject({ basis: 'exact', dob: 'differs' })
  })
  it('a name that is only similar is a possible match; with a birth date that disagrees it is no hit at all', () => {
    expect(screen('Zorvan Kalidreht').outcome).toBe('possible-match')
    expect(screen('Hadrian Aldwenmor', '1980-01-01').outcome).toBe('match') // "Al-Dwenmor" and "Aldwenmor": the same letters
    expect(screen('Hadrian Aldwenmor').outcome).toBe('possible-match') // no birth date to compare
    expect(screen('Zorvan Kalidreht', '1990-05-05').outcome).toBe('clear')
  })
  it('a low-quality alias, or a former name, can only make a possible match', () => {
    expect(screen('Z Kalidreth', '1971-03-14').outcome).toBe('possible-match')
    expect(screen('Casimir Orlo', '1969-08-22').hits.some((h) => h.basis === 'weak-alias')).toBe(true)
  })
  it('an unrelated name is clear; a name with fewer than two letters is refused', () => {
    expect(screen('Margaret Hollowell', '1982-02-02')).toEqual({ outcome: 'clear', hits: [] })
    expect(() => screen('!')).toThrow(/at least two letters/)
    expect(() => screen('Margaret Hollowell', '02/02/1982')).toThrow(/YYYY-MM-DD/)
  })
  it('reports where it matched, worst first and at most twenty hits, with the list and the entry', () => {
    const r = screen('Zorvan Kalidreth', '1971-03-14')
    expect(r.hits[0]).toMatchObject({ listId: 'uk', entryRef: 'TST0001', basis: 'exact', dob: 'agrees', score: 1 })
    expect(r.hits.length).toBeLessThanOrEqual(20)
  })
  it('screens each list on its own and combines them: the worst outcome, every list\'s version', () => {
    const a = screenName([uk], { name: 'Casimir Orlo Morveldt', dateOfBirth: '1969-08-22' }), b = screenName([ofac], { name: 'Casimir Orlo Morveldt', dateOfBirth: '1969-08-22' })
    const c = combineOutcomes([{ ...a, listsVersion: uk.version }, { ...b, listsVersion: ofac.version }])
    expect(c.outcome).toBe('match')
    expect(c.listsVersion).toBe(`${uk.version};${ofac.version}`)
    expect(a.outcome).toBe('clear')
  })
  it('the building blocks: tokens drop accents and punctuation; Jaro-Winkler and the name score are symmetric and bounded', () => {
    expect(tokens('Zoë  O’Brien-Smith')).toEqual(['zoe', 'o', 'brien', 'smith'])
    expect(jaroWinkler('martha', 'marhta')).toBeCloseTo(0.961, 2)
    expect(jaroWinkler('', 'a')).toBe(0)
    expect(nameScore(['a', 'b'], ['b', 'a'])).toBe(1)
    expect(nameScore([], ['a'])).toBe(0)
    expect(nameScore(tokens('John Smith'), tokens('Maria Garcia'))).toBeLessThan(0.92)
  })
})

describe('a stale list never says clear', () => {
  it('refuses when a list was last read longer ago than the limit, and when none is loaded', () => {
    expect(() => assertFresh([uk, ofacDated], NOW + DEFAULT_MAX_LIST_AGE_MS)).not.toThrow()
    expect(() => assertFresh([uk, ofacDated], NOW + DEFAULT_MAX_LIST_AGE_MS + 1)).toThrow(/stale list does not screen/)
    expect(() => assertFresh([], NOW)).toThrow(/No sanctions list is loaded/)
  })
})

// ------------------------------------------------------------------------------------------------ round 2 (the independent review's majors 1 to 3)

const planted = (entries: ListSet['entries'], extra: Partial<ListSet> = {}): ListSet => ({ listId: 'uk', entries, version: 'uk:test', fetchedAt: NOW, publishedAt: NOW, ...extra })
const person = (ref: string, names: string[], dobs: string[] = []) => ({ listId: 'uk' as const, ref, kind: 'individual' as const, names: names.map((text) => ({ text, weak: false })), dobs, regime: null })

describe('combining lists (major 1): pending is never clear', () => {
  it('ranks pending above clear and below a possible match, and refuses an outcome it does not know', () => {
    const v = (outcome: string) => ({ outcome: outcome as 'clear', hits: [], listsVersion: 'x' })
    expect(combineOutcomes([v('clear'), v('pending')]).outcome).toBe('pending')
    expect(combineOutcomes([v('pending'), v('possible-match')]).outcome).toBe('possible-match')
    expect(combineOutcomes([v('pending'), v('match')]).outcome).toBe('match')
    expect(combineOutcomes([v('clear'), v('clear')]).outcome).toBe('clear')
    expect(() => combineOutcomes([v('clear'), v('maybe')])).toThrow(/outcome/)
    expect(() => combineOutcomes([])).toThrow(/nothing to combine/)
  })
})

describe('freshness by the list\'s own date (major 2)', () => {
  it('refuses a list whose own newest date is older than the limit, even if it was read a moment ago', () => {
    const lim = publishedLimitMs('uk')
    const old = planted([person('A1', ['Zed Alpha'])], { publishedAt: NOW - lim - 1 })
    expect(() => assertFresh([old], NOW)).toThrow(/own newest date/)
    expect(() => assertFresh([planted([person('A1', ['Zed Alpha'])], { publishedAt: NOW - lim })], NOW)).not.toThrow()
    expect(() => assertFresh([planted([person('A1', ['Zed Alpha'])], { publishedAt: null })], NOW)).toThrow(/own newest date/) // a list with no date of its own never screens (round 5)
  })
  it('each format gives its own date: UK Last Updated, UN dateGenerated, EU publication date; OFAC\'s legacy file gives none', () => {
    expect(uk.publishedAt).toBe(Date.UTC(2026, 11, 9))
    expect(parseUnList(UN_XML, NOW).publishedAt).toBe(Date.parse('2026-12-09T06:00:00Z'))
    expect(parseEuList(EU_XML, NOW).publishedAt).toBe(Date.parse('2026-12-09T05:00:00.000+01:00')) // the file's own generationDate, not a regulation's date
    expect(ofac.publishedAt).toBeNull()
  })
})

describe('name matching (major 3)', () => {
  it('folds the letters Unicode does not decompose instead of dropping them', () => {
    expect(tokens('Søren Łukasz Đorđe Straße Æsir Œuvre Þór')).toEqual(['soren', 'lukasz', 'dorde', 'strasse', 'aesir', 'oeuvre', 'thor'])
    const set = planted([person('P1', ['Soren Lukasz'], ['1970-01-01'])])
    expect(screenName([set], { name: 'Søren Łukasz', dateOfBirth: '1970-01-01' }).outcome).toBe('match')
  })
  it('Soundex (U.S. National Archives, archives.gov/research/census/soundex, read 10 Dec 2026) finds transliterations; the checks are the Archives\' own examples', () => {
    expect(soundex('Washington')).toBe('W252'); expect(soundex('Lee')).toBe('L000'); expect(soundex('Pfister')).toBe('P236'); expect(soundex('Tymczak')).toBe('T522'); expect(soundex('Ashcraft')).toBe('A261')
    const set = planted([person('M1', ['Muhammad Hassan'], ['1980-05-05'])])
    const r = screenName([set], { name: 'Mohammed Hasan', dateOfBirth: '1980-05-05' })
    expect(r.outcome).toBe('possible-match')
    expect(r.hits[0]).toMatchObject({ basis: 'similar' })
    expect(screenName([set], { name: 'Margaret Hollowell', dateOfBirth: null }).outcome).toBe('clear')
  })
  it('reads OFAC date ranges as ranges: "DOB 1970 to 1975" agrees with 1972 and is not the year 1975', () => {
    const o = parseOfacList('9100,"RANGEMAN, Test",individual,TP,-0-,-0-,-0-,-0-,-0-,-0-,-0-,DOB 1970 to 1975\n', '', NOW)
    expect(o.entries[0]!.dobs).toEqual(['1970/1975'])
    expect(screenName([o], { name: 'Test Rangeman', dateOfBirth: '1972-02-02' }).outcome).toBe('match')
    expect(screenName([o], { name: 'Test Rangeman', dateOfBirth: '1975-01-01' }).hits[0]!.dob).toBe('agrees')
    expect(screenName([o], { name: 'Test Rangeman', dateOfBirth: '1980-01-01' }).hits[0]!.dob).toBe('unknown') // a range never proves a difference
  })
  it('a different birth date removes a merely similar name ONLY when the list gives a full date and the person\'s full date differs', () => {
    const full = planted([person('F1', ['Zorvan Kalidreth'], ['1971-03-14'])]), year = planted([person('Y1', ['Zorvan Kalidreth'], ['1971'])]), none = planted([person('N1', ['Zorvan Kalidreth'], [])])
    const q = (set: ListSet, dob: string | null) => screenName([set], { name: 'Zorvan Kalidreht', dateOfBirth: dob }).outcome
    expect(q(full, '1990-05-05')).toBe('clear')
    expect(q(full, '1990')).toBe('possible-match') // the person's date is partial
    expect(q(year, '1990-05-05')).toBe('possible-match') // the list's date is only a year
    expect(q(none, '1990-05-05')).toBe('possible-match')
    expect(q(planted([person('F2', ['Zorvan Kalidreth'], ['1971-03-14', '1975'])]), '1990-05-05')).toBe('possible-match') // one of the listed dates is only a year
  })
})

describe('the other two lists over the same engine', () => {
  it('reads the UN XML by the elements the research note verified (individuals) and refuses a DOCTYPE', () => {
    const un = parseUnList(UN_XML, NOW)
    expect(un.listId).toBe('un')
    expect(un.entries.map((e) => [e.ref, e.kind])).toEqual([['UNT0001', 'individual'], ['UNT0002', 'entity']])
    expect(un.entries[0]!.dobs).toEqual(['1968-04-02', '1970/1972'])
    expect(un.entries[0]!.names.map((n) => [n.text, n.weak])).toEqual([['Pellam Orrin Vask', false], ['P. Vask', true]])
    expect(screenName([un], { name: 'Pellam Orrin Vask', dateOfBirth: '1968-04-02' }).outcome).toBe('match')
    expect(() => parseUnList('<!DOCTYPE x [<!ENTITY a "b">]><CONSOLIDATED_LIST/>', NOW)).toThrow(/document type/)
    expect(() => parseUnList('<NOT_A_LIST/>', NOW)).toThrow(/CONSOLIDATED_LIST/)
  })
  it('reads the EU XML by the elements the research note lists (the name attribute is NOT VERIFIED) and refuses the whole file on an element it does not know', () => {
    const eu = parseEuList(EU_XML, NOW)
    expect(eu.entries.map((e) => [e.ref, e.kind])).toEqual([['EU0001', 'individual'], ['EU0002', 'entity']])
    expect(screenName([eu], { name: 'Brannoch Delmar', dateOfBirth: '1975-09-09' }).outcome).toBe('match')
    expect(() => parseEuList(EU_XML.replace('</export>', '<surpriseElement/></export>'), NOW)).toThrow(/does not know/)
    expect(() => parseEuList('<NOT_EU/>', NOW)).toThrow(/does not know|export/)
    expect(() => parseEuList(EU_XML.replace('wholeName', 'someOtherAttribute'), NOW)).toThrow(/name/)
  })
})

describe('the entry count (major 2)', () => {
  it('a refresh with more than 20 per cent fewer entries than the largest list held is not acceptable; a smaller step, or a larger list, is', () => {
    const mk = (n: number): ListSet => planted(Array.from({ length: n }, (_, i) => person(`R${i}`, [`Name${i} Sample`])))
    expect(refreshAcceptable(mk(100), mk(80))).toBe(true)
    expect(refreshAcceptable(mk(100), mk(79))).toBe(false)
    expect(refreshAcceptable(mk(50), mk(60), 100)).toBe(false) // measured against the largest ever held, not the latest
    expect(refreshAcceptable(mk(100), mk(300))).toBe(true)
  })
})

// ------------------------------------------------------------------------------------------------ round 3 (a doubtful miss is a possible match, never clear)

const listed = (names: string[]) => planted([person('L1', names)])
const outcome = (names: string[], q: string, dob: string | null = null) => screenName([listed(names)], { name: q, dateOfBirth: dob }).outcome

describe('doubtful misses (round 3 item 1)', () => {
  it('the reviewer\'s transliteration cases are possible matches, each sound class cited in the engine (LoC Arabic and Chinese romanization tables, read 10 Dec 2026)', () => {
    const cases: [string, string[], string][] = [
      ['Osama / Usama', ['Usama Bakhtar'], 'Osama Bakhtar'],
      ['Qaddafi / Gaddafi', ['Muammar Qaddafi'], 'Muammar Gaddafi'],
      ['Qaddafi / Kadhafi', ['Muammar Qaddafi'], 'Muammar Kadhafi'],
      ['Gaddafi / Kadhafi', ['Muammar Gaddafi'], 'Muammar Kadhafi'],
      ['Zhang / Chang (Wade-Giles chang is pinyin zhang)', ['Zhang Mingwei'], 'Chang Mingwei'],
      ['Xu / Hsu (Wade-Giles hsu is pinyin xu)', ['Xu Mingwei'], 'Hsu Mingwei'],
      ['Li / Lee (under three letters: the variant list)', ['Li Mingwei'], 'Lee Mingwei'],
      ['extra words in the listing', ['Muhammad Hasan Ali Hussein'], 'Mohammed Hasan'],
      ['extra words in the query', ['Mohammed Hasan'], 'Muhammad Hasan Ali Hussein'],
    ]
    for (const [label, l, q] of cases) expect(outcome(l, q), label).toBe('possible-match')
  })
  it('short words (under three letters) meet only as the same folded form or a listed variant, never by sound', () => {
    expect(wordMatch('li', 'li')).toBe(1)
    expect(wordMatch('li', 'lee')).toBeGreaterThan(0); expect(wordMatch('xu', 'hsu')).toBeGreaterThan(0); expect(wordMatch('xi', 'hsi')).toBeGreaterThan(0)
    expect(wordMatch('li', 'lu')).toBe(0); expect(wordMatch('xi', 'xu')).toBe(0); expect(wordMatch('wu', 'woo')).toBe(0)
    expect(outcome(['Li Mingwei'], 'Li Mingwei')).toBe('possible-match') // the same name, no birth date to agree
  })
  it('unrelated names stay clear', () => {
    for (const q of ['Margaret Hollowell', 'Oscar Hunt', 'Chen Mingwei', 'Hasan Mohammed Ali']) expect(outcome(['Usama Bakhtar'], q), q).toBe('clear')
    expect(outcome(['Muhammad Hasan Ali Hussein'], 'Mohammed Hasan Karim')).toBe('clear') // a word with no partner
  })
  it('a name in a script the engine cannot read fails closed: it is refused, never "clear"', () => {
    for (const n of ['Иван Петров', '李伟', 'Ali محمد', 'Ivan Петров']) expect(() => screenName([listed(['Ivan Petrov'])], { name: n, dateOfBirth: null }), n).toThrow(/script/)
  })
})

describe('the XML lists in bounded time, and malformed or large files (round 3 item 6)', () => {
  const quick = (f: () => unknown) => { const t = Date.now(); let err: unknown = null; try { f() } catch (e) { err = e } expect(Date.now() - t).toBeLessThan(1500); return err }
  it('an EU file of many unclosed tags is refused in linear time', () => {
    const bad = `<export generationDate="2026-12-09T05:00:00Z">${'<sanctionEntity logicalId="1">'.repeat(60_000)}</export>`
    expect(String(quick(() => parseEuList(bad, NOW)))).toMatch(/not closed|malformed|nested/i)
  })
  it('an UN file of many unclosed records is refused in linear time', () => {
    const bad = `<CONSOLIDATED_LIST dateGenerated="2026-12-09T06:00:00Z">${'<INDIVIDUAL><FIRST_NAME>x</FIRST_NAME>'.repeat(60_000)}</CONSOLIDATED_LIST>`
    expect(String(quick(() => parseUnList(bad, NOW)))).toMatch(/not closed|malformed|nested/i)
  })
  it('refuses a truncated tag, a mismatched close, a stray "<" and a file over the size limit, for both', () => {
    for (const parse of [parseEuList, parseUnList]) {
      const good = parse === parseEuList ? EU_XML : UN_XML
      expect(() => parse(good.slice(0, good.length - 40), NOW), 'truncated').toThrow()
      expect(() => parse(good.replace('</sanctionEntity>', '</wrong>').replace('</FIRST_NAME>', '</wrong>'), NOW), 'mismatched').toThrow()
      expect(() => parse(good.replace('Testland', 'Test < land').replace('Test Committee', 'a < b'), NOW), 'stray <').toThrow()
      expect(() => parse(good + ' '.repeat(41_000_000), NOW), 'large').toThrow(/far larger/)
    }
  })
  it('the UN\'s APPROXIMATELY (or any non-exact) date is a year, never a full date, so it can never prove a difference', () => {
    const xml = UN_XML.replace('<TYPE_OF_DATE>EXACT</TYPE_OF_DATE><DATE>1968-04-02</DATE>', '<TYPE_OF_DATE>APPROXIMATELY</TYPE_OF_DATE><DATE>1968-04-02</DATE>')
    const un = parseUnList(xml, NOW)
    expect(un.entries[0]!.dobs).toEqual(['1968', '1970/1972'])
    expect(screenName([un], { name: 'Pellam Orrin Vask', dateOfBirth: '1990-01-01' }).outcome).toBe('possible-match')
  })
})

// ------------------------------------------------------------------------------------------------ round 4 (isolating cases: nothing here passes by a plain comparison of near-identical strings)

describe('initials, single words, articles and extra words (round 4 item 1)', () => {
  it('an initial matches a word that starts with that letter', () => {
    expect(outcome(['Muhammad Hassan'], 'M. Hassan')).toBe('possible-match')
    expect(outcome(['Muhammad Hasan Ali Hussein'], 'M. Hasan')).toBe('possible-match')
    expect(wordMatch('m', 'muhammad')).toBeGreaterThan(0); expect(wordMatch('m', 'kamal')).toBe(0)
  })
  it('a one-word short side is a possible match when it meets ANY word of the longer name', () => {
    expect(outcome(['Hassan'], 'Muammar Hassan')).toBe('possible-match')
    expect(outcome(['Gaddafi'], 'Muammar Gaddafi')).toBe('possible-match')
    expect(outcome(['Muammar Qaddafi Karim Nasser'], 'Gaddafi')).toBe('possible-match') // the query is the single word
    expect(outcome(['Gaddafi'], 'Muammar Karimov')).toBe('clear')
    expect(outcome(['Gaddafi'], 'M Karimov')).toBe('clear') // an initial alone never carries a one-word match
  })
  it('articles (al, el, ul, bin, ibn, bint, abu) are dropped on both sides, and the result is a possible match, never an exact one', () => {
    expect(outcome(['Hassan'], 'Al-Hassan')).toBe('possible-match')
    expect(outcome(['Al-Hassan Karim Nasser Idris'], 'Karim Nasser')).toBe('possible-match')
    expect(outcome(['Karim bin Hassan'], 'Karim Hassan')).toBe('possible-match')
    expect(outcome(['Abu Karim'], 'Karim')).toBe('possible-match')
    const r = screenName([listed(['Hassan'])], { name: 'Al-Hassan', dateOfBirth: null })
    expect(r.hits[0]!.basis).not.toBe('exact') // dropping an article never makes a "match"
    expect(outcome(['Ibn Zaid'], 'Al Karim')).toBe('clear')
    expect(tokens('Al-Hassan')).toEqual(['al', 'hassan'])
  })
  it('a four-word listing against a two-word query with extra words in a different place', () => {
    expect(outcome(['Hasan Ali Hussein Karim'], 'Al-Hasan Ali')).toBe('possible-match')
    expect(outcome(['Muhammad Hasan Ali Hussein'], 'Hussein M.')).toBe('possible-match')
  })
  it('a short word that differs is a possible match when every other word matches (Wu/Woo, Yu/Yue, Ng/Eng, Ho/He)', () => {
    for (const [a, b] of [['Wu', 'Woo'], ['Yu', 'Yue'], ['Ng', 'Eng'], ['Ho', 'He']] as const) expect(outcome([`${a} Kazimir Vorlenko`], `${b} Kazimir Vorlenko`), `${a}/${b}`).toBe('possible-match')
    expect(outcome(['Ho Wei'], 'He Wei')).toBe('possible-match') // plain Jaro-Winkler alone gives 0.90: this one needs the new rule
    expect(outcome(['Ho Wei'], 'Ho Chen')).toBe('clear') // a short word AND another word differing is not forgiven
  })
})
