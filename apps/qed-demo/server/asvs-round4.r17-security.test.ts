/**
 * R17 security lane, round 4 (review of 92b30c2e): each test fails without its control.
 * V16.4.1 and V1.3.10 log text cannot be forged, bidirectional controls included, on every path a line takes (the log, the supervisor's relay, the wallet service);
 * V5.4.1 a request cannot name a download; the dependency judgement (higher rating, merged ids, unreadable report, missing summary);
 * the release run refuses environment overrides; the TLS text.
 */
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startApi } from './api.ts'
import { login, register } from './auth.ts'
import { loadConfig, openDb } from './core.ts'
import { formatLine, relayLine } from './log.ts'
import { say } from '../chain/rail/say.ts'
import { existsSync } from 'node:fs'
// The workspace's own record is not in the published copy (tooling/scripts/release.sh publishes apps/qed-demo): this runs where it is.
const JUDGE = join(import.meta.dirname, '..', '..', '..', 'tooling', 'release-checks', 'deps-judge.mjs')
const HAS_JUDGE = existsSync(JUDGE)
// @ts-expect-error a plain ES module in the release checks (no types; absent from the published copy)
const { judge } = (HAS_JUDGE ? await import(JUDGE) : {}) as typeof import('../../../tooling/release-checks/deps-judge.mjs')

const app = join(import.meta.dirname, '..')
const repo = join(app, '..', '..')
const BAD = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/
const evil = 'x\n[api] forged \r\u2028\u2029\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069\u0007\u001b[31m end'

describe('V16.4.1, V1.3.10: no control or bidirectional character reaches a log line, on any path', () => {
  it('the log (text and JSON), including the event name', () => {
    for (const env of [{}, { QED_LOG_FORMAT: 'json' }]) {
      expect(formatLine('api', 'warn', 'refused', { path: evil }, env as Record<string, string>), JSON.stringify(env)).not.toMatch(BAD)
      expect(formatLine('api', 'warn', `ev${evil}`, {}, env as Record<string, string>)).not.toMatch(BAD)
    }
  })
  it('the supervisor\'s relay: a child\'s JSON line with an svc field is re-written, not passed on as it is; any other line is escaped', () => {
    for (const env of [{}, { QED_LOG_FORMAT: 'json' }]) {
      const json = relayLine('api', 'info', JSON.stringify({ svc: 'api', level: 'info', event: 'x', path: evil }), env as Record<string, string>)
      expect(json, 'json child line').not.toMatch(BAD)
      expect(JSON.parse(json).svc).toBe('api') // still one JSON object
      expect(relayLine('wallet', 'warn', `plain ${evil}`, env as Record<string, string>), 'plain child line').not.toMatch(BAD)
      expect(relayLine('wallet', 'warn', `[x] ${evil}`, env as Record<string, string>), 'bracketed child line').not.toMatch(BAD)
    }
    expect(relayLine('api', 'info', '{"svc":"api","event":"fine","n":1}', {})).toBe('{"svc":"api","event":"fine","n":1}')
  })
  it('the wallet service says its lines through one escaping function', () => {
    const got: string[] = [], log = console.log, err = console.error
    console.log = (...a: unknown[]) => { got.push(a.map(String).join(' ')) }; console.error = (...a: unknown[]) => { got.push(a.map(String).join(' ')) }
    try { say('info', `ready ${evil}`); say('error', `failed ${evil}`) } finally { console.log = log; console.error = err }
    expect(got).toHaveLength(2)
    for (const l of got) expect(l).not.toMatch(BAD)
    const main = readFileSync(join(app, 'chain/rail/main.ts'), 'utf8')
    expect(main.replace(/\/\/.*$/gm, '')).not.toMatch(/console\.(log|error|warn)\(/) // main.ts speaks only through say()
  })
})

describe('V5.4.1: a request cannot name a download', () => {
  const PORT = 15012
  const dir = mkdtempSync(join(tmpdir(), 'qed-r4-'))
  let api: ReturnType<typeof startApi>
  beforeAll(async () => { api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT), QED_PRESENTATION: '1', QED_TEST_STACK: '1' })); await new Promise((r) => setTimeout(r, 200)) })
  afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }) })
  it('the export is named qed-my-data.json whatever the query, the headers or the path say', async () => {
    const db = openDb(join(dir, 'qed.db'))
    await register(db, { handle: 'namer', password: 'a long enough pass phrase' }, '127.0.0.1', Date.now())
    const s = await login(db, { handle: 'namer', password: 'a long enough pass phrase' }, { ip: '127.0.0.1', ua: 't' }, Date.now())
    const get = (path: string, h: Record<string, string> = {}): Promise<{ status: number; cd: string }> => new Promise((ok, no) => {
      const q = request({ host: '127.0.0.1', port: PORT, path, headers: { Host: `localhost:${PORT}`, Cookie: `qed_session=${s.token}`, ...h } }, (res) => { res.resume(); res.on('end', () => ok({ status: res.statusCode ?? 0, cd: String(res.headers['content-disposition'] ?? '') })) })
      q.on('error', no); q.end()
    })
    for (const [p, h] of [['/api/data/export', {}], ['/api/data/export?filename=evil.html&name=x&download=..%2F..%2Fetc%2Fpasswd&fn=a%0d%0aSet-Cookie:%20x=1', { 'X-Filename': 'evil.exe', 'Content-Disposition': 'attachment; filename="evil.exe"' }]] as const) {
      const r = await get(p, h)
      expect(r.status, p).toBe(200)
      expect(r.cd, p).toBe(`attachment; filename="qed-my-data.json"; filename*=UTF-8''qed-my-data.json`)
    }
  })
})

