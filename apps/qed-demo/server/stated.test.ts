/**
 * R17 G-FORMS (rounds-14dec-o, W-07): the walk found every instruction composer pre-filled, and the server filled every limit
 * and the end date it was not sent from its own suggestion, so an instruction sent with no limits was saved with
 * "Most in one run ₹5,90,000" that nobody typed. The owner's own instruction is now refused until the person states its
 * limits, its end date and, where the parser would pick one, its time; a proposal QED drafted for them to read is not.
 * Fails on 535350ea: no such check (server/stated.ts did not exist), and POST /api/programs answered 200.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadConfig } from './core.ts'
import { startApi } from './api.ts'
import { STATED_WORDS, unstated } from './stated.ts'
import { authenticatorFor, signUp } from '../scripts/lib/passkey-client.ts'
import { exampleSetup } from './household.ts'

const DAY = 86_400_000

describe('what the owner states themselves (unstated)', () => {
  it('a spending instruction states its two limits and its end date', () => {
    expect(unstated('invest', { instrumentId: 'amfi:120716', amount: 500_000, schedule: { type: 'monthly', day: 5, at: '10:00' } }, {}))
      .toEqual({ maxPerRun: STATED_WORDS.maxPerRun, maxPerMonth: STATED_WORDS.maxPerMonth, expiresAt: STATED_WORDS.expiresAt })
    expect(unstated('invest', {}, { maxPerRun: 500_000, maxPerMonth: 500_000, expiresAt: Date.now() + 30 * DAY })).toEqual({})
    expect(unstated('invest', {}, { maxPerRun: null, maxPerMonth: '', expiresAt: undefined })).toEqual({ maxPerRun: STATED_WORDS.maxPerRun, maxPerMonth: STATED_WORDS.maxPerMonth, expiresAt: STATED_WORDS.expiresAt })
  })

  it('"Ask me each time" stays the protective default: how it acts is never asked for here', () => {
    expect(unstated('invest', {}, { maxPerRun: 1, maxPerMonth: 1, expiresAt: 1 })).not.toHaveProperty('runMode')
  })

  it('an instruction that only sells states its end date; a goal\'s limit is the goal itself', () => {
    expect(unstated('exit', {}, {})).toEqual({ expiresAt: STATED_WORDS.expiresAt })
    expect(unstated('floor', {}, {})).toEqual({ expiresAt: STATED_WORDS.expiresAt })
    // its day is required by the form; the server's pick (the day after salary) is stated in the signed document (stated.ts)
    expect(unstated('goal', { name: 'Holiday', target: 5_000_000, date: '2027-03-31' }, {})).toEqual({})
  })

  it('a sweep states when it runs: its parser would otherwise pick 12:45', () => {
    const limits = { maxPerRun: 1, maxPerMonth: 1, expiresAt: 1 }
    expect(unstated('sweep', { keep: 0 }, limits)).toEqual({ schedule: STATED_WORDS.schedule })
    expect(unstated('sweep', { keep: 0, schedule: { type: 'daily', at: '12:45' } }, limits)).toEqual({})
    expect(unstated('bills', { capPerBill: 500_000 }, limits)).toEqual({}) // when a bill is paid is the form's to ask (Compose.tsx)
  })
})

type J = Record<string, any>
const PORT = 20000 + Math.floor(Math.random() * 20000)
const dir = mkdtempSync(join(tmpdir(), 'qed-stated-'))
let api: ReturnType<typeof startApi>
const was = process.env.QED_TEST_STACK
beforeAll(() => {
  process.env.QED_TEST_STACK = '1'
  mkdirSync(dir, { recursive: true })
  api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT), QED_AI_PROVIDER: 'scripted', QED_RAIL_TOKEN_FILE: join(dir, 'none') }))
})
afterAll(() => { api.close(); if (was === undefined) delete process.env.QED_TEST_STACK; else process.env.QED_TEST_STACK = was; rmSync(dir, { recursive: true, force: true }) })
function client() {
  let cookie = '', csrf = ''
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${PORT}${path}`, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-qed-client': 'web', 'x-qed-csrf': csrf } : {}) }, ...(method !== 'GET' ? { body: JSON.stringify(body ?? {}) } : {}) })
    const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0]!
    const json = (await res.json().catch(() => ({}))) as J
    if (typeof json.csrf === 'string') csrf = json.csrf
    return { status: res.status, json }
  }
  return { call, ok: async (m: string, p: string, b?: unknown) => { const r = await call(m, p, b); if (r.status >= 300) throw new Error(`${m} ${p} -> ${r.status} ${JSON.stringify(r.json)}`); return r.json } }
}

describe('the server refuses the owner\'s instruction with a figure unstated (POST /api/programs)', () => {
  it('nothing is saved until the limits and the end date are typed; the preview still shows QED\'s suggestion', async () => {
    const c = client()
    await signUp(c.ok, authenticatorFor(PORT), 'stated-inr', 'Owner INR')
    await c.ok('POST', '/api/household', exampleSetup('INR')) // every set-up field is required since G-SETUP
    const params = { instrumentId: 'amfi:120716', amount: 500_000, schedule: { type: 'monthly', day: 5, at: '10:00' } }
    const before = (await c.ok('GET', '/api/programs')).programs.length
    const r = await c.call('POST', '/api/programs', { kind: 'invest', params, authority: {} })
    expect(r.status).toBe(400)
    expect(r.json.error?.fields ?? r.json.fields).toMatchObject({ maxPerRun: STATED_WORDS.maxPerRun, maxPerMonth: STATED_WORDS.maxPerMonth, expiresAt: STATED_WORDS.expiresAt })
    expect(JSON.stringify(r.json)).toMatch(/Nothing was saved/)
    expect((await c.ok('GET', '/api/programs')).programs.length).toBe(before)
    // the preview is QED's reading as the person types: its suggested limits are what the form offers beside each field
    const p = await c.ok('POST', '/api/programs/preview', { kind: 'invest', params, authority: {} })
    expect(p.draft.authority.maxPerRun).toBe(500_000)
    const ok = await c.ok('POST', '/api/programs', { kind: 'invest', params, authority: { maxPerRun: 500_000, maxPerMonth: 500_000, expiresAt: Date.now() + 30 * DAY, runMode: 'approve' } })
    expect(typeof ok.programId).toBe('string')
    // re-saving the owner's own draft is checked the same way
    const again = await c.call('POST', `/api/programs/${ok.programId}/draft`, { params, authority: { runMode: 'approve' } })
    expect(again.status).toBe(400)
    expect(again.json.error?.fields ?? again.json.fields).toHaveProperty('maxPerRun')
  }, 120_000)
})
