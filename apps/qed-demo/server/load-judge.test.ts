/**
 * The load run's pass rule (scripts/load/judge.ts), M5: paper money-in postings are part of the mix and the ledger's entry count must grow by them.
 * QED_SEED_FAIL=1 flips the last expectation.
 */
import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const JUDGE = join(import.meta.dirname, '..', 'scripts', 'load', 'judge.ts')
const metric = (o: Record<string, number>) => o
function judge(o: { before: number; after: number; ok: number; tried: number }): { status: number | null; out: string } {
  const dir = mkdtempSync(join(tmpdir(), 'qed-judge-'))
  try {
    const k6 = { metrics: { 'http_req_duration{class:read}': metric({ 'p(95)': 20 }), 'http_req_duration{class:write}': metric({ 'p(95)': 30 }), http_req_failed: metric({ value: 0 }), checks: metric({ value: 1 }), http_reqs: metric({ count: 5000 }), money_in_ok: metric({ count: o.ok }), money_in_attempts: metric({ count: o.tried }) } }
    writeFileSync(join(dir, 'k6.json'), JSON.stringify(k6)); writeFileSync(join(dir, 's.json'), JSON.stringify({ ok: true, liveShare: 1, opened: 200, streams: 200, reopened: 0, refused: 0 }))
    const r = spawnSync(process.execPath, [JUDGE, '--k6', join(dir, 'k6.json'), '--streams', join(dir, 's.json'), '--verify-exit', '0', '--alerts-exit', '0', '--offline-exit', '0', '--min-requests', '10', '--own-before', String(o.before), '--own-after', String(o.after)], { encoding: 'utf8' })
    return { status: r.status, out: r.stdout }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

describe('the load pass rule and the ledger', () => {
  it('passes when the entries grew by every success and no more than every attempt', () => {
    expect(judge({ before: 1000, after: 1100, ok: 100, tried: 100 }).status).toBe(0)
    expect(judge({ before: 1000, after: 1101, ok: 100, tried: 102 }).status).toBe(0) // one answer lost to a timeout but committed
  })
  it('fails when entries are missing, when there are more than were attempted, and when no money-in was made at all', () => {
    for (const bad of [{ before: 1000, after: 1090, ok: 100, tried: 100 }, { before: 1000, after: 1200, ok: 100, tried: 100 }, { before: 1000, after: 1000, ok: 0, tried: 0 }]) {
      const r = judge(bad)
      expect(r.status).toBe(1)
      expect(r.out).toMatch(/FAIL money-in postings/)
    }
  })
  it('round 3: the engine posting during the run does not change the verdict: only the load\'s own entries are compared', () => {
    // 100 money-ins by the load, 400 entries by the engine in the same window: the judge is given the load's own counts (count-entries --own)
    expect(judge({ before: 0, after: 100, ok: 100, tried: 100 }).status).toBe(0)
    expect(judge({ before: 0, after: 90, ok: 100, tried: 100 }).status).toBe(1) // missing entries are still caught
  })
  it('SEEDED FAILURE: with QED_SEED_FAIL=1 a ledger that lost entries is expected to pass, which it does not', () => {
    expect(judge({ before: 1000, after: 1090, ok: 100, tried: 100 }).status).toBe(process.env.QED_SEED_FAIL === '1' ? 0 : 1)
  })
})
