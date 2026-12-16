/**
 * R17 security lane: tests that prove ASVS 5.0 Level 2 rows the R13 hardening pass only read (evidence/r17-security/
 * ASVS-5.0-L2.md names each). Real API on 127.0.0.1, an empty stand-in build folder, presentation mode, a throwaway database.
 *
 *   V3.4.4 / V3.4.6 / V3.4.5  every response class, redirects included, carries nosniff, frame-ancestors and a referrer policy
 *   V3.4.2                    no response carries a CORS header, a preflight is not answered
 *   V4.1.1                    every response with a body names its content type and, for text, its character set
 *   V5.2.1 / V2.4.1           a body over the limit is answered 413 (not a closed connection); one address is throttled
 *   V4.2.1                    a request with both Content-Length and Transfer-Encoding is not served
 *   V16.5.1                   errors name no file, stack frame, socket path or SQL
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { NONCE_PLACEHOLDER, startApi } from './api.ts'
import { login, register } from './auth.ts'
import { loadConfig, openDb } from './core.ts'

const PORT = 15000 + Math.floor(Math.random() * 18)
const dir = mkdtempSync(join(tmpdir(), 'qed-r17-sec-'))
const dist = join(dir, 'dist')
let api: ReturnType<typeof startApi>
let api2: ReturnType<typeof startApi>
let api3: ReturnType<typeof startApi>
const PORT2 = PORT + 1
const PORT3 = PORT + 2
const OLD_HOST = 'qed-old.up.railway.app'

beforeAll(async () => {
  mkdirSync(join(dist, 'assets'), { recursive: true })
  writeFileSync(join(dist, 'index.html'), `<!doctype html><html><head><meta property="csp-nonce" nonce="${NONCE_PLACEHOLDER}"></head><body></body></html>`)
  writeFileSync(join(dist, 'assets', 'a.js'), 'console.log(1)\n')
  writeFileSync(join(dist, 'assets', 'a.css'), 'body{color:red}')
  api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT), QED_WEB_DIST: dist, QED_PRESENTATION: '1', QED_TEST_STACK: '1', QED_REQUESTS_PER_MINUTE: '100000' }))
  api2 = startApi(loadConfig({ QED_DB: join(dir, 'qed2.db'), QED_API_PORT: String(PORT2), QED_WEB_DIST: dist, QED_PRESENTATION: '1', QED_TEST_STACK: '1', QED_REQUESTS_PER_MINUTE: '60' }))
  api3 = startApi(loadConfig({ QED_DB: join(dir, 'qed3.db'), QED_API_PORT: String(PORT3), QED_WEB_DIST: dist, QED_AI_PROVIDER: 'none', QED_DELIVERY: 'none', QED_PUBLIC_ORIGIN: 'https://qed.example.tech', QED_REDIRECT_HOSTS: OLD_HOST }))
  await new Promise((r) => setTimeout(r, 200))
})
afterAll(() => { api.close(); api2.close(); api3.close(); rmSync(dir, { recursive: true, force: true }) })

interface Answer { status: number; headers: Record<string, string | string[] | undefined>; body: string }
function call(method: string, path: string, opts: { host?: string; headers?: Record<string, string>; body?: string | Buffer } = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: PORT, path, method, headers: { Host: opts.host ?? `localhost:${PORT}`, ...opts.headers } }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
    req.end(opts.body)
  })
}
const JSON_POST = { 'Content-Type': 'application/json', 'X-QED-Client': 'web' }

/** Every kind of answer the server gives, with the request that produces it. */
const CLASSES: [string, () => Promise<Answer>, number][] = [
  ['the interface page', () => call('GET', '/'), 200],
  ['a script file', () => call('GET', '/assets/a.js'), 200],
  ['a stylesheet', () => call('GET', '/assets/a.css'), 200],
  ['a file that is not there', () => call('GET', '/assets/none.js'), 404],
  ['a malformed percent-encoding', () => call('GET', '/%E0%A4%A'), 400],
  ['a method a page does not take', () => call('DELETE', '/'), 405],
  ['an API route that is not there', () => call('GET', '/api/nothing-here'), 404],
  ['an API route that needs a session', () => call('GET', '/api/security'), 401],
  ['another host name', () => call('GET', '/api/live', { host: 'evil.example' }), 421],
  ['a request from another site', () => call('GET', '/api/live', { headers: { Origin: 'https://evil.example' } }), 403],
  ['a change without a JSON content type', () => call('POST', '/api/auth/passkey/login/begin', { headers: { 'Content-Type': 'text/plain', 'X-QED-Client': 'web' }, body: 'x' }), 415],
  ['a JSON body that is not JSON', () => call('POST', '/api/auth/passkey/login/begin', { headers: JSON_POST, body: '{not json' }), 400],
  ['a health probe', () => call('GET', '/api/live'), 200],
  ['the redirect from 127.0.0.1 to localhost', () => call('GET', '/', { host: `127.0.0.1:${PORT}` }), 308],
]

