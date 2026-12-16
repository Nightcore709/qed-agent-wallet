/**
 * R17 EXCHANGE, the adversarial review's M2: ONE parse of an instruction's authority, through ONE closed list of its versions
 * (server/document-versions.ts readAuthority, the same pattern as the documents' list), used by every reader of authority_json; and
 * a scan that fails on a raw parse of authority_json anywhere else. Version 2 (its currency and its worst rate) is never read as
 * version 1, and an unknown version is refused by name.
 *
 *   npx vitest run server/authority-versions.r17-exchange.test.ts --maxWorkers=1
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { programAuthorityProof } from './approval-proof.ts'
import type { AppError } from './core.ts'
import { AUTHORITY_VERSIONS, authorityOrNull, authorityVersionOf, readAuthority, tryReadAuthority } from './document-versions.ts'
import { sha256hex } from './receipts.ts'
import { activateProgram, requestProgramApproval, saveDraft } from './programs.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { makeKit } from './testkit.ts'

const DAY = 86_400_000
const V1 = { maxPerRun: 100_000, maxPerDay: null, maxPerMonth: 1_000_000, expiresAt: 2_000_000_000_000, runMode: 'approve', noticeSec: 0, maxSlippageBps: 100, maxRuns: null }
const V2 = { ...V1, authorityVersion: 2, currency: 'USD', worstRate: null }
const caught = (fn: () => unknown): AppError => { try { fn() } catch (e) { return e as AppError } throw new Error('expected a refusal') }

describe('the closed list of an authority\'s versions (the one door)', () => {
  it('reads version 1 (no field) and version 2 (its currency, no worst rate yet), from text or an object', () => {
    expect([...AUTHORITY_VERSIONS]).toEqual(['absent', 2])
    expect(readAuthority(JSON.stringify(V1))).toEqual(V1)
    expect(readAuthority(V2)).toEqual(V2)
    expect([authorityVersionOf(V1), authorityVersionOf(JSON.stringify(V2))]).toEqual([1, 2])
  })
  const refused: [string, unknown, RegExp][] = [
    ['version 3', { ...V2, authorityVersion: 3 }, /limits of version 3 were made by a version of QED this one cannot read/],
    ['the text "2"', { ...V2, authorityVersion: '2' }, /limits of version "2"/],
    ['null', { ...V2, authorityVersion: null }, /limits of version null/],
    ['a currency this build does not hold', { ...V2, currency: 'KWD' }, /state their currency as "KWD"/],
    ['a worst rate (no instruction converts money yet)', { ...V2, worstRate: { sell: 'USD', buy: 'EUR', line: '0.912345678', bandBps: 100 } }, /name a worst rate, and no instruction converts money yet/],
    ['a currency with no version (version 2 dressed as 1)', { ...V1, currency: 'USD' }, /state a currency or a worst rate but no version/],
    ['text that is not JSON', 'not json', /not readable text/],
    ['an array', [V1], /must be an object/],
  ]
  for (const [what, a, why] of refused) {
    it(`refuses ${what}, by name, and never as version 1`, () => {
      const e = caught(() => readAuthority(a))
      expect([e.status, e.code]).toEqual([422, 'authority_version_unknown'])
      expect(e.message).toMatch(why)
      expect(tryReadAuthority(a)).toMatchObject({ problem: expect.stringMatching(why) })
      expect(authorityOrNull(a)).toBeNull()
      expect(e.message).not.toMatch(/approve (it )?again|with your passkey/i)
    })
  }
})

describe('every reader goes through it: an instruction in force whose stored limits become a version this build does not read', () => {
  it('is not proven, by name; and the version QED writes now is version 2, read as such', () => {
    const k = makeKit({ profile: { homeCurrency: 'USD' } })
    const d = saveDraft(k.ctx, k.userId, { kind: 'goal', params: { name: 'Holiday', target: 500_000, date: '2027-03-31' }, authority: {} })
    const req = requestProgramApproval(k.ctx, k.userId, d.programId, ['schedule-over-limit'])
    approveWithPasskey(k.db, k.userId, req.approvalId, k.clock.now())
    activateProgram(k.ctx, k.userId, d.programId, req.approvalId)
    const v = k.db.get<{ authority_json: string; document: string }>('SELECT authority_json, document FROM program_versions WHERE program_id = ? AND version = ?', d.programId, req.version)!
    expect(authorityVersionOf(v.authority_json)).toBe(2)
    expect(readAuthority(v.authority_json)).toMatchObject({ currency: 'USD', worstRate: null })
    expect(programAuthorityProof(k.db, k.userId, d.programId, req.version).ok).toBe(true)
    // a writer of the database rewrites the stored limits as a version 3 (the document beside it, its hash and the approval made to match)
    const a3 = JSON.stringify({ ...JSON.parse(v.authority_json), authorityVersion: 3 })
    k.db.run('UPDATE program_versions SET authority_json = ? WHERE program_id = ? AND version = ?', a3, d.programId, req.version)
    const p = programAuthorityProof(k.db, k.userId, d.programId, req.version)
    expect(p.ok).toBe(false)
    expect(p.detail).toMatch(/limits of version 3 were made by a version of QED this one cannot read/)
    void sha256hex; void DAY
  })
})

// ---------------------------------------------------------------------------------------------------- the scan

const RAW = /(?:JSON\.parse|\bparse(?:<[^>]*>)?)\(\s*[\w$.?!]*authority_json|json_extract\(\s*[\w$.]*authority_json/
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`\\])\/\/[^\n]*/g, (m, p1: string) => p1 + ' '.repeat(m.length - p1.length))
const sources = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(join(dir, e.name)) : e.name.endsWith('.ts') && !/\.test\.ts$/.test(e.name) && !/\.fixtures\.ts$/.test(e.name) && e.name !== 'document-versions.ts' ? [join(dir, e.name)] : []))

describe('the scan: no file but server/document-versions.ts parses authority_json', () => {
  it('its own self-test: each way of parsing it raw is caught; the door, a column list and a comment are not', () => {
    for (const bad of ['JSON.parse(v.authority_json)', 'parse<Authority | null>(r.authority_json, null)', 'parse(v?.authority_json, null)', "json_extract(v.authority_json, '$.maxPerRun')", 'JSON.parse( live.authority_json )']) expect(RAW.test(stripComments(bad)), bad).toBe(true)
    for (const good of ['readAuthority(v.authority_json)', 'authorityOrNull(r.authority_json)', "'SELECT params_json, authority_json FROM program_versions'", '// JSON.parse(v.authority_json) is what this forbids', 'j(draft.authority)']) expect(RAW.test(stripComments(good)), good).toBe(false)
  })
  it('finds none', () => {
    const files = sources(import.meta.dirname)
    expect(files.length).toBeGreaterThan(100)
    const offenders = files.flatMap((f) => stripComments(readFileSync(f, 'utf8')).split('\n').flatMap((l, i) => (RAW.test(l) ? [`${f.split('/server/')[1]}:${i + 1} ${l.trim().slice(0, 120)}`] : [])))
    expect(offenders, `read these through server/document-versions.ts readAuthority, tryReadAuthority or authorityOrNull:\n${offenders.join('\n')}`).toEqual([])
  })
})
