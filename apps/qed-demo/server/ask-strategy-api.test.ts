/**
 * The owner's sentence of 28 Nov 2026 through the real HTTP API with the scripted double (QED_TEST_STACK, QED_AI_SCRIPT): the reply is
 * analysis; nothing is drafted, ordered or paid, in a rupee household and in a dollar one. The script's model proposes a Bitcoin purchase of
 * ₹3, as the owner's screenshot did. A deterministic test, not a model.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadConfig } from './core.ts'
import { startApi } from './api.ts'
import { authenticatorFor, signUp } from '../scripts/lib/passkey-client.ts'
import { exampleSetup } from './household.ts' // R17 G-SETUP: set-up takes every field

type J = Record<string, any>
const PORT = 20000 + Math.floor(Math.random() * 20000)
const dir = mkdtempSync(join(tmpdir(), 'qed-strategy-'))
const REPLY = { match: '^I want to invest 10000', reply: { answer: 'A spread across three funds is one way to think about it. This is analysis, not a trade.', proposals: [{ kind: 'order', title: 'Buy Bitcoin', rationale: 'Your risk appetite is high.', paramsJson: JSON.stringify({ instrumentId: 'coindcx:BTCINR', side: 'buy', amount: 300 }), runMode: 'approve', supersedes: null, limits: { maxPerRun: null, maxPerMonth: null, maxRuns: null, endsInDays: null } }], questions: [], withdraw: [], cites: [], links: [] } }
let api: ReturnType<typeof startApi>
const was = process.env.QED_TEST_STACK
beforeAll(() => {
  process.env.QED_TEST_STACK = '1'
  mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'script.json'), JSON.stringify({ turns: [REPLY] }))
  api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT), QED_AI_PROVIDER: 'scripted', QED_AI_SCRIPT: join(dir, 'script.json'), QED_RAIL_TOKEN_FILE: join(dir, 'none') }))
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
describe('the owner\'s sentence through the API', () => {
  it('a rupee household and a dollar household: research, no proposal, no order, no draft of an amount they did not write', async () => {
    const inr = client(), usd = client()
    await signUp(inr.ok, authenticatorFor(PORT), 'strat-inr', 'Owner INR')
    await inr.ok('POST', '/api/household', exampleSetup())
    await signUp(usd.ok, authenticatorFor(PORT), 'strat-usd', 'Owner USD')
    const d = await usd.ok('GET', '/api/household/defaults?currency=USD')
    await usd.ok('POST', '/api/household', { opening: d.opening, profile: d.profile })
    expect((await usd.ok('GET', '/api/session')).homeCurrency).toBe('USD')
    const a = await inr.call('POST', '/api/ask', { question: 'I want to invest 10000Rs. Make the best allocation strategy for me across 3 securities. I want to invest for 1yr and my risk appetite is high.' })
    expect(a.status).toBe(200)
    expect(a.json.grounding.intent).toBe('research')
    expect(a.json.proposals).toEqual([])
    expect(a.json.grounding.withheld ?? []).toEqual([])
    expect(JSON.stringify(a.json.grounding.notDrafted)).toMatch(/The model used an amount other than the ₹10,000 you wrote/)
    expect(JSON.stringify(a.json)).not.toMatch(/into Bitcoin/)
    const b = await usd.call('POST', '/api/ask', { question: 'I want to invest 10000 dollars. Make the best allocation strategy for me across 3 securities. I want to invest for 1yr and my risk appetite is high.' })
    expect(b.status).toBe(200)
    expect(b.json.grounding.intent).toBe('research')
    expect(b.json.proposals).toEqual([])
    expect(JSON.stringify([b.json.answer, b.json.grounding.withheld])).not.toMatch(/₹|rupee/i)
    for (const c of [inr, usd]) expect((await c.ok('GET', '/api/proposals')).proposals ?? []).toEqual([])
  }, 120_000)
})
