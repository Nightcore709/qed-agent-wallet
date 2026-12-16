/**
 * R17 security lane, round 2: tests for ASVS 5.0 rows the first round downgraded as "met in code, missing a test".
 * V1.2.2 V1.2.3 V1.2.9 V1.3.5 V1.3.6 V3.2.1 V3.5.3 V3.7.1 V3.7.2 V6.1.1 V6.1.3 V6.3.2 V7.3.2 V7.4.4 V7.6.2 V11.4.2 V11.5.1 V13.2.4
 * V13.4.1 V13.4.3 V13.4.4 V13.4.5 V14.2.1 V14.2.2 V15.1.2 V15.2.3 V15.3.2 V15.3.7 V16.2.2 V16.2.3.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { request } from 'node:http'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { routeTable, startApi } from './api.ts'
import { ABSOLUTE_MS, hashPassword, login, register, sessionFor } from './auth.ts'
import { loadConfig, openDb } from './core.ts'
import { formatLine } from './log.ts'
import { wordRe } from './conversation.ts'
import { httpsOnly } from '../src/lib/core.ts'

const app = join(import.meta.dirname, '..')
const SKIP = new Set(['node_modules', 'vendor', 'out', 'cache', 'dist', 'evidence', 'third-party-source', 'docs', 'data', 'sbom'])
function src(dirs: string[]): { file: string; text: string }[] {
  const out: { file: string; text: string }[] = []
  const walk = (d: string): void => {
    for (const n of readdirSync(d)) {
      const p = join(d, n), st = statSync(p)
      if (st.isDirectory()) { if (!SKIP.has(n)) walk(p) } else if (/\.(ts|tsx)$/.test(n) && !/\.(test|spec)\.|fixture|fake\./.test(n)) out.push({ file: relative(app, p), text: readFileSync(p, 'utf8') })
    }
  }
  for (const d of dirs) walk(join(app, d))
  return out
}
const code = (t: string): string => t.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).split('\n').map((l) => l.replace(/^\s*\/\/.*$/, '')).join('\n')
const hits = (files: { file: string; text: string }[], re: RegExp): string[] => files.flatMap((f) => code(f.text).split('\n').flatMap((l, i) => (re.test(l) ? [`${f.file}:${i + 1}`] : [])))
const server = src(['server', 'shared', 'chain/rail']), ui = src(['src'])
const T0 = Date.UTC(2026, 11, 11, 3, 0), META = { ip: '127.0.0.1', ua: 'test' }

describe('V1.2.2: links are built from encoded parts, and only https is drawn as a link', () => {
  it('httpsOnly keeps https addresses and drops javascript:, data:, http: and anything that is not an address', () => {
    expect(httpsOnly('https://example.com/a?b=1')).toBeDefined()
    for (const bad of ['javascript:alert(1)', 'data:text/html,<script>', 'http://example.com', '//example.com', 'vbscript:x', 42, null, undefined, ' javascript:alert(1)']) expect(httpsOnly(bad), String(bad)).toBeUndefined()
  })
  it('an id put into a path by the server is always encodeURIComponent-ed', () => {
    const rail = readFileSync(join(app, 'server/rail.ts'), 'utf8')
    for (const m of rail.matchAll(/\$\{railBase\(\)\}[^`]*\$\{(?!ws\b|railBase)([^}]+)\}/g)) expect(m[1], m[0]).toMatch(/encodeURIComponent|path/)
  })
})

describe('V1.2.3: JSON is made by JSON.stringify and never by pasting text together', () => {
  it('no string in the server or the wallet service builds a JSON object with a value pasted in', () => {
    expect(hits(server, /[`'"]\{\s*\\?"\w+\\?"\s*:\s*\\?"?\$\{/)).toEqual([])
  })
})

describe('V1.2.9: no pattern is built from text a person wrote without escaping it', () => {
  it('every new RegExp( is in a file reviewed here (a new one fails until it is read)', () => {
    const reviewed = new Set(['server/pg-schema.ts' /* PG lane: builds its pattern from column names read from QED's own schema files, [a-z_]+ identifiers, never from text a person wrote */, 'server/risk/ask-data.ts' /* R17 RISK, at merge: knownRe builds its pattern from a payee name or address of the household only after escapeRe, with the Unicode letter boundary or none for unspaced scripts */, 'server/no-session.ts' /* R17 lead, at merge: builds its pattern from [A-Z_]+ constant names read from api.ts's own source, never from text a person wrote */, 'server/ask-models.ts', 'server/ask-claims.ts', 'server/api.ts', 'server/mode.ts', 'server/home-currency.ts', 'shared/currency.ts', 'server/ai.ts', 'server/conversation.ts', 'shared/instrument.ts', 'shared/judge.ts', 'server/ask-guard.ts', 'shared/ideaParse.ts', 'chain/rail/escrow.ts', 'chain/rail/service.ts', 'server/db-ratchet-scan.ts'])
    expect([...new Set(hits(server, /new RegExp\(/).map((h) => h.split(':')[0]!))].filter((f) => !reviewed.has(f))).toEqual([])
    expect(hits(ui, /new RegExp\(/).every((h) => h.startsWith('src/screens/Vault.tsx'))).toBe(true)
  })
  it('a person\'s word is escaped before it becomes a pattern (wordRe)', () => {
    const re = wordRe('a.b(c)+')
    expect(re.test('x a.b(c)+ y')).toBe(true); re.lastIndex = 0
    expect(re.test('x aXb(c)+ y')).toBe(false)
  })
})

