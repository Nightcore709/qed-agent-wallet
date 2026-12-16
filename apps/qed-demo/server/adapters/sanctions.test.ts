/**
 * The two list adapters behind the Screening port, against their simulators: the local engine answers over the lists the adapter read, says which list version it
 * used, refuses what it cannot screen (PEP, adverse media, a stale list, a bad file), and never answers clear for those.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { idempotencyKey } from '../ports/common.ts'
import type { ScreeningPort } from '../ports/screening.ts'
import type { SimHost } from '../../sim/host.ts'
import type { UkSim } from '../../sim/sanctions-uk/index.ts'
import { mkdtempSync, readFileSync, rmSync, statSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BACKOFF_MS, forgetHeldLists, localScreening, refreshAcceptable, REFRESH_EVERY_MS } from '../screening/local-port.ts'
import type { ListSet } from '../screening/engine.ts'
import type { OfacSim } from '../../sim/sanctions-ofac/index.ts'
import type { EuSim } from '../../sim/sanctions-eu/index.ts'
import { DEFAULT_MAX_LIST_AGE_MS, parseUkList, parseUkPublisherDate, parseUnPublisherDate, publishedLimitMs } from '../screening/engine.ts'
import { UN_FLOOR, UN_OBSERVED_RECORDS } from './sanctions-un/index.ts'
import { adapter as ukAdapter } from './sanctions-uk/index.ts'
import { adapter as ofacAdapter } from './sanctions-ofac/index.ts'
import { adapter as euAdapter } from './sanctions-eu/index.ts'
import { adapter as unAdapter } from './sanctions-un/index.ts'
import { against, simHostWithAll } from './test-support.ts'

let clock = Date.UTC(2026, 11, 10, 8, 0, 0)
let host: SimHost
let uk: UkSim
beforeAll(async () => { host = await simHostWithAll(); uk = host.provider<UkSim>('sanctions-uk') })
afterAll(async () => { await host.close() })
beforeEach(() => { host.reset(); forgetHeldLists(); clock = Date.UTC(2026, 11, 10, 8, 0, 0) })

const port = (id: 'sanctions-uk' | 'sanctions-ofac' | 'sanctions-eu' | 'sanctions-un'): ScreeningPort => against(host, id, { now: () => clock }).ports.screening as ScreeningPort
const party = (name: string, dob: string | null) => ({ name, accountRef: 'person_1', institution: null, country: null, email: null, phone: null, dateOfBirth: dob })
const req = (n: string, name: string, dob: string | null = null, lists: ('sanctions' | 'pep' | 'adverse-media')[] = ['sanctions']) => ({ subject: party(name, dob), lists, idempotencyKey: idempotencyKey(`scr:${n}-00000001`) })

describe('the UK list behind the Screening port', () => {
  it('screens a name and returns the outcome, the list version it used, the time and the evidence', async () => {
    const r = await port('sanctions-uk').screen(req('a', 'Zorvan Kalidreth', '1971-03-14'))
    expect(r).toMatchObject({ outcome: 'match', screenedAt: clock, hits: [{ listId: 'uk', entryRef: 'TST0001', basis: 'exact' }] })
    expect(r.listsVersion).toMatch(/^uk:2026-12-09:/)
    expect(r.screeningId).toMatch(/^scr_[0-9a-f]{24}$/)
    expect((await port('sanctions-uk').screen(req('a', 'Zorvan Kalidreth', '1971-03-14'))).screeningId).toBe(r.screeningId) // the same key, the same screening
    expect((await port('sanctions-uk').getResult(r.screeningId)).outcome).toBe('match')
    await expect(port('sanctions-uk').getResult('scr_000000000000000000000000')).rejects.toMatchObject({ name: 'NotFound' })
    expect((await port('sanctions-uk').screen(req('b', 'Margaret Hollowell', '1982-02-02'))).outcome).toBe('clear')
  })
  it('reads the file once and reuses it until the refresh interval; a changed list changes the version', async () => {
    await port('sanctions-uk').screen(req('c', 'Nobody Atall'))
    await port('sanctions-uk').screen(req('d', 'Nobody Atall'))
    expect(uk.requests).toBe(1)
    clock += REFRESH_EVERY_MS + 1
    uk.csv = uk.csv + '\n'
    await port('sanctions-uk').screen(req('e', 'Nobody Atall'))
    expect(uk.requests).toBe(2)
  })
  it('refuses what it cannot screen and never says clear for it: PEP, adverse media, a stale list, a list that cannot be read', async () => {
    await expect(port('sanctions-uk').screen(req('f', 'Zorvan Kalidreth', null, ['sanctions', 'pep']))).rejects.toMatchObject({ kind: 'refused' })
    await expect(port('sanctions-uk').screen(req('g', 'Zorvan Kalidreth', null, ['adverse-media']))).rejects.toMatchObject({ kind: 'refused' })
    await expect(port('sanctions-uk').screen(req('h', 'Zorvan Kalidreth', null, []))).rejects.toMatchObject({ kind: 'refused' })
    await port('sanctions-uk').screen(req('i', 'Nobody Atall')) // loaded now
    host.fault('sanctions-uk', { kind: 'refuse-before' })
    clock += REFRESH_EVERY_MS + 1
    expect((await port('sanctions-uk').screen(req('j', 'Zorvan Kalidreth', '1971-03-14'))).outcome).toBe('match') // the refresh failed; the held list is still inside its limit
    host.fault('sanctions-uk', { kind: 'refuse-before' })
    clock += DEFAULT_MAX_LIST_AGE_MS
    await expect(port('sanctions-uk').screen(req('k', 'Zorvan Kalidreth', '1971-03-14'))).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/stale list/) })
    forgetHeldLists()
    uk.csv = 'not,the,list\n1,2,3\n'
    await expect(port('sanctions-uk').screen(req('l', 'Zorvan Kalidreth'))).rejects.toMatchObject({ kind: 'refused' })
  })
  it('watch is refused by name: the local engine holds no subject, so no id may be taken as "kept under watch" (major 5)', async () => {
    for (const id of ['sanctions-uk', 'sanctions-ofac', 'sanctions-eu', 'sanctions-un'] as const) await expect(port(id).watch({ subjectRef: 'person_1', idempotencyKey: idempotencyKey('wat:a-00000001') })).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/cannot keep anyone under watch.*re-screen/s) })
  })
  it('refuses a file whose own newest date is older than the limit, though it was read a moment ago (major 2)', async () => {
    uk.csv = uk.csv.replaceAll(/\d{2}\/\d{2}\/2026,/g, '01/01/2026,')
    await expect(port('sanctions-uk').screen(req('o', 'Zorvan Kalidreth', '1971-03-14'))).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/own newest date/) })
  })
  it('a refresh with more than 20 per cent fewer entries is not taken: the held list stays; with none held it refuses (major 2)', async () => {
    const rows = uk.csv.split('\n')
    await port('sanctions-uk').screen(req('p', 'Nobody Atall'))
    uk.csv = rows.filter((r) => !/TST000[34]/.test(r)).join('\n') // two of four designations gone
    clock += REFRESH_EVERY_MS + 1
    expect((await port('sanctions-uk').screen(req('q', 'Hadrian Aldwenmor', '1980-01-01'))).outcome).toBe('match') // the held list still has Al-Dwenmor
    forgetHeldLists()
    await expect(port('sanctions-uk').screen(req('r', 'Zorvan Kalidreth'))).resolves.toMatchObject({ outcome: 'possible-match' }) // nothing held: a first read is taken as it is
    const mk = (n: number) => ({ listId: 'uk' as const, version: 'v', fetchedAt: 0, publishedAt: 0, entries: Array.from({ length: n }, (_, i) => ({ listId: 'uk' as const, ref: `R${i}`, kind: 'individual' as const, names: [], dobs: [], regime: null })) })
    expect(refreshAcceptable(mk(10), mk(8))).toBe(true)
    expect(refreshAcceptable(mk(10), mk(7))).toBe(false)
    expect(refreshAcceptable(mk(10), mk(40))).toBe(true)
  })
  it('the EU and UN lists screen over the same engine, each reporting its own list', async () => {
    expect((await port('sanctions-eu').screen(req('s', 'Brannoch Delmar', '1975-09-09'))).hits![0]).toMatchObject({ listId: 'eu', entryRef: 'EU0001' })
    const un = await port('sanctions-un').screen(req('t', 'Tarnwick Holdings & Co'))
    expect(un).toMatchObject({ outcome: 'match' }); expect(un.listsVersion).toMatch(/^un:2026-12-09:/)
  })
})

describe('the OFAC list behind the Screening port', () => {
  it('screens against the two legacy files, aliases included', async () => {
    const r = await port('sanctions-ofac').screen(req('m', 'Casimir Orlo Morveldt', '1969-08-22'))
    expect(r).toMatchObject({ outcome: 'match' })
    expect(r.listsVersion).toMatch(/^ofac:[0-9a-f]{12}$/)
    expect((await port('sanctions-ofac').screen(req('n', 'Halcyon Bridge Holdings'))).outcome).toBe('match')
  })
})

describe('flavours', () => {
  it('the UK file is public and keyless at its own address; OFAC has no live address (not read), so it is closed in live mode', () => {
    expect(ukAdapter.flavours.live).toMatchObject({ baseUrl: 'https://sanctionslist.fcdo.gov.uk', credential: 'none' })
    expect(ofacAdapter.flavours.live).toBeNull() // OFAC's download redirects to another host, which the one transport refuses
    expect(unAdapter.flavours.live).toBeNull() // so does the UN's
    expect(euAdapter.flavours.live).toMatchObject({ baseUrl: 'https://webgate.ec.europa.eu', credential: 'none' })
    expect(ofacAdapter.flavours['test-environment']).toBeNull()
  })
})

// ------------------------------------------------------------------------------------------------ round 3 (items 2 and 3)

const setOf = (n: number, o: Partial<ListSet> = {}): ListSet => ({ listId: 'uk', version: `v${n}`, fetchedAt: clock, publishedAt: clock, entries: Array.from({ length: n }, (_, i) => ({ listId: 'uk' as const, ref: `R${i}`, kind: 'individual' as const, names: [{ text: `Name${i} Sample`, weak: false }], dobs: [], regime: null })), ...o })
const sreq = (n: string) => ({ subject: party('Margaret Hollowell', null), lists: ['sanctions' as const], idempotencyKey: idempotencyKey(`scr:${n}-00000001`) })

describe('the shrink guard on a first load and over time (round 3 item 2)', () => {
  it('a first read below the list\'s floor is refused, with nothing held', async () => {
    const p = localScreening({ cacheKey: 'floor', now: () => clock, minEntries: 100, load: async () => setOf(50) })
    await expect(p.screen(sreq('a'))).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/fewer than the .* floor/) })
    await expect(localScreening({ cacheKey: 'floor2', now: () => clock, minEntries: 100, load: async () => setOf(100) }).screen(sreq('b'))).resolves.toMatchObject({ outcome: 'clear' })
  })
  it('is measured against the LARGEST list ever held, so 19 per cent steps cannot ratchet it down', async () => {
    let n = 100
    const p = localScreening({ cacheKey: 'ratchet', now: () => clock, minEntries: 1, load: async () => setOf(n) })
    await p.screen(sreq('c'))
    for (const next of [81, 66]) { clock += REFRESH_EVERY_MS + 1; n = next; await p.screen(sreq(`d${next}`)) } // 81 is taken (19 per cent below 100); 66 is 19 per cent below 81 but 34 per cent below 100
    const r = await p.screen(sreq('e'))
    expect(r.listsVersion).toBe('v81') // the 66-entry file was refused; the 81-entry list stays
    expect(refreshAcceptable(setOf(100), setOf(81), 100)).toBe(true)
    expect(refreshAcceptable(setOf(81), setOf(66), 100)).toBe(false)
  })
  it('refuses an entry with no id or no name', async () => {
    const bad = setOf(5); (bad.entries as unknown as { names: unknown[] }[])[2]!.names = []
    await expect(localScreening({ cacheKey: 'c1', now: () => clock, minEntries: 1, load: async () => bad }).screen(sreq('f'))).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/no name|no id/) })
    const noId = setOf(5); (noId.entries as unknown as { ref: string }[])[1]!.ref = ''
    await expect(localScreening({ cacheKey: 'c2', now: () => clock, minEntries: 1, load: async () => noId }).screen(sreq('g'))).rejects.toMatchObject({ kind: 'refused' })
  })
  it('backs off after a rejected or failed refresh: a bad file is not fetched again on every screening', async () => {
    let calls = 0, n = 100
    const p = localScreening({ cacheKey: 'backoff', now: () => clock, minEntries: 1, load: async () => { calls++; return setOf(n) } })
    await p.screen(sreq('h')); expect(calls).toBe(1)
    clock += REFRESH_EVERY_MS + 1; n = 10
    await p.screen(sreq('i')); expect(calls).toBe(2) // rejected
    await p.screen(sreq('j')); await p.screen(sreq('k')); expect(calls).toBe(2) // within the back-off: no new fetch
    clock += BACKOFF_MS + 1
    await p.screen(sreq('l')); expect(calls).toBe(3)
  })
  it('the UN download is capped by its declared size before it is read', async () => {
    const t: typeof fetch = (async () => new Response('x', { status: 200, headers: { 'content-length': '50000000' } })) as typeof fetch
    const inst = unAdapter.create({ baseUrl: 'http://127.0.0.1:1/x', secret: null, transport: t, now: () => clock, settings: {} })
    await expect((inst.ports.screening as ScreeningPort).screen(sreq('m'))).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/far larger/) })
  })
})

describe('freshness from each publisher\'s own date (round 3 item 3)', () => {
  it('OFAC: the date is the Last-Modified the publisher gives; with none, the file is refused', async () => {
    const sim = host.provider<OfacSim>('sanctions-ofac')
    expect((await port('sanctions-ofac').screen(req('u', 'Casimir Orlo Morveldt', '1969-08-22'))).outcome).toBe('match')
    forgetHeldLists(); sim.lastModified = null
    await expect(port('sanctions-ofac').screen(req('v', 'Casimir Orlo Morveldt'))).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/Last-Modified|publication date/) })
    forgetHeldLists(); sim.lastModified = 'Wed, 11 Nov 2026 00:00:00 GMT'
    await expect(port('sanctions-ofac').screen(req('w', 'Casimir Orlo Morveldt'))).rejects.toMatchObject({ message: expect.stringMatching(/own newest date/) })
  })
  it('EU: the file\'s own generationDate is the date, held to the daily cadence (4 days)', async () => {
    const sim = host.provider<EuSim>('sanctions-eu')
    expect((await port('sanctions-eu').screen(req('x', 'Brannoch Delmar', '1975-09-09'))).outcome).toBe('match')
    forgetHeldLists(); sim.xml = sim.xml.replace('2026-12-09T05:00:00.000+01:00', '2026-12-01T05:00:00.000+01:00')
    await expect(port('sanctions-eu').screen(req('y', 'Brannoch Delmar'))).rejects.toMatchObject({ message: expect.stringMatching(/own newest date/) })
  })
})

// ------------------------------------------------------------------------------------------------ round 4 (items 2 and 3)

describe('the largest size survives a restart (round 4 item 2)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-list-state-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  it('after a restart a file cut to 25 per cent is refused; the state is written by rename, mode 0600, and never left half-written', async () => {
    const state = join(dir, 'state.json')
    let n = 100
    const make = () => localScreening({ cacheKey: 'persist', now: () => clock, minEntries: 1, statePath: state, stateInit: true, load: async () => setOf(n) })
    await make().screen(sreq('p1'))
    expect(statSync(state).mode & 0o777).toBe(0o600)
    expect(JSON.parse(readFileSync(state, 'utf8'))).toMatchObject({ largest: { persist: 100 } })
    expect(readdirSync(dir).filter((f) => f.includes('.tmp'))).toEqual([])
    forgetHeldLists() // the process restarts: memory gone, the file stays
    n = 25
    await expect(make().screen(sreq('p2'))).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/far fewer entries than the largest/) })
    n = 90
    forgetHeldLists()
    await expect(make().screen(sreq('p3'))).resolves.toMatchObject({ outcome: 'clear' })
  })
  it('a hosted list needs a floor from a measured read and a state file; the UN\'s floor is 60 per cent of the 1,007 records observed on 10 Dec 2026', () => {
    const t: typeof fetch = (async () => new Response('x')) as typeof fetch
    process.env.QED_DATA_DIR = dir
    expect(() => ukAdapter.create({ baseUrl: 'https://sanctionslist.fcdo.gov.uk', secret: null, transport: t, now: () => clock, settings: {} })).toThrow(/minEntries/)
    expect(() => ukAdapter.create({ baseUrl: 'https://sanctionslist.fcdo.gov.uk', secret: null, transport: t, now: () => clock, settings: { minEntries: '2000', listState: join(dir, 'uk.json') } })).not.toThrow()
    expect(UN_OBSERVED_RECORDS).toBe(1007); expect(UN_FLOOR).toBe(604); delete process.env.QED_DATA_DIR
  })
})

describe('shorter limits, the publisher\'s own date, and an audited override (round 4 item 3)', () => {
  it('the UK and UN limits are 14 days; OFAC\'s covers a recorded 9-day gap with room; the EU\'s stays at the daily cadence', () => {
    expect(publishedLimitMs('uk')).toBe(14 * 86_400_000); expect(publishedLimitMs('un')).toBe(14 * 86_400_000)
    expect(publishedLimitMs('ofac')).toBeGreaterThan(9 * 86_400_000); expect(publishedLimitMs('eu')).toBe(4 * 86_400_000)
  })
  it('a publisher page newer than the file refuses it; an equal or older page does not; the page\'s date is read from its own text', async () => {
    const mk = (updated: string) => against(host, 'sanctions-uk', { now: () => clock, settings: { publisherUpdated: updated } }).ports.screening as ScreeningPort
    await expect(mk('2026-12-09').screen(req('pu1', 'Nobody Atall'))).resolves.toMatchObject({ outcome: 'clear' })
    forgetHeldLists()
    await expect(mk('2026-12-10').screen(req('pu2', 'Nobody Atall'))).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/publisher's page is newer/) })
    expect(parseUkPublisherDate('{"@type":"Article","dateModified": "2026-12-09T11:06:17+00:00","x":1}')).toBe(Date.UTC(2026, 11, 9, 11, 6, 17))
    expect(parseUnPublisherDate('<p>This list was last updated on 20 November 2026.</p>')).toBe(Date.UTC(2026, 10, 20))
    expect(parseUkPublisherDate('nothing here')).toBeNull()
  })
  it('an operator override of the own-date limit is named, reasoned, short, for one version, never touches the read-time limit, and is audited in a file on every screening it permits', async () => {
    uk.csv = uk.csv.replaceAll(/\d{2}\/\d{2}\/2026,/g, '25/11/2026,') // 15 days old: past the UK's 14
    const version = parseUkList(uk.csv, clock).version
    const dir = mkdtempSync(join(tmpdir(), 'qed-ov-')); const listState = join(dir, 'uk.json')
    const o = (extra: Record<string, string> = {}) => against(host, 'sanctions-uk', { now: () => clock, settings: { listState, overrideBy: 'ops-1', overrideReason: 'a public holiday gap in designations, checked on the page', overrideUntil: new Date(clock + 3 * 86_400_000).toISOString(), overrideVersion: version, ...extra } }).ports.screening as ScreeningPort
    await expect(port('sanctions-uk').screen(req('ov1', 'Nobody Atall'))).rejects.toMatchObject({ message: expect.stringMatching(/own newest date/) })
    forgetHeldLists()
    const r = await o().screen(req('ov2', 'Nobody Atall'))
    expect(r.listsVersion).toMatch(/\+override$/)
    const audit = readFileSync(`${listState}.overrides.jsonl`, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, string>)
    expect(audit).toHaveLength(1); expect(audit[0]).toMatchObject({ list: 'uk', by: 'ops-1', version, reason: expect.stringMatching(/holiday/) })
    forgetHeldLists()
    for (const bad of [{ overrideBy: '' }, { overrideReason: 'short' }, { overrideUntil: new Date(clock + 30 * 86_400_000).toISOString() }, { overrideUntil: new Date(clock - 1000).toISOString() }, { overrideVersion: '' }] as Record<string, string>[]) await expect(o(bad).screen(req('ov3', 'Nobody Atall')), JSON.stringify(bad)).rejects.toMatchObject({ kind: 'refused' })
    forgetHeldLists(); await o().screen(req('ov3b', 'Nobody Atall')) // loaded under the override
    clock += DEFAULT_MAX_LIST_AGE_MS + REFRESH_EVERY_MS
    host.fault('sanctions-uk', { kind: 'refuse-before' })
    await expect(o().screen(req('ov4', 'Nobody Atall'))).rejects.toMatchObject({ kind: 'refused' }) // an override never excuses a list QED could not read
    rmSync(dir, { recursive: true, force: true })
  })
})
