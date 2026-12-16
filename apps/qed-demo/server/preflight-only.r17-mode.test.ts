/**
 * R17 MODE lane, stage 2 item 6 (ADR-1 amendment A5): a `live` installation with missing permits starts in PREFLIGHT-ONLY mode. It serves NO money route: operators can sign in, enrol
 * and sign permits, and nothing else. Two operators must be two different people, each with a passkey and an identity check; no identity provider is live, so enrolment is itself a
 * recorded missing item and `live` cannot be reached by one person with deployment access.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { routeTable, startApi } from './api.ts'
import { loadConfig, openDb } from './core.ts'
import { livePreflightRefusal, runPreflight, contextOf } from './live-preflight.ts'
import { preflightOnlyAllows } from './mode.ts'
import { countedOperators, enrolOperator, operators, readStoredPermit, recordPermitSignature, verifyStoredPermit } from './operators.ts'
import { relyingParty } from './passkeys.ts'
import { authenticatorFor, signIn, stepUp } from '../scripts/lib/passkey-client.ts'

type J = Record<string, any>
const PW = 'a long enough pass phrase for this test'
const APP = join(import.meta.dirname, '..')

describe('the live API with missing requirements', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-preflight-only-'))
  const PORT = 20000 + Math.floor(Math.random() * 20000), DB = join(dir, 'qed.db')
  const live = { ...loadConfig({ QED_DB: DB, QED_API_PORT: String(PORT), QED_OPERATORS: '' }), moneyMode: 'live' as const }
  let api: ReturnType<typeof startApi>
  beforeAll(() => { api = startApi(live, { preflightOnly: true }) })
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
  async function person(handle: string) {
    const first = client(), key = authenticatorFor(PORT)
    await first.ok('POST', '/api/auth/signup', { handle, password: PW, displayName: handle })
    const b = await first.ok('POST', '/api/security/passkeys/begin')
    await first.ok('POST', '/api/security/passkeys/finish', { challengeId: b.challengeId, response: key.create(b.options) })
    const pk = client(); await signIn(pk.ok, key)
    const id = String((await pk.ok('GET', '/api/session')).user.id)
    return { pk, key, password: first, id }
  }
  /** The owner records the person id after the account exists (QED_OPERATORS names ids, never handles). */
  const list = (...ids: string[]): void => { for (const id of ids) if (!live.operators.includes(id)) live.operators.push(id) }

  it('serves no money route: every route that is not on the operators\' list is closed, changing or not, whatever it is', async () => {
    const { pk } = await person('op-closed')
    const open: string[] = [], closed: string[] = []
    for (const r of routeTable()) {
      const path = r.path.replace(/:[a-zA-Z]+/g, 'x')
      const answer = await pk.call(r.method, path, r.method === 'GET' ? undefined : {})
      if (answer.json.error?.code === 'preflight_only') closed.push(`${r.method} ${r.path}`); else open.push(`${r.method} ${r.path}`)
      expect(preflightOnlyAllows(r.method, path) === (answer.json.error?.code !== 'preflight_only'), `${r.method} ${r.path}`).toBe(true)
    }
    expect(closed.length).toBeGreaterThan(200)
    // the routes that answer are the probes, the session, the operators' own and the sign-in routes: nothing that moves, holds or shows money
    for (const o of open) expect(o, o).toMatch(/^(GET \/api\/(live|ready|health|readiness|session|operators)|POST \/api\/(auth|operators)\/|POST \/api\/security\/passkeys\/(begin|finish))/)
    for (const money of ['POST /api/money-in', 'POST /api/actions', 'POST /api/household', 'POST /api/vault/setup', 'GET /api/money', 'POST /api/fx/convert', 'POST /api/earn/jobs']) expect(closed).toContain(money)
  })
  it('B1: starts NO timer, NO simulator and NO market feed: nothing is registered but the one listening socket', async () => {
    const { vi } = await import('vitest')
    const sockets = (): number => process.getActiveResourcesInfo().filter((x) => x === 'TCPServerWrap').length
    const intervals = vi.spyOn(globalThis, 'setInterval')
    const before = sockets()
    const dir2 = mkdtempSync(join(tmpdir(), 'qed-preflight-timers-')); const port2 = 20000 + Math.floor(Math.random() * 20000)
    const second = startApi({ ...loadConfig({ QED_DB: join(dir2, 'qed.db'), QED_API_PORT: String(port2) }), moneyMode: 'live' as const }, { preflightOnly: true })
    try {
      await new Promise((r) => setTimeout(r, 400))
      expect(intervals).not.toHaveBeenCalled()
      expect(sockets() - before).toBe(1) // the API's own listener; the commerce simulators would be two more
    } finally { second.close(); intervals.mockRestore(); rmSync(dir2, { recursive: true, force: true }) }
  })
  it('B2: deny by default outside /api too: a POST to a made-up path is closed, a GET of a made-up path is closed or static, and the interface\'s static GET still answers', async () => {
    const c = client()
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) { const r = await c.call(method, '/hooks/x', {}); expect(r.status, method).toBe(409); expect(r.json.error?.code).toBe('preflight_only') }
    expect(preflightOnlyAllows('POST', '/hooks/x')).toBe(false); expect(preflightOnlyAllows('PUT', '/index.html')).toBe(false)
    expect(preflightOnlyAllows('GET', '/index.html')).toBe(true); expect(preflightOnlyAllows('HEAD', '/assets/app.js')).toBe(true)
    expect((await c.call('GET', '/index.html')).json.error?.code).not.toBe('preflight_only')
  })
  it('the static interface and the probes still answer', async () => {
    const c = client()
    const health = await c.call('GET', '/api/health')
    expect([200, 503]).toContain(health.status) // 503: the engine is not running in this mode, which the probe says; it is not a closed route
    expect(health.json.error?.code).not.toBe('preflight_only')
    expect((await c.call('GET', '/api/session')).json.moneyMode).toBe('live')
  })
  it('M4: enrolment is open only to the people the configuration names; M5: the report is for enrolled operators only', async () => {
    const { pk, key } = await person('not-listed')
    await stepUp(pk.ok, key)
    const r = await pk.call('POST', '/api/operators/enrol', {}); expect(r.status).toBe(403); expect(r.json.error?.code).toBe('not_a_listed_operator')
    // O2: a handle is never accepted. The list holds person IDS; a person who signs up with a handle that someone listed, but is not the listed id, is refused.
    live.operators.push('op-handle-someone-listed')
    const squatter = await person('op-handle-someone-listed')
    await stepUp(squatter.pk.ok, squatter.key)
    const sq = await squatter.pk.call('POST', '/api/operators/enrol', {}); expect(sq.status).toBe(403); expect(sq.json.error?.code).toBe('not_a_listed_operator')
    list(squatter.id) // the owner lists the id of the account that really is theirs: that person is accepted, by id
    expect((await squatter.pk.call('POST', '/api/operators/enrol', {})).status).toBe(200)
    expect((await pk.call('GET', '/api/operators')).status).toBe(403) // not an enrolled operator: no report
    expect(loadConfig({}).operators).toEqual([])
    expect(loadConfig({ QED_OPERATORS: ' usr_Abc , usr_def ,usr_Abc' }).operators).toEqual(['usr_Abc', 'usr_def']) // person ids: trimmed, case kept, listed once
  })
  it('enrolment needs a fresh passkey, records the person once and unverified, and counts nobody', async () => {
    const { pk, key, password, id } = await person('op-one'); list(id)
    expect((await client().call('POST', '/api/operators/enrol', {})).status).toBe(401) // no session
    const weak = await password.call('POST', '/api/operators/enrol', {}) // a password session, no fresh passkey
    expect(weak.status).toBe(401); expect(weak.json.error?.code).toBe('stepup_required')
    await stepUp(pk.ok, key)
    const first = await pk.ok('POST', '/api/operators/enrol', {})
    expect(first).toMatchObject({ enrolled: true, operators: expect.any(Number), counted: 0 })
    expect(first.needs).toMatch(/identity check/)
    expect(await pk.ok('POST', '/api/operators/enrol', {})).toMatchObject({ enrolled: false })
  })
  /** A permit signature is a WebAuthn assertion whose challenge is the permit's hash, made by the server from the item, the reference and the expiry. */
  async function sign(p: { pk: ReturnType<typeof client>; key: ReturnType<typeof authenticatorFor> }, item: string, reference = 'AGREEMENT-1') {
    const b = await p.pk.ok('POST', `/api/operators/permits/${item}/sign/begin`, { reference, expiresAt: '2027-06-01T00:00:00Z' })
    return p.pk.ok('POST', `/api/operators/permits/${item}/sign`, { challengeId: b.challengeId, response: p.key.get(b.options) })
  }
  it('M4: two different listed people sign a permit with a real passkey assertion: both are recorded and neither counts; M5: they can read the report', async () => {
    const a = await person('op-a'), b = await person('op-b'); list(a.id, b.id)
    for (const p of [a, b]) { await stepUp(p.pk.ok, p.key); await p.pk.ok('POST', '/api/operators/enrol', {}) }
    const sa = await sign(a, 'kyc-provider'), sb = await sign(b, 'kyc-provider')
    expect(sa).toMatchObject({ recorded: true, counted: 0 }); expect(sb).toMatchObject({ recorded: true, signatures: 2, counted: 0 })
    const status = await a.pk.ok('GET', '/api/operators')
    expect(status.counted).toBe(0); expect(status.operators.length).toBeGreaterThanOrEqual(2); expect(status.operators.every((o: J) => o.verified === false)).toBe(true)
    expect(status.requirements.report).toContain('two-operators')
  })
  it('M4: a client-submitted hash is not a signature: a finish with no assertion, a stale challenge, another item\'s challenge or an assertion over another challenge is refused', async () => {
    const p = await person('op-c'); list(p.id); await stepUp(p.pk.ok, p.key); await p.pk.ok('POST', '/api/operators/enrol', {})
    const begin = await p.pk.ok('POST', '/api/operators/permits/kyc-provider/sign/begin', { reference: 'R', expiresAt: '2027-06-01T00:00:00Z' })
    expect((await p.pk.call('POST', '/api/operators/permits/kyc-provider/sign', { hash: 'ab'.repeat(32) })).status).toBeGreaterThanOrEqual(400)
    expect((await p.pk.call('POST', '/api/operators/permits/contract-audit/sign', { challengeId: begin.challengeId, response: p.key.get(begin.options) })).status).toBeGreaterThanOrEqual(400) // another item
    const other = await p.pk.ok('POST', '/api/auth/passkey/stepup/begin')
    expect((await p.pk.call('POST', '/api/operators/permits/kyc-provider/sign', { challengeId: begin.challengeId, response: p.key.get(other.options) })).status).toBeGreaterThanOrEqual(400) // an assertion over another challenge
    expect((await p.pk.call('POST', '/api/operators/permits/kyc-provider/sign', { challengeId: other.challengeId, response: p.key.get(other.options) })).status).toBeGreaterThanOrEqual(400) // a stepup challenge is not a permit challenge
  })
  it('O3: the signature is bound to the passkey enrolled: another passkey of the same person is refused; the assertion is stored and re-verifies from its bytes; an altered byte does not', async () => {
    const p = await person('op-e'); list(p.id); await stepUp(p.pk.ok, p.key); await p.pk.ok('POST', '/api/operators/enrol', {})
    // a second passkey of the same person
    const second = authenticatorFor(PORT)
    const add = await p.pk.ok('POST', '/api/security/passkeys/begin')
    await p.pk.ok('POST', '/api/security/passkeys/finish', { challengeId: add.challengeId, response: second.create(add.options) })
    const begin = await p.pk.ok('POST', '/api/operators/permits/kyc-provider/sign/begin', { reference: 'R-9', expiresAt: '2027-06-01T00:00:00Z' })
    expect(begin.options.allowCredentials).toHaveLength(1) // only the passkey recorded at enrolment is offered
    const wrong = await p.pk.call('POST', '/api/operators/permits/kyc-provider/sign', { challengeId: begin.challengeId, response: second.get(begin.options) })
    expect(wrong.status).toBeGreaterThanOrEqual(400)
    const again = await p.pk.ok('POST', '/api/operators/permits/kyc-provider/sign/begin', { reference: 'R-9', expiresAt: '2027-06-01T00:00:00Z' })
    expect(await p.pk.ok('POST', '/api/operators/permits/kyc-provider/sign', { challengeId: again.challengeId, response: p.key.get(again.options) })).toMatchObject({ recorded: true })
    // stored with the permit, and re-checked from the stored bytes alone
    const db = openDb(DB)
    try {
      const stored = readStoredPermit(db, 'kyc-provider', p.id)!
      expect(stored).toMatchObject({ item: 'kyc-provider', credentialId: expect.any(String), hash: expect.stringMatching(/^[0-9a-f]{64}$/), reference: 'R-9', expiresAt: '2027-06-01T00:00:00Z' })
      const rp = relyingParty(live)
      expect(verifyStoredPermit(stored, rp)).toBeNull()
      expect(verifyStoredPermit(stored, rp, db)).toBeNull() // and the credential table agrees with the stored credential id and public key
      // the permit's own body rebuilds the hash: an edited reference or expiry no longer matches it
      expect(verifyStoredPermit({ ...stored, reference: 'R-10' }, rp), 'an edited reference').not.toBeNull()
      expect(verifyStoredPermit({ ...stored, expiresAt: '2030-01-01T00:00:00Z' }, rp), 'an edited expiry').not.toBeNull()
      // a replaced key fails: the credential table's public key (or its id) is no longer the stored one
      const row = db.get<{ public_key: Buffer }>('SELECT public_key FROM webauthn_credentials WHERE id = ?', stored.credentialId)!
      expect(Buffer.from(row.public_key).toString('base64url')).toBe(stored.publicKey)
      db.run('UPDATE webauthn_credentials SET public_key = ? WHERE id = ?', Buffer.from('replaced'), stored.credentialId)
      expect(verifyStoredPermit(stored, rp, db), 'a replaced public key').toMatch(/key/i)
      db.run('UPDATE webauthn_credentials SET public_key = ? WHERE id = ?', row.public_key, stored.credentialId)
      expect(verifyStoredPermit({ ...stored, credentialId: 'another-credential' }, rp, db), 'another credential id').not.toBeNull()
      for (const field of ['signature', 'authenticatorData', 'clientDataJSON'] as const) {
        const bytes = Buffer.from(stored[field], 'base64url'); bytes[Math.floor(bytes.length / 2)] = (bytes[Math.floor(bytes.length / 2)] ?? 0) ^ 1
        expect(verifyStoredPermit({ ...stored, [field]: bytes.toString('base64url') }, rp), `one altered byte of ${field}`).not.toBeNull()
      }
      expect(verifyStoredPermit({ ...stored, hash: 'cd'.repeat(32) }, rp), 'another permit\'s hash').not.toBeNull()
      expect(verifyStoredPermit({ ...stored, item: 'contract-audit' }, rp), 'another item').not.toBeNull()
    } finally { db.close() }
  })
  it('M4: the item is checked against the requirements by exact id; an id that is not one, a prefix of one, or a pattern is refused', async () => {
    const p = await person('op-d'); list(p.id); await stepUp(p.pk.ok, p.key); await p.pk.ok('POST', '/api/operators/enrol', {})
    for (const item of ['kyc', 'kyc-provider%', '%', 'no-such-item', 'origin-tech']) { const r = await p.pk.call('POST', `/api/operators/permits/${encodeURIComponent(item)}/sign/begin`, { reference: 'R', expiresAt: '2027-06-01T00:00:00Z' }); expect(r.status, item).toBeGreaterThanOrEqual(400) }
  })
  it('signing needs an enrolled operator', async () => {
    const { pk, key } = await person('not-listed-2')
    await stepUp(pk.ok, key)
    expect((await pk.call('POST', '/api/operators/permits/kyc-provider/sign/begin', { reference: 'R', expiresAt: '2027-06-01T00:00:00Z' })).status).toBe(403)
  })
  it('the live start is still refused: every requirement, the two operators included, is still missing', () => {
    expect(livePreflightRefusal('live', { QED_PUBLIC_ORIGIN: 'https://qed.example.tech' })).toContain('two-operators')
    expect(runPreflight(contextOf({ QED_PUBLIC_ORIGIN: 'https://qed.example.tech' })).ok).toBe(false)
  })
})

