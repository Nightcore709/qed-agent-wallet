/**
 * G-ALERTS: block 2's load run checks the alert rules (deploy/monitoring/metric-alerts.json) and reports which fired and why.
 * Until now scripts/engine-load/run.sh passed --alerts-exit skipped and the judge printed NOT CHECKED.
 */
import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const APP = join(import.meta.dirname, '..')
const JUDGE = join(APP, 'scripts', 'engine-load', 'judge.ts')

function judge(extra: string[]): { status: number | null; out: string } {
  const dir = mkdtempSync(join(tmpdir(), 'qed-eljudge-'))
  try {
    const k6 = { metrics: { 'http_req_duration{class:read}': { 'p(95)': 20 }, 'http_req_duration{class:write}': { 'p(95)': 30 }, http_req_failed: { value: 0 }, checks: { value: 1 }, http_reqs: { count: 5000 } } }
    writeFileSync(join(dir, 'k6.json'), JSON.stringify(k6)); writeFileSync(join(dir, 's.json'), JSON.stringify({ ok: true, liveShare: 1, opened: 200, streams: 200, reopened: 0, refused: 0 }))
    writeFileSync(join(dir, 'alerts.txt'), 'window: between two scrapes\nOK     engine-up [page] value 1\nFIRING outbox-deep [page] value 1500 :: Over 1000 instructions wait to be sent to providers.\nABSENT projection-lag [page] value none\n1 firing of 15 checked\n')
    const r = spawnSync(process.execPath, [JUDGE, '--k6', join(dir, 'k6.json'), '--streams', join(dir, 's.json'), '--verify-exit', '0', '--min-requests', '10', ...extra.map((x) => x.replace('ALERTS', join(dir, 'alerts.txt')))], { encoding: 'utf8' })
    return { status: r.status, out: r.stdout }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

describe('block 2 checks the alert rules', () => {
  it('the judge fails on a firing alert and prints which rule fired and why', () => {
    const r = judge(['--alerts-exit', '1', '--alerts-file', 'ALERTS'])
    expect(r.status).toBe(1)
    expect(r.out).toMatch(/FAIL no alert firing/)
    expect(r.out).toMatch(/FIRING outbox-deep .*Over 1000 instructions/)
    expect(r.out).not.toMatch(/NOT CHECKED/)
  })
  it('the judge passes on a clean scrape and no longer accepts "skipped"', () => {
    expect(judge(['--alerts-exit', '0']).status).toBe(0)
    const s = judge(['--alerts-exit', 'skipped'])
    expect(s.status).toBe(1)
    expect(s.out).toMatch(/FAIL no alert firing/)
  })
  it('run.sh scrapes the metrics, runs metrics-check on the last two minutes and hands its exit to the judge', () => {
    const run = readFileSync(join(APP, 'scripts', 'engine-load', 'run.sh'), 'utf8')
    expect(run).toMatch(/scripts\/metrics-check\.ts .*--before/)
    expect(run).toMatch(/--alerts-exit \$ALERTS/)
    expect(run).toMatch(/--alerts-file/)
    expect(run).not.toMatch(/alerts-exit skipped/)
  })
  it('the rules ship in the image: the build copies the app folder and the context does not exclude deploy/monitoring', () => {
    expect(existsSync(join(APP, 'deploy', 'monitoring', 'metric-alerts.json'))).toBe(true)
    expect(readFileSync(join(APP, 'Dockerfile'), 'utf8')).toMatch(/^COPY apps\/qed-demo \.\/$/m)
    const ignore = readFileSync(join(APP, '..', '..', '.dockerignore'), 'utf8').split('\n').filter((l) => !l.startsWith('#'))
    expect(ignore.filter((l) => /deploy|monitoring|\*\.json/.test(l) && !l.startsWith('!'))).toEqual([])
  })
})
