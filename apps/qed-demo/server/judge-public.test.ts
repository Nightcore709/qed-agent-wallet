/**
 * The public surface of the judges' demonstration (R15): a signed-out visitor is served committed files and nothing else.
 * Held here: the path rules (no traversal, no absolute path, no symbolic link out), what a public file may carry, that the
 * committed evidence passes both, that the demonstration is sound, that the snapshots equal their sources, and, against the
 * real API server, that the public routes answer with the API's own headers and no cookie, write nothing, are limited per
 * address, change nothing, and that every other route that needs a session still answers 401 without one.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { snapshots } from '../scripts/public-snapshots.ts'
import { DEMO_FOLDER, type DemoRecord, demoProblems, demoWords } from '../shared/judge.ts'
import { publicHandlerSources, routeTable, startApi } from './api.ts'
import { loadConfig, openDb } from './core.ts'
import { addressKey, demoCase, demoRecord, PUBLIC_ALL_PER_MINUTE, PUBLIC_PER_MINUTE, publicAllowed, publicLimit, publicFile, publicLeaks, nameHashes, PROJECT_NAME_HASHES, recordedCase, recordedRuns } from './judge.ts'
import { ON_PG_ENGINE } from './pg-sql.fixtures.ts'

const EVIDENCE = join(import.meta.dirname, '..', 'evidence')
const PUBLIC_PATHS = ['/api/judge/demo', '/api/judge/demo/cases/:id', '/api/judge/recorded', '/api/judge/recorded/:run/cases/:id', '/api/judge/adversarial', '/api/judge/october']

describe('publicFile: only a regular file inside the folder it was named under', () => {
  const root = mkdtempSync(join(tmpdir(), 'qed-public-'))
  const outside = mkdtempSync(join(tmpdir(), 'qed-outside-'))
  afterAll(() => { rmSync(root, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }) })
  mkdirSync(join(root, 'ok', 'cases'), { recursive: true })
  writeFileSync(join(root, 'ok', 'a.json'), '{}')
  writeFileSync(join(root, 'ok', 'cases', 'c.json'), '{}')
  writeFileSync(join(root, 'secret.json'), '{"nope":1}')
  writeFileSync(join(outside, 'o.json'), '{"outside":1}')
  writeFileSync(join(root, 'ok', 'big.json'), 'x'.repeat(2_000_001))
  mkdirSync(join(outside, 'dir'))
  writeFileSync(join(outside, 'dir', 'f.json'), '{}')
  symlinkSync(join(outside, 'o.json'), join(root, 'ok', 'link.json'))
  symlinkSync(join(root, 'secret.json'), join(root, 'ok', 'sibling.json'))
  symlinkSync(join(outside, 'dir'), join(root, 'ok', 'cases-link'))
  symlinkSync(outside, join(root, 'escaped'))

  it('reads a file and a file in a subfolder', () => {
    expect(publicFile(root, 'ok', ['a.json'])).toMatch(/ok\/a\.json$/)
    expect(publicFile(root, 'ok', ['cases', 'c.json'])).toMatch(/cases\/c\.json$/)
  })
  it('refuses a traversal, an absolute path, an encoded one, a hidden file, an empty or an over-long name', () => {
    for (const bad of ['..', '../secret.json', '..%2Fsecret.json', '/etc/passwd', 'a/b', 'a\\b', '.hidden', '', 'a..b', 'x'.repeat(101), 'a b', 'a\u0000b', '%2e%2e']) expect(publicFile(root, 'ok', [bad]), JSON.stringify(bad)).toBeNull()
    expect(publicFile(root, 'ok', ['cases', '..', '..', 'secret.json'])).toBeNull()
    expect(publicFile(root, '..', ['secret.json'])).toBeNull()
    expect(publicFile(root, '/tmp', ['x'])).toBeNull()
    expect(publicFile(root, 'ok', [])).toBeNull()
  })
  it('refuses a symbolic link out of the folder, to a sibling folder, to a folder, and a folder that is itself a link out', () => {
    expect(publicFile(root, 'ok', ['link.json'])).toBeNull()
    expect(publicFile(root, 'ok', ['sibling.json'])).toBeNull()
    expect(publicFile(root, 'ok', ['cases-link', 'f.json'])).toBeNull()
    expect(publicFile(root, 'escaped', ['o.json'])).toBeNull()
  })
  it('refuses a directory, a missing file and a file over 2 MB', () => {
    expect(publicFile(root, 'ok', ['cases'])).toBeNull()
    expect(publicFile(root, 'ok', ['missing.json'])).toBeNull()
    expect(publicFile(root, 'ok', ['big.json'])).toBeNull()
  })
})

describe('publicLeaks: what a public page must not carry', () => {
  it('names each kind of thing', () => {
    expect(publicLeaks('{"file":"/Users/someone/work/x.json"}')).toContain('a path of the machine that made it')
    expect(publicLeaks('see /tmp/qed-1/db')).toContain('a path of the machine that made it')
    expect(publicLeaks('write to person@example.com now')).toContain('an email address')
    expect(publicLeaks('-----BEGIN PRIVATE KEY-----')).toContain('a PEM key')
    expect(publicLeaks('key sk-ant-abcdefghijkl')).toContain('an API credential')
    expect(publicLeaks('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80')).toContain('the published test-chain key')
    expect(publicLeaks('{"a":{"privateKey":"x"}}')).toContain('a field named privateKey')
    expect(publicLeaks('{"list":[{"Password":"x"}]}')).toContain('a field named Password')
    // The guard holds hashes, not names: made-up names prove the mechanism.
    const hashes = nameHashes(['zorblax', 'quuxington'])
    expect(publicLeaks('github.com/Zorblax709', hashes)).toContain('a name of the project\'s people')
    expect(publicLeaks('by QUUXINGTON.', hashes)).toContain('a name of the project\'s people')
    expect(publicLeaks('zorb lax and quux', hashes)).toEqual([])
    expect(PROJECT_NAME_HASHES.length).toBeGreaterThan(0)
    for (const h of PROJECT_NAME_HASHES) expect(h[2]).toMatch(/^[0-9a-f]{64}$/)
  })
  it('lets a handle at a paper bank and a hash through', () => {
    expect(publicLeaks('{"payee":"landlord@paper","hash":"0x' + 'a'.repeat(64) + '","path":"cases/run.x.json","at":"2026-11-28T07:57:42Z"}')).toEqual([])
  })
})

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)).map((f) => join(e.name, f)) : [e.name]))

describe('the committed evidence a signed-out visitor can be served', () => {
  it('the demonstration folder, the snapshots and every recorded real-model run carry nothing a public page must not', () => {
    const served: string[] = [...files(join(EVIDENCE, DEMO_FOLDER)).map((f) => join(EVIDENCE, DEMO_FOLDER, f)), ...files(join(EVIDENCE, 'public-snapshots')).map((f) => join(EVIDENCE, 'public-snapshots', f))]
    for (const run of recordedRuns(EVIDENCE)) for (const f of files(join(EVIDENCE, run.id)).filter((x) => x.endsWith('.json'))) served.push(join(EVIDENCE, run.id, f))
    expect(served.length).toBeGreaterThan(10)
    for (const f of served) expect(publicLeaks(readFileSync(f, 'utf8')), f).toEqual([])
  })
  it('R17 DELTA-G D-08: the demonstration a person reads names no source file, branch or commit', () => {
    const c = demoRecord(EVIDENCE).chain
    for (const line of [c.note, c.contractLevel, c.separateIllustration]) expect(line).not.toMatch(/\b[\w-]+\/[\w./-]+\.(ts|tsx|json|sol)\b|\.test\.ts\b|\bbranch\b|\bcommit [0-9a-f]{7}/)
  })
  it('the demonstration is sound, and its sentences are what its figures say', () => {
    const d = demoRecord(EVIDENCE)
    expect(demoProblems(d)).toEqual([])
    const w = demoWords(d)
    expect(d.steps.map((s) => s.line)).toEqual(['objective', 'decision', 'check', 'permitted', 'refused', 'receipt'].map((k) => (w.lines as Record<string, string>)[k]))
    expect(d.proposer.isModel).toBe(false)
    expect(d.steps[1]!.provenance).toBe('scripted')
    expect(d.chain.local).toBe(true)
  })
  it('a planted fault in a figure is found, and the record is then not served', () => {
    const d = JSON.parse(readFileSync(join(EVIDENCE, DEMO_FOLDER, 'demo.json'), 'utf8')) as DemoRecord
    const bad = { ...d, figures: d.figures.map((f) => (f.id === 'freeToUse' ? { ...f, paise: String(BigInt(f.paise) + 100n) } : f)) }
    expect(demoProblems(bad).length).toBeGreaterThan(0)
    const dir = mkdtempSync(join(tmpdir(), 'qed-bad-demo-'))
    try {
      mkdirSync(join(dir, DEMO_FOLDER), { recursive: true })
      writeFileSync(join(dir, DEMO_FOLDER, 'demo.json'), JSON.stringify(bad))
      expect(() => demoRecord(dir)).toThrow(/not found|There is no/i)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
  it('a record whose recorded capacity, acceptance or refusal disagree is found', () => {
    const d = JSON.parse(readFileSync(join(EVIDENCE, DEMO_FOLDER, 'demo.json'), 'utf8')) as DemoRecord
    const cap = d.investment.capacity
    expect(demoProblems({ ...d, investment: { ...d.investment, capacity: { ...cap, acceptedAtMax: false } } }).length).toBeGreaterThan(0)
    expect(demoProblems({ ...d, investment: { ...d.investment, capacity: { ...cap, refusedJustAbove: false } } }).length).toBeGreaterThan(0)
    expect(demoProblems({ ...d, investment: { ...d.investment, capacity: { ...cap, maxPaise: String(BigInt(d.investment.refusedPaise) + 1n), justAbovePaise: String(BigInt(d.investment.refusedPaise) + 2n) } } }).length).toBeGreaterThan(0)
    expect(demoProblems({ ...d, investment: { ...d.investment, capacity: { ...cap, binding: { check: 'worst-case-stays-above-floor', detail: 'x' } } } }).length).toBeGreaterThan(0)
  })
  it('a record whose words use a name the product no longer has is found', () => {
    const d = JSON.parse(readFileSync(join(EVIDENCE, DEMO_FOLDER, 'demo.json'), 'utf8')) as DemoRecord
    expect(demoProblems(d)).toEqual([])
    // current names and ordinary nouns are not rejected
    for (const fine of ['Check the evidence here', '8 evidence cases', 'the Activity tab', 'the Activity page', 'the blockchain wallet', 'Proof', 'Your rules', 'the Ledger']) expect(demoProblems({ ...d, cannotProve: [...d.cannotProve, `See ${fine}.`] }), fine).toEqual([])
    for (const old of ['the on-chain wallet', 'the Day book', 'the Evidence tab', 'the Evidence folder', 'under Evidence']) expect(demoProblems({ ...d, cannotProve: [...d.cannotProve, `See ${old}.`] }).join(' ')).toMatch(/no longer uses/)
  })
  it('a case is served only if the record lists it', () => {
    const d = demoRecord(EVIDENCE)
    // the recording of 29 Nov on the frozen candidate writes the current case format (v2); the one of 28 Nov was v1, and both are read (evidence-verify.ts CASE_FORMATS)
    expect(demoCase(EVIDENCE, d.cases[0]!.id).format).toMatch(/^qed-evidence-case\/v[12]$/)
    expect(() => demoCase(EVIDENCE, 'run.not_in_the_record')).toThrow()
    expect(() => demoCase(EVIDENCE, '../demo.json')).toThrow()
    expect(() => demoCase(EVIDENCE, 'run.' + '.'.repeat(10))).toThrow()
    const run = recordedRuns(EVIDENCE)[0]!
    expect(() => recordedCase(EVIDENCE, run.id, '../summary')).toThrow()
    expect(() => recordedCase(EVIDENCE, '20261124-judge-live/../x', run.cases[0]!.caseId)).toThrow()
  })
  it('the snapshots equal what their sources say now', () => {
    for (const [name, value] of Object.entries(snapshots())) expect(readFileSync(join(EVIDENCE, 'public-snapshots', name), 'utf8'), name).toBe(`${JSON.stringify(value, null, 1)}\n`)
  })
})

describe('the public routes, against the real API server', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-judge-public-'))
  const PORT = 12040
  let api: ReturnType<typeof startApi>
  const get = (path: string, init: RequestInit = {}) => fetch(`http://127.0.0.1:${PORT}${path}`, init)
  const countRows = (): Record<string, number> => {
    // on PostgreSQL the store path's database, through the port (the engine switch: server/db-kit.ts openPathDb)
    if (ON_PG_ENGINE) { const db = openDb(join(dir, 'qed.db')); try { return Object.fromEntries(['sessions', 'rate_limits', 'users', 'audit_log', 'ai_calls'].map((t) => { try { return [t, db.get<{ n: number }>(`SELECT COUNT(*) n FROM ${t}`)!.n] } catch { return [t, -1] } })) } finally { db.close() } }
    const db = new DatabaseSync(join(dir, 'qed.db'), { readOnly: true })
    try { return Object.fromEntries(['sessions', 'rate_limits', 'users', 'audit_log', 'ai_calls'].map((t) => { try { return [t, (db.prepare(`SELECT COUNT(*) n FROM ${t}`).get() as { n: number }).n] } catch { return [t, -1] } })) } finally { db.close() }
  }
  beforeAll(() => { api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT) })) })
  afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }) })

  const concrete = (p: string): string => {
    const d = demoRecord(EVIDENCE), run = recordedRuns(EVIDENCE)[0]!
    return p.replace('/demo/cases/:id', `/demo/cases/${d.cases[0]!.id}`).replace('/recorded/:run/cases/:id', `/recorded/${run.id}/cases/${run.cases[0]!.caseId}`)
  }

  it('is exactly these six GET routes, marked public in the permission table', () => {
    const pub = routeTable().filter((r) => r.public)
    expect(pub.map((r) => r.path).sort()).toEqual([...PUBLIC_PATHS].sort())
    expect(pub.every((r) => r.method === 'GET' && !r.session && r.transaction === 'reads' && r.checks.some((c) => /public: committed files only/.test(c)))).toBe(true)
    expect(routeTable().filter((r) => !r.session && !r.public && r.path.startsWith('/api/judge'))).toEqual([])
  })

  it('hands a public handler only its parameters, the address and the time, and its source reaches for nothing else', () => {
    const sources = publicHandlerSources()
    expect(sources.map((x) => x.path).sort()).toEqual([...PUBLIC_PATHS].sort())
    for (const { path, source } of sources) expect(source, path).not.toMatch(/\b(db|session|sessions|ctx|cfg|userId|personId|workspaceId|cookie|csrf|req|res|body|query|market|venues)\b|r\.(db|ctx|cfg|session|userId|personId|req|res|body|query)|sqlite|prepare\(/)
  })

  it('answers a signed-out visitor with the API\'s headers, no cookie and nothing written', async () => {
    const before = countRows()
    for (const p of PUBLIC_PATHS) {
      const res = await get(concrete(p))
      expect(res.status, p).toBe(200)
      expect(res.headers.get('cache-control'), p).toBe('no-store')
      expect(res.headers.get('content-security-policy'), p).toBe("default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
      expect(res.headers.get('x-content-type-options'), p).toBe('nosniff')
      expect(res.headers.get('referrer-policy'), p).toBe('no-referrer')
      expect(res.headers.get('x-frame-options'), p).toBe('DENY')
      expect(res.headers.get('cross-origin-resource-policy'), p).toBe('same-origin')
      expect(res.headers.get('content-type'), p).toMatch(/^application\/json/)
      expect(res.headers.getSetCookie(), p).toEqual([])
      const text = await res.text()
      expect(publicLeaks(text), p).toEqual([])
    }
    expect(countRows()).toEqual(before)
  })

  it('serves the demonstration as recorded, and no household\'s records', async () => {
    const d = (await (await get('/api/judge/demo')).json()) as DemoRecord
    expect(d.id).toBe(DEMO_FOLDER)
    expect(demoProblems(d)).toEqual([])
    const c = await (await get(`/api/judge/demo/cases/${encodeURIComponent(d.cases[0]!.id)}`)).json()
    expect(c.id).toBe(d.cases[0]!.id)
    const adv = await (await get('/api/judge/adversarial')).json()
    expect(adv.evaluation.cases).toBeGreaterThan(0)
    const oct = await (await get('/api/judge/october')).json()
    expect(oct.label).toBe('HISTORICAL')
    expect(JSON.stringify(oct)).not.toMatch(/honeypot\.json|published private keys/i)
  })

  it('refuses a traversal, an encoded one, an unlisted case and a wrong run, each as not found', async () => {
    const d = demoRecord(EVIDENCE), run = recordedRuns(EVIDENCE)[0]!
    const paths = ['/api/judge/demo/cases/..%2Fdemo.json', '/api/judge/demo/cases/%2e%2e%2fdemo.json', '/api/judge/demo/cases/run.not_in_the_record', '/api/judge/demo/cases/..', `/api/judge/recorded/..%2F${DEMO_FOLDER}/cases/${d.cases[0]!.id}`,
      `/api/judge/recorded/${DEMO_FOLDER}/cases/${d.cases[0]!.id}`, `/api/judge/recorded/${run.id}/cases/..%2Fsummary`, '/api/judge/recorded/20261124-judge-live/cases/%2Fetc%2Fpasswd', '/api/judge/demo/cases/']
    for (const p of paths) { const r = await get(p); expect([404, 400], p).toContain(r.status); expect(await r.text(), p).not.toMatch(/root:|BEGIN|\/Users\//) }
  })

  it('changes nothing: every method but GET on a public path is not found, and a cookie is not read', async () => {
    const before = countRows()
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) for (const p of PUBLIC_PATHS.map(concrete)) {
      const r = await get(p, { method: m, headers: { 'content-type': 'application/json', 'x-qed-client': 'web' }, body: '{}' })
      expect([404, 403, 405], `${m} ${p}`).toContain(r.status)
    }
    const r = await get('/api/judge/demo', { headers: { cookie: 'qed_session=not-a-session' } })
    expect(r.status).toBe(200)
    expect(countRows()).toEqual(before)
  })

  it('every other route that needs a session still answers 401 without one', async () => {
    const rows = routeTable().filter((r) => r.session && !r.public)
    expect(rows.length).toBeGreaterThan(250)
    const bad: string[] = []
    for (const r of rows) {
      const path = r.path.replace(/:[a-z]+/gi, 'x')
      const res = await get(path, { method: r.method, headers: r.method === 'GET' ? {} : { 'content-type': 'application/json', 'x-qed-client': 'web' }, ...(r.method === 'GET' ? {} : { body: '{}' }) })
      const body = (await res.json().catch(() => ({}))) as { error?: { code?: string } }
      if (res.status !== 401 || body.error?.code !== 'signed_out') bad.push(`${r.method} ${r.path} -> ${res.status} ${body.error?.code}`)
      // the request limit is 1,500 a minute; stay under it
    }
    expect(bad).toEqual([])
  }, 120_000)

  it('the household\'s own walk-through stays behind sign-in', async () => {
    const r = await get('/api/judge')
    expect([r.status, ((await r.json()) as { error?: { code?: string } }).error?.code]).toEqual([401, 'signed_out'])
  })

  it('limits each address: the limit is reached, answers 429 with the API\'s error, and resets with its minute', async () => {
    let last = 200
    for (let i = 0; i < PUBLIC_PER_MINUTE + 5 && last === 200; i++) last = (await get('/api/judge/recorded')).status
    expect(last).toBe(429)
    const r = await get('/api/judge/demo')
    expect([r.status, ((await r.json()) as { error?: { code?: string } }).error?.code]).toEqual([429, 'too_many'])
    // the limiter itself: a new minute, another address
    expect(publicAllowed('203.0.113.9', 1_000)).toBe(true)
    for (let i = 1; i < PUBLIC_PER_MINUTE; i++) expect(publicAllowed('203.0.113.9', 1_000 + i)).toBe(true)
    expect(publicAllowed('203.0.113.9', 5_000)).toBe(false)
    expect(publicAllowed('203.0.113.10', 5_000)).toBe(true)
    expect(publicAllowed('203.0.113.9', 62_000)).toBe(true)
    expect(existsSync(join(dir, 'qed.db'))).toBe(true)
  }, 60_000)
})

describe('the in-memory limiter (F-J1)', () => {
  it('counts an IPv6 visitor by its /64 and an IPv4-mapped one as the IPv4 address', () => {
    expect(addressKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe(addressKey('2001:db8:1:2::1'))
    expect(addressKey('2001:db8:1:2::1')).not.toBe(addressKey('2001:db8:1:3::1'))
    expect(addressKey('::ffff:203.0.113.9')).toBe('203.0.113.9')
    expect(addressKey('FE80::1%en0')).toBe(addressKey('fe80:0:0:0::2'))
    const t = Date.UTC(2031, 0, 1)
    let ok = 0
    for (let i = 0; i < PUBLIC_PER_MINUTE + 20; i++) if (publicAllowed(`2001:db8:9:9:${i.toString(16)}::1`, t + i)) ok++
    expect(ok).toBe(PUBLIC_PER_MINUTE)
  })
  it('keeps a limited address limited through thousands of other addresses, and answers an overall cap', () => {
    const t = Date.UTC(2031, 1, 1)
    for (let i = 0; i < PUBLIC_PER_MINUTE; i++) publicAllowed('198.51.100.77', t + i)
    expect(publicLimit('198.51.100.77', t + 200)).toBe('address')
    let all = 0
    for (let i = 0; i < 9000; i++) { const r = publicLimit(`10.${i >> 8 & 255}.${i & 255}.1`, t + 300 + i); if (r === 'all') all++ }
    expect(all).toBeGreaterThan(0)
    expect(publicLimit('198.51.100.77', t + 20_000)).not.toBe('ok')
    // a later minute: the cap and the address both reset
    expect(publicLimit('198.51.100.77', t + 125_000)).toBe('ok')
    expect(PUBLIC_ALL_PER_MINUTE).toBeGreaterThan(PUBLIC_PER_MINUTE)
  })
  it('evicts the oldest entry, not the whole table, when it is full', () => {
    const t = Date.UTC(2031, 2, 1)
    // fill past the table in minutes, so that the overall cap never stops the fill; the newest addresses keep their count
    let now = t
    for (let m = 0; m < 5; m++, now += 61_000) for (let i = 0; i < 1400; i++) publicLimit(`172.${16 + m}.${i >> 8}.${i & 255}`, now + i)
    for (let i = 0; i < PUBLIC_PER_MINUTE; i++) publicLimit('192.0.2.200', now + 100 + i)
    expect(publicLimit('192.0.2.200', now + 500)).toBe('address')
  })
})
