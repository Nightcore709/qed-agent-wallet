/**
 * R15 FIN-B independent security review of the public judge surface (lane JUDGE, merged at 82756673 or later), 28 Nov 2026.
 * A same-model-family reviewer's tests, not the author's; a failing test is a finding and is left failing.
 *
 *   J1  traversal in every parameter of the six public routes: encoded, double-encoded, unicode, absolute, NUL, very long,
 *       dot names; nothing outside the two evidence folders is served, and no database or system file is.
 *   J2  method confusion: HEAD, OPTIONS, POST, PUT, DELETE, and a POST with a GET override header.
 *   J3  headers: no-store, nosniff, a policy; no cookie set; a session cookie sent with the request changes nothing.
 *   J4  the in-memory limit: 120 a minute per address; a spoofed X-Forwarded-For does not choose the address behind one
 *       trusted hop; and other addresses cannot reset one address's count.
 *   J5  the reverse: by this test's own enumeration of the route table and by calling every GET route signed out, no
 *       route but the six public ones and the sign-in, health and readiness ones answers without a session.
 *   J6  what is served carries none of the published development keys.
 *
 * Over HTTP against the real API (startApi) on a loopback port the system chooses, on a scratch database, reading the repository's evidence.
 *
 *   npx vitest run server/judge-public.r15-review.test.ts --maxWorkers=1
 *
 * QED_R15_SEED=1 adds one session route to the "must answer 401" walk with a public expectation (a seeded fault): J5 fails.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { freePort, RUN } from './r15-review-ports.ts'
import { clientIp, routeTable, startApi } from './api.ts'
import { loadConfig } from './core.ts'
import { metricsAllowed } from './metrics.ts'
import { publicAllowed, PUBLIC_PER_MINUTE } from './judge.ts'
import { readFileSync } from 'node:fs'
import { verifyCase, type EvidenceCase } from './evidence-verify.ts'
import { changeAmount, reseal } from './evidence-tamper.ts'
import { demoProblems, type DemoRecord } from '../shared/judge.ts'
import { authenticatorFor, signUp } from '../scripts/lib/passkey-client.ts'

const SEED = process.env.QED_R15_SEED === '1'
const PORT = await freePort()
const PUBLIC = ['/api/judge/demo', '/api/judge/demo/cases/:id', '/api/judge/recorded', '/api/judge/recorded/:run/cases/:id', '/api/judge/adversarial', '/api/judge/october']

describe('R15 review C1: the public judge surface', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-r15-judge-'))
  let api: ReturnType<typeof startApi>
  beforeAll(() => {
    const was = { ...process.env }
    Object.assign(process.env, { QED_TEST_STACK: '1', QED_COST_MS_PER_MINUTE: String(60 * 60_000) })
    try { api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT), QED_PRESENTATION: '1', QED_AI_PROVIDER: 'none', QED_TEST_STACK: '1', QED_REQUESTS_PER_MINUTE: '1000000' })) } finally { process.env = was }
  })
  afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }) })
  const raw = async (method: string, path: string, headers: Record<string, string> = {}, body?: string) => {
    const res = await fetch(`http://127.0.0.1:${PORT}${path}`, { method, headers, ...(body !== undefined ? { body } : {}) })
    return { status: res.status, headers: res.headers, text: await res.text() }
  }

  it('J1: no parameter reaches a file outside the evidence folders', async () => {
    const payloads = ['..', '...', '.', '%2e%2e', '%252e%252e', '..%2f..%2fdata%2fqed.db', '%2fetc%2fpasswd', '%5c..%5c..%5cdata', '‥', '%E2%80%A5', 'ask.x%00.json', 'ask.aaaaaa%00', `ask.${'a'.repeat(5000)}`, 'run.run_..', 'vault...', '..%c0%af', 'demo-rent-friday', 'public-snapshots', 'ask.aaaaaa:..', 'ask.aaaaaa@..', '%2e%2e%2f%2e%2e%2fpackage.json', 'C:%5cWindows', 'ask.aaaaaa#', 'demo.json', 'cases']
    const served: string[] = []
    for (const p of PUBLIC.filter((x) => x.includes(':'))) for (const a of payloads) for (const b of [a, 'ask.aaaaaa', '20261124-judge-live']) {
      const path = p.replace(':id', a).replace(':run', b)
      const r = await raw('GET', path)
      if (r.status === 200 || /SQLite format|root:|"name":\s*"qed-demo"|BEGIN .*KEY/.test(r.text)) served.push(`${path} -> ${r.status}`)
    }
    expect(served).toEqual([])
  }, 120_000)

  it('J2: only GET answers; HEAD, OPTIONS, POST, PUT, DELETE and a method override do not serve the files', async () => {
    const bad: string[] = []
    for (const p of PUBLIC.filter((x) => !x.includes(':'))) {
      for (const m of ['HEAD', 'OPTIONS', 'POST', 'PUT', 'DELETE', 'PATCH']) { const r = await raw(m, p, m === 'HEAD' || m === 'OPTIONS' ? {} : { 'content-type': 'application/json' }, m === 'HEAD' || m === 'OPTIONS' ? undefined : '{}'); if (r.status === 200 && r.text.length > 2) bad.push(`${m} ${p} -> ${r.status}`) }
      const o = await raw('POST', p, { 'content-type': 'application/json', 'x-http-method-override': 'GET', 'x-method-override': 'GET' }, '{}')
      if (o.status === 200) bad.push(`POST+override ${p} -> 200`)
    }
    expect(bad).toEqual([])
  })

  it('J3: public answers are no-store, nosniff, with a policy and no cookie; a session sent with the request changes nothing', async () => {
    const c = { cookie: '', csrf: '' }
    const call = async (m: string, p: string, b?: unknown) => { const res = await fetch(`http://127.0.0.1:${PORT}${p}`, { method: m, headers: { ...(c.cookie ? { cookie: c.cookie } : {}), ...(m !== 'GET' ? { 'content-type': 'application/json', 'x-qed-client': 'web', 'x-qed-csrf': c.csrf } : {}) }, ...(m !== 'GET' ? { body: JSON.stringify(b ?? {}) } : {}) }); const s = res.headers.get('set-cookie'); if (s) c.cookie = s.split(';')[0]!; const j = await res.json().catch(() => ({})) as Record<string, unknown>; if (typeof j.csrf === 'string') c.csrf = j.csrf; if (res.status >= 300) throw new Error(`${p} ${res.status}`); return j }
    await signUp(call, authenticatorFor(PORT), `r15-judge-visitor-${RUN}`, 'Visitor')
    const problems: string[] = []
    for (const p of PUBLIC.filter((x) => !x.includes(':'))) {
      const anon = await raw('GET', p), signed = await raw('GET', p, { cookie: c.cookie })
      if (anon.status !== 200 && anon.status !== 404) problems.push(`${p}: ${anon.status}`)
      if (anon.headers.get('cache-control') !== 'no-store') problems.push(`${p}: cache-control ${anon.headers.get('cache-control')}`)
      if (anon.headers.get('x-content-type-options') !== 'nosniff') problems.push(`${p}: nosniff missing`)
      if (!anon.headers.get('content-security-policy')) problems.push(`${p}: no policy`)
      if (anon.headers.get('set-cookie') || signed.headers.get('set-cookie')) problems.push(`${p}: sets a cookie`)
      if (anon.text !== signed.text || anon.status !== signed.status) problems.push(`${p}: differs when a session is sent`)
      if (/r15-judge-visitor|usr_[a-z0-9]{10,}/.test(signed.text) && signed.text.includes(c.cookie.split('=')[1] ?? '\u0000')) problems.push(`${p}: carries the visitor`)
    }
    expect(problems).toEqual([])
  })

  it('J4: one address is limited to 120 a minute; a spoofed X-Forwarded-For does not choose the address; other addresses cannot reset it', () => {
    // behind one trusted hop the address is the entry the proxy appended (the last), whatever the visitor put before it
    const req = (xff: string) => ({ headers: { 'x-forwarded-for': xff }, socket: { remoteAddress: '10.0.0.1' } }) as never
    expect([clientIp(req('6.6.6.6, 203.0.113.9'), 1), clientIp(req('203.0.113.9'), 1), clientIp(req('6.6.6.6, 7.7.7.7, 203.0.113.9'), 1)]).toEqual(['203.0.113.9', '203.0.113.9', '203.0.113.9'])
    const t = Date.UTC(2026, 10, 28, 12)
    let allowed = 0
    for (let i = 0; i < PUBLIC_PER_MINUTE + 5; i++) if (publicAllowed('198.51.100.7', t + i)) allowed++
    expect(allowed).toBe(PUBLIC_PER_MINUTE)
    // 5,000 other addresses inside the same minute (an IPv6 visitor holds billions): the limited address must stay limited
    for (let i = 0; i < 5000; i++) publicAllowed(`2001:db8::${i.toString(16)}`, t + 200)
    expect(publicAllowed('198.51.100.7', t + 300)).toBe(false)
  })

  it('J5: by this test\'s own enumeration, no route but the expected ones answers signed out', async () => {
    const table = routeTable()
    const noSession = table.filter((r) => !r.session).map((r) => `${r.method} ${r.path}`)
    // open before the judge lane, each behind its own guard (checked below): the adviser's credential header (requireReviewer),
    // and the local test outbox, which answers only when delivery is 'outbox' (production: QED_DELIVERY=none)
    const KNOWN = ['GET /api/dev/outbox', 'GET /api/adviser/queue', 'POST /api/adviser/reviews/:id', 'GET /api/metrics']
    const expectedOpen = (s: string) => /^POST \/api\/auth\//.test(s) || /^GET \/api\/session$/.test(s) || PUBLIC.some((p) => s === `GET ${p}`) || KNOWN.includes(s)
    expect(noSession.filter((s) => !expectedOpen(s))).toEqual([])
    const guarded = [(await raw('GET', '/api/adviser/queue')).status, (await raw('POST', '/api/adviser/reviews/x1', { 'content-type': 'application/json', 'x-qed-client': 'web' }, '{}')).status]
    expect(guarded.map((st) => (st === 401 || st === 403 || st === 404 ? 'refused' : st))).toEqual(['refused', 'refused'])
    // GET /api/metrics answers without a session, by its own guard (server/metrics.ts metricsAllowed): the operator's token anywhere; the loopback
    // address ONLY where QED_PUBLIC_ORIGIN is unset (a local build) and no forwarding header came with it. Under a public origin neither the address nor a
    // forwarding header opens it (a proxy can make every request look local); without the token it is the standard 404.
    const TOKEN = 'm'.repeat(40), loop = { socket: { remoteAddress: '127.0.0.1' } }, FWD = ['x-forwarded-for', 'forwarded', 'x-real-ip']
    const askPublic = (headers: Record<string, string>, env: Record<string, string | undefined>) => metricsAllowed({ headers, ...loop } as never, env, { publicOrigin: true, forwarding: FWD })
    expect(askPublic({}, {}), 'public origin, loopback, no token').toBe(false)
    expect(askPublic({ 'x-forwarded-for': '203.0.113.9' }, {}), 'public origin, forwarded').toBe(false)
    expect(askPublic({}, { QED_METRICS_TOKEN: TOKEN }), 'public origin, loopback, token set but not sent').toBe(false)
    expect(askPublic({ authorization: `Bearer ${'x'.repeat(40)}` }, { QED_METRICS_TOKEN: TOKEN }), 'public origin, a wrong token').toBe(false)
    expect(askPublic({ authorization: `Bearer ${TOKEN}` }, { QED_METRICS_TOKEN: TOKEN }), 'public origin, the operator\'s token').toBe(true)
    expect(metricsAllowed({ headers: {}, ...loop } as never, {}, { publicOrigin: false, forwarding: FWD }), 'local build, loopback').toBe(true)
    expect(metricsAllowed({ headers: { 'x-forwarded-for': '203.0.113.9' }, ...loop } as never, {}, { publicOrigin: false, forwarding: FWD }), 'local build, forwarded').toBe(false)
    // and over HTTP on this local stack: forwarded without the token is refused; the token gets 200 (the token is read from the environment at each request)
    expect([404, 421], 'the API refuses a forwarded request outright (421) or answers the standard 404').toContain((await raw('GET', '/api/metrics', { 'x-forwarded-for': '203.0.113.9' })).status)
    const had = process.env.QED_METRICS_TOKEN
    process.env.QED_METRICS_TOKEN = TOKEN
    try { expect((await raw('GET', '/api/metrics', { authorization: `Bearer ${TOKEN}` })).status).toBe(200) } finally { if (had === undefined) delete process.env.QED_METRICS_TOKEN; else process.env.QED_METRICS_TOKEN = had }
    // the outbox answers on this local stack by design (every message, reset links included); it can never be configured
    // where QED is served at a public origin
    expect(() => loadConfig({ QED_PUBLIC_ORIGIN: 'https://qed.example.test', QED_DELIVERY: 'outbox' })).toThrow(/cannot be used with QED_PUBLIC_ORIGIN/)
    // and every GET route that needs a session answers 401 signed out (its parameters filled with a plausible id)
    const leaks: string[] = []
    for (const r of table.filter((x) => x.method === 'GET' && x.session)) {
      const res = await raw('GET', r.path.replace(/:[a-z]+/gi, 'x1'))
      const shouldBeOpen = SEED && r.path === '/api/payees' // seeded fault: a session route said to be public
      if ((res.status !== 401) !== shouldBeOpen) leaks.push(`${r.path} -> ${res.status}`)
    }
    expect(leaks).toEqual([])
  }, 120_000)

  it('J6: nothing served carries a published development key', async () => {
    const anvilKeys = ['ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80', '59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d', '5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a', '7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6', '47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a', '8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba', '92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e', '4bbbf85ce3377467afe5d46f804f221813b2bb87f24d81f60f1fcdbf7cbf4356', 'dbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97', '2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6']
    const { devAccount } = await import(['..', 'chain', 'rail', 'keys.ts'].join('/')) as { devAccount: (role: string) => { privateKey?: string } }
    const roles = ['OPERATOR', 'COSIGNER', 'OWNER', 'AGENT', 'GUARDIAN', 'RELAYER', 'DEPLOYER', 'TREASURY', 'MAKER', 'KEEPER']
    const derived = roles.map((r) => { try { return String(devAccount(r).privateKey ?? '').replace(/^0x/, '').toLowerCase() } catch { return '' } }).filter((x) => /^[0-9a-f]{64}$/.test(x))
    const texts: string[] = []
    for (const p of PUBLIC.filter((x) => !x.includes(':'))) texts.push((await raw('GET', p)).text)
    const demo = JSON.parse(texts[0]!) as { cases?: { id: string }[] }
    for (const c of demo.cases ?? []) texts.push((await raw('GET', `/api/judge/demo/cases/${c.id}`)).text)
    const runs = (JSON.parse(texts[1]!) as { runs: { id: string; cases: { caseId: string }[] }[] }).runs
    for (const r of runs) for (const c of r.cases) texts.push((await raw('GET', `/api/judge/recorded/${r.id}/cases/${c.caseId}`)).text)
    const all = texts.join('\n').toLowerCase()
    expect({ served: texts.length > 6, anvil: anvilKeys.filter((k) => all.includes(k)), derived: derived.filter((k) => all.includes(k)) }).toEqual({ served: true, anvil: [], derived: [] })
  }, 120_000)

  it('J7 (C3): the served fund case agrees with its own ledger and with the page; it verifies, and fails verification when an amount is changed and resealed', () => {
    const ev = join(import.meta.dirname, '..', 'evidence', 'demo-rent-friday')
    const d = JSON.parse(readFileSync(join(ev, 'demo.json'), 'utf8')) as DemoRecord & { investment: Record<string, string>; steps: { key: string; caseId: string | null }[] }
    expect(demoProblems(d)).toEqual([])
    const fundCase = d.steps.find((x) => x.key === 'permitted')!.caseId!
    const c = JSON.parse(readFileSync(join(ev, 'cases', `${fundCase}.json`), 'utf8')) as EvidenceCase
    const s5 = (c as unknown as { sections: Record<string, any> }).sections['5'], entries = s5.entries as { seq: number; ref: string; lines: { account: string; asset: string; amount: string }[] }[]
    const [paid, units] = s5.moved as { amount: string; asset: string; evidence: { entries: number[] } }[]
    const payIn = entries.find((e) => e.seq === paid!.evidence.entries[0])!
    const fill = entries.find((e) => e.seq === units!.evidence.entries[0])!
    expect([payIn.ref.endsWith(':pay'), -BigInt(payIn.lines.find((l) => l.account === 'bank')!.amount), BigInt(paid!.amount)]).toEqual([true, BigInt(d.investment.paidInPaise), BigInt(d.investment.paidInPaise)])
    expect(BigInt(s5.costs.filledAmount) + BigInt(s5.costs.tax) + BigInt(s5.costs.fee)).toBe(BigInt(paid!.amount))
    expect(fill.lines.find((l) => l.account === 'exp:stamp')!.amount).toBe(d.investment.stampPaise)
    expect([units!.asset, fill.lines.find((l) => l.account.startsWith('pos:'))!.asset, Number(units!.amount) / 1000]).toEqual(['MF:120716', 'MF:120716', Number(d.investment.units)])
    expect(verifyCase(c).ok).toBe(true)
    const t = changeAmount(c)
    expect(t).not.toBeNull()
    expect(verifyCase(reseal(t!.case)).ok).toBe(false)
  })

  it('J8 (C4): the record names no model and no public chain: every recorded call is the scripted double, and the chain is local', () => {
    const ev = join(import.meta.dirname, '..', 'evidence', 'demo-rent-friday')
    const d = JSON.parse(readFileSync(join(ev, 'demo.json'), 'utf8')) as DemoRecord & { proposer: { isModel: boolean; provider: string }; chain: { chainId: number; local: boolean }; cases: { id: string }[] }
    expect([d.proposer.isModel, d.proposer.provider, d.chain.chainId, d.chain.local]).toEqual([false, 'scripted', 31337, true])
    for (const k of d.cases.filter((x) => x.id.startsWith('ask.'))) {
      const call = (JSON.parse(readFileSync(join(ev, 'cases', `${k.id}.json`), 'utf8')) as { sections: Record<string, any> }).sections['2']?.call
      expect([k.id, call?.provider]).toEqual([k.id, 'scripted'])
    }
  })
})
