/** The Calendar port over data files: sources and dates read, fail-closed outside coverage, and the paper flavour equal to today's calendars. */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { makeKit } from './testkit.ts'
import { addDays } from './core.ts'
import { CALENDARS, isBusinessDay } from './calendars.ts'
import { calendarCoverage, CALENDAR_DIR, calendarFromFiles, raiseCalendarIncidents, loadCalendarFiles, paperCalendar, parseCalendarFile } from './calendar-files.ts'

const files = loadCalendarFiles()
const cal = calendarFromFiles(files)
const base = JSON.parse(JSON.stringify(files.US))

describe('the data files', () => {
  it('every file cites its pages with the day read, and its holidays are inside its coverage', () => {
    expect(Object.keys(files).sort()).toEqual(['IN', 'TARGET', 'UK', 'US'])
    for (const f of Object.values(files)) { expect(f.sources.length).toBeGreaterThan(0); for (const s of f.sources) { expect(s.url).toMatch(/^https:\/\//); expect(s.readOn).toMatch(/^2026-1[012]-\d\d$/) } }
  })
  it('a file with no source, a holiday outside its coverage, a repeat, a bad date or a bad cut-off is refused', () => {
    const bad = (m: (x: typeof base) => void) => { const x = JSON.parse(JSON.stringify(base)); m(x); return () => parseCalendarFile(JSON.stringify(x)) }
    expect(bad((x) => { x.sources = [] })).toThrow(/cites/)
    expect(bad((x) => { x.holidays.push({ day: '2031-01-01', name: 'x' }) })).toThrow(/outside/)
    expect(bad((x) => { x.holidays.push({ day: '2027-01-01', name: 'again' }) })).toThrow(/twice/)
    expect(bad((x) => { x.holidays[0].day = '2027-02-30' })).toThrow(/not a date/)
    expect(bad((x) => { x.cutOff.local = '25:00' })).toThrow(/HH:MM/)
    expect(bad((x) => { x.sources[0].readOn = 'yesterday' })).toThrow(/cites/)
  })
})

describe('the Calendar port over the files', () => {
  it('US 2027: the Federal Reserve\'s weekday closures are closed, a Saturday holiday is just a weekend, an ordinary day is open', async () => {
    for (const d of ['2027-01-01', '2027-01-18', '2027-02-15', '2027-05-31', '2027-07-05', '2027-09-06', '2027-10-11', '2027-11-11', '2027-11-25']) expect(await cal.isOpen('US', d), d).toBe(false)
    expect(await cal.isOpen('US', '2027-07-06')).toBe(true); expect(await cal.isOpen('US', '2027-06-18')).toBe(true); expect(await cal.isOpen('US', '2027-06-19')).toBe(false)
    expect((await cal.holidays('US', 2027)).map((h) => h.day)).toHaveLength(9)
  })
  it('UK and TARGET 2027, and India November 2026 with the second and fourth Saturdays', async () => {
    expect(await cal.isOpen('UK', '2027-12-28')).toBe(false); expect(await cal.isOpen('UK', '2027-12-29')).toBe(true)
    expect(await cal.isOpen('TARGET', '2027-03-26')).toBe(false); expect(await cal.isOpen('TARGET', '2027-05-03')).toBe(true)
    expect(await cal.isOpen('IN', '2026-11-10')).toBe(false); expect(await cal.isOpen('IN', '2026-11-14')).toBe(false); expect(await cal.isOpen('IN', '2026-11-07')).toBe(true); expect(await cal.isOpen('IN', '2026-11-12')).toBe(true)
  })
  it('FAILS CLOSED: a day or year the file does not cover, an unknown market and a malformed day are refused, never answered', async () => {
    await expect(cal.isOpen('US', '2031-01-04')).rejects.toMatchObject({ kind: 'refused' })
    await expect(cal.isOpen('IN', '2027-01-04')).rejects.toMatchObject({ kind: 'refused' })
    await expect(cal.holidays('US', 2031)).rejects.toMatchObject({ kind: 'refused' })
    await expect(cal.isOpen('MARS', '2027-01-04')).rejects.toMatchObject({ kind: 'refused' })
    await expect(cal.isOpen('__proto__', '2027-01-04')).rejects.toMatchObject({ kind: 'refused' })
    await expect(cal.isOpen('US', '2027-1-4')).rejects.toMatchObject({ kind: 'refused' })
  })
  it('coverage is stated: US 2026 to 2030, UK 2026 to 2029, TARGET 2026 to 2030 (dates computed from the ECB rule), India November 2026; the Fed\'s Saturday holidays leave the Banks open', async () => {
    expect(Object.fromEntries(Object.values(files).map((f) => [f.id, [f.coverage.from, f.coverage.to]]))).toEqual({ US: ['2026-01-01', '2030-12-31'], UK: ['2026-01-01', '2029-12-31'], TARGET: ['2026-01-01', '2030-12-31'], IN: ['2026-11-01', '2026-11-30'] })
    expect(await cal.isOpen('US', '2026-07-03')).toBe(true); expect(await cal.isOpen('US', '2026-06-19')).toBe(false); expect(await cal.isOpen('US', '2029-11-12')).toBe(false); expect(await cal.isOpen('US', '2028-12-25')).toBe(false)
    expect((await cal.holidays('UK', 2026)).map((h) => h.day)).toEqual(['2026-01-01', '2026-04-03', '2026-04-06', '2026-05-04', '2026-05-25', '2026-08-31', '2026-12-25', '2026-12-28'])
    expect((await cal.holidays('TARGET', 2026)).map((h) => h.day)).toEqual(['2026-01-01', '2026-04-03', '2026-04-06', '2026-05-01', '2026-12-25'])
    await expect(cal.isOpen('IN', '2026-12-25')).rejects.toMatchObject({ kind: 'refused' })   // India's matrix is not read by a program (robots refuse): December is not covered
  })
  it('the US cut-off is Column\'s 1:30pm Pacific on an open day, as the exact instant (winter and summer), and null on a closed day or where none is read', async () => {
    expect(await cal.cutOff('US', '2027-01-04')).toEqual({ at: Date.UTC(2027, 0, 4, 21, 30), zone: 'America/Los_Angeles' })
    expect(await cal.cutOff('US', '2027-07-06')).toEqual({ at: Date.UTC(2027, 6, 6, 20, 30), zone: 'America/Los_Angeles' })
    expect(await cal.cutOff('US', '2027-01-01')).toBeNull(); expect(await cal.cutOff('UK', '2027-01-04')).toBeNull()
  })
})

describe('M4 coverage incidents: raised 30 days before a calendar ends, and when it has', () => {
  const at = (d: string): number => Date.parse(`${d}T06:00:00Z`)
  it('states each calendar\'s reach from today: India has lapsed (its one month ended 30 Nov 2026), the others run to 2029 and 2030', () => {
    const c = Object.fromEntries(calendarCoverage(at('2026-12-10'), files).map((x) => [x.market, x.state]))
    expect(c).toEqual({ IN: 'lapsed', TARGET: 'ok', UK: 'ok', US: 'ok' })
    expect(calendarCoverage(at('2029-12-01'), files).find((x) => x.market === 'UK')).toMatchObject({ state: 'ending', daysLeft: 30 })
    expect(calendarCoverage(at('2029-11-30'), files).find((x) => x.market === 'UK')!.state).toBe('ok')
    expect(calendarCoverage(at('2030-01-01'), files).map((x) => `${x.market}:${x.state}`)).toEqual(['IN:lapsed', 'TARGET:ok', 'UK:lapsed', 'US:ok'])
  })
  it('raises one incident per market and state, once (the audit trail remembers), as an operator alert; nothing for a calendar with time left', () => {
    const k = makeKit({ user: false })
    expect(raiseCalendarIncidents(k.db, at('2026-12-10'), files)).toEqual(['IN:2026-11-30:lapsed'])
    expect(raiseCalendarIncidents(k.db, at('2026-12-11'), files)).toEqual([])
    expect(k.db.all("SELECT 1 FROM audit WHERE action = 'calendar.coverage-incident'")).toHaveLength(1)
    expect(raiseCalendarIncidents(k.db, at('2029-12-05'), files).sort()).toEqual(['IN:2026-11-30:lapsed', 'UK:2029-12-31:ending'].filter((x) => x.startsWith('UK')))
    expect(raiseCalendarIncidents(k.db, at('2030-12-05'), files).sort()).toEqual(['TARGET:2030-12-31:ending', 'UK:2029-12-31:lapsed', 'US:2030-12-31:ending'])
  })
})

describe('the files reach the image (they live beside the code, not in the runtime data folder)', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
  /** The Docker build context rules: the last matching line wins, `!` re-includes; a pattern is a path from the context root with * and ** as globs. */
  const included = (path: string, lines: string[]): boolean => {
    let inc = true
    for (const raw of lines) {
      const neg = raw.startsWith('!'); const pat = (neg ? raw.slice(1) : raw).replace(/\/$/, '')
      const re = new RegExp('^' + pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\//g, '(.*/)?').replace(/\*\*/g, '.*').replace(/\*/g, '[^/]*') + '(/.*)?$')
      if (re.test(path)) inc = neg
    }
    return inc
  }
  it('the root .dockerignore keeps every calendar file in the build context, and the data folder out (so a file under data/ would be missing)', () => {
    const lines = readFileSync(join(root, '.dockerignore'), 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
    for (const id of ['US', 'UK', 'TARGET', 'IN']) expect(included(`apps/qed-demo/server/calendars/${id}.json`, lines), id).toBe(true)
    expect(included('apps/qed-demo/data/calendars/US.json', lines)).toBe(false)
    expect(included('apps/qed-demo/server/calendar-files.ts', lines)).toBe(true)
  })
  it('the Dockerfile copies the whole server folder into the image, and the loader reads the folder beside the code', () => {
    expect(readFileSync(join(root, 'apps/qed-demo/Dockerfile'), 'utf8')).toMatch(/COPY --from=build \/src\/apps\/qed-demo\/server server/)
    expect(CALENDAR_DIR.endsWith(join('server', 'calendars'))).toBe(true); expect(existsSync(CALENDAR_DIR)).toBe(true)
  })
})

describe('the paper flavour is today\'s calendars, unchanged (A6: compared over every calendar and every day of a long range)', () => {
  it('isOpen equals isBusinessDay for each calendar and each day from November 2026 to January 2027', async () => {
    const p = paperCalendar()
    for (const id of Object.keys(CALENDARS)) for (let d = '2026-11-01'; d <= '2027-01-31'; d = addDays(d, 1)) expect(await p.isOpen(id, d), `${id} ${d}`).toBe(isBusinessDay(CALENDARS[id]!, d))
    expect((await p.holidays('IN', 2026)).map((h) => h.day)).toEqual(['2026-11-10', '2026-11-24'])
    await expect(p.isOpen('MARS', '2026-11-02')).rejects.toMatchObject({ kind: 'refused' })
  })
})
