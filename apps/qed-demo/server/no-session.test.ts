/**
 * The routes that need no session (ADR-3 amendment A3): the list is generated from the dispatcher, committed, and this test fails when the two differ.
 * It also reads startApi's own source so that a handler added BEFORE the route table cannot slip past the list, and holds `/hooks/` to one place.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { renderNoSession } from '../scripts/no-session-routes.ts'
import { handlersBeforeTheTable, noSessionRoutes, PROTECTION } from './no-session.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const API = readFileSync(join(HERE, 'api.ts'), 'utf8')
const startApi = API.slice(API.indexOf('export function startApi('))
const before = startApi.slice(startApi.indexOf('const server = serve('), startApi.indexOf('let match: RegExpExecArray | null = null'))

describe('the routes that need no session', () => {
  it('the committed list is the one generated from the dispatcher (a change must be reviewed: run `npm run no-session:gen`)', () => {
    expect(readFileSync(join(HERE, 'no-session-routes.json'), 'utf8')).toBe(renderNoSession())
  })
  it('lists every route-table route without a session, the handlers before the table, the static pages and each webhook family', () => {
    const l = noSessionRoutes()
    const how = (h: string) => l.filter((r) => r.how === h)
    expect(how('route-table').length).toBeGreaterThanOrEqual(25) // sign-up, sign-in and recovery (about 25), the judge page's six, the adviser's token routes, the developer outbox
    expect(how('before-the-table').map((r) => `${r.method} ${r.path}`).sort()).toEqual(['GET /api/health', 'GET /api/live', 'GET /api/ready', 'POST /api/csp-report'])
    expect(how('static')).toHaveLength(1)
    expect(how('webhook').map((r) => r.path)).toEqual(expect.arrayContaining(['/hooks/postmark']))
    expect(new Set(l.map((r) => `${r.method} ${r.path}`)).size).toBe(l.length)
    for (const r of l) expect(r.protection.length, `${r.method} ${r.path}`).toBeGreaterThan(10)
  })
  it('a route that needs no session and is added anywhere changes the generated list (so the committed file must change with it)', () => {
    const now = noSessionRoutes()
    const grown = [...now, { method: 'POST', path: '/api/new-open-route', how: 'route-table' as const, protection: 'x' }]
    expect(JSON.stringify(grown)).not.toBe(JSON.stringify(now))
  })
  it('the handlers before the table are DERIVED from startApi\'s source, each has a protection text, and a new one appears by itself', () => {
    const d = handlersBeforeTheTable()
    expect(d.map((x) => x.path).sort()).toEqual(['/api/csp-report', '/api/events', '/api/health', '/api/live', '/api/ready'])
    for (const h of d.filter((x) => x.session === 'none')) expect(PROTECTION[h.path], h.path).toBeTruthy()
    const grown = API.replace("if (method === 'GET' && url.pathname === '/api/live')", "if (method === 'GET' && url.pathname === '/api/new-open-thing') return send(res, 200, {})\n        if (method === 'GET' && url.pathname === '/api/live')")
    expect(handlersBeforeTheTable(grown).map((x) => x.path)).toContain('/api/new-open-thing')
    expect(noSessionRoutes().every((r) => !/NOT CLASSIFIED/.test(r.protection))).toBe(true)
  })
  it('the startsWith tests before the table are exactly the ones this list accounts for (/api/, /hooks/, 127.0.0.1)', () => {
    const forms = [...before.matchAll(/url\.pathname\.startsWith\('([^']+)'\)/g)].map((m) => m[1]!)
    expect([...new Set(forms)].sort()).toEqual(['/api/', '/hooks/'])
  })
  it('`/hooks/` is dispatched in ONE place, after the host checks and before the rule that refuses non-GET requests outside /api/', () => {
    expect([...API.matchAll(/startsWith\('\/hooks\/'\)/g)]).toHaveLength(1)
    const at = before.indexOf("startsWith('/hooks/')")
    expect(at).toBeGreaterThan(before.indexOf("code: 'wrong_host'"))
    expect(at).toBeGreaterThan(before.indexOf("code: 'proxied_local'"))
    expect(at).toBeGreaterThan(before.indexOf("code: 'draining'"))
    expect(at).toBeLessThan(before.indexOf("if (!url.pathname.startsWith('/api/'))"))
    expect(at).toBeLessThan(before.indexOf("code: 'method'"))
  })
})
