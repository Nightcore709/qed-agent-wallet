/**
 * Round 5, the port side: a list's state is never read as zero, an override is bounded and audited durably, the cache cannot cross lists, and the guards read the address exactly.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { idempotencyKey } from '../ports/common.ts'
import type { ListSet } from '../screening/engine.ts'
import { forgetHeldLists, listGuards, localScreening, recordPublisherDate } from '../screening/local-port.ts'
import { adapter as unAdapter } from './sanctions-un/index.ts'

const DAY = 86_400_000
let clock = Date.UTC(2026, 11, 10, 8, 0, 0)
const dir = mkdtempSync(join(tmpdir(), 'qed-r5-'))
afterAll(() => { rmSync(dir, { recursive: true, force: true }); delete process.env.QED_DATA_DIR })
beforeEach(() => { forgetHeldLists(); clock = Date.UTC(2026, 11, 10, 8, 0, 0) })

const entry = (listId: 'uk' | 'ofac', ref: string, name: string) => ({ listId, ref, kind: 'individual' as const, names: [{ text: name, weak: false }], dobs: [], regime: null })
const setOf = (n: number, o: Partial<ListSet> = {}): ListSet => ({ listId: 'uk', version: `v${n}`, fetchedAt: clock, publishedAt: clock - DAY, entries: Array.from({ length: n }, (_, i) => entry('uk', `R${i}`, `Name${i} Sample`)), ...o })
const sreq = (n: string, name = 'Margaret Hollowell') => ({ subject: { name, accountRef: 'person_1', institution: null, country: null, email: null, phone: null, dateOfBirth: null }, lists: ['sanctions' as const], idempotencyKey: idempotencyKey(`scr:${n}-00000001`) })

describe('item 5: the shrink guard is never read as zero', () => {
  it('a missing state file refuses a first read unless the operator says it is the first run; then it is written', async () => {
    const state = join(dir, 'missing.json')
    const mk = (init: boolean) => localScreening({ cacheKey: 'm1', now: () => clock, minEntries: 1, statePath: state, stateInit: init, load: async () => setOf(100) })
    await expect(mk(false).screen(sreq('s1'))).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/state/) })
    expect(existsSync(state)).toBe(false)
    forgetHeldLists()
    await expect(mk(true).screen(sreq('s2'))).resolves.toMatchObject({ outcome: 'clear' })
    expect(JSON.parse(readFileSync(state, 'utf8'))).toMatchObject({ largest: { m1: 100 } })
    forgetHeldLists() // a restart: the file is there, no flag is needed
    await expect(mk(false).screen(sreq('s3'))).resolves.toMatchObject({ outcome: 'clear' })
  })
  it.each(['{not json', '[]', '{"largest":"x"}', '{"largest":{"c1":-5}}', '{"largest":{"c1":"big"}}', ''])('a corrupt state file (%s) refuses, even with the first-run flag', async (body) => {
    const state = join(dir, `corrupt-${Math.abs([...body].reduce((a, c) => a * 31 + c.charCodeAt(0), 7))}.json`)
    writeFileSync(state, body)
    const p = localScreening({ cacheKey: 'c1', now: () => clock, minEntries: 1, statePath: state, stateInit: true, load: async () => setOf(10) })
    await expect(p.screen(sreq('c'))).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/state/) })
    expect(readFileSync(state, 'utf8')).toBe(body) // left as it was for a person to look at
  })
  it('the state file of a hosted list lies under the data directory, and a floor below the list\'s own floor refuses', () => {
    const t = (settings: Record<string, string>) => () => unAdapter.create({ baseUrl: 'https://scsanctions.un.org', secret: null, transport: fetch, now: () => clock, settings })
    process.env.QED_DATA_DIR = dir
    expect(t({ minEntries: '604', listState: join(dir, 'un.json') })).not.toThrow()
    expect(t({ minEntries: '603', listState: join(dir, 'un.json') })).toThrow(/floor/)
    expect(t({ minEntries: '100', listState: join(dir, 'un.json') })).toThrow(/floor/)
    expect(t({ minEntries: '604', listState: '/tmp/un.json' })).toThrow(/data directory/)
    expect(t({ minEntries: '604', listState: join(dir, '..', 'un.json') })).toThrow(/data directory/)
    delete process.env.QED_DATA_DIR
    expect(t({ minEntries: '604', listState: join(dir, 'un.json') })).toThrow(/data directory/) // no data directory known: refused, not guessed
  })
})

describe('minor: the local address is read exactly', () => {
  it.each(['http://localhost.evil.example', 'http://127.0.0.1.evil.example', 'http://localhost@evil.example', 'http://127.0.0.1:80@evil.example'])('%s is not a local address', (u) => {
    expect(() => listGuards({}, u, {})).toThrow(/minEntries/)
  })
  it.each(['http://localhost', 'http://localhost:4000', 'http://127.0.0.1:8123/sanctions-uk', 'http://[::1]:9'])('%s is', (u) => { expect(listGuards({}, u, {}).minEntries).toBe(1) })
})

describe('item 6: the screening id and the cache belong to one list and one version', () => {
  it('a UK match, then an OFAC clear, under one idempotency key read back each as its own', async () => {
    const ukList = setOf(5, { entries: [entry('uk', 'U1', 'Zorvan Kalidreth')], version: 'uk:1' })
    const ofacList = setOf(5, { listId: 'ofac', entries: [entry('ofac', 'O1', 'Someone Else')], version: 'ofac:1' })
    const uk = localScreening({ cacheKey: 'id-uk', now: () => clock, minEntries: 1, load: async () => ukList })
    const ofac = localScreening({ cacheKey: 'id-ofac', now: () => clock, minEntries: 1, load: async () => ofacList })
    const a = await uk.screen(sreq('same', 'Zorvan Kalidreth')), b = await ofac.screen(sreq('same', 'Zorvan Kalidreth'))
    expect(a.outcome).not.toBe('clear'); expect(b.outcome).toBe('clear')
    expect(a.screeningId).not.toBe(b.screeningId)
    expect((await uk.getResult(a.screeningId)).outcome).not.toBe('clear')
    expect((await ofac.getResult(b.screeningId)).outcome).toBe('clear')
  })
  it('a changed list version, or another name under the same key, gets another id; the same everything gets the same', async () => {
    let v = 1
    const p = localScreening({ cacheKey: 'id-v', now: () => clock, minEntries: 1, backoffMs: 0, load: async () => setOf(5, { version: `v${v}` }) })
    const first = await p.screen(sreq('k1', 'Alice Example'))
    expect((await p.screen(sreq('k1', 'Alice Example'))).screeningId).toBe(first.screeningId)
    expect((await p.screen(sreq('k1', 'Bob Example'))).screeningId).not.toBe(first.screeningId)
    v = 2; clock += 7 * 3_600_000
    expect((await p.screen(sreq('k1', 'Alice Example'))).screeningId).not.toBe(first.screeningId)
  })
})

describe('item 4: an override is bounded by the limit plus seven days, tied to the version, and audited in a file', () => {
  const state = (n: string) => join(dir, `ov-${n}.json`)
  const ovr = (version: string, extra: Record<string, string> = {}) => ({ overrideBy: 'ops-1', overrideReason: 'a public holiday gap in designations, checked on the page', overrideUntil: new Date(clock + 3 * DAY).toISOString(), overrideVersion: version, ...extra })
  const aged = (days: number, version = 'vOld') => setOf(5, { version, publishedAt: clock - days * DAY })
  const mk = (n: string, list: ListSet, settings: Record<string, string>, init = true) => localScreening({ cacheKey: `ov-${n}`, now: () => clock, minEntries: 1, statePath: state(n), stateInit: init, settings, load: async () => list })
  const auditOf = (n: string) => readFileSync(`${state(n)}.overrides.jsonl`, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)

  it('lets a list that is past the limit but within limit + 7 days screen, and writes each use to an append-only file, mode 0600', async () => {
    const p = mk('a', aged(20), ovr('vOld'))
    await p.screen(sreq('o1')); await p.screen(sreq('o2', 'Other Person'))
    const lines = auditOf('a')
    expect(lines).toHaveLength(2)
    expect(lines[0]).toMatchObject({ list: 'uk', by: 'ops-1', version: 'vOld' }); expect(lines[0]!.reason).toMatch(/holiday/)
    expect(statSync(`${state('a')}.overrides.jsonl`).mode & 0o777).toBe(0o600)
    const before = readFileSync(`${state('a')}.overrides.jsonl`, 'utf8')
    forgetHeldLists(); await mk('a', aged(20), ovr('vOld'), false).screen(sreq('o3')) // a restart and a later use: the earlier lines stay, byte for byte
    expect(readFileSync(`${state('a')}.overrides.jsonl`, 'utf8').startsWith(before)).toBe(true)
    expect(auditOf('a')).toHaveLength(3)
  })
  it('never lets a list older than limit + 7 days screen, however it is renewed', async () => {
    await expect(mk('b', aged(22), ovr('vOld')).screen(sreq('o4'))).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/own newest date/) })
    forgetHeldLists()
    await expect(mk('b2', aged(60), ovr('vOld', { overrideUntil: new Date(clock + 7 * DAY).toISOString() })).screen(sreq('o5'))).rejects.toMatchObject({ kind: 'refused' })
    expect(existsSync(`${state('b')}.overrides.jsonl`)).toBe(false)
  })
  it('is for the version it names: another version is not excused', async () => {
    await expect(mk('c', aged(20, 'vNew'), ovr('vOld')).screen(sreq('o6'))).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/own newest date/) })
    await expect(mk('c2', aged(20), { ...ovr('vOld'), overrideVersion: '' }).screen(sreq('o7'))).rejects.toMatchObject({ kind: 'refused' })
  })
  it('needs a state file to keep its audit: without one it is refused, never applied unrecorded', async () => {
    const p = localScreening({ cacheKey: 'ov-d', now: () => clock, minEntries: 1, settings: ovr('vOld'), load: async () => aged(20) })
    await expect(p.screen(sreq('o8'))).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/audit|record/) })
  })
  it('an override on a list that needs none writes nothing', async () => {
    await mk('e', setOf(5, { version: 'vOld' }), ovr('vOld')).screen(sreq('o9'))
    expect(existsSync(`${state('e')}.overrides.jsonl`)).toBe(false)
  })
})

describe('minor: something writes the publisher\'s date, and the port reads it', () => {
  it('a preflight writes it beside the largest size, and a page newer than the file then refuses', async () => {
    const state = join(dir, 'pub.json')
    await recordPublisherDate({ statePath: state, cacheKey: 'pub1', now: () => clock, fetchPage: async () => '{"dateModified": "2026-12-10T07:00:00+00:00"}', parse: (h) => { const m = /"dateModified"\s*:\s*"([^"]+)"/.exec(h); return m ? Date.parse(m[1]!) : null } })
    expect(JSON.parse(readFileSync(state, 'utf8')).publisher.pub1).toBe('2026-12-10T07:00:00.000Z')
    const p = localScreening({ cacheKey: 'pub1', now: () => clock, minEntries: 1, statePath: state, stateInit: true, load: async () => setOf(5, { publishedAt: Date.UTC(2026, 11, 9) }) })
    await expect(p.screen(sreq('pu'))).rejects.toMatchObject({ kind: 'refused', message: expect.stringMatching(/publisher's page is newer/) })
  })
  it('a page with no readable date writes nothing and refuses', async () => {
    const state = join(dir, 'pub2.json')
    await expect(recordPublisherDate({ statePath: state, cacheKey: 'pub2', now: () => clock, fetchPage: async () => 'nothing', parse: () => null })).rejects.toMatchObject({ kind: 'refused' })
    expect(existsSync(state)).toBe(false)
  })
})