describe.skipIf(!HAS_JUDGE)('deps-judge: what the review found it could pass', () => {
  const g = (id: string, sev: string, name = 'pkg', version = '1.0.0') => ({ matches: [{ artifact: { name, version }, vulnerability: { id, severity: sev }, relatedVulnerabilities: [] }] })
  const o = (id: string, max: string | undefined, aliases: string[] = [], name = 'pkg', version = '1.0.0') => ({ results: [{ packages: [{ package: { name, version }, groups: [{ ids: [id], ...(max === undefined ? {} : { max_severity: max }) }], vulnerabilities: [{ id, aliases }] }] }] })
  const run = (grype: object, osv: object, entries: object[] = []) => judge([{ lock: 'a/package-lock.json', grype, osv }], { allow: entries }, '2026-12-11')
  it('one advisory seen by both scanners takes the HIGHER rating', () => {
    expect(run(g('GHSA-1', 'Low'), o('GHSA-1', '8.1')).bad[0]).toMatch(/^FAIL\s+High pkg/)
    expect(run(g('GHSA-1', 'High'), o('GHSA-1', '2.0')).bad[0]).toMatch(/^FAIL\s+High/)
    expect(run(g('GHSA-1', 'Low'), o('GHSA-1', undefined)).bad[0]).toMatch(/Unknown/)
  })
  it('the ids of both are merged: an OSV alias that is a MAL- id makes a Grype finding malicious, and an alias can be what the allow-list names', () => {
    expect(run(g('GHSA-1', 'Low'), o('GHSA-9', '1.0', ['GHSA-1', 'MAL-2026-7'])).bad[0]).toMatch(/^MALICIOUS/)
    const entry = { id: 'CVE-2026-5', package: 'pkg', lockfile: 'package-lock.json', reason: 'x', expires: '2027-01-01' }
    expect(run(g('GHSA-1', 'High'), o('GHSA-9', '8.0', ['GHSA-1', 'CVE-2026-5']), [entry]).bad).toEqual([])
  })
  it('a report with no matches or no results is an error, never a clean pass', () => {
    for (const [a, b] of [[{}, { results: [] }], [{ matches: [] }, {}], [{ matches: 'none' }, { results: [] }], [null, { results: [] }]]) expect(() => run(a as object, b as object)).toThrow(/unreadable|matches|results/i)
    expect(run({ matches: [] }, { results: [] }).bad).toEqual([])
  })
  it('the command line exits 2 on such a report and prints the summary line on a good one (no scanner needed)', () => {
    const d = mkdtempSync(join(tmpdir(), 'qed-judge-')); const cli = join(repo, 'tooling/release-checks/deps-judge-cli.mjs')
    writeFileSync(join(d, 'name-1'), 'x/qed-demo/package-lock.json'); writeFileSync(join(d, 'allow.json'), '{"allow":[]}')
    writeFileSync(join(d, 'grype-1.json'), '{}'); writeFileSync(join(d, 'osv-1.json'), '{"results":[]}')
    expect(spawnSync(process.execPath, [cli, d, '1', join(d, 'allow.json'), '2026-12-11'], { encoding: 'utf8' }).status).toBe(2)
    writeFileSync(join(d, 'grype-1.json'), '{"matches":[]}')
    const ok = spawnSync(process.execPath, [cli, d, '1', join(d, 'allow.json'), '2026-12-11'], { encoding: 'utf8' })
    expect(ok.status).toBe(0); expect(ok.stdout).toMatch(/^deps-check: 1 lockfiles, 0 findings/m)
    rmSync(d, { recursive: true, force: true })
  })
  it('deps-check.sh treats a judge that prints no summary as an error (stub scanners and a silent node; no real scanner is used)', () => {
    const d = mkdtempSync(join(tmpdir(), 'qed-stubs-')), bin = join(d, 'bin'); mkdirSync(bin)
    const stub = (n: string, body: string) => { writeFileSync(join(bin, n), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, n), 0o755) }
    stub('grype', 'case "$1" in db) exit 0;; esac\nwhile [ $# -gt 0 ]; do [ "$1" = "--file" ] && f="$2"; shift; done\n[ -n "$f" ] && echo \'{"matches":[]}\' > "$f"\nexit 0')
    stub('osv-scanner', 'while [ $# -gt 0 ]; do [ "$1" = "--output-file" ] && f="$2"; shift; done\necho \'{"results":[]}\' > "$f"\nexit 0')
    stub('node', 'exit 0') // a judge that does nothing
    const r = spawnSync('bash', [join(repo, 'tooling/release-checks/deps-check.sh')], { env: { PATH: `${bin}:/usr/bin:/bin`, HOME: d }, encoding: 'utf8', timeout: 60_000 })
    expect(r.status, r.stdout + r.stderr).toBe(2); expect(r.stdout).toMatch(/no summary/)
    rmSync(d, { recursive: true, force: true })
  })
})

