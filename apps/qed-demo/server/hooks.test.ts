/**
 * Webhooks (ADR-3 section 4, amendment A3): unsigned; signed for the other mode; stale; re-serialised (same content, different bytes);
 * form-encoded; a burst; a replay; one naming an object QED did not create or another household's. Through the framework with a signed-and-timestamped
 * test scheme (Postmark signs nothing, so it cannot show stale or re-serialised), and through the real API for where the path family is dispatched.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { Readable } from 'node:stream'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { startApi } from './api.ts'
import { loadConfig, openDb } from './core.ts'
import { createHooks, hookSecretName, HOOK_FAILED_PER_MINUTE, HOOK_SECRET_MIN_LENGTH } from './hooks.ts'
import type { HookVerifier } from './adapters/types.ts'

const SECRETS = { paper: 'paper-secret-0123456789abcdef', sandbox: 'sandbox-secret-0123456789abcdef', live: 'live-secret-0123456789abcdef' }
const sign = (secret: string, t: number, raw: string): string => `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}`

/** A Stripe-like scheme: a header with a timestamp and an HMAC over `<timestamp>.<raw body>`, a five-minute tolerance. */
const testhmac: HookVerifier = {
  scheme: 'test: HMAC-SHA256 over "<t>.<raw body>"', toleranceMs: 5 * 60_000, maxBytes: 10_000,
  checkHeaders(headers) {
    const h = headers['x-test-signature']
    if (!h) return 'unsigned'
    return /^t=\d{10,15},v1=[0-9a-f]{64}$/.test(h) ? 'ok' : 'bad-signature'
  },
  verify({ rawBody, headers, secret, now }) {
    const h = headers['x-test-signature']
    if (!h) return { ok: false, reason: 'unsigned' }
    const m = /^t=(\d{10,15}),v1=([0-9a-f]{64})$/.exec(h)
    if (!m) return { ok: false, reason: 'bad-signature' }
    const want = Buffer.from(createHmac('sha256', secret).update(`${m[1]}.${rawBody.toString('utf8')}`).digest('hex'))
    if (!timingSafeEqual(Buffer.from(m[2]!), want)) return { ok: false, reason: 'bad-signature' }
    if (Math.abs(now - Number(m[1])) > 5 * 60_000) return { ok: false, reason: 'stale' }
    let j: { id?: unknown; type?: unknown; object?: unknown }
    try { j = JSON.parse(rawBody.toString('utf8')) as typeof j } catch { return { ok: false, reason: 'malformed' } }
    if (typeof j.id !== 'string' || typeof j.type !== 'string') return { ok: false, reason: 'malformed' }
    return { ok: true, event: { eventId: j.id, kind: j.type, objectRef: typeof j.object === 'string' ? j.object : null, eventTime: Number(m[1]), hint: { type: j.type } } }
  },
}