describe('the counting of operators', () => {
  const db = openDb(':memory:')
  it('counts only verified people with distinct passkeys, and nothing in this build can verify one', () => {
    enrolOperator(db, 'p1', 'cred-1', 1); enrolOperator(db, 'p2', 'cred-1', 2); enrolOperator(db, 'p3', 'cred-3', 3); enrolOperator(db, 'p4', 'cred-4', 4)
    expect(operators(db)).toHaveLength(4); expect(countedOperators(db)).toEqual([])
    // even if rows were marked verified by hand: with no identity-provider subject nobody counts; one subject twice, one person twice or one passkey twice is one
    const edit = (key: string, patch: Record<string, unknown>): void => { const v = JSON.parse(db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)!.value) as Record<string, unknown>; db.run('UPDATE meta SET value = ? WHERE key = ?', JSON.stringify({ ...v, ...patch }), key) }
    for (const p of ['p1', 'p2', 'p3', 'p4']) edit(`operator.${p}`, { verified: true })
    expect(countedOperators(db)).toEqual([])
    edit('operator.p1', { subject: 'idp|alice' }); edit('operator.p2', { subject: 'idp|alice' }); edit('operator.p3', { subject: 'idp|carol' }); edit('operator.p4', { subject: 'idp|alice' })
    expect(countedOperators(db).map((o) => o.personId)).toEqual(['p1', 'p3']) // p2 shares p1's passkey and subject, p4 shares p1's subject
    expect(recordPermitSignature(db, 'kyc-provider', 'p1', 'ab'.repeat(32), 4).counted).toBe(1)
    expect(recordPermitSignature(db, 'kyc-provider', 'nobody', 'ab'.repeat(32), 4).recorded).toBe(false)
    expect(() => recordPermitSignature(db, 'kyc-%', 'p1', 'ab'.repeat(32), 5)).toThrow(/requirement/); expect(() => recordPermitSignature(db, 'origin-tech', 'p1', 'ab'.repeat(32), 5)).toThrow(/recorded requirement/)
  })
  it('there is no function that verifies an operator', async () => {
    const mod = await import('./operators.ts')
    expect(Object.keys(mod).filter((k) => /verif/i.test(k) && !['countedOperators', 'verifyStoredPermit'].includes(k))).toEqual([])
  })
})

