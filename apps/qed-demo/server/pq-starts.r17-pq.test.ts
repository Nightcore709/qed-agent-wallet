/**
 * ADR-6 decision 13 (A8): the self-test runs at EVERY start, in EVERY mode, in every process that signs, opens or verifies,
 * before anything else is done: the server's every command (server/main.ts) and the supervisor
 * (scripts/deploy/supervise.ts). What the self-test refuses, and that it names the primitive, is
 * server/pq-selftest.r17-pq.test.ts; this file holds the wiring: no mode test around the call, and its place before the
 * configuration, the keys and the children. A real start of `node server/main.ts` shows the check passing on this runtime.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const APP = join(import.meta.dirname, '..')
const text = (f: string): string => readFileSync(join(APP, f), 'utf8')

describe('the self-test at every start (ADR-6 decision 13)', () => {
  it('server/main.ts runs it for every command, before the configuration is read, with no mode condition', () => {
    const t = text('server/main.ts')
    const call = t.indexOf('selfTestRefusal(pqSelfTest()'), cfg = t.indexOf('const cfg = loadConfig()'), preflight = t.indexOf('livePreflightRefusal(cfg.moneyMode')
    expect(call).toBeGreaterThan(0)
    expect(call).toBeLessThan(cfg)
    expect(call).toBeLessThan(preflight)
    const line = t.slice(t.lastIndexOf('\n', call), t.indexOf('\n', call))
    expect(line).not.toMatch(/moneyMode|live|paper|sandbox|cmd ===/)
    expect(line).toMatch(/process\.exit\(2\)/)
  })
  it('the supervisor runs it before it prepares a key or starts a child, with no mode condition', () => {
    const t = text('scripts/deploy/supervise.ts')
    const call = t.indexOf('selfTestRefusal(r, \'the supervisor\')')
    expect(call).toBeGreaterThan(0)
    for (const later of ['initKeys(', 'spawn(', 'runOnce(']) { const i = t.indexOf(later, t.indexOf('// ----')); if (i > 0) expect(call, later).toBeLessThan(i) }
    const line = t.slice(t.lastIndexOf('\n', call), t.indexOf('\n', call))
    expect(line).not.toMatch(/moneyMode|QED_MONEY_MODE/)
    expect(line).toMatch(/fatal\('post-quantum self-test failed'/)
  })
  it('a real start of the server passes the self-test on this runtime and goes on to its command', () => {
    // a home of its own, so that nothing the start reads or makes is under the real ~/.qed
    const home = mkdtempSync(join(tmpdir(), 'qed-pq-start-'))
    try {
      const r = spawnSync(process.execPath, [join(APP, 'server', 'main.ts'), 'no-such-command'], { encoding: 'utf8', cwd: home, env: { PATH: process.env.PATH ?? '', HOME: home, QED_DB: join(home, 'qed.db') }, timeout: 60_000 })
      expect(`${r.stdout}${r.stderr}`).not.toMatch(/post-quantum self-test failed/)
    } finally { rmSync(home, { recursive: true, force: true }) }
  })
})
