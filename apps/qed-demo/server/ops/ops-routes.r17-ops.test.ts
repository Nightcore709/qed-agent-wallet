/**
 * R17 OPS, the route walk: no operator route is open to a signed-out visitor or to a household (docs/handoff/r17/ops-console.md, "Routes and
 * parts"). Walks EVERY route under /api/ops/ that the dispatcher holds, through the real API on a loopback port of this lane's block.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { routeTable, startApi } from '../api.ts'
import { loadConfig, openDb } from '../core.ts'
import { partById } from '../parts-table.ts'
import { declaredPart } from '../route-parts.ts'
import { opsSettings, rolesOf } from './roles.ts'
import { authenticatorFor, signIn, stepUp } from '../../scripts/lib/passkey-client.ts'

type J = Record<string, any>
const PORT = 15118
const PW = 'a long enough pass phrase for this test'

describe('the operator console\'s routes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-ops-routes-'))
  let api: ReturnType<typeof startApi>
  beforeAll(() => { api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT) })) })
  afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }) })
  const client = () => {
    let cookie = '', csrf = ''
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`http://127.0.0.1:${PORT}${path}`, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-qed-client': 'web', 'x-qed-csrf': csrf } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
      const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0]!
      const json = (await res.json().catch(() => ({}))) as J
      if (typeof json.csrf === 'string') csrf = json.csrf
      return { status: res.status, json }
    }
    return { call, ok: async (m: string, p: string, b?: unknown) => { const r = await call(m, p, b); if (r.status >= 300) throw new Error(`${m} ${p} -> ${r.status} ${JSON.stringify(r.json)}`); return r.json } }
  }
  const OPS = () => routeTable().filter((r) => r.path.startsWith('/api/ops/') || r.path === '/api/ops')
  const concrete = (path: string): string => path.replace(/:[a-zA-Z]+/g, 'opp_x')

  it('every console route needs a session, is the person\'s (never a household role), and belongs to the part ops, declared and confirmed', () => {
    const routes = OPS()
    expect(routes.length).toBeGreaterThanOrEqual(10)
    for (const r of routes) {
      expect(r, `${r.method} ${r.path}`).toMatchObject({ session: true, public: false, least: 'person', part: 'ops' })
      expect(declaredPart(r.method, r.path), `${r.method} ${r.path}`).toBe('ops')
    }
    expect(partById('ops')).toMatchObject({ by: 'gate' })
    // the console can pause a household and never resume one, and has no way to sign in as one or to see its credentials
    expect(routes.filter((r) => /resume|clear|unpause|unfreeze|impersonat|login|passkey|codes?\b/.test(r.path)).map((r) => r.path)).toEqual([])
  })

  it('a signed-out visitor is refused every console route (401), whatever the method', async () => {
    const c = client()
    for (const r of OPS()) {
      const a = await c.call(r.method, concrete(r.path), r.method === 'GET' ? undefined : {})
      expect(a.status, `${r.method} ${r.path}`).toBe(401)
      expect(a.json.error?.code, `${r.method} ${r.path}`).toBe('signed_out')
    }
  })

  it('a household is refused every console route (403), with a fresh passkey step-up or without, in words that say nothing of the console\'s rules', async () => {
    const first = client(), key = authenticatorFor(PORT)
    await first.ok('POST', '/api/auth/signup', { handle: 'household-one', password: PW, displayName: 'Household One' })
    const b = await first.ok('POST', '/api/security/passkeys/begin')
    await first.ok('POST', '/api/security/passkeys/finish', { challengeId: b.challengeId, response: key.create(b.options) })
    const pk = client(); await signIn(pk.ok, key)
    for (const who of [first, pk]) {
      for (const r of OPS()) {
        const a = await who.call(r.method, concrete(r.path), r.method === 'GET' ? undefined : { kind: 'grant-role', target: 'operator:x', why: 'trying the console' })
        expect(a.status, `${r.method} ${r.path}`).toBe(403)
        expect(a.json.error?.code, `${r.method} ${r.path}`).toBe('not_an_operator')
        expect(a.json.error?.message).toBe('This is QED\'s operator console. It is open only to QED\'s operators.')
      }
    }
    await stepUp(pk.ok, key)
    for (const r of OPS()) expect((await pk.call(r.method, concrete(r.path), r.method === 'GET' ? undefined : {})).status, `${r.method} ${r.path} after a step-up`).toBe(403)
  })

  it('a person the owner named as an admin, by the person id they were really given, is still refused until the money mode enrols them and an identity check passes (this build enrols nobody)', async () => {
    // QED_OPS_ADMINS names a person id and the code reads it from the environment at each request: set it to the real id of the person who
    // signed up, so the setting is the one in force. Without the money mode's enrolment (not on claude/r14 yet) nobody stands.
    const c = client(), key = authenticatorFor(PORT)
    const up = await c.ok('POST', '/api/auth/signup', { handle: 'would-be-admin', password: PW, displayName: 'Would Be' })
    expect(up.userId).toMatch(/^usr_/)
    const b = await c.ok('POST', '/api/security/passkeys/begin')
    await c.ok('POST', '/api/security/passkeys/finish', { challengeId: b.challengeId, response: key.create(b.options) })
    const was = process.env.QED_OPS_ADMINS
    process.env.QED_OPS_ADMINS = String(up.userId)
    try {
      // the setting is read as the person's real id (this is what makes the test able to fail: an id the code never matches would pass it)
      expect(opsSettings(process.env).admins).toEqual([up.userId])
      expect(rolesOf(openDb(join(dir, 'qed.db')), opsSettings(process.env), String(up.userId))).toEqual(['admin'])
      for (const r of OPS()) expect((await c.call(r.method, concrete(r.path), r.method === 'GET' ? undefined : {})).status, `${r.method} ${r.path}`).toBe(403)
      // listed by the owner AND named admin, still the console answers 403 with the plain refusal
      const me = await c.call('GET', '/api/ops/me')
      expect(me.json.error?.code).toBe('not_an_operator')
    } finally { if (was === undefined) delete process.env.QED_OPS_ADMINS; else process.env.QED_OPS_ADMINS = was }
  })

  it('operator-assisted recovery is switched off on this installation: the person\'s step answers 409 and starts nothing (O-5)', async () => {
    const c = client()
    const a = await c.call('POST', '/api/auth/recovery/link/assist', { token: 'x'.repeat(43) })
    expect(a.status).toBe(409)
    expect(a.json.error).toMatchObject({ code: 'recovery_off', message: expect.stringMatching(/Only the owner turns it on/) })
  })

  it('no household screen route reaches the console: the parts the session tells a household say nothing of ops', async () => {
    const c = client()
    await c.ok('POST', '/api/auth/signup', { handle: 'household-two', password: PW, displayName: 'Household Two' })
    const s = await c.ok('GET', '/api/session')
    expect(JSON.stringify(s)).not.toMatch(/\/api\/ops|operator console/i)
  })
})