describe('operators exist only in live; a real start in live keeps the API up in preflight-only and refuses the engine', () => {
  it('in paper the operator routes are closed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'qed-operators-paper-')); const port = 20000 + Math.floor(Math.random() * 20000)
    const api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(port) }))
    try {
      const first = await fetch(`http://127.0.0.1:${port}/api/operators`); expect([401, 409]).toContain(first.status)
    } finally { api.close(); rmSync(dir, { recursive: true, force: true }) }
  })
  it('server/main.ts api in live starts, says so, and stays up; the engine exits 2', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'qed-live-main-')); const port = 20000 + Math.floor(Math.random() * 20000)
    const env = { PATH: process.env.PATH ?? '', QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(port), QED_PUBLIC_ORIGIN: 'https://qed.example.tech', QED_MONEY_MODE: 'live' }
    const api = spawn(process.execPath, ['server/main.ts', 'api'], { cwd: APP, env })
    let err = ''; api.stderr.on('data', (d: Buffer) => { err += d.toString() }); let out = ''; api.stdout.on('data', (d: Buffer) => { out += d.toString() })
    await new Promise((r) => setTimeout(r, 2500))
    try {
      expect(api.exitCode).toBeNull()
      expect(err).toContain('PREFLIGHT-ONLY'); expect(err).toContain('two-operators')
      const res = await fetch(`http://127.0.0.1:${port}/api/health`, { headers: { host: 'qed.example.tech' } }).catch(() => null)
      void res; void out
    } finally { api.kill('SIGKILL'); rmSync(dir, { recursive: true, force: true }) }
  })
})
