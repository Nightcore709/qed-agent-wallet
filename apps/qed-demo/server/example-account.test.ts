/**
 * R17 H-DEMO: "Try QED with an example household", one tap, against the real API server. The example is an account of its own
 * kind ('example'): no password, no passkey, no address; its household opened with QED's example figures on paper money; a
 * session that ends when the example does (EXAMPLE_MS after it was opened); limited per address and in number; refused outside
 * paper money; and it reaches nothing outside itself: every change outside its own household is refused, and nobody can find it.
 * When its time is up the engine ends it (endDueExamples): every way in, every session and everything typed in it go, as a
 * deleted account's do.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startApi } from './api.ts'
import { loadConfig, openDb } from './core.ts'
import { EXAMPLE_MS, endDueExamples, exampleRefusal } from './example-account.ts'
import { DEFAULT_OPENING } from './household.ts'

type J = Record<string, any>
const PW = 'a long enough pass phrase'

function clientFor(port: number, ip?: string) {
  const jar = new Map<string, string>()
  let csrf = ''
  const call = async (method: string, path: string, body?: unknown) => {
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { ...(cookie ? { cookie } : {}), ...(ip ? { 'x-forwarded-for': ip } : {}), ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-qed-client': 'web', 'x-qed-csrf': csrf } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
    for (const set of res.headers.getSetCookie()) { const [pair, ...attrs] = set.split(';'); const [k, ...v] = pair!.split('='); if (attrs.some((a) => a.trim() === 'Max-Age=0')) jar.delete(k!); else jar.set(k!, v.join('=')) }
    const json = (await res.json().catch(() => ({}))) as J
    if (typeof json.csrf === 'string') csrf = json.csrf
    return { status: res.status, json }
  }
  return { call, ok: async (m: string, p: string, b?: unknown) => { const r = await call(m, p, b); if (r.status >= 300) throw new Error(`${m} ${p} -> ${r.status} ${JSON.stringify(r.json)}`); return r.json } }
}

describe('the example household, one tap (paper money)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-example-'))
  const PORT = 20000 + Math.floor(Math.random() * 20000)
  let api: ReturnType<typeof startApi>
  // one proxy hop is trusted, so each test's client is a separate address (x-forwarded-for), as behind the public site's proxy
  beforeAll(() => { api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT), QED_TRUST_PROXY_HOPS: '1' })) })
  afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }) })

  it('opens a set-up example household in one request: its own kind, no way to sign in, a session that ends with it', async () => {
    const c = clientFor(PORT, '198.51.100.6')
    const before = Date.now()
    const out = await c.ok('POST', '/api/auth/example', { timeZone: 'Europe/London' })
    expect(Object.keys(out).sort()).toEqual(['csrf', 'endsAt', 'userId'])
    expect(out.endsAt).toBeGreaterThanOrEqual(before + EXAMPLE_MS)
    expect(out.endsAt).toBeLessThanOrEqual(Date.now() + EXAMPLE_MS)
    const s = await c.ok('GET', '/api/session')
    expect(s).toMatchObject({ authenticated: true, setup: true, hasPasskey: false, hasPassword: false, example: { endsAt: out.endsAt } })
    expect(s.sessionExpiresAt).toBe(out.endsAt)
    expect(s.email.address).toBeNull()
    expect(s.profile).toMatchObject({ timeZone: 'Europe/London', jurisdiction: 'IN' })
    // the example's own figures, on paper: it opened with the example's bank balance (R17 K-EXAMPLE: six months ago), and the bank
    // holds what that and its months since have left there
    const accounts = (await c.ok('GET', '/api/accounts')).accounts as { code: string; raw: number }[]
    expect(accounts.find((a) => a.code === 'bank')!.raw).toBeGreaterThan(0)
    const db = openDb(join(dir, 'qed.db'))
    try {
      expect(db.get<{ t: string }>(`SELECT p.amount_text t FROM postings p JOIN entries e ON e.id = p.entry_id JOIN accounts a ON a.id = p.account_id WHERE e.user_id = ? AND e.ref = 'opening' AND a.code = 'bank'`, out.userId)!.t).toBe(String(DEFAULT_OPENING.bank))
      const row = db.get<{ kind: string; pw_hash: string; handle: string; email: string | null }>('SELECT kind, pw_hash, handle, email FROM users WHERE id = ?', out.userId)!
      expect(row).toMatchObject({ kind: 'example', pw_hash: '!', email: null })
      expect(row.handle.startsWith('~')).toBe(true) // outside the handle pattern: nobody can type it, sign up as it, or pay it
      expect(db.get<{ n: number }>('SELECT COUNT(*) n FROM webauthn_credentials WHERE person_id = ?', out.userId)!.n).toBe(0)
    } finally { db.close() }
  }, 30_000)

  it('reaches nothing outside itself: a credential, an address, a member, another person or the wallet is refused; its own household is not', async () => {
    // R17 H-DEMO3: a rule and a paper job stay inside its own household, so they are open in it (example-approval.r17-h-demo3.test.ts)
    const c = clientFor(PORT, '198.51.100.7')
    await c.ok('POST', '/api/auth/example', {})
    for (const [m, p] of [['POST', '/api/security/passkeys/begin'], ['POST', '/api/security/password'], ['POST', '/api/security/addresses'], ['POST', '/api/security/contacts'], ['POST', '/api/security/google/begin'], ['POST', '/api/workspaces'], ['POST', '/api/workspace/members'], ['POST', '/api/bounties/b_1/claims'], ['POST', '/api/clearing/claims'], ['POST', '/api/vault/setup'], ['POST', '/api/approvals/apr_1/passkey'], ['POST', '/api/stop']] as const) {
      const r = await c.call(m, p, {})
      expect([p, r.status, r.json.error?.code]).toEqual([p, 403, 'example_only'])
      expect(r.json.error.message).toMatch(/example/i)
      expect(r.json.error.message).not.toMatch(/\/api\/|npm |\.ts\b/)
    }
    // nor does it read what other households publish on the installation (the work directory, the desk); its own reads are open
    for (const p of ['/api/earn/directory', '/api/desk/netting', '/api/desk/rfq']) {
      const r = await c.call('GET', p)
      expect([p, r.status, r.json.error?.code]).toEqual([p, 403, 'example_only'])
    }
    expect((await c.call('GET', '/api/accounts')).status).toBe(200)
    // its own household: a change to its figures reaches the route itself (refused or not by the route's own rules, never by the example's)
    const own = await c.call('PATCH', '/api/profile', { spending: 6_000_000 })
    expect(own.json.error?.code).not.toBe('example_only')
    // signing out is always open
    expect((await c.call('POST', '/api/auth/logout', {})).status).toBe(200)
  }, 30_000)

  it('leaves the example for an own account: signing up or in from a browser in an example is not refused, and ends the example\'s session', async () => {
    const c = clientFor(PORT, '198.51.100.9')
    const ex = await c.ok('POST', '/api/auth/example', {})
    const made = await c.call('POST', '/api/auth/signup', { email: 'from-example@example.in', password: PW, displayName: 'From Example' })
    expect(made.status).toBe(200)
    const s = await c.ok('GET', '/api/session')
    expect(s.user.id).toBe(made.json.userId)
    expect(s.example).toBeUndefined()
    const db = openDb(join(dir, 'qed.db'))
    try { expect(db.get<{ n: number }>('SELECT COUNT(*) n FROM sessions WHERE user_id = ? AND revoked_at IS NULL', ex.userId)!.n).toBe(0) } finally { db.close() }
  }, 30_000)

  it('"End the example" removes it at once: the session ends, the account is erased, and only an example can be ended so', async () => {
    const c = clientFor(PORT, '198.51.100.12')
    const ex = await c.ok('POST', '/api/auth/example', {})
    expect((await c.ok('POST', '/api/auth/example/end', {})).ok).toBe(true)
    expect((await c.call('GET', '/api/session')).json.authenticated).toBe(false)
    const db = openDb(join(dir, 'qed.db'))
    try {
      expect(db.get('SELECT 1 FROM erasures WHERE person_id = ?', ex.userId)).toBeTruthy()
      expect(db.get<{ n: number }>('SELECT COUNT(*) n FROM sessions WHERE user_id = ?', ex.userId)!.n).toBe(0)
    } finally { db.close() }
    // a real person's session cannot end anything this way
    const real = clientFor(PORT, '198.51.100.13')
    const me = await real.ok('POST', '/api/auth/signup', { email: 'not-an-example@example.in', password: PW, displayName: 'Not An Example' })
    const r = await real.call('POST', '/api/auth/example/end', {})
    expect([r.status, r.json.error?.code]).toEqual([404, 'not_found'])
    expect((await real.ok('GET', '/api/session')).user.id).toBe(me.userId)
  }, 30_000)

  it('the rule reads the kind, so a real person is never refused by it', async () => {
    const real = clientFor(PORT, '198.51.100.8')
    const made = await real.ok('POST', '/api/auth/signup', { email: 'real-person@example.in', password: PW, displayName: 'Real Person' })
    const db = openDb(join(dir, 'qed.db'))
    try { expect(exampleRefusal(db, made.userId, 'POST', '/api/security/passkeys/begin')).toBeNull() } finally { db.close() }
    // and a real account still starts empty: no household until the person fills it in
    expect((await real.ok('GET', '/api/session')).setup).toBe(false)
  }, 30_000)

  it('is limited per address: the fourth example in an hour is refused in plain words', async () => {
    const ip = '203.0.113.9'
    for (let i = 0; i < 3; i++) await clientFor(PORT, ip).ok('POST', '/api/auth/example', {})
    const r = await clientFor(PORT, ip).call('POST', '/api/auth/example', {})
    expect([r.status, r.json.error?.code]).toEqual([429, 'too_many'])
    expect(r.json.error.message).toMatch(/example/i)
  }, 30_000)

  it('ends when its time is up: sessions, every way in and what was typed go; a real account beside it is untouched', async () => {
    const ex = clientFor(PORT, '192.0.2.10')
    const made = await ex.ok('POST', '/api/auth/example', {})
    const real = clientFor(PORT, '192.0.2.11')
    const person = await real.ok('POST', '/api/auth/signup', { email: 'beside@example.in', password: PW, displayName: 'Beside' })
    const db = openDb(join(dir, 'qed.db'))
    try {
      const created = db.get<{ created_at: number }>('SELECT created_at FROM users WHERE id = ?', made.userId)!.created_at
      const ended = (): boolean => !!db.get('SELECT 1 FROM erasures WHERE person_id = ?', made.userId)
      endDueExamples(db, created + EXAMPLE_MS - 1) // the earlier tests' examples may end here; this one is not yet due
      expect(ended()).toBe(false)
      expect(endDueExamples(db, created + EXAMPLE_MS)).toBe(1)
      expect(ended()).toBe(true)
      expect(db.get<{ n: number }>('SELECT COUNT(*) n FROM sessions WHERE user_id = ?', made.userId)!.n).toBe(0)
      expect(db.get<{ n: number }>('SELECT COUNT(*) n FROM memberships WHERE person_id = ?', made.userId)!.n).toBe(0)
      expect(db.get('SELECT 1 FROM erasures WHERE person_id = ?', made.userId)).toBeTruthy()
      expect(db.get<{ stop_reason: string }>('SELECT stop_reason FROM users WHERE id = ?', made.userId)!.stop_reason).toMatch(/ended/i)
      // the person beside it keeps their account and their session
      expect(db.get('SELECT 1 FROM erasures WHERE person_id = ?', person.userId)).toBeUndefined()
      expect(db.get<{ n: number }>('SELECT COUNT(*) n FROM sessions WHERE user_id = ? AND revoked_at IS NULL', person.userId)!.n).toBe(1)
      expect(endDueExamples(db, created + EXAMPLE_MS + 1)).toBe(0) // once
    } finally { db.close() }
    expect((await ex.call('GET', '/api/session')).json.authenticated).toBe(false)
    expect((await real.call('GET', '/api/session')).json.authenticated).toBe(true)
  }, 30_000)
})

describe('the example household outside paper money', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-example-sandbox-'))
  const PORT = 20000 + Math.floor(Math.random() * 20000)
  let api: ReturnType<typeof startApi>
  beforeAll(() => { api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT), QED_MONEY_MODE: 'sandbox' })) })
  afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }) })

  it('is not opened: the example runs on paper money only', async () => {
    const r = await clientFor(PORT).call('POST', '/api/auth/example', {})
    expect([r.status, r.json.error?.code]).toEqual([409, 'example_unavailable'])
    expect(r.json.error.message).not.toMatch(/\/api\/|npm |\.ts\b|QED_/)
    expect((await clientFor(PORT).ok('GET', '/api/session')).exampleOffered).toBe(false)
  }, 30_000)
})
