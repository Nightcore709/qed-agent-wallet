/**
 * The disaster-recovery drill (scripts/dr-drill.ts): runs it small, as a process, and reads what it reports. It must pass on a good
 * database, state a recovery point and a recovery time, and FAIL (exit 1) when a receipt was altered before the backup: the seeded failure.
 */
import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SCRIPT = join(import.meta.dirname, '..', 'scripts', 'dr-drill.ts')
const run = (args: string[]) => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-dr-test-'))
  const out = join(dir, 'report.json')
  const r = spawnSync(process.execPath, [SCRIPT, '--households', '3', '--entries', '12', '--gap-seconds', '0', '--out', out, ...args], { encoding: 'utf8', timeout: 120_000, env: { PATH: process.env.PATH ?? '', TMPDIR: tmpdir(), QED_DB: join(dir, 'unused.db'), HOME: join(dir, 'home') } })
  let report: Record<string, unknown> | null = null
  try { report = JSON.parse(readFileSync(out, 'utf8')) as Record<string, unknown> } catch { /* none written */ }
  rmSync(dir, { recursive: true, force: true })
  return { status: r.status, stdout: r.stdout, report }
}

describe('the disaster-recovery drill', () => {
  it('backs up a running database, destroys the copy, restores to a new path, verifies, and states the recovery point and time', () => {
    const r = run([])
    expect(r.status).toBe(0)
    expect(r.stdout).toMatch(/DRILL PASSED: 5 of 5 checks/)
    const rep = r.report as { ok: boolean; recoveryPoint: { snapshotAt: string; writesLost: number; boundInService: string }; verified: boolean; assumedBackupIntervalMinutes: number; recoveryTime: { lossToVerifiedMs: number; restoreProcessMs: number; verifyMs: number }; fixture: { receipts: number } }
    expect(rep.ok).toBe(true)
    expect(rep.fixture.receipts).toBe(36)
    expect(rep.recoveryPoint.writesLost).toBe(3)
    expect(Date.parse(rep.recoveryPoint.snapshotAt)).toBeGreaterThan(0)
    expect(rep.recoveryPoint.boundInService).toMatch(/backup interval/)
    expect(rep.verified).toBe(true)
    expect(rep.assumedBackupIntervalMinutes).toBe(60) // m10: the interval it assumes is stated
    expect(r.stdout).toMatch(/Assumed backup interval: 60 min/)
    expect(rep.recoveryTime.lossToVerifiedMs).toBeGreaterThanOrEqual(rep.recoveryTime.restoreProcessMs + rep.recoveryTime.verifyMs - 5)
  }, 130_000)

  it('SEEDED FAILURE: an altered receipt makes the drill fail (exit 1) and say which check broke', () => {
    const r = run(['--seed-fail'])
    expect(r.status).toBe(1)
    expect(r.stdout).toMatch(/DRILL FAILED/)
    expect(r.stdout).toMatch(/receipt chain broken at 3/)
    expect((r.report as { ok: boolean }).ok).toBe(false)
    // m10: a failed drill never claims a verified recovery or a recovery time
    const rep = r.report as { verified: boolean; recoveryTime: { lossToVerifiedMs: number | null } }
    expect(rep.verified).toBe(false)
    expect(rep.recoveryTime.lossToVerifiedMs).toBeNull()
    expect(r.stdout).toMatch(/NOT verified: no recovery point and no recovery time is claimed/)
    expect(r.stdout).not.toMatch(/Recovery time measured|to a verified database/)
  }, 130_000)
})
