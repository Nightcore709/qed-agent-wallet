/**
 * R17 G-WORDS (rounds-14dec-t; CLAIMS-G's findings at S 4483acea): words a person reads must be true.
 *
 *   1. The haircut notice's "counted before" is what the household saw before 14 Dec 2026: FBIL's recorded rate then in force, less the
 *      single 10%; "lower" is that figure less what it counts now. Worked by hand (USD 1,000.00 = 100,000 cents; EUR 500.00 = 50,000):
 *        before  USD 100,000 x 93.3558 = 9,335,580 paise, less 10% = 8,402,022 (Rs 84,020.22)
 *                EUR  50,000 x 102.4994 = 5,124,970 paise, less 10% = 4,612,473 (Rs 46,124.73)
 *        now     USD 100,000 x 1006385/10880 = 9,249,862.13, down 9,249,862; less 12% = 8,139,878.56, down 8,139,878 (Rs 81,398.78)
 *                EUR  50,000 x 100.6385 = 5,031,925 paise; less 21% = 3,975,220.75, down 3,975,220 (Rs 39,752.20)
 *        lower   USD 8,402,022 - 8,139,878 = 262,144 (Rs 2,621.44); EUR 4,612,473 - 3,975,220 = 637,253; together 899,397 (Rs 8,993.97)
 *      S said USD "counted Rs 83,248.75" and "Rs 1,849.97 lower": the European Central Bank's rate less 10%, a figure nobody was shown.
 *   2. The set notice says how the one set is chosen (a complete fresh day, or the recorded day), never that one dated file prices
 *      everything; the six derived currencies are priced by the same rule from the set's dollar, so their rupee values move with it; and
 *      the dinar's allowance is the dollar's figure, not one measured for the dinar.
 *   3. Nothing tells a person that QED's operator "has been told": an incident row alerts no one.
 *   4. GET /api/incidents gives a signed-in person the plain fields only; the operator's detail (with its commands) stays in the record.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startApi } from './api.ts'
import { loadConfig } from './core.ts'
import { ensureCurrencyAccounts } from './fx.ts'
import { incidentsView, openIncident, OPERATOR_FAULT_WORDS } from './incidents.ts'
import { post } from './ledger.ts'
import { announceRateChanges, HAIRCUT_NOTICE, SET_NOTICE, setWords } from './rate-announcements.ts'
import { makeKit } from './testkit.ts'
import { readFileSync } from 'node:fs'

type Kit = ReturnType<typeof makeKit>
const BEFORE = Date.parse('2026-12-01T05:00:00Z'), NOW = Date.parse('2026-12-14T14:30:00Z')
let n = 0
const hold = (k: Kit, c: 'USD' | 'EUR' | 'BHD', minor: bigint): void => {
  ensureCurrencyAccounts(k.db, k.userId, c)
  post(k.db, { userId: k.userId, ts: k.clock.now(), kind: 'test', ref: `gw:${n++}`, memo: 'a balance for the test', lines: [{ account: `bank:${c}`, amount: minor }, { account: `fx:${c}`, amount: -minor }] })
}
const body = (k: Kit, kind: string): string => String(k.db.get<{ body: string }>('SELECT body FROM notices WHERE user_id = ? AND kind = ?', k.userId, kind)?.body ?? '')

describe('1. the haircut notice states what the household saw before 14 Dec (FBIL then, less 10%) and the true difference', () => {
  it('USD 1,000.00: counted Rs 84,020.22, counts Rs 81,398.78; Rs 2,621.44 lower', () => {
    const k = makeKit({ start: BEFORE }); hold(k, 'USD', 100_000n); k.clock.set(NOW)
    announceRateChanges(k.db, k.userId, NOW)
    const b = body(k, HAIRCUT_NOTICE)
    expect(b).toContain('USD 1,000.00 counted ₹84,020.22 and counts ₹81,398.78 now')
    expect(b).toContain('₹2,621.44 lower')
    expect(b).not.toContain('₹83,248.75'); expect(b).not.toContain('₹1,849.97')
  })
  it('USD 1,000.00 and EUR 500.00: Rs 8,993.97 lower together', () => {
    const k = makeKit({ start: BEFORE }); hold(k, 'USD', 100_000n); hold(k, 'EUR', 50_000n); k.clock.set(NOW)
    announceRateChanges(k.db, k.userId, NOW)
    const b = body(k, HAIRCUT_NOTICE)
    expect(b).toContain('EUR 500.00 counted ₹46,124.73 and counts ₹39,752.20 now')
    expect(b).toContain('₹8,993.97 lower')
  })
})

describe('2. the notices say how the set is chosen, what moved, and whose measure the dinar takes', () => {
  it('the set notice never says one dated file prices everything: it says how the one set is chosen', () => {
    const w = setWords()
    expect(w).not.toMatch(/reference rates of 9 Dec 2026\./)
    expect(w).toMatch(/9 Dec 2026/) // the recorded day is still named, as the fallback
    expect(w).toMatch(/never a mix of days/)
  })
  it('the six derived currencies are not "priced as before": their rupee values move with the set\'s dollar', () => {
    const w = setWords()
    expect(w).not.toMatch(/priced as before/)
    expect(w).toMatch(/same rule as before/)
    expect(w).toMatch(/their values change with it/)
  })
  it('a dinar holder is told the dinar takes the dollar\'s measured figure, not one "measured for that currency"', () => {
    const k = makeKit({ start: BEFORE }); hold(k, 'BHD', 100_000n); k.clock.set(NOW)
    announceRateChanges(k.db, k.userId, NOW)
    const b = body(k, HAIRCUT_NOTICE)
    expect(b).not.toMatch(/measured for that currency/)
    expect(b).toMatch(/12% for Bahraini dinars \(the US dollar's figure: the dinar is fixed to the dollar\)/)
    expect(body(k, SET_NOTICE)).not.toMatch(/priced as before/)
  })
})

describe('3. nothing tells a person that QED\'s operator "has been told"', () => {
  it('the operator-fault words, the wallet refusal and the incident titles a person can read say only what is true', () => {
    expect(OPERATOR_FAULT_WORDS).not.toMatch(/been told/)
    expect(OPERATOR_FAULT_WORDS).toMatch(/Nothing was saved\./)
    expect(OPERATOR_FAULT_WORDS).toMatch(/QED has recorded the fault\. Please try again later\./)
    for (const f of ['incidents.ts', 'incident-watch.ts', 'execute.ts', 'rail.ts']) {
      expect(readFileSync(join(import.meta.dirname, f), 'utf8'), f).not.toMatch(/been told/)
    }
  })
})

describe('4. GET /api/incidents: a signed-in person gets the plain fields; the operator\'s detail stays in the record', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-g-words-'))
  const PORT = 17021
  let api: ReturnType<typeof startApi>
  beforeAll(() => { api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT) })) })
  afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }) })
  let cookie = '', csrf = ''
  const call = async (method: string, path: string, b?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${PORT}${path}`, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-qed-client': 'web', 'x-qed-csrf': csrf } : {}) }, body: b === undefined ? undefined : JSON.stringify(b) })
    const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0]!
    const json = (await res.json().catch(() => ({}))) as Record<string, any>
    if (typeof json.csrf === 'string') csrf = json.csrf
    return { status: res.status, json }
  }
  it('no events, no detail, no command; the title, times, what it affected and how it ended are there', async () => {
    expect((await call('POST', '/api/auth/signup', { handle: 'gwords', password: 'a long enough pass phrase', displayName: 'Test Words' })).status).toBe(200)
    const db = api.ctx.db, t = Date.now()
    const detail = 'The store holds books from before the register and the cut-over is not recorded. Run `node server/main.ts migrate` (it records the cut-over and the opening baseline once).'
    openIncident(db, t - 1000, { key: 'gw-open', source: 'engine', title: 'QED cannot save changes to money until its operator completes an update', detail, affected: { failedRequests: 1 } })
    openIncident(db, t - 900, { key: 'gw-done', source: 'api', title: 'A fault that ended', detail })
    db.run('UPDATE incidents SET resolved_at = ?, resolution = ? WHERE key = ?', t - 500, 'It ended.', 'gw-done')
    const r = await call('GET', '/api/incidents')
    expect(r.status).toBe(200)
    const open = r.json.open.find((i: { key: string }) => i.key === 'gw-open'), done = r.json.recent.find((i: { key: string }) => i.key === 'gw-done')
    expect(open).toMatchObject({ title: 'QED cannot save changes to money until its operator completes an update', openedAt: t - 1000, resolvedAt: null, affected: { failedRequests: 1 } })
    expect(done).toMatchObject({ title: 'A fault that ended', resolvedAt: t - 500, resolution: 'It ended.' })
    const sent = JSON.stringify(r.json)
    expect(sent).not.toMatch(/node server|migrate|server\/main\.ts|cut-over is not recorded/)
    expect(open.events).toBeUndefined(); expect(open.detail).toBeUndefined()
    // the operator's detail is kept in the record
    expect(incidentsView(db).open.find((i) => i.key === 'gw-open')!.events[0]!.detail).toBe(detail)
  })
})
