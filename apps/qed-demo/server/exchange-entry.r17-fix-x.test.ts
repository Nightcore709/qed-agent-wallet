/**
 * R17 FIX-X (11 Dec): the exchange's desk entry for every home, on a read of its own.
 *
 * PARITY found the conflict: docs/handoff/r17/exchange-interface.md had a home other than the rupee read the desk entry from
 * GET /api/money, but the parts table closes that read to every such home (row money.read, 409 rupees_only). So My accounts drew
 * the desk for the rupee home alone. The entry is now GET /api/fx/exchange, in the exchange's own part (fx.exchange: open to every
 * home, offered in India only), and the money read stays closed to every home but the rupee, in its written words.
 *
 *   npx vitest run server/exchange-entry.r17-fix-x.test.ts --maxWorkers=1
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startApi } from './api.ts'
import { loadConfig } from './core.ts'
import { answerOf, partById } from './parts-table.ts'
import { type Currency, PAPER_CURRENCIES } from '../shared/currency.ts'
import { exampleSetup } from './household.ts' // R17 G-SETUP: set-up takes every field

type J = Record<string, any>
const PW = 'a long enough pass phrase for this test'
const SEVEN: Currency[] = ['USD', 'GBP', 'EUR', 'HKD', 'CNH', 'AED', 'SGD']

function clientFor(port: number) {
  const jar = new Map<string, string>()
  let csrf = ''
  const call = async (method: string, path: string, body?: unknown) => {
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-qed-client': 'web', 'x-qed-csrf': csrf } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
    for (const set of res.headers.getSetCookie()) { const [pair, ...attrs] = set.split(';'); const [k, ...v] = pair!.split('='); if (attrs.some((a) => a.trim() === 'Max-Age=0')) jar.delete(k!); else jar.set(k!, v.join('=')) }
    const json = (await res.json().catch(() => ({}))) as J
    if (typeof json.csrf === 'string') csrf = json.csrf
    return { status: res.status, json }
  }
  return { call, ok: async (m: string, p: string, b?: unknown) => { const r = await call(m, p, b); if (r.status >= 300) throw new Error(`${m} ${p} -> ${r.status} ${JSON.stringify(r.json)}`); return r.json } }
}

describe('the exchange\'s desk entry, over HTTP, for every home (FIX-X)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-fix-x-'))
  const PORT = 20000 + Math.floor(Math.random() * 20000)
  let api: ReturnType<typeof startApi>
  beforeAll(() => { api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT) })) })
  afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }) })
  async function household(name: string, profile: J) {
    const c = clientFor(PORT)
    await c.ok('POST', '/api/auth/signup', { email: `${name}@example.in`, password: PW, displayName: name })
    await c.ok('POST', '/api/household', exampleSetup(profile.homeCurrency ?? 'INR', { profile }))
    return c
  }

  it('each of the seven other homes reads its own entry; the money read stays closed to it, in its written words', async () => {
    for (const home of SEVEN) {
      const c = await household(`fx-entry-${home.toLowerCase()}`, { homeCurrency: home })
      const r = await c.call('GET', '/api/fx/exchange')
      expect([home, r.status]).toEqual([home, 200])
      const e = r.json.exchange as J
      expect([home, e.home]).toEqual([home, home])
      // one row for every other currency the paper bank holds; a new household holds none of them, so none is offered to sell
      expect(e.pairs.map((p: J) => p.other)).toEqual(PAPER_CURRENCIES.filter((c) => c !== home))
      for (const p of e.pairs) expect([home, p.other, p.freeText]).toEqual([home, p.other, null])
      for (const p of e.pairs) expect([home, p.other, p.closed === null || (typeof p.closed === 'string' && p.closed.length > 20)]).toEqual([home, p.other, true])
      // the fee in the home's own money, never in rupees
      expect(e.feeText).toMatch(new RegExp(`^${home}\\s`))
      // the read opened nothing else: the money read is still refused, with the row's own code and words
      const m = await c.call('GET', '/api/money')
      const closed = answerOf(partById('money.read')!, home)
      expect(closed.open).toBe(false)
      expect([home, m.status, m.json.error?.code, m.json.error?.message]).toEqual([home, 409, 'rupees_only', closed.open ? null : closed.why])
    }
  }, 60_000)

  it('a rupee home keeps its desk entry on the money read; its exchange entry is empty', async () => {
    const c = await household('fx-entry-inr', {})
    expect(await c.ok('GET', '/api/fx/exchange')).toEqual({ exchange: null })
    const m = await c.ok('GET', '/api/money')
    expect(m.desk).toMatchObject({ feeText: expect.stringMatching(/^₹/) })
    expect(m.references.length).toBeGreaterThan(0)
    expect('exchange' in m).toBe(false) // the exchange's entry has one home: its own read
  }, 30_000)

  it('a household outside India is refused the entry by country, as the desk\'s quote is', async () => {
    const c = await household('fx-entry-us', { homeCurrency: 'USD', jurisdiction: 'US', timeZone: 'America/New_York' })
    const r = await c.call('GET', '/api/fx/exchange')
    expect([r.status, r.json.error?.code]).toEqual([403, 'not_offered_here'])
    const q = await c.call('POST', '/api/fx/quote', { sell: 'USD', buy: 'EUR', fixed: 'sell', amount: '10.00' })
    expect([q.status, q.json.error?.code]).toEqual([403, 'not_offered_here'])
  }, 30_000)
})