describe('V3.4.4, V3.4.5, V3.4.6: every class of response carries nosniff, a referrer policy and frame-ancestors', () => {
  for (const [name, make, status] of CLASSES) {
    it(name, async () => {
      const a = await make()
      expect(a.status).toBe(status)
      expect(a.headers['x-content-type-options']).toBe('nosniff')
      expect(a.headers['referrer-policy']).toBe('no-referrer')
      expect(String(a.headers['content-security-policy'])).toMatch(/frame-ancestors 'none'/)
      expect(a.headers['x-frame-options']).toBe('DENY')
    })
  }
})

describe('V3.4.4, V3.4.6 (redirects to the public origin, V3.4.1 on them)', () => {
  it('the redirect from a retired host name carries the security headers and HSTS as every other answer does', async () => {
    const a = await new Promise<Answer>((resolve, reject) => {
      const q = request({ host: '127.0.0.1', port: PORT3, path: '/people/7?tab=cash', method: 'GET', headers: { Host: OLD_HOST } }, (res) => { res.resume(); res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: '' })) })
      q.on('error', reject); q.end()
    })
    expect(a.status).toBe(308)
    expect(a.headers.location).toBe('https://qed.example.tech/people/7?tab=cash')
    expect(a.headers['x-content-type-options']).toBe('nosniff')
    expect(String(a.headers['content-security-policy'])).toMatch(/frame-ancestors 'none'/)
    expect(a.headers['referrer-policy']).toBe('no-referrer')
    expect(String(a.headers['strict-transport-security'])).toMatch(/max-age=31536000; includeSubDomains/)
  })
})

describe('V3.4.2: no CORS', () => {
  it('no answer carries an Access-Control header, and a preflight is not approved', async () => {
    for (const [, make] of CLASSES) { const a = await make(); expect(Object.keys(a.headers).filter((h) => h.startsWith('access-control-'))).toEqual([]) }
    const pre = await call('OPTIONS', '/api/auth/passkey/login/begin', { headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' } })
    expect(Object.keys(pre.headers).filter((h) => h.startsWith('access-control-'))).toEqual([])
    expect(pre.status).toBeGreaterThanOrEqual(400)
  })
})

describe('V4.1.1: a body names its content type', () => {
  it('every answer with a body has a Content-Type, and text and JSON name a character set', async () => {
    for (const [name, make] of CLASSES) {
      const a = await make()
      if (a.body.length === 0) continue
      const t = String(a.headers['content-type'] ?? '')
      expect(t, name).not.toBe('')
      if (/^(text|application\/json)/.test(t)) expect(t, name).toMatch(/charset=utf-8/i)
    }
  })
})

describe('V5.2.1: a body over the limit', () => {
  it('is answered 413 and not a closed connection, from its declared length and from a stream with no length', async () => {
    const big = Buffer.alloc(80 * 1024, 0x61)
    const declared = await call('POST', '/api/auth/passkey/login/begin', { headers: { ...JSON_POST, 'Content-Length': String(big.length) }, body: big })
    expect(declared.status).toBe(413)
    expect(JSON.parse(declared.body).error.code).toBe('too_large')
    const chunked = await new Promise<Answer>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: PORT, path: '/api/auth/passkey/login/begin', method: 'POST', headers: { Host: `localhost:${PORT}`, ...JSON_POST, 'Transfer-Encoding': 'chunked' } }, (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }))
      })
      req.on('error', reject)
      req.write(big.subarray(0, 40 * 1024)); req.write(big.subarray(40 * 1024)); req.end()
    })
    expect(chunked.status).toBe(413)
  })
})

describe('V4.2.1: message boundaries', () => {
  const raw = (text: string): Promise<string> => new Promise((resolve) => {
    const s = connect(PORT, '127.0.0.1', () => s.write(text))
    let got = ''
    s.on('data', (d) => { got += d.toString('latin1') })
    s.on('close', () => resolve(got)); s.on('error', () => resolve(got))
    setTimeout(() => { s.destroy() }, 1500)
  })
  it('a request with both Content-Length and Transfer-Encoding is refused, and so is a duplicated Content-Length', async () => {
    const both = await raw(`POST /api/auth/passkey/login/begin HTTP/1.1\r\nHost: localhost:${PORT}\r\nContent-Type: application/json\r\nContent-Length: 4\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n`)
    expect(both).toMatch(/^HTTP\/1\.1 400 /)
    const twice = await raw(`POST /api/auth/passkey/login/begin HTTP/1.1\r\nHost: localhost:${PORT}\r\nContent-Type: application/json\r\nContent-Length: 2\r\nContent-Length: 4\r\n\r\n{}{}`)
    expect(twice).toMatch(/^HTTP\/1\.1 400 /)
  })
  it('a header block over the size limit is refused (431), and so is a bare line feed in a header', async () => {
    const big = await call('GET', '/api/live', { headers: { 'X-Padding': 'a'.repeat(40 * 1024) } }).then((a) => a.status, () => 431)
    expect(big).toBe(431)
    const lf = await raw(`GET /api/live HTTP/1.1\nHost: localhost:${PORT}\n\n`)
    expect(lf === '' || /^HTTP\/1\.1 400 /.test(lf)).toBe(true)
  })
})

