/**
 * R17, ADR-5 amendment A9: "A route that declares no capability id is refused by default." No route of the API is without a part
 * (server/parts-table.r17-access.test.ts fails if one is), so this file makes some: the table's answer is taken away for four
 * routes, as it would be for a route added later and forgotten, and the REAL dispatcher is asked over HTTP. Each is refused before
 * its handler, whoever asks; every other route answers as it did. (Round 2: a route's part is DECLARED, server/route-parts.ts. Three are
 * forgotten here, as a lane that adds a route and does not declare it would; one is declared to a part the table's derivation does not
 * confirm, as a lane that declares the wrong part would.)
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { exampleSetup } from './household.ts' // R17 G-SETUP: set-up takes every field

const FORGOTTEN = new Set(['/api/legal', '/api/judge/october', '/api/auth/password/forgot'])
/** The same four routes with no part: three declare none; `/api/notify/prefs` declares the exchange's part, which the area does not confirm. */
vi.mock('./route-parts.ts', async (original) => {
  const real = await original<typeof import('./route-parts.ts')>()
  return { ...real, declaredPart: (method: string, path: string) => (FORGOTTEN.has(path) ? null : path === '/api/notify/prefs' ? 'fx.exchange' : real.declaredPart(method, path)) }
})

const { authenticatorFor, signUp } = await import('../scripts/lib/passkey-client.ts')
const { permissionsDocument } = await import('../scripts/permissions.ts')
const { routeTable, startApi } = await import('./api.ts')
const { loadConfig } = await import('./core.ts')
const { setPrefs } = await import('./notify.ts')
const { NO_PART } = await import('./parts-table.ts')
const { freePort } = await import('./r15-review-ports.ts')

type J = Record<string, any>
const REFUSAL = JSON.stringify({ error: { code: 'no_part', message: NO_PART.message } })

describe('a route that belongs to no part is refused by the dispatcher', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-no-part-'))
  let api: ReturnType<typeof startApi>
  let PORT = 0
  beforeAll(async () => { PORT = await freePort(); api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT), QED_AI_PROVIDER: 'none' })) })
  afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }) })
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

  it('the route table says so, and the permission document prints it', async () => {
    const without = routeTable().filter((r) => r.part === null).map((r) => `${r.method} ${r.path}`).sort()
    expect(without).toEqual(['GET /api/judge/october', 'GET /api/legal', 'POST /api/auth/password/forgot', 'POST /api/notify/prefs'])
    const doc = await permissionsDocument()
    expect(doc).toContain('| GET | `/api/legal` | yes | viewer | **none: refused** |')
    expect(doc).toContain('| GET | `/api/judge/october` | no | none: public | **none: refused** |')
  })

  it('signed out: a public read and a sign-in route with no part are refused 403 no_part; a route that needs a session still says to sign in first', async () => {
    const c = client()
    const pub = await c.call('GET', '/api/judge/october')
    expect([pub.status, pub.text]).toEqual([403, REFUSAL])
    const forgot = await c.call('POST', '/api/auth/password/forgot', { email: 'someone@example.in' })
    expect([forgot.status, forgot.text]).toEqual([403, REFUSAL])
    expect((await c.call('GET', '/api/legal')).status).toBe(401)
    // the routes beside them, which have their parts, answer as ever
    expect((await c.call('GET', '/api/judge/recorded')).status).not.toBe(403)
    expect((await c.call('GET', '/api/session')).status).toBe(200)
  })

  it('signed in, as the owner of a rupee household: the same routes are refused, after the role check and before the handler; the rest of the API answers', async () => {
    const c = client()
    const made = await signUp(c.ok, authenticatorFor(PORT), 'no-part', 'No Part')
    await c.ok('POST', '/api/household', exampleSetup())
    const legal = await c.call('GET', '/api/legal')
    expect([legal.status, legal.text]).toEqual([403, REFUSAL])
    // a change with a body its handler would accept: refused, and nothing of the handler ran (it writes the settings' row, as the same body does when the function is called)
    const rows = (): number => api.ctx.db.get<{ n: number }>('SELECT COUNT(*) n FROM notify_prefs')!.n
    const body = { quietFrom: '22:00', quietTo: '07:00' }
    const prefs = await c.call('POST', '/api/notify/prefs', body)
    expect([prefs.status, prefs.text]).toEqual([403, REFUSAL])
    expect(rows()).toBe(0)
    setPrefs(api.ctx.db, made.userId, body, Date.now())
    expect(rows()).toBe(1)
    expect((await c.call('GET', '/api/judge/october')).text).toBe(REFUSAL)
    for (const path of ['/api/readiness', '/api/home', '/api/notify', '/api/session']) expect([path, (await c.call('GET', path)).status]).toEqual([path, 200])
  })
})
