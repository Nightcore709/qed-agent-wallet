/**
 * R15 D-250: households in four currencies calling the main routes at once, many rounds, over HTTP against the real API. Every
 * money string in every response carries that household's own currency: the home currency lives in an AsyncLocalStorage context
 * (home-currency.ts), so a path that lost it would print another household's currency (or the rupee) here. The guard is on
 * (QED_TEST_STACK=1): a request that wrote money with no home context would answer 500 `home_context_missing`, naming its caller.
 * The scripted test double (not a model) answers Ask with a savings goal, as the Ask draft button that read "₹3,000" in a dollar
 * household's browser run.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { authenticatorFor, signUp } from '../scripts/lib/passkey-client.ts'
import { startApi } from './api.ts'
import { loadConfig } from './core.ts'
import { homeContextFaults, resetHomeContextFaults } from './home-currency.ts'
import { exampleSetup } from './household.ts' // R17 G-SETUP: set-up takes every field

type J = Record<string, any>
const PORT = 20000 + Math.floor(Math.random() * 20000)
const HOMES = ['INR', 'USD', 'GBP', 'HKD'] as const
type Home = (typeof HOMES)[number]
/** How each currency's money is written for a reader (shared/home-money.ts): the rupee and the pound with their sign, the others with their code. */
const OWN: Record<Home, RegExp> = { INR: /₹\s?\d/, USD: /USD\s[\d−-]/, GBP: /£\s?\d/, HKD: /HKD\s[\d−-]/ }
/** Any money string of a currency that is not this household's: a sign or a code followed by a digit. */
const MONEY: Record<string, RegExp> = { INR: /₹\s?\d|INR\s\d/g, USD: /USD\s[\d−-]|(?<![A-Z])\$\s?\d/g, GBP: /£\s?\d|GBP\s\d/g, HKD: /HKD\s[\d−-]/g }
const foreign = (home: Home, text: string): string[] => HOMES.filter((h) => h !== home).flatMap((h) => text.match(MONEY[h]!) ?? [])

describe('the home currency in a request is the household\'s own, under concurrency', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-homectx-'))
  const script = join(dir, 'script.json')
  let api: ReturnType<typeof startApi>
  const was = process.env.QED_TEST_STACK
  beforeAll(() => {
    process.env.QED_TEST_STACK = '1'
    writeFileSync(script, JSON.stringify({ turns: [{ match: '.', reply: { answer: 'Here is a savings goal.', proposals: [{ kind: 'goal', title: 'A savings goal', rationale: 'You asked for it.', paramsJson: JSON.stringify({ name: 'Holiday', target: 300_000, date: '2027-03-31' }), runMode: 'approve', supersedes: null, limits: { maxPerRun: null, maxPerMonth: null, maxRuns: null, endsInDays: null } }], questions: [], withdraw: [], cites: [], links: [] } }] }))
    api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT), QED_AI_PROVIDER: 'scripted', QED_AI_SCRIPT: script, QED_RAIL_TOKEN_FILE: join(dir, 'none'), QED_REQUESTS_PER_MINUTE: '1000000' }))
    resetHomeContextFaults()
  })
  afterAll(() => { api.close(); if (was === undefined) delete process.env.QED_TEST_STACK; else process.env.QED_TEST_STACK = was; rmSync(dir, { recursive: true, force: true }) })

  function client() {
    let cookie = '', csrf = ''
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`http://127.0.0.1:${PORT}${path}`, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-qed-client': 'web', ...(csrf ? { 'x-qed-csrf': csrf } : {}) } : {}) }, ...(method !== 'GET' ? { body: JSON.stringify(body ?? {}) } : {}) })
      const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0]!
      const text = await res.text()
      let json: J = {}
      try { json = JSON.parse(text) as J } catch { /* not JSON */ }
      if (typeof json.csrf === 'string') csrf = json.csrf
      return { status: res.status, json, text }
    }
    const ok = async (m: string, p: string, b?: unknown): Promise<J> => { const r = await call(m, p, b); if (r.status >= 300) throw new Error(`${m} ${p} -> ${r.status} ${r.text}`); return r.json }
    return { call, ok }
  }

  it('every money string in every response carries that household\'s own currency, round after round', async () => {
    const people = await Promise.all(HOMES.map(async (home) => {
      const c = client(), auth = authenticatorFor(PORT)
      await signUp(c.ok, auth, `homectx-${home.toLowerCase()}`, `Home ${home}`)
      await c.ok('POST', '/api/household', exampleSetup(home))
      const payee = await c.ok('POST', '/api/payees', { name: 'Ravi Kumar', handle: 'ravi.kumar@upi', category: 'family' })
      return { home, c, payee }
    }))
    const seen = new Map<Home, string[]>(HOMES.map((h) => [h, []]))
    const problems: string[] = []
    for (let round = 0; round < 8; round++) {
      await Promise.all(people.flatMap(({ home, c, payee }) => [
        ['GET', '/api/home'], ['GET', '/api/programs'], ['GET', '/api/passbook?period=all'], ['GET', '/api/goals'], ['GET', '/api/liquidity'],
        ['POST', '/api/actions/preview', { kind: 'payment', purpose: 'spend', payeeId: payee.id, amount: 61_100 + round }],
        ['POST', '/api/ask', { question: `Save for a holiday ${round}` }],
        ['POST', '/api/programs/preview', { kind: 'goal', params: { name: 'Holiday', target: 20_000_000, date: '2027-06-30' } }],
      ].map(async ([method, path, body]) => {
        const r = await c.call(method as string, path as string, body)
        if (r.status === 500) problems.push(`${home} ${method} ${path}: 500 ${r.text.slice(0, 200)}`)
        seen.get(home)!.push(r.text)
        const wrong = foreign(home, r.text)
        if (wrong.length) problems.push(`${home} ${method} ${path} round ${round}: ${[...new Set(wrong)].slice(0, 4).join(' | ')}`)
      })))
    }
    expect(problems).toEqual([])
    for (const h of HOMES) expect(seen.get(h)!.join('\n'), `${h} has money in its own currency`).toMatch(OWN[h])
    expect(homeContextFaults()).toEqual([])
  }, 240_000)
})
