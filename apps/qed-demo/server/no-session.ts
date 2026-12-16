/**
 * The COMPLETE list of routes that need no session (R17, ADR-3 amendment A3). The earlier claim, "a fixed list of a few", was false: sign-up, sign-in and
 * recovery (about 25), the judge page's six, the adviser's token routes, the developer outbox, and the handlers that sit BEFORE the route table (the
 * security-policy report, the probes) all need none. So the list is not written by hand:
 *
 *   - every route of the dispatcher's own table whose `session` is false (`routeTable()` in server/api.ts), plus
 *   - the handlers startApi runs before the table, derived from startApi's own source (handlersBeforeTheTable), plus
 *   - the static pages (every GET or HEAD outside /api/), and
 *   - each webhook path family `/hooks/<provider>` of the hook registry (verified by the provider's signature, not a session).
 *
 * `server/no-session-routes.json` is that list, committed. server/no-session.test.ts regenerates it and fails when it differs: a new route that needs no
 * session cannot be added without this file changing in the same commit, in front of a reviewer. `npm run no-session:gen` rewrites it.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { HOOKS } from './adapters/hook-registry.generated.ts'
import { routeTable } from './api.ts'

export interface NoSessionRoute { method: string; path: string; how: 'route-table' | 'before-the-table' | 'static' | 'webhook'; protection: string }

/**
 * What startApi answers before the route table, DERIVED from startApi's own source (review round 2): every `url.pathname === <literal or constant>` between the start of
 * the request handler and the route lookup, and the probes' own set. Nothing here is written by hand but the words of each protection and the one path that
 * checks a session inside (`CHECKED_INSIDE`); a handler added to startApi appears in the list by itself, with no protection text, and the test fails until it has one.
 */
export const CHECKED_INSIDE: ReadonlySet<string> = new Set(['/api/events'])
export const PROTECTION: Readonly<Record<string, string>> = {
  '/api/csp-report': 'a browser\'s own report: size-limited, rate limited per address, writes only the refusal log',
  '/api/health': 'the platform probe; under a public origin it says only whether the engine runs',
  '/api/live': 'the platform probe: the process answers',
  '/api/ready': 'the platform probe; under a public origin it carries no detail',
}
const APP_SERVER = dirname(fileURLToPath(import.meta.url))
export function handlersBeforeTheTable(src: string = readFileSync(join(APP_SERVER, 'api.ts'), 'utf8')): { method: string; path: string; session: 'none' | 'checked-inside' }[] {
  const start = src.slice(src.indexOf('export function startApi('))
  const region = start.slice(start.indexOf('const server = serve('), start.indexOf('let match: RegExpExecArray | null = null'))
  const found = new Map<string, string>()
  for (const m of region.matchAll(/(?:method === '(\w+)' && )?url\.pathname === '([^']+)'(?: && method === '(\w+)')?/g)) found.set(m[2]!, m[1] ?? m[3] ?? 'GET')
  for (const m of region.matchAll(/url\.pathname === ([A-Z_]+)(?: && method === '(\w+)')?/g)) { const v = new RegExp(`const ${m[1]} = '([^']+)'`).exec(src); if (!v) throw new Error(`cannot resolve ${m[1]}`); found.set(v[1]!, m[2] ?? 'GET') }
  for (const p of /const PROBES = new Set\(\[([^\]]+)\]\)/.exec(src)![1]!.split(',').map((x) => x.trim().replace(/'/g, ''))) if (!found.has(p)) found.set(p, 'GET')
  return [...found].map(([path, method]) => ({ method, path, session: CHECKED_INSIDE.has(path) ? 'checked-inside' as const : 'none' as const }))
}

export function noSessionRoutes(): NoSessionRoute[] {
  const out: NoSessionRoute[] = []
  for (const r of routeTable()) if (!r.session) out.push({ method: r.method, path: r.path, how: 'route-table', protection: r.public ? 'public: committed files only, rate limited per address' : 'rate limits, uniform answers and the interface\'s own header; see docs/PERMISSIONS.md' })
  for (const b of handlersBeforeTheTable()) if (b.session === 'none') out.push({ method: b.method, path: b.path, how: 'before-the-table', protection: PROTECTION[b.path] ?? 'NOT CLASSIFIED: say how this handler is protected (server/no-session.ts PROTECTION)' })
  out.push({ method: 'GET', path: '/*', how: 'static', protection: 'the built interface and its files only (GET and HEAD outside /api/); no data' })
  for (const p of Object.keys(HOOKS).sort()) out.push({ method: 'POST', path: `/hooks/${p}`, how: 'webhook', protection: `${HOOKS[p]!.scheme}; a secret per mode; raw body; an event id seen before changes nothing; its own rate limit` })
  return out.sort((a, b) => (a.how + a.path + a.method).localeCompare(b.how + b.path + b.method))
}