describe('the hooks framework', () => {
  let srv: Server, port: number
  let db = openDb(':memory:')
  let mode: 'paper' | 'sandbox' | 'live' = 'paper'
  let hooks = createHooks({ db, mode, env: {}, verifiers: { testhmac } })
  const NOW = Date.parse('2026-12-10T10:00:00Z')
  const env = { [hookSecretName('testhmac', 'paper')]: SECRETS.paper, [hookSecretName('testhmac', 'sandbox')]: SECRETS.sandbox, [hookSecretName('testhmac', 'live')]: SECRETS.live }
  beforeAll(async () => {
    srv = createServer((req, res) => { void hooks.handle(req, new URL(req.url ?? '/', 'http://x').pathname, '127.0.0.1', NOW).then((a) => { res.writeHead(a.status, { 'content-type': 'application/json' }); res.end(JSON.stringify(a.body)) }) })
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
    port = (srv.address() as { port: number }).port
  })
  afterAll(() => { srv.closeAllConnections(); srv.close() })
  beforeEach(() => {
    db = openDb(':memory:'); mode = 'paper'
    hooks = createHooks({ db, mode, env, verifiers: { testhmac } })
    db.run("INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES ('usr_a', 'a', 'A', 'x', 1), ('usr_b', 'b', 'B', 'x', 1)")
  })
  const post = async (body: string, headers: Record<string, string> = {}, path = '/hooks/testhmac', method = 'POST') => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers, body: method === 'POST' ? body : undefined })
    return { status: r.status, json: (await r.json()) as Record<string, any> }
  }
  const signed = (obj: unknown, secret = SECRETS.paper, t = NOW) => { const raw = JSON.stringify(obj); return { raw, headers: { 'x-test-signature': sign(secret, t, raw), 'content-type': 'application/json' } } }
  const events = () => db.all<{ event_id: string; user_id: string | null; outcome: string; object_ref: string | null }>('SELECT event_id, user_id, outcome, object_ref FROM webhook_events ORDER BY event_id')
  const seedObject = (user: string, ref: string, key = `key:${ref}-0000001`) => {
    db.run("INSERT INTO approvals (id, user_id, purpose, subject, document, doc_hash, nonce, created_at, expires_at) VALUES (?, ?, 'action', 's', '{}', 'h', 'n', 1, 2)", `apr_${ref}`, user)
    db.run("INSERT INTO outbox (id, user_id, port, provider, operation, idempotency_key, request_json, request_hash, authority, direction, lane, approval_id, written_mode, state, provider_ref, next_attempt_at, created_at, updated_at) VALUES (?, ?, 'payments', 'testhmac', 'payout', ?, '{}', 'h', 'approval', 'raising', 'normal', ?, 'paper', 'accepted', ?, 1, 1, 1)", `obx_${ref}`, user, key, `apr_${ref}`, ref)
  }

  it('accepts a correctly signed event and records only the allow-listed hint', async () => {
    seedObject('usr_a', 'pay_1')
    const s = signed({ id: 'evt_1', type: 'payment.settled', object: 'pay_1', secretish: 'x', recipient: 'someone@example.com' })
    expect(await post(s.raw, s.headers)).toEqual({ status: 200, json: { ok: true } })
    expect(events()).toEqual([{ event_id: 'evt_1', user_id: 'usr_a', outcome: 'hint', object_ref: 'pay_1' }])
    expect(db.get<{ hint_json: string }>('SELECT hint_json FROM webhook_events')!.hint_json).toBe('{"type":"payment.settled"}')
  })
  it('refuses an unsigned event, a wrong signature and a malformed header: nothing is recorded', async () => {
    const s = signed({ id: 'evt_2', type: 't', object: 'pay_2' })
    expect((await post(s.raw, {})).status).toBe(401)
    expect((await post(s.raw, { 'x-test-signature': 'garbage' })).status).toBe(401)
    expect((await post(s.raw, { 'x-test-signature': sign(SECRETS.paper.replace('paper', 'papEr'), NOW, s.raw) })).status).toBe(401)
    expect(events()).toEqual([])
  })
  it('an event signed for the other modes\' secrets is refused in this one, and the log says which', async () => {
    const o = { id: 'evt_3', type: 't', object: 'pay_3' }
    for (const other of ['sandbox', 'live'] as const) {
      const s = signed(o, SECRETS[other])
      expect((await post(s.raw, s.headers)).status).toBe(401)
    }
    expect(events()).toEqual([])
    // refusals are COUNTED (one audit line a minute at most), by provider and reason
    const counted = { ...JSON.parse(db.get<{ detail_json: string }>("SELECT detail_json FROM audit WHERE action = 'hook.refusals'")?.detail_json ?? '{}'), ...hooks.pendingRefusals() }
    expect(counted).toMatchObject({ 'testhmac|signed for sandbox mode, refused in paper': 1, 'testhmac|signed for live mode, refused in paper': 1 })
    // and the reverse: this installation as `live` refuses the paper secret
    mode = 'live'; hooks = createHooks({ db, mode, env, verifiers: { testhmac } })
    const p = signed(o, SECRETS.paper)
    expect((await post(p.raw, p.headers)).status).toBe(401)
    const l = signed(o, SECRETS.live)
    expect((await post(l.raw, l.headers)).status).toBe(200)
  })
  it('a timestamp outside the tolerance is refused (even with a valid signature over it)', async () => {
    const s = signed({ id: 'evt_4', type: 't', object: 'pay_4' }, SECRETS.paper, NOW - 6 * 60_000)
    expect((await post(s.raw, s.headers)).json.error.code).toBe('stale')
    const f = signed({ id: 'evt_4', type: 't', object: 'pay_4' }, SECRETS.paper, NOW + 6 * 60_000)
    expect((await post(f.raw, f.headers)).json.error.code).toBe('stale')
    expect(events()).toEqual([])
  })
  it('a re-serialised body (same content, different bytes) does not verify: the signature is over the exact bytes', async () => {
    const o = { id: 'evt_5', type: 't', object: 'pay_5' }
    const s = signed(o)
    const reserialised = JSON.stringify(o, null, 2)
    expect((await post(reserialised, s.headers)).status).toBe(401)
    expect((await post(s.raw.replace('{', '{ '), s.headers)).status).toBe(401)
    expect((await post(s.raw, s.headers)).status).toBe(200)
  })
  it('a form-encoded body is refused', async () => {
    const raw = 'id=evt_6&type=t&object=pay_6'
    expect((await post(raw, { 'x-test-signature': sign(SECRETS.paper, NOW, raw), 'content-type': 'application/x-www-form-urlencoded' })).json.error.code).toBe('malformed')
    expect(events()).toEqual([])
  })
  it('a replay changes nothing', async () => {
    seedObject('usr_a', 'pay_7')
    const s = signed({ id: 'evt_7', type: 't', object: 'pay_7' })
    expect((await post(s.raw, s.headers)).json).toEqual({ ok: true })
    expect((await post(s.raw, s.headers)).json).toEqual({ ok: true, duplicate: true })
    expect(events()).toHaveLength(1)
  })
  it('an event naming an object QED did not create is recorded with no household and ignored', async () => {
    const s = signed({ id: 'evt_8', type: 't', object: 'pay_unknown' })
    expect((await post(s.raw, s.headers)).status).toBe(200)
    expect(events()).toEqual([{ event_id: 'evt_8', user_id: null, outcome: 'ignored-unknown-object', object_ref: 'pay_unknown' }])
  })
  it('an event reaches a household only through the object that household created: one naming another household\'s object is that household\'s, never a claim by the sender', async () => {
    seedObject('usr_a', 'pay_a'); seedObject('usr_b', 'pay_b')
    for (const [id, obj] of [['evt_9a', 'pay_a'], ['evt_9b', 'pay_b']] as const) { const s = signed({ id, type: 't', object: obj, userId: 'usr_a', household: 'usr_a' }); await post(s.raw, s.headers) }
    expect(events()).toEqual([{ event_id: 'evt_9a', user_id: 'usr_a', outcome: 'hint', object_ref: 'pay_a' }, { event_id: 'evt_9b', user_id: 'usr_b', outcome: 'hint', object_ref: 'pay_b' }])
  })
  it('has its own rate limit per provider, and a provider\'s burst does not touch another\'s', async () => {
    const limited = createHooks({ db, mode, env: { ...env, [hookSecretName('other', 'paper')]: SECRETS.paper }, verifiers: { testhmac, other: testhmac }, perMinute: 3 })
    hooks = limited
    const codes: number[] = []
    for (let i = 0; i < 5; i++) { const s = signed({ id: `evt_b${i}`, type: 't' }); codes.push((await post(s.raw, s.headers)).status) }
    expect(codes).toEqual([200, 200, 200, 429, 429])
    const s = signed({ id: 'evt_o', type: 't' })
    expect((await post(s.raw, s.headers, '/hooks/other')).status).toBe(200)
  })
  it('an oversized body is refused before it is read in full', async () => {
    const raw = JSON.stringify({ id: 'evt_big', type: 't', pad: 'x'.repeat(20_000) })
    expect((await post(raw, { 'x-test-signature': sign(SECRETS.paper, NOW, raw) })).status).toBe(413)
  })
  it('only POST; an unknown provider and a provider with no secret for this mode do not exist', async () => {
    expect((await post('', {}, '/hooks/testhmac', 'GET')).status).toBe(405)
    expect((await post('{}', {}, '/hooks/nobody')).status).toBe(404)
    expect((await post('{}', {}, '/hooks/testhmac/extra')).status).toBe(404)
    hooks = createHooks({ db, mode, env: {}, verifiers: { testhmac } })
    expect((await post('{}', {})).status).toBe(404)
    hooks = createHooks({ db, mode, env: { [hookSecretName('testhmac', 'paper')]: 'x'.repeat(HOOK_SECRET_MIN_LENGTH - 1) }, verifiers: { testhmac } })
    expect((await post('{}', {})).status).toBe(404)
    expect(hooks.accepting()).toEqual([])
  })
  it('a secret may come from a file named by _FILE, and an unreadable file means the provider is not there', async () => {
    const f = createHooks({ db, mode, env: { [`${hookSecretName('testhmac', 'paper')}_FILE`]: '/x' }, verifiers: { testhmac }, readFile: () => `${SECRETS.paper}\n` })
    expect(f.accepting()).toEqual(['testhmac'])
    const g = createHooks({ db, mode, env: { [`${hookSecretName('testhmac', 'paper')}_FILE`]: '/x' }, verifiers: { testhmac }, readFile: () => { throw new Error('no') } })
    expect(g.accepting()).toEqual([])
  })
})