describe.skipIf(!existsSync(join(repo, 'tooling/release-checks/deps-check.sh')))('a release run refuses the environment overrides that exist for tests', () => {
  const run = (script: string, env: Record<string, string>, args: string[] = []) => spawnSync('bash', [join(repo, 'tooling/release-checks', script), ...args], { env: { PATH: process.env.PATH ?? '', ...env }, encoding: 'utf8', timeout: 60_000 })
  it('deps-check.sh: DEPS_CHECK_TODAY, DEPS_CHECK_LOCKFILES and --allow are refused when QED_RELEASE_RUN=1', () => {
    for (const [env, args] of [[{ DEPS_CHECK_TODAY: '2020-01-01' }, []], [{ DEPS_CHECK_LOCKFILES: '/tmp/x' }, []], [{}, ['--allow', '/tmp/x.json']]] as const) {
      const r = run('deps-check.sh', { QED_RELEASE_RUN: '1', ...env }, [...args])
      expect(r.status, JSON.stringify(env)).toBe(2); expect(r.stdout).toMatch(/refused in a release run/)
    }
  })
  it('leak-check.sh: SECRETS_CHECK_BIN, SECRETS_CHECK_CONFIG and SECRETS_CHECK_IGNORE are refused when QED_RELEASE_RUN=1', () => {
    for (const name of ['SECRETS_CHECK_BIN', 'SECRETS_CHECK_CONFIG', 'SECRETS_CHECK_IGNORE']) {
      const r = run('leak-check.sh', { QED_RELEASE_RUN: '1', [name]: '/tmp/x' })
      expect(r.status, name).toBe(2); expect(r.stdout).toMatch(/refused in a release run/)
    }
  })
})

describe('the TLS text says TLS 1.3, as the code does (ADR-6 A7)', () => {
  it('no document or comment still says "TLS 1.2 at least"', () => {
    for (const f of ['server/api.ts', 'docs/PRODUCTION.md', 'docs/DEPLOY.md', 'SECURITY.md']) expect(readFileSync(join(app, f), 'utf8'), f).not.toMatch(/TLS 1\.2 at least/)
    expect(readFileSync(join(app, 'docs/PRODUCTION.md'), 'utf8')).toMatch(/QED_TLS_CERT_FILE[^\n]*TLS 1\.3/)
  })
})
