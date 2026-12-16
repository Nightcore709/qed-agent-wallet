/**
 * R17 faults lane, at the API.
 *  DF-6: a guardian whose own household is not in rupees answers another household's wallet recovery (co-sign, decline,
 *        withdraw are person-level routes, not a workspace's money); every other wallet route stays closed to such a household.
 *  DF-8 (server half): POST /api/household takes the household's IANA time zone once, as profile.timeZone, validated against the
 *        runtime's zones; nothing changes it afterwards; a household that exists keeps what it has.
 */
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startApi } from './api.ts'
import { loadConfig } from './core.ts'
import { makeKit } from './testkit.ts'
import { getProfile, openHousehold, saveProfile, DEFAULT_OPENING, exampleSetup } from './household.ts'
import { zoneOf } from './household.ts'

type J = Record<string, any>
const PW = 'a long enough pass phrase'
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

describe('R17 faults at the API', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-r17-faults-'))
  const PORT = 20000 + Math.floor(Math.random() * 20000)
  let api: ReturnType<typeof startApi>
  beforeAll(() => { api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT) })) })
  afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }) })

  const GUARDIAN_ROUTES: [string, string][] = [
    ['GET', '/api/vault/guardian/requests'],
    ['POST', '/api/vault/guardian/requests/x/cosign/begin'], ['POST', '/api/vault/guardian/requests/x/cosign'], ['POST', '/api/vault/guardian/requests/x/decline'],
    ['POST', '/api/vault/guardian/requests/x/withdraw/begin'], ['POST', '/api/vault/guardian/requests/x/withdraw'],
  ]
  // every other vault route the server declares, read from the source so that a new one is covered too
  const OTHER_VAULT = [...readFileSync(join(import.meta.dirname, 'api.ts'), 'utf8').matchAll(/^route\('(POST|PUT|PATCH|DELETE)', '(\/api\/vault[^']*)'/gm)]
    .map((m) => [m[1]!, m[2]!.replace(/:\w+/g, 'x')] as [string, string])
    .filter(([, p]) => !p.startsWith('/api/vault/guardian/requests'))

  for (const home of ['GBP', 'USD', 'HKD']) {
    it(`DF-6 (${home}): the guardian answers a recovery: co-sign, decline and withdraw are not refused as rupees only`, async () => {
      const c = clientFor(PORT)
      await c.ok('POST', '/api/auth/signup', { email: `guardian-${home.toLowerCase()}@example.in`, password: PW, displayName: 'Guardian' })
      await c.ok('POST', '/api/household', exampleSetup(home as Parameters<typeof exampleSetup>[0]))
      for (const [m, p] of GUARDIAN_ROUTES) {
        const r = await c.call(m, p, m === 'POST' ? {} : undefined)
        expect([p, r.json.error?.code]).not.toEqual([p, 'rupees_only'])
      }
    }, 30_000)
    it(`DF-6 (${home}): no other wallet route became reachable: each is still refused as rupees only`, async () => {
      expect(OTHER_VAULT.length).toBeGreaterThan(5)
      const c = clientFor(PORT)
      await c.ok('POST', '/api/auth/signup', { email: `closed-${home.toLowerCase()}@example.in`, password: PW, displayName: 'Closed' })
      await c.ok('POST', '/api/household', exampleSetup(home as Parameters<typeof exampleSetup>[0]))
      for (const [m, p] of OTHER_VAULT) {
        const r = await c.call(m, p, {})
        expect([m, p, r.status, r.json.error?.code]).toEqual([m, p, 409, 'rupees_only'])
      }
    }, 60_000)
  }

  it('DF-8: a new household takes its time zone at set-up; an unknown zone is refused; nothing changes it at once afterwards (R17 G-SETUP: only a change that waits out the protection delay)', async () => {
    const c = clientFor(PORT)
    await c.ok('POST', '/api/auth/signup', { email: 'zone-london@example.in', password: PW, displayName: 'London' })
    const bad = await c.call('POST', '/api/household', exampleSetup('GBP', { profile: { timeZone: 'Mars/Olympus' } }))
    expect([bad.status, bad.json.error?.fields?.timeZone ?? bad.json.error?.details?.timeZone]).toEqual([400, expect.stringMatching(/time zone/i)])
    const made = await c.ok('POST', '/api/household', exampleSetup('GBP', { profile: { timeZone: 'Europe/London' } }))
    expect(made.profile.timeZone).toBe('Europe/London')
    // a profile change cannot move it at once: a password session is asked for a passkey, and it is still what was chosen
    const patched = await c.call('PATCH', '/api/profile', { timeZone: 'Asia/Tokyo', income: made.profile.income })
    expect([patched.status, patched.json.error?.code]).toEqual([401, 'stepup_required'])
    expect((await c.ok('GET', '/api/session')).profile.timeZone).toBe('Europe/London')
  }, 30_000)

  it('DF-8: a household that exists keeps what it has: a rupee household set up without a zone counts India\'s days', async () => {
    const c = clientFor(PORT)
    await c.ok('POST', '/api/auth/signup', { email: 'zone-india@example.in', password: PW, displayName: 'India' })
    const made = await c.ok('POST', '/api/household', exampleSetup())
    expect(made.profile.timeZone).toBeUndefined()
    expect(zoneOf(made.profile)).toBe('Asia/Kolkata')
  }, 30_000)
})

describe('DF-8: the zone is written once, below the routes too', () => {
  it('saveProfile refuses a different zone once a household is set up (only a due change writes one: R17 G-SETUP), and accepts the same one', () => {
    const db = makeKit({ user: false }).db
    db.run(`INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES ('u1', 'u1', 'U', 'x', 1)`)
    openHousehold(db, 'u1', DEFAULT_OPENING, { timeZone: 'Europe/London' }, 1)
    expect(getProfile(db, 'u1').timeZone).toBe('Europe/London')
    const fieldsOf = (fn: () => unknown): Record<string, string> => { try { fn() } catch (e) { return (e as { fields?: Record<string, string> }).fields ?? {} } return {} }
    expect(fieldsOf(() => saveProfile(db, 'u1', { timeZone: 'Asia/Tokyo' })).timeZone).toMatch(/changes only after the protection delay/)
    expect(() => saveProfile(db, 'u1', { timeZone: 'Europe/London', income: 1 })).not.toThrow()
    expect(getProfile(db, 'u1').timeZone).toBe('Europe/London')
    // a household made without one is not given one at once either
    db.run(`INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES ('u2', 'u2', 'U', 'x', 1)`)
    openHousehold(db, 'u2', DEFAULT_OPENING, {}, 1)
    expect(fieldsOf(() => saveProfile(db, 'u2', { timeZone: 'Europe/London' })).timeZone).toMatch(/changes only after the protection delay/)
    expect(getProfile(db, 'u2').timeZone).toBeUndefined()
  })
})