describe('M8: the hooks path is no looser than the JSON path', () => {
  const NOW = Date.parse('2026-12-10T10:00:00Z')
  const env = { [hookSecretName('testhmac', 'paper')]: SECRETS.paper }
  it('the headers are checked first: a request with no or a bad signature is refused without its body being read, however large it declares itself', async () => {
    const db = openDb(':memory:')
    const hooks = createHooks({ db, mode: 'paper', env, verifiers: { testhmac } })
    let read = 0
    const mk = (headers: Record<string, string>) => { const req = new Readable({ read() { read++; this.push(Buffer.alloc(10)) } }) as unknown as IncomingMessage; (req as { headers: unknown }).headers = headers; (req as { method: string }).method = 'POST'; return req }
    for (const h of [{ 'content-length': '999999' }, { 'content-length': '50', 'x-test-signature': 'garbage' }]) {
      const a = await hooks.handle(mk(h as Record<string, string>), '/hooks/testhmac', '1.2.3.4', NOW)
      expect(a.status).toBe(401)
    }
    expect(read).toBe(0)
  })
  it('a declared length over the limit is refused on the header, and a stream that outgrows it is destroyed', async () => {
    const db = openDb(':memory:')
    const hooks = createHooks({ db, mode: 'paper', env, verifiers: { testhmac } })
    const sig = { 'x-test-signature': sign(SECRETS.paper, NOW, 'x') }
    let destroyed = false
    const big = new Readable({ read() { this.push(Buffer.alloc(4000)) }, destroy(e, cb) { destroyed = true; cb(e) } }) as unknown as IncomingMessage
    ;(big as { headers: unknown }).headers = sig; (big as { method: string }).method = 'POST'
    expect((await hooks.handle(big, '/hooks/testhmac', '1.2.3.4', NOW)).status).toBe(413)
    expect(destroyed).toBe(true)
    const declared = new Readable({ read() { this.push(null) } }) as unknown as IncomingMessage
    ;(declared as { headers: unknown }).headers = { ...sig, 'content-length': '20000' }; (declared as { method: string }).method = 'POST'
    expect((await hooks.handle(declared, '/hooks/testhmac', '1.2.3.4', NOW)).status).toBe(413)
  })
  it('a hook is handed the raw bytes as a Buffer: a signature is checked over exactly what was received, even bytes that are not valid UTF-8', async () => {
    const db = openDb(':memory:')
    let got: Buffer | null = null
    const spy: HookVerifier = { ...testhmac, maxBytes: 1000, verify: (i) => { got = i.rawBody; return { ok: false, reason: 'malformed' } } }
    const hooks = createHooks({ db, mode: 'paper', env, verifiers: { testhmac: spy } })
    const bytes = Buffer.from([0x7b, 0xff, 0xfe, 0x80, 0x7d, 0x0d, 0x0a])
    const req = Readable.from([bytes.subarray(0, 3), bytes.subarray(3)]) as unknown as IncomingMessage
    ;(req as { headers: unknown }).headers = { 'x-test-signature': sign(SECRETS.paper, NOW, 'x'), 'content-length': String(bytes.length) }; (req as { method: string }).method = 'POST'
    await hooks.handle(req, '/hooks/testhmac', '1.2.3.4', NOW)
    expect(Buffer.isBuffer(got)).toBe(true)
    expect(Buffer.compare(got as unknown as Buffer, bytes)).toBe(0)
  })
  it('refusals are counted, not written one by one: a thousand bad requests write no audit line each, and an address that keeps failing is cut off', async () => {
    const db = openDb(':memory:')
    const hooks = createHooks({ db, mode: 'paper', env, verifiers: { testhmac }, perMinute: 100_000 })
    const codes: number[] = []
    for (let i = 0; i < 1000; i++) {
      const req = new Readable({ read() { this.push(null) } }) as unknown as IncomingMessage
      ;(req as { headers: unknown }).headers = {}; (req as { method: string }).method = 'POST'
      codes.push((await hooks.handle(req, '/hooks/testhmac', '1.2.3.4', NOW + i)).status)
    }
    expect(db.get<{ n: number }>("SELECT COUNT(*) n FROM audit WHERE action = 'hook.refused'")!.n).toBe(0)
    expect(db.get<{ n: number }>("SELECT COUNT(*) n FROM audit WHERE action = 'hook.refusals'")!.n).toBeLessThanOrEqual(1)
    const counted = Object.values(hooks.pendingRefusals()).reduce((a, b) => a + b, 0) + Object.values(JSON.parse(db.get<{ detail_json: string }>("SELECT detail_json FROM audit WHERE action = 'hook.refusals'")!.detail_json) as Record<string, number>).reduce((a, b) => a + b, 0)
    expect(counted).toBe(HOOK_FAILED_PER_MINUTE)
    expect(codes.filter((c) => c === 401)).toHaveLength(HOOK_FAILED_PER_MINUTE)
    expect(codes.filter((c) => c === 429)).toHaveLength(1000 - HOOK_FAILED_PER_MINUTE)
  })
  it('a flood of unsigned requests does not stop a signed one: only a signed request counts against the provider\'s limit, and the flood is limited per address with its own cap', async () => {
    const db = openDb(':memory:')
    const hooks = createHooks({ db, mode: 'paper', env, verifiers: { testhmac }, perMinute: 3 })
    const unsigned = (ip: string) => { const req = new Readable({ read() { this.push(null) } }) as unknown as IncomingMessage; (req as { headers: unknown }).headers = {}; (req as { method: string }).method = 'POST'; return hooks.handle(req, '/hooks/testhmac', ip, NOW) }
    for (let i = 0; i < 500; i++) await unsigned('6.6.6.6') // the attacker's flood, from one address (cut off after the cap) and then from many
    for (let i = 0; i < 200; i++) await unsigned(`7.7.${i % 250}.${i}`)
    const raw = JSON.stringify({ id: 'evt_real', type: 'three-d-secure.challenge', object: 'pay_x' })
    const signedReq = (): IncomingMessage => { const req = Readable.from([Buffer.from(raw)]) as unknown as IncomingMessage; (req as { headers: unknown }).headers = { 'x-test-signature': sign(SECRETS.paper, NOW, raw), 'content-length': String(raw.length) }; (req as { method: string }).method = 'POST'; return req }
    expect((await hooks.handle(signedReq(), '/hooks/testhmac', '8.8.8.8', NOW)).status).toBe(200)
    // and the provider's own limit still holds for signed requests
    const more = [] as number[]
    for (let i = 0; i < 4; i++) { const r2 = JSON.stringify({ id: `evt_${i}`, type: 't' }); const q = Readable.from([Buffer.from(r2)]) as unknown as IncomingMessage; (q as { headers: unknown }).headers = { 'x-test-signature': sign(SECRETS.paper, NOW, r2), 'content-length': String(r2.length) }; (q as { method: string }).method = 'POST'; more.push((await hooks.handle(q, '/hooks/testhmac', '8.8.8.8', NOW)).status) }
    expect(more.filter((c) => c === 429).length).toBeGreaterThan(0)
  })
  it('an address over the failed-request cap has its connection destroyed on overflow', async () => {
    const db = openDb(':memory:')
    const hooks = createHooks({ db, mode: 'paper', env, verifiers: { testhmac } })
    let last: Awaited<ReturnType<typeof hooks.handle>> | null = null
    for (let i = 0; i < HOOK_FAILED_PER_MINUTE + 1; i++) { const req = new Readable({ read() { this.push(null) } }) as unknown as IncomingMessage; (req as { headers: unknown }).headers = {}; (req as { method: string }).method = 'POST'; last = await hooks.handle(req, '/hooks/testhmac', '9.9.9.9', NOW) }
    expect(last).toMatchObject({ status: 429, close: true })
  })
})