describe('V1.3.5, V3.7.1: nothing interprets a person\'s markup or uses a retired client technology', () => {
  it('no Markdown, template or sanitiser library is a dependency, and the page has no plugin element', () => {
    const pkg = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8')) as { dependencies: Record<string, string> }
    expect(Object.keys(pkg.dependencies).filter((d) => /marked|markdown|remark|showdown|snarkdown|handlebars|mustache|ejs|pug|nunjucks|lodash.template/.test(d))).toEqual([])
    expect(readFileSync(join(app, 'index.html'), 'utf8')).not.toMatch(/<(object|embed|applet)\b|\.swf|silverlight/i)
  })
})

describe('V1.3.6, V13.2.4, V15.3.2: the server follows no redirect it did not choose, and only calls addresses fixed in code', () => {
  it('every fetch( names how it treats a redirect (error, or the one reviewed follower in market.ts)', () => {
    // server/egress.ts is the money-mode door: it sets `redirect: 'manual'` on the one real fetch itself and checks every hop against the mode's list (R17 stage 2).
    // server/egress-exceptions.ts is a table of call-site text, with no call of its own. Each is judged here, with its reason; neither lets a caller follow a redirect.
    const reviewed = new Set(['server/market.ts', 'server/us-prices.ts', 'server/offsite.ts', 'server/rail.ts', 'server/commerce.ts', 'server/egress.ts', 'server/egress-exceptions.ts'])
    const bad: string[] = []
    for (const f of server.filter((x) => x.file.startsWith('server/'))) {
      const lines = code(f.text).split('\n')
      lines.forEach((l, i) => { if (/\bfetch\(/.test(l) && !/redirect:\s*['"](error|manual)['"]/.test(lines.slice(i, i + 4).join(' ')) && !reviewed.has(f.file)) bad.push(`${f.file}:${i + 1}`) })
    }
    expect(bad).toEqual([])
    const market = readFileSync(join(app, 'server/market.ts'), 'utf8')
    expect(market).toMatch(/redirect:\s*['"]manual['"]/) // follows by hand: same host, https, three hops
  })
})

describe('V3.5.3: a GET never changes anything', () => {
  it('every route that is a GET opens no write transaction; every other route is a POST, PATCH, PUT or DELETE', () => {
    const t = routeTable()
    expect(t.length).toBeGreaterThan(100)
    expect(t.filter((r) => r.method === 'GET' && r.transaction !== 'reads').map((r) => r.path)).toEqual([])
    expect(t.filter((r) => !['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].includes(r.method))).toEqual([])
  })
})

describe('V3.7.2: the server redirects only to the public origin or to localhost', () => {
  it('the only Location headers written are the two 308s', () => {
    expect(hits(server, /\bLocation\b\s*:/).filter((h) => !h.startsWith('server/api.ts'))).toEqual([])
    expect(hits(server, /\bLocation\b\s*:/)).toHaveLength(2)
  })
})

describe('V6.1.1, V6.1.3: the documents say how sign-in is defended and which ways in exist', () => {
  it('the rate-limit section and the recovery section exist', () => {
    expect(readFileSync(join(app, 'docs/PRODUCTION.md'), 'utf8')).toMatch(/^## 5\. The client's address behind proxies, and rate limits/m)
    expect(readFileSync(join(app, 'SECURITY.md'), 'utf8')).toMatch(/^### 8e\. Getting back in under R12/m)
    expect(readFileSync(join(app, 'docs/PERMISSIONS.md'), 'utf8')).toMatch(/rate limit/i)
  })
})

describe('V6.3.2, V7.3.2, V11.4.2, V11.5.1: accounts, lifetime, hashing, randomness', () => {
  it('a new installation has no account at all, whatever the name: no admin, root or sa', () => {
    const db = openDb(':memory:')
    expect(db.get<{ n: number }>('SELECT COUNT(*) n FROM users')!.n).toBe(0)
    expect(db.get<{ n: number }>('SELECT COUNT(*) n FROM sessions')!.n).toBe(0)
  })
  it('a session ends at its absolute lifetime even when it is in use every minute', async () => {
    const db = openDb(':memory:')
    await register(db, { handle: 'abs', password: 'a long enough pass phrase' }, META.ip, T0)
    const s = await login(db, { handle: 'abs', password: 'a long enough pass phrase' }, META, T0)
    let t = T0
    while (t < T0 + ABSOLUTE_MS - 60_000) { t += 30 * 60_000 / 4; expect(sessionFor(db, s.token, Math.min(t, T0 + ABSOLUTE_MS - 1))).not.toBeNull() }
    expect(sessionFor(db, s.token, T0 + ABSOLUTE_MS + 1)).toBeNull()
  })
  it('passwords are scrypt at N=2^17, r=8, p=1 with a 16-byte salt and a 32-byte key, a new salt each time', async () => {
    const a = (await hashPassword('a long enough pass phrase')).split('$'), b = (await hashPassword('a long enough pass phrase')).split('$')
    expect(a.slice(0, 4)).toEqual(['scrypt', '131072', '8', '1'])
    expect(Buffer.from(a[4]!, 'base64')).toHaveLength(16); expect(Buffer.from(a[5]!, 'base64')).toHaveLength(32)
    expect(a[4]).not.toBe(b[4])
  })
  it('nothing secret is made with Math.random: where it is used, it is not in the authentication, key, recovery, approval or session code', () => {
    const secretFiles = /server\/(auth|passkeys|keys|sealed|recovery|approvals|approval-proof|google|records|backup|kek-handoff|access|api)\.ts|chain\/rail\/(cosigner|host|sealed-at-rest)/
    expect(hits(server, /Math\.random\(/).filter((h) => secretFiles.test(h))).toEqual([])
  })
})

describe('V13.4.1, V13.4.3, V13.4.4, V13.4.5, V15.2.3, V14.2.2: what the running server exposes', () => {
  const PORT = 15014 + Math.floor(Math.random() * 3)
  const dir = mkdtempSync(join(tmpdir(), 'qed-batch2-'))
  const dist = join(dir, 'dist')
  let a: ReturnType<typeof startApi>, pub: ReturnType<typeof startApi>
  beforeAll(async () => {
    mkdirSync(join(dist, 'assets'), { recursive: true })
    writeFileSync(join(dist, 'index.html'), '<!doctype html><html></html>'); writeFileSync(join(dist, 'assets', 'secret-listing-name.js'), '1')
    a = startApi(loadConfig({ QED_DB: join(dir, 'a.db'), QED_API_PORT: String(PORT), QED_WEB_DIST: dist, QED_PRESENTATION: '1', QED_TEST_STACK: '1' }))
    pub = startApi(loadConfig({ QED_DB: join(dir, 'p.db'), QED_API_PORT: String(PORT + 3), QED_WEB_DIST: dist, QED_AI_PROVIDER: 'none', QED_DELIVERY: 'none', QED_PUBLIC_ORIGIN: 'https://qed.example.tech' }))
    await new Promise((r) => setTimeout(r, 200))
  })
  afterAll(() => { a.close(); pub.close(); rmSync(dir, { recursive: true, force: true }) })
  const call = (port: number, method: string, path: string, host: string): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> => new Promise((ok, no) => {
    const q = request({ host: '127.0.0.1', port, method, path, headers: { Host: host } }, (res) => { let b = ''; res.on('data', (c: Buffer) => { b += c }); res.on('end', () => ok({ status: res.statusCode ?? 0, headers: res.headers, body: b })) })
    q.on('error', no); q.end()
  })
  it('a directory is never listed, TRACE is not served, and a GET sets no cookie (no session without an action: V7.6.2)', async () => {
    for (const p of ['/assets/', '/assets']) { const r = await call(PORT, 'GET', p, `localhost:${PORT}`); expect(r.body, p).not.toContain('secret-listing-name'); expect(r.headers['set-cookie']).toBeUndefined() }
    for (const p of ['/', '/api/live', '/api/security']) expect((await call(PORT, 'TRACE', p, `localhost:${PORT}`)).status, p).toBeGreaterThanOrEqual(400)
    for (const p of ['/', '/api/live', '/api/ready', '/api/security']) expect((await call(PORT, 'GET', p, `localhost:${PORT}`)).headers['set-cookie'], p).toBeUndefined()
  })
  it('API answers are never cached or stored (no-store), and carry the allow-nothing policy (V14.2.2, V3.2.1)', async () => {
    for (const p of ['/api/live', '/api/security', '/api/nothing', '/api/ready']) {
      const r = await call(PORT, 'GET', p, `localhost:${PORT}`)
      expect(r.headers['cache-control'], p).toBe('no-store')
      expect(r.headers['content-type'], p).toMatch(/^application\/json/)
      expect(String(r.headers['content-security-policy']), p).toMatch(/^default-src 'none'/)
    }
  })
  it('under a public origin health says only whether the engine runs, and no developer, metrics, docs or schema route exists (V13.4.5, V15.2.3)', async () => {
    const h = await call(PORT + 3, 'GET', '/api/health', 'qed.example.tech')
    expect(Object.keys(JSON.parse(h.body)).sort()).toEqual(['engine', 'now', 'ok'])
    expect(Object.keys(JSON.parse(h.body).engine)).toEqual(['running'])
    for (const p of ['/api/dev/outbox', '/api/metrics', '/api/docs', '/api/openapi.json', '/api/swagger', '/api/debug', '/api/graphql']) expect((await call(PORT + 3, 'GET', p, 'qed.example.tech')).status, p).toBe(404)
    // a path outside /api is the interface's own page or a 404, never a file of the server
    for (const p of ['/metrics', '/openapi.json', '/swagger', '/.git/config', '/.env', '/server/api.ts', '/package.json']) { const r = await call(PORT + 3, 'GET', p, 'qed.example.tech'); expect(r.body === 'Not found.' || r.body.startsWith('<!doctype html>'), p).toBe(true) }
  })
  it('the image copies the application folder and not the repository: no .git, no environment file (V13.4.1)', () => {
    const docker = readFileSync(join(app, 'Dockerfile'), 'utf8'), ignore = readFileSync(join(app, '..', '..', '.dockerignore'), 'utf8')
    expect(docker).not.toMatch(/^COPY\s+(\.|\*|\.git)\s/m)
    expect(docker).not.toMatch(/COPY[^\n]*\.git(\s|\/|$)/)
    // the build context is an allow list: everything is left out ('*') except what is named, and .git and environment files are not named
    expect(ignore.split('\n').filter((l) => l && !l.startsWith('#'))[0]).toBe('*')
    expect(ignore.split('\n').filter((l) => l.startsWith('!')).join('\n')).not.toMatch(/\.git|\.env/)
    expect(ignore).toMatch(/apps\/qed-demo\/\*\*\/\.env\*/)
  })
})

describe('V7.4.4: every signed-in screen has a way to sign out', () => {
  it('the signed-in shell and the set-up bar both carry a Sign out control', () => {
    const app_ = readFileSync(join(app, 'src/app/App.tsx'), 'utf8')
    expect((app_.match(/Sign out/g) ?? []).length).toBeGreaterThanOrEqual(2)
  })
})

describe('V14.2.1, V15.3.7: no secret in a URL; the first value of a repeated parameter is the one used', () => {
  it('the interface puts no password, code, secret or key into a query string (a fragment is the browser\'s own)', () => {
    expect(hits(ui, /[?&](password|passcode|secret|api_?key|code|csrf|session)=\$\{|[?&](password|passcode|secret|api_?key)=/i)).toEqual([])
  })
  it('the server reads a query parameter with get() (the first), never getAll(), and never turns the query into an object', () => {
    expect(hits(server.filter((f) => f.file.startsWith('server/')), /searchParams\.getAll|query\.getAll|Object\.fromEntries\(\s*(url\.searchParams|r\.query)/)).toEqual([])
  })
})

describe('V15.1.2, V16.2.2, V16.2.3: inventory, time, destinations', () => {
  it('the committed SBOMs list every package of both lockfiles', () => {
    for (const [sbom, lock] of [['sbom-qed-demo.cdx.json', 'package-lock.json'], ['sbom-qed-chain-rail.cdx.json', 'chain/package-lock.json']] as const) {
      const n = Object.keys((JSON.parse(readFileSync(join(app, lock), 'utf8')) as { packages: Record<string, unknown> }).packages).filter(Boolean).length
      const comps = (JSON.parse(readFileSync(join(app, 'evidence/r17-security', sbom), 'utf8')) as { components: unknown[]; bomFormat: string }).components.length
      expect(comps, sbom).toBeGreaterThanOrEqual(n)
    }
  })
  it('a log line carries its time in ISO 8601 UTC', () => {
    const line = JSON.parse(formatLine('api', 'info', 'x', {}, { QED_LOG_FORMAT: 'json' }, new Date(Date.UTC(2026, 11, 11, 3, 4, 5, 6))))
    expect(line.ts).toBe('2026-12-11T03:04:05.006Z')
  })
  it('logs go to standard output and error only: no logging vendor is imported or called', () => {
    expect(hits([...server, ...ui], /\b(sentry|datadog|loggly|splunk|papertrail|newrelic|bugsnag|logtail|rollbar|syslog)\b|@sentry/i)).toEqual([])
  })
})
