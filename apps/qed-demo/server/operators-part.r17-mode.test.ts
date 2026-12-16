/**
 * R17 MODE lane, O1: the parts table's row for the operators says what the routes really answer. Operators exist only in a live installation, so the row is CLOSED in paper and in
 * sandbox with the reason "operators exist only in a live installation", and open in live; each operator route's real answer in each mode matches the row.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { routeTable, startApi } from './api.ts'
import { loadConfig } from './core.ts'
import { gate, partsFor, PARTS, type Household } from './parts-table.ts'
import { ROUTE_PARTS } from './route-parts.ts'
import { authenticatorFor, signIn } from '../scripts/lib/passkey-client.ts'

type J = Record<string, any>
const WHO: Household = { home: () => 'INR', country: () => 'IN', request: false } as unknown as Household
const OPEN = (): { open: true } => ({ open: true })
const operatorRoutes = routeTable().filter((r) => r.path.startsWith('/api/operators'))

describe('the operators rows', () => {
  const permitRoutes = operatorRoutes.filter((r) => r.path.startsWith('/api/operators/permits'))
  const openRoutes = operatorRoutes.filter((r) => !r.path.startsWith('/api/operators/permits'))
  it('two rows: the list and enrolment (every mode), and the permits (live only); every operator route is declared; both are the same for every currency and country', () => {
    expect(operatorRoutes).toHaveLength(4); expect(permitRoutes).toHaveLength(2); expect(openRoutes).toHaveLength(2)
    for (const r of openRoutes) expect(ROUTE_PARTS[`${r.method} ${r.path}`], `${r.method} ${r.path}`).toBe('operators')
    for (const r of permitRoutes) expect(ROUTE_PARTS[`${r.method} ${r.path}`], `${r.method} ${r.path}`).toBe('operators.permits')
    for (const id of ['operators', 'operators.permits']) { const row = PARTS.find((p) => p.id === id)!; expect(row, id).toBeTruthy(); expect(Object.values(row.homes).every((c) => c.open), id).toBe(true) }
  })
  it('the gate: the list and enrolment are open in every mode; the permits are closed in paper and sandbox with the plain reason and open in live', () => {
    for (const mode of ['paper', 'sandbox', 'live'] as const) expect(gate('operators', true, WHO, mode, OPEN), `operators ${mode}`).toBeNull()
    for (const mode of ['paper', 'sandbox'] as const) {
      const g = gate('operators.permits', true, WHO, mode, OPEN)
      expect(g, mode).toMatchObject({ status: 409, code: 'permits_live_only' }); expect(g!.message).toBe('Permits exist only in a live installation.')
    }
    expect(gate('operators.permits', true, WHO, 'live', OPEN)).toBeNull()
  })
  it('the session says the same: partsFor reports operators.permits closed in paper and sandbox with its words, and open in live; operators is open in every mode', () => {
    for (const mode of ['paper', 'sandbox'] as const) expect(partsFor('INR', mode)['operators.permits'], mode).toEqual({ open: false, code: 'permits_live_only', why: 'Permits exist only in a live installation.' })
    for (const mode of ['paper', 'sandbox', 'live'] as const) expect(partsFor('INR', mode).operators, mode).toEqual({ open: true })
    expect(partsFor('INR', 'live')['operators.permits']).toEqual({ open: true })
    // and it is the words the gate and the route give
    expect(gate('operators.permits', true, WHO, 'paper', OPEN)).toMatchObject({ code: 'permits_live_only', message: 'Permits exist only in a live installation.' })
  })
  it('the real answer of each route, in each mode, is its row\'s: permits 409 permits_live_only in paper and sandbox; the list and enrolment never say so and answer for the person (403: not listed, not an operator)', async () => {
    for (const mode of ['paper', 'sandbox'] as const) {
      const dir = mkdtempSync(join(tmpdir(), `qed-operators-part-${mode}-`)); const port = 20000 + Math.floor(Math.random() * 20000)
      const api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(port), QED_MONEY_MODE: mode }))
      try {
        let cookie = '', csrf = ''
        const call = async (method: string, path: string, body?: unknown) => {
          const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-qed-client': 'web', 'x-qed-csrf': csrf } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
          const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0]!
          const json = (await res.json().catch(() => ({}))) as J; if (typeof json.csrf === 'string') csrf = json.csrf
          return { status: res.status, json }
        }
        const ok = async (m: string, p: string, b?: unknown): Promise<J> => { const r = await call(m, p, b); if (r.status >= 300) throw new Error(`${m} ${p} -> ${r.status} ${JSON.stringify(r.json)}`); return r.json }
        const key = authenticatorFor(port)
        await ok('POST', '/api/auth/signup', { handle: 'row-check', password: 'a long enough pass phrase for this test', displayName: 'r' })
        const b = await ok('POST', '/api/security/passkeys/begin'); await ok('POST', '/api/security/passkeys/finish', { challengeId: b.challengeId, response: key.create(b.options) })
        cookie = ''; await signIn(ok, key)
        const told = (await call('GET', '/api/session')).json
        for (const r of permitRoutes) { const a = await call(r.method, r.path.replace(/:[a-zA-Z]+/g, 'kyc-provider'), {}); expect(a.status, `${mode} ${r.path}`).toBe(409); expect(a.json.error?.code, `${mode} ${r.path}`).toBe('permits_live_only'); expect(told.features?.parts?.closed?.['operators.permits'], `the session in ${mode}`).toBe(a.json.error?.code); expect(told.features?.parts?.words?.[a.json.error?.code], `the session's words in ${mode}`).toBe(a.json.error?.message) }
        const list = await call('GET', '/api/operators'); expect([list.status, list.json.error?.code], mode).toEqual([403, 'not_an_operator'])
        await ok('POST', '/api/auth/passkey/stepup/begin').then(async (s) => ok('POST', '/api/auth/passkey/stepup/finish', { challengeId: s.challengeId, response: key.get(s.options) }))
        const enrol = await call('POST', '/api/operators/enrol', {}); expect([enrol.status, enrol.json.error?.code], mode).toEqual([403, 'not_a_listed_operator'])
      } finally { api.close(); rmSync(dir, { recursive: true, force: true }) }
    }
  })
})
