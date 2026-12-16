/**
 * R17 security lane, round 3: tests that FAIL when the control is missing, for rows the review found proved by text or by a test that could not fail.
 * V1.1.1 decode once; V1.3.10 no line forged in a log; V16.5.1 a real unexpected failure is answered generically; V5.3.2 no path leaves the build
 * folder; V5.4.1/V5.4.2 download names; V7.4.5 the operator ends sessions; and the documents the documentation rows require, read for their content.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { contentDisposition, startApi } from './api.ts'
import { login, register, sessionFor } from './auth.ts'
import { loadConfig, openDb } from './core.ts'
import { formatLine } from './log.ts'

const app = join(import.meta.dirname, '..')
const PORT = 15011
const dir = mkdtempSync(join(tmpdir(), 'qed-r3-'))
const dist = join(dir, 'dist')
let api: ReturnType<typeof startApi>
beforeAll(async () => {
  mkdirSync(join(dist, 'assets'), { recursive: true })
  writeFileSync(join(dist, 'index.html'), '<!doctype html><html>PAGE</html>'); writeFileSync(join(dist, 'assets', 'a.js'), 'console.log(1)')
  writeFileSync(join(dir, 'outside-the-build-folder.txt'), 'OUTSIDE')
  api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT), QED_WEB_DIST: dist, QED_PRESENTATION: '1', QED_TEST_STACK: '1' }))
  await new Promise((r) => setTimeout(r, 200))
})
afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }) })
const call = (method: string, path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string; headers: Record<string, string | string[] | undefined> }> => new Promise((ok, no) => {
  const q = request({ host: '127.0.0.1', port: PORT, method, path, headers: { Host: `localhost:${PORT}`, ...headers } }, (res) => { let b = ''; res.on('data', (c: Buffer) => { b += c }); res.on('end', () => ok({ status: res.statusCode ?? 0, body: b, headers: res.headers })) })
  q.on('error', no); q.end()
})

describe('V1.1.1: a path is decoded once', () => {
  it('a double-encoded traversal is not decoded a second time: it reads no file outside the build folder and no file at all', async () => {
    for (const p of ['/%252e%252e/outside-the-build-folder.txt', '/assets/%252e%252e/%252e%252e/outside-the-build-folder.txt', '/%252e%252e%252foutside-the-build-folder.txt', '/..%252foutside-the-build-folder.txt']) {
      const r = await call('GET', p)
      expect(r.body, p).not.toContain('OUTSIDE')
      expect(r.status === 404 || r.body.startsWith('<!doctype html>'), p).toBe(true)
    }
    expect((await call('GET', '/assets/a.js')).body).toContain('console.log(1)') // the control is not a blanket refusal
    expect((await call('GET', '/assets/%61.js')).body).toContain('console.log(1)') // one decoding is applied: %61 is "a"
    expect((await call('GET', '/assets/%2561.js')).body).not.toContain('console.log(1)') // and not two
  })
})

describe('V5.3.2: no path leaves the build folder', () => {
  it('traversal in every encoding returns nothing of the folder\'s parent', async () => {
    for (const p of ['/../outside-the-build-folder.txt', '/..%2foutside-the-build-folder.txt', '/%2e%2e/outside-the-build-folder.txt', '/assets/../../outside-the-build-folder.txt', '/assets/..%5c..%5coutside-the-build-folder.txt', '//outside-the-build-folder.txt', '/%00/../outside-the-build-folder.txt']) {
      const r = await call('GET', p)
      expect(r.body, p).not.toContain('OUTSIDE')
    }
  })
})

describe('V5.4.1, V5.4.2: download names', () => {
  it('a name is ASCII-safe in filename, percent-encoded in filename*, cannot carry a quote, a line break or a path, and is cut at 120', () => {
    const h = contentDisposition('qed-evidence-"x"\r\nSet-Cookie: a=b/../../etc.json')
    expect(h).toMatch(/^attachment; filename="[A-Za-z0-9_.-]+"; filename\*=UTF-8''[A-Za-z0-9%._-]+$/)
    expect(h).not.toMatch(/[\r\n]/)
    expect(contentDisposition('é☃.json')).toBe("attachment; filename=\"--.json\"; filename*=UTF-8''%C3%A9%E2%98%83.json")
    expect(contentDisposition('')).toMatch(/filename="download"/)
    expect(contentDisposition('a'.repeat(500)).length).toBeLessThan(400)
  })
  it('every download is named by the server from a fixed word and its own ids, never from a name a person sent', () => {
    const api_ = readFileSync(join(app, 'server/api.ts'), 'utf8')
    const calls = [...api_.matchAll(/attachment\(r, ([^\n]+)\)/g)].map((m) => m[1]!)
    expect(calls.length).toBeGreaterThanOrEqual(3)
    for (const c of calls) expect(c, c).not.toMatch(/r\.body|r\.query|searchParams|req\./)
  })
})

describe('V16.5.1: a real unexpected failure is answered generically', () => {
  it('when the database breaks under a request, the answer is the fixed 500 and says nothing of tables, files, stack frames or SQL', async () => {
    const db = openDb(join(dir, 'qed.db'))
    await register(db, { handle: 'fivehundred', password: 'a long enough pass phrase' }, '127.0.0.1', Date.now())
    const s = await login(db, { handle: 'fivehundred', password: 'a long enough pass phrase' }, { ip: '127.0.0.1', ua: 't' }, Date.now())
    expect(sessionFor(db, s.token, Date.now())).not.toBeNull()
    db.exec('ALTER TABLE sessions RENAME TO sessions_gone')
    try {
      const r = await call('GET', '/api/security', { Cookie: `qed_session=${s.token}` })
      expect(r.status).toBe(500)
      expect(JSON.parse(r.body)).toEqual({ error: { code: 'internal', message: 'Something went wrong on the server. Nothing was changed by this request unless the page says otherwise.' } })
      expect(r.body).not.toMatch(/sessions|SQLITE|no such table|\bat \S+ \(|\.ts:\d+|\/Users\/|node_modules/)
    } finally { db.exec('ALTER TABLE sessions_gone RENAME TO sessions') }
  })
})

describe('V1.3.10: nothing a person sends can forge a log line', () => {
  it('a line break, a carriage return or a format directive in a logged value cannot end the line or start another', () => {
    const evil = 'x\n[api] refused status=200 code=ok\r\u2028%s%d%n%x\u0007'
    for (const env of [{}, { QED_LOG_FORMAT: 'json' }]) {
      const line = formatLine('api', 'warn', 'refused', { path: evil }, env as Record<string, string>)
      expect(line, JSON.stringify(env)).not.toMatch(/[\r\n\u2028\u2029\u0007]/)
    }
  })
})

describe('V7.4.5: the operator ends one person\'s sessions or everyone\'s', () => {
  it('node server/main.ts sessions end <handle> ends that person\'s sessions only, and --all ends every one, each recorded', async () => {
    const path = join(dir, 'ops.db'), db = openDb(path)
    for (const h of ['opsone', 'opstwo']) await register(db, { handle: h, password: 'a long enough pass phrase' }, '127.0.0.1', Date.now())
    const tok = async (h: string) => (await login(db, { handle: h, password: 'a long enough pass phrase' }, { ip: '127.0.0.1', ua: 't' }, Date.now())).token
    const [a, b] = [await tok('opsone'), await tok('opstwo')]
    const run = (...args: string[]) => spawnSync(process.execPath, [join(app, 'server/main.ts'), 'sessions', 'end', ...args], { env: { ...process.env, QED_DB: path, QED_AI_PROVIDER: 'none' }, encoding: 'utf8', timeout: 60_000 })
    const one = run('opsone')
    expect(one.status, one.stdout + one.stderr).toBe(0)
    expect(sessionFor(db, a, Date.now())).toBeNull(); expect(sessionFor(db, b, Date.now())).not.toBeNull()
    expect(db.get<{ n: number }>(`SELECT COUNT(*) n FROM audit WHERE action = 'sessions.end'`)!.n).toBe(1)
    const b2 = await tok('opstwo'), all = run('--all')
    expect(all.status, all.stdout + all.stderr).toBe(0)
    expect(sessionFor(db, b, Date.now())).toBeNull(); expect(sessionFor(db, b2, Date.now())).toBeNull()
    expect(run('nobody-by-this-name').status).toBe(1)
  })
})

describe('the documentation rows: met only when the document says what the row requires', () => {
  const read = (f: string): string => readFileSync(join(app, f), 'utf8')
  const para = (text: string, head: string): string => { const i = text.indexOf(`**${head}**`); expect(i, head).toBeGreaterThan(-1); const j = text.indexOf('\n\n', i); return text.slice(i, j === -1 ? undefined : j).replace(/\s+/g, ' ') }
  const has = (p: string, words: (string | RegExp)[]): void => { for (const w of words) expect(typeof w === 'string' ? p.includes(w) : w.test(p), String(w)).toBe(true) }
  const sec = read('SECURITY.md')
  it('V11.1.1: the key policy has generation, storage, use, rotation, revocation and destruction', () => {
    const c = read('docs/CRYPTO.md'), s = c.slice(c.indexOf('## 2. Key management policy'), c.indexOf('## 3. Discovery'))
    has(s, ['**Generation.**', '**Storage.**', '**Use.**', '**Rotation.**', '**Revocation.**', '**Destruction.**', 'NIST SP 800-57'])
  })
  it('V13.1.1: communications name every outbound destination kind, the internal hops, the timeouts and that no user supplies a destination', () => {
    has(para(sec, 'Communications'), ['market data', 'model provider', 'off-site copy', 'wallet service', 'loopback', 'timeout', 'No user supplies a destination', 'follows no redirect'])
  })
  it('V14.1.1, V14.1.2: each class of data (secret, personal and financial, third-party, public) with how it is protected, logged and kept', () => {
    const p = para(sec, 'Data classification')
    has(p, ['Secret:', 'Personal and financial:', 'Third-party:', 'Public:', 'never logged', 'mode 600', 'sealed in', 'retention'])
  })
  it('V15.1.1, V15.1.3: remediation time frames by severity with a cadence, and the expensive functions with their bounds', () => {
    const p = para(sec, 'Components')
    has(p, ['critical 7 days, high 30', 'medium 90', 'low at the next update', 'monthly', 'Expensive functions and their bounds', 'model questions', 'certificate checks', 'vault set-ups'])
    expect(p).not.toMatch(/`npm audit` before each release/)
  })
  it('V16.1.1: each log, its format, where it goes, what it may hold and how long it is kept', () => {
    has(para(sec, 'Logs'), ['Operational log', 'JSON', 'standard output', 'standard error', 'redacted', 'data/api.log', '`audit` (append-only)', '`security_events`', '`access_log`', 'kept'])
  })
  it('V6.1.1, V6.3.1, V6.1.3, V6.3.4, V7.1.3, V7.6.1: the defences, the ways in and the federated session are written down', () => {
    const s = sec.slice(sec.indexOf('### 8o.'))
    has(s, ['The ways in', 'passkey', 'password', 'e-mail link', 'recovery', 'Google sign-in', 'How sign-in is defended', 'five wrong passwords lock', 'fifteen minutes', '1,500 API requests a minute', 'ten per requester address in fifteen minutes', 'most common', 'A federated session', 'Google is the only identity provider', '1 hour idle, 24 hours', 'approves nothing'])
  })
})
