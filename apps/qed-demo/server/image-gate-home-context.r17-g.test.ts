/**
 * The image gate's home-context checks (tooling/release-checks/image-gate.sh, home-context-fresh and home-context-upgrade; D-254):
 * after a journey, no money was written with no household in scope in the API's process.
 *
 * R17 G-FIX (W-13) took `homeContext` out of a person's GET /api/readiness on purpose; the operator's GET /api/ops/readiness keeps it,
 * but the gate holds no operator session. The count lives in the API's process, and server/home-currency.ts warns once per call site
 * at the moment it first counts it; the supervisor relays that line to the container's log. So the gate reads the container's log:
 * image-gate-report.mjs judge-home-context. This runs that judgement on logs shaped as the image writes them (JSON lines, the API's
 * start line, the supervisor relaying a child's warning) and fails on purpose where the gate must fail.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { relayLine } from './log.ts'

const REPO = join(import.meta.dirname, '..', '..', '..')
const REPORT = join(REPO, 'tooling', 'release-checks', 'image-gate-report.mjs')
const dir = mkdtempSync(join(tmpdir(), 'gate-home-context-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const LISTENING = '{"ts":"2026-12-14T12:15:02.004Z","level":"info","svc":"api","event":"listening","url":"http://0.0.0.0:8080","pid":20}'
const OTHER = '{"ts":"2026-12-14T12:15:03.000Z","level":"info","svc":"engine","event":"pass","ms":12}'
// the line server/home-currency.ts writes (console.warn), relayed by the supervisor as the image does (QED_LOG_FORMAT=json, relayLine)
const WARNING = (site: string) => relayLine('api', 'warn', `[home-currency] money written with no household in scope (request POST /api/pay) at ${site}: read in rupees`, { QED_LOG_FORMAT: 'json' })

function judge(name: string, log: string | null): { status: number | null; out: string } {
  const file = join(dir, `${name}.log`)
  if (log !== null) writeFileSync(file, log)
  const r = spawnSync(process.execPath, [REPORT, 'judge-home-context', file, name], { encoding: 'utf8' })
  return { status: r.status, out: `${r.stdout}${r.stderr}` }
}

// The workspace's own record is not in the published copy (tooling/scripts/release.sh publishes apps/qed-demo): this runs where it is.
describe.skipIf(!existsSync(REPORT))('image gate: home-context after a journey, read from the API\'s own log (D-254)', () => {
  it('PASS: the API started and warned of no money written with no household in scope', () => {
    const r = judge('fresh', [LISTENING, OTHER, ''].join('\n'))
    expect(r.status).toBe(0)
    expect(r.out.trim()).toMatch(/^home-context-fresh PASS after the fresh journey the API's log warns of no money written with no household in scope/)
  })
  it('FAIL: one warning names its call site (the gate must fail, as the readiness count did above 0)', () => {
    const r = judge('upgrade', [LISTENING, WARNING('server/fx.ts:412'), WARNING('server/fx.ts:412'), WARNING('server/views.ts:88'), ''].join('\n'))
    expect(r.out.trim()).toMatch(/^home-context-upgrade FAIL /)
    expect(r.out).toContain('2 call sites: server/fx.ts:412, server/views.ts:88')
  })
  it('FAIL: a log without the API\'s start line proves nothing (an empty or missing log is never a pass)', () => {
    expect(judge('empty', '').out.trim()).toMatch(/^home-context-empty FAIL .*no API start line/)
    expect(judge('engine-only', `${OTHER}\n`).out.trim()).toMatch(/^home-context-engine-only FAIL /)
    expect(judge('missing', null).out.trim()).toMatch(/^home-context-missing FAIL /)
  })
  it('the gate calls the judgement on the container\'s log, and no longer reads homeContext from a person\'s readiness answer', async () => {
    const { readFileSync } = await import('node:fs')
    const sh = readFileSync(join(REPO, 'tooling', 'release-checks', 'image-gate.sh'), 'utf8')
    const fn = sh.slice(sh.indexOf('home_context() {'), sh.indexOf('\n}\n', sh.indexOf('home_context() {')))
    expect(fn).toContain('docker logs "$ctr"')
    expect(fn).toContain('judge-home-context')
    expect(fn).not.toContain('.readiness')
    expect(sh).toMatch(/\nhome_context fresh\n/)
    expect(sh).toMatch(/\nhome_context upgrade\n/)
  })
  it.runIf(process.env.QED_SEED_FAIL === '1')('seeded failure: a log with a warning judged as a pass fails this test', () => {
    expect(judge('seeded', [LISTENING, WARNING('server/fx.ts:1'), ''].join('\n')).out.trim()).toMatch(/^home-context-seeded PASS /)
  })
})
