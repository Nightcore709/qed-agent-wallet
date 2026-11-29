/**
 * R15-FA-12: netting posts rupee paise to each participant's bank, so every participant must be a rupee household.
 * (1) At the API: a workspace whose home currency is not the rupee is refused every netting route (RUPEE_ONLY in api.ts),
 * so it can neither propose, agree, pay nor settle. (2) Inside netting itself (netting.ts), so the module does not depend
 * on the route rule: a claim, a cycle, an agreement, a payment and a settlement that name a non-rupee workspace are refused
 * with the plain reason before anything is prepared. SYNTHETIC inputs only.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startApi } from './api.ts'
import { loadConfig } from './core.ts'
import { agreeCycle, answerClaim, preparePayment, proposeClaim, proposeCycle, settleIfReady } from './netting.ts'
import { makeKit } from './testkit.ts'
import { openHousehold, DEFAULT_OPENING } from './household.ts'

type J = Record<string, any>
const PW = 'a long enough pass phrase'

function clientFor(port: number) {
  const jar = new Map<string, string>()
  let csrf = ''
  const call = async (method: string, path: string, body?: unknown) => {
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-qed-client': 'web', 'x-qed-csrf': csrf } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
    for (const set of res.headers.getSetCookie()) { const [pair, ...attrs] = set.split(';'); const [k, ...v] = pair!.split('='); if (attrs.some((a) => a.trim() === 'Max-Age=0')) jar.delete(k!); else jar.set(k!, v.join('=')) }
    const json = (await res.json().catch(() => ({}))) as J
    if (typeof json.csrf === 'string') csrf = json.csrf
    return { status: res.status, json }
  }
  return { call, ok: async (m: string, p: string, b?: unknown) => { const r = await call(m, p, b); if (r.status >= 300) throw new Error(`${m} ${p} -> ${r.status} ${JSON.stringify(r.json)}`); return r.json } }
}

const ROUTES: [string, string][] = [
  ['GET', '/api/desk/netting'], ['POST', '/api/desk/netting/claims'], ['POST', '/api/desk/netting/claims/ncl_x/agree'], ['POST', '/api/desk/netting/claims/ncl_x/decline'],
  ['POST', '/api/desk/netting/claims/ncl_x/withdraw'], ['POST', '/api/desk/netting/cycles'], ['POST', '/api/desk/netting/cycles/ncy_x/agree'], ['POST', '/api/desk/netting/cycles/ncy_x/cancel'],
  ['POST', '/api/desk/netting/cycles/ncy_x/pay'], ['POST', '/api/desk/netting/cycles/ncy_x/settle'],
]

describe('R15-FA-12 (1): at the API, a non-rupee workspace is refused every netting route', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-netting-home-'))
  const PORT = 20000 + Math.floor(Math.random() * 20000)
  let api: ReturnType<typeof startApi>
  beforeAll(() => { api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT) })) })
  afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }) })

  it('each route answers rupees_only, and nothing is written', async () => {
    const c = clientFor(PORT)
    await c.ok('POST', '/api/auth/signup', { email: 'gbp-netting@example.in', password: PW, displayName: 'GBP Household' })
    await c.ok('POST', '/api/household', { profile: { homeCurrency: 'GBP' } })
    for (const [m, p] of ROUTES) {
      const r = await c.call(m, p, m === 'POST' ? { counterparty: 'x', direction: 'owed-to-me', amountPaise: 100_000, memo: 'x', counterparties: ['x'], fingerprint: 'x' } : undefined)
      expect([p, r.status, r.json.error?.code]).toEqual([p, 409, 'rupees_only'])
    }
  }, 30_000)
})

describe('R15-FA-12 (2): netting itself refuses a non-rupee participant before preparing anything', () => {
  const who = { personId: 'p', role: 'owner' as const }
  function two() {
    const k = makeKit({ start: Date.parse('2026-11-28T06:00:00Z') })
    k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', 'usr_gbp', 'gbp', 'GBP Household', 'x', k.clock.now())
    openHousehold(k.db, 'usr_gbp', DEFAULT_OPENING, { homeCurrency: 'GBP' }, k.clock.now())
    return k
  }
  const counts = (k: ReturnType<typeof two>) => ['netting_claims', 'netting_cycles', 'approvals', 'entries'].map((t) => k.db.all(`SELECT 1 FROM ${t}`).length)
  it('a claim against a non-rupee workspace, or by one, is refused with the reason, and nothing is recorded', () => {
    const k = two()
    const before = counts(k)
    expect(() => proposeClaim(k.db, k.userId, who, { counterparty: 'gbp', direction: 'owed-to-me', amountPaise: 100_000, memo: 'x' }, k.clock.now())).toThrow(/rupees only/)
    expect(() => proposeClaim(k.db, 'usr_gbp', who, { counterparty: 'tester', direction: 'owed-to-me', amountPaise: 100_000, memo: 'x' }, k.clock.now())).toThrow(/rupees only/)
    expect(counts(k)).toEqual(before)
  })
  it('a cycle, an answer, an agreement, a payment and a settlement in a non-rupee workspace are refused', () => {
    const k = two()
    for (const f of [
      () => proposeCycle(k.db, k.userId, who, ['gbp'], k.clock.now()),
      () => proposeCycle(k.db, 'usr_gbp', who, ['tester'], k.clock.now()),
      () => answerClaim(k.db, 'usr_gbp', who, 'ncl_x', true, k.clock.now()),
      () => agreeCycle(k.db, 'usr_gbp', who, 'ncy_x', 'x', k.clock.now()),
      () => preparePayment(k.db, 'usr_gbp', who, 'ncy_x', k.clock.now()),
      () => settleIfReady(k.db, 'usr_gbp', 'ncy_x', k.clock.now()),
    ]) expect(f).toThrow(/rupees only/)
  })
})
