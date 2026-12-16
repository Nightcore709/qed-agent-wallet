/**
 * ASVS V3.5.3: a GET must not change state. `GET /api/cnhk` used to run the desk's tick (fills of resting orders, ledger rows, holdings) before answering.
 * Now the desk works on its own timer (server/api.ts, one interval, unref'd) and when an order is placed (POST /api/cnhk/order); a read only reads.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { authenticatorFor, signUp } from '../scripts/lib/passkey-client.ts'
import { startApi } from './api.ts'
import { CnhkDesk } from './cn-hk-desk.ts'
import { loadConfig } from './core.ts'
import { freePort } from './r15-review-ports.ts'
import { exampleSetup } from './household.ts' // R17 G-SETUP: set-up takes every field

describe('GET /api/cnhk does not work the desk', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-cnhk-get-'))
  let api: ReturnType<typeof startApi>
  let PORT = 0
  beforeAll(async () => { PORT = await freePort(); api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT), QED_AI_PROVIDER: 'none' })) })
  afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }) })
  it('a GET runs no tick and leaves the money tables as they were; the order POST still works the desk', async () => {
    let cookie = '', csrf = ''
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`http://127.0.0.1:${PORT}${path}`, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-qed-client': 'web', ...(csrf ? { 'x-qed-csrf': csrf } : {}) } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
      const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0]!
      const json = (await res.json().catch(() => ({}))) as Record<string, any>
      if (typeof json.csrf === 'string') csrf = json.csrf
      return { status: res.status, json }
    }
    const ok = async (m: string, p: string, b?: unknown): Promise<Record<string, any>> => { const r = await call(m, p, b); if (r.status >= 300) throw new Error(`${m} ${p} -> ${r.status} ${JSON.stringify(r.json)}`); return r.json }
    await signUp(ok, authenticatorFor(PORT), 'cnhk-get', 'Cnhk Get')
    await ok('POST', '/api/household', exampleSetup())
    const tick = vi.spyOn(CnhkDesk.prototype, 'tick')
    // the tables a fill writes: the ledger's entries, the venue's orders and fills, and the holds
    const tables = (): Record<string, number> => Object.fromEntries(['entries', 'pv_orders', 'pv_fills', 'holds'].map((t) => [t, api.ctx.db.get<{ n: number }>(`SELECT COUNT(*) n FROM ${t}`)!.n]))
    const before = tables()
        for (let i = 0; i < 3; i++) expect((await call('GET', '/api/cnhk')).status).toBe(200)
    expect(tick).not.toHaveBeenCalled()
    expect(tables()).toEqual(before)
    tick.mockRestore()
  })
  it('the desk is worked by its own timer (and by placing an order), and by no GET', () => {
    const src = readFileSync(join(import.meta.dirname, 'api.ts'), 'utf8').replace(/\/\/.*$/gm, '')
    expect(src).toMatch(/const cnhkTimer = setInterval\(\(\) => \{[^\n]*cnhkDesk\(ctx\)\.tick\(\)/)
    expect(src).toMatch(/route\('POST', '\/api\/cnhk\/order'[^\n]*cnhkDesk\(r\.ctx\)\.tick\(\)/)
    for (const m of src.matchAll(/route\('GET'[^\n]*/g)) expect(m[0], 'a GET that works the desk').not.toMatch(/\.tick\(\)/)
  })
})