describe('V16.5.1: an error says nothing about the machine', () => {
  it('no error body holds a file path, a stack frame, a socket path or SQL', async () => {
    const bodies = [(await call('GET', '/api/security')).body, (await call('GET', '/%E0%A4%A')).body, (await call('GET', '/api/nothing-here')).body, (await call('POST', '/api/auth/passkey/login/begin', { headers: JSON_POST, body: '{not json' })).body, (await call('TRACE', '/api/live')).body]
    for (const b of bodies) expect(b).not.toMatch(/\bat \S+ \(|\/Users\/|\/private\/|\/tmp\/|node_modules|\.ts:\d+|SQLITE|SELECT |\.sock\b/)
  })
})

describe('V2.4.1: anti-automation', () => {
  it('one address is throttled to its minute\'s allowance with a 429', async () => {
    let last = 0, n = 0
    for (; n < 70 && last !== 429; n++) last = await new Promise<number>((ok, no) => { const q = request({ host: '127.0.0.1', port: PORT2, path: '/api/session', headers: { Host: `localhost:${PORT2}` } }, (res) => { res.resume(); res.on('end', () => ok(res.statusCode ?? 0)) }); q.on('error', no); q.end() })
    expect(last).toBe(429)
    expect(n).toBeLessThanOrEqual(62)
  })
})

describe('round 3: an over-long body is refused before anything is read or written, and a violation report is answered 413', () => {
  it('a declared body over the limit with a live session does not touch the session\'s last-seen time (the check comes before sessionFor)', async () => {
    const db = openDb(join(dir, 'qed.db'))
    await register(db, { handle: 'sizecheck', password: 'a long enough pass phrase' }, '127.0.0.1', Date.now())
    const s = await login(db, { handle: 'sizecheck', password: 'a long enough pass phrase' }, { ip: '127.0.0.1', ua: 't' }, Date.now() - 600_000)
    db.run('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE csrf = ?', Date.now() - 300_000, Date.now() + 3_600_000, s.csrf)
    const before = db.get<{ last_seen_at: number }>('SELECT last_seen_at FROM sessions WHERE csrf = ?', s.csrf)!.last_seen_at
    const big = Buffer.alloc(80 * 1024, 0x61)
    const r = await call('POST', '/api/security/password', { headers: { ...JSON_POST, Cookie: `qed_session=${s.token}`, 'X-QED-CSRF': s.csrf, 'Content-Length': String(big.length) }, body: big })
    expect(r.status).toBe(413)
    expect(db.get<{ last_seen_at: number }>('SELECT last_seen_at FROM sessions WHERE csrf = ?', s.csrf)!.last_seen_at).toBe(before)
    // and a body inside the limit does touch it (the control is the order, not a blanket)
    await call('POST', '/api/security/password', { headers: { ...JSON_POST, Cookie: `qed_session=${s.token}`, 'X-QED-CSRF': s.csrf }, body: '{}' })
    expect(db.get<{ last_seen_at: number }>('SELECT last_seen_at FROM sessions WHERE csrf = ?', s.csrf)!.last_seen_at).toBeGreaterThan(before)
  })
  it('a CSP report over 16 KB is answered 413, declared or streamed, and not a reset connection', async () => {
    const big = Buffer.alloc(40 * 1024, 0x61)
    const declared = await call('POST', '/api/csp-report', { headers: { 'Content-Type': 'application/csp-report', 'Content-Length': String(big.length) }, body: big })
    expect(declared.status).toBe(413)
    const streamed = await new Promise<Answer>((resolve, reject) => {
      const q = request({ host: '127.0.0.1', port: PORT, path: '/api/csp-report', method: 'POST', headers: { Host: `localhost:${PORT}`, 'Content-Type': 'application/csp-report', 'Transfer-Encoding': 'chunked' } }, (res) => { res.resume(); res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: '' })) })
      q.on('error', reject); q.write(big.subarray(0, 20 * 1024)); q.write(big.subarray(20 * 1024)); q.end()
    })
    expect(streamed.status).toBe(413)
  })
})