describe('the path family in the real API: after the host check, before the non-GET rule', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-hooks-'))
  const PORT = 14500 + Math.floor(Math.random() * 10)
  const BASIC = 'hookuser:hookpass-for-paper-mode'
  let api: ReturnType<typeof startApi>
  const saved = process.env[hookSecretName('postmark', 'paper')]
  beforeAll(() => { process.env[hookSecretName('postmark', 'paper')] = BASIC; api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT) })) })
  afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }); if (saved === undefined) delete process.env[hookSecretName('postmark', 'paper')]; else process.env[hookSecretName('postmark', 'paper')] = saved })
  const url = `http://127.0.0.1:${PORT}`
  const event = { RecordType: 'Delivery', MessageID: '883953f4-6105-42a2-a16a-77a8eac79483', DeliveredAt: '2026-12-10T10:00:00Z', Recipient: 'x@example.com' }
  const basic = (s: string) => `Basic ${Buffer.from(s).toString('base64')}`

  it('a POST with no Origin, no client header and no session reaches the verifier (the JSON dispatcher would refuse it), and a good credential is accepted', async () => {
    const bad = await fetch(`${url}/hooks/postmark`, { method: 'POST', body: JSON.stringify(event) })
    expect(bad.status).toBe(401)
    const r = await fetch(`${url}/hooks/postmark`, { method: 'POST', headers: { authorization: basic(BASIC) }, body: JSON.stringify(event) })
    expect([r.status, await r.json()]).toEqual([200, { ok: true }])
    expect(api.ctx.db.get<{ n: number }>('SELECT COUNT(*) n FROM webhook_events')!.n).toBe(1)
    const refused = await fetch(`${url}/hooks/postmark`, { method: 'POST', headers: { authorization: basic('hookuser:another-mode-secret-x') }, body: JSON.stringify(event) })
    expect(refused.status).toBe(401)
  })
  it('the host check still comes first: a wrong Host header never reaches it', async () => {
    const r = await fetch(`${url}/hooks/postmark`, { method: 'POST', headers: { host: 'evil.example', authorization: basic(BASIC) }, body: JSON.stringify(event) }).catch(() => null)
    // fetch forbids overriding Host; use a raw request instead
    void r
    const { request } = await import('node:http')
    const status = await new Promise<number>((done) => { const q = request({ host: '127.0.0.1', port: PORT, path: '/hooks/postmark', method: 'POST', headers: { host: 'evil.example', authorization: basic(BASIC) } }, (res) => { res.resume(); done(res.statusCode ?? 0) }); q.end(JSON.stringify(event)) })
    expect(status).toBe(421)
  })
  it('the per-address throttle applies to /hooks/ as to the JSON path', async () => {
    const dir2 = mkdtempSync(join(tmpdir(), 'qed-hooks-thr-'))
    const P2 = 14515
    const api2 = startApi(loadConfig({ QED_DB: join(dir2, 'qed.db'), QED_API_PORT: String(P2), QED_REQUESTS_PER_MINUTE: '60', QED_TEST_STACK: '1' }))
    try {
      const codes: number[] = []
      for (let i = 0; i < 70; i++) codes.push((await fetch(`http://127.0.0.1:${P2}/hooks/postmark`, { method: 'POST', headers: { authorization: basic(BASIC) }, body: JSON.stringify(event) })).status)
      expect(codes.includes(429)).toBe(true)
      expect(codes.slice(0, 3)).toEqual([200, 200, 200])
      expect(codes.filter((c) => c === 429).length).toBeGreaterThan(5)
    } finally { api2.close(); rmSync(dir2, { recursive: true, force: true }) }
  })
  it('a provider with no secret is not there; a non-/api/ POST that is not a hook is still refused', async () => {
    expect((await fetch(`${url}/hooks/nobody`, { method: 'POST', body: '{}' })).status).toBe(404)
    expect((await fetch(`${url}/not-a-hook`, { method: 'POST', body: '{}' })).status).toBe(405)
    expect((await fetch(`${url}/hookshot/x`, { method: 'POST', body: '{}' })).status).toBe(405)
    // the JSON dispatcher is unchanged: a changing /api route with no client header is refused
    expect((await fetch(`${url}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(403)
  })
})
