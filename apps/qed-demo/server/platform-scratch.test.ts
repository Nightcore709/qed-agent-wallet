/**
 * B1 (independent review): every platform script touches a scratch database and a scratch home only, and refuses to start otherwise.
 * Each script is run with the variables unset, or pointed at the checkout's data folder, the real home, or ~/.qed, and must exit 2 with
 * its reason, creating nothing. QED_SEED_FAIL=1 flips the positive control.
 */
import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { scratchProblems } from '../scripts/lib/scratch-only.ts'

const APP = join(import.meta.dirname, '..')
const scratch = mkdtempSync(join(tmpdir(), 'qed-scratch-test-'))
const GOOD = { QED_DB: join(scratch, 'qed.db'), HOME: join(scratch, 'home') }
const SCRIPTS: [string, string[]][] = [
  ['node', ['scripts/load/seed.ts', '--dir', join(scratch, 'seed'), '--households', '1', '--sessions', '0']],
  ['node', ['scripts/metrics-check.ts', '--file', '/dev/null']],
  ['node', ['scripts/dr-drill.ts', '--households', '1', '--entries', '1']],
  ['bash', ['scripts/load/stack.sh', 'stop', scratch]], // the scripts' own interpreter: bash, not zsh
  ['bash', ['scripts/load/run.sh', scratch, 'smoke']],
]
/** Every file under the checkout's data folder, with its size and modification time: any write shows. */
const snap = (d = join(APP, 'data')): string[] => { if (!existsSync(d)) return ['(no data folder)']; return readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? snap(join(d, e.name)) : [`${join(d, e.name)} ${statSync(join(d, e.name)).size} ${statSync(join(d, e.name)).mtimeMs}`])) }
const BAD: [string, Record<string, string | undefined>][] = [
  ['QED_DB unset', { HOME: GOOD.HOME }],
  ['HOME unset', { QED_DB: GOOD.QED_DB }],
  ['both unset', {}],
  ['QED_DB in the checkout\'s data folder', { ...GOOD, QED_DB: join(APP, 'data', 'qed.db') }],
  ['HOME the real home', { ...GOOD, HOME: homedir() }],
  ['HOME inside ~/.qed', { ...GOOD, HOME: join(homedir(), '.qed', 'x') }],
  ['QED_DB outside any scratch folder', { ...GOOD, QED_DB: join(homedir(), 'Documents', 'qed.db') }],
  ['a relative QED_DB', { ...GOOD, QED_DB: 'qed.db' }],
]

describe('the scratch rule', () => {
  it('a scratch pair is accepted; every bad pair is named', () => {
    expect(scratchProblems(GOOD).length === 0).toBe(process.env.QED_SEED_FAIL !== '1')
    for (const [what, env] of BAD) expect(scratchProblems(env).length, what).toBeGreaterThan(0)
  })

  for (const [cmd, args] of SCRIPTS) {
    it(`${args[0]} refuses to start with each bad pair, and creates no database in the checkout`, () => {
      const before = snap()
      for (const [what, env] of BAD) {
        const r = spawnSync(cmd, args, { cwd: APP, encoding: 'utf8', env: { PATH: process.env.PATH ?? '', TMPDIR: tmpdir(), ...env } as NodeJS.ProcessEnv, timeout: 30_000 })
        expect(r.status, `${args[0]}: ${what}`).toBe(2)
        expect(r.stderr, `${args[0]}: ${what}`).toMatch(/refusing to start|QED_DB must be/)
      }
      expect(snap()).toEqual(before) // not one file of the checkout's data folder created, changed or grown
    }, 120_000)
  }

  it('a pair that passes the scripts\' own equality lines but is NOT scratch is refused by the scratch rule alone', () => {
    // QED_DB = <dir>/qed.db and HOME = <dir>/home with <dir> in the real home folder: stack.sh and run.sh's equality checks pass, only scratch-only can refuse
    const dir = join(homedir(), 'qed-not-scratch-test')
    const env = { PATH: process.env.PATH ?? '', TMPDIR: tmpdir(), QED_DB: join(dir, 'qed.db'), HOME: join(dir, 'home') }
    for (const [cmd, args] of [['bash', ['scripts/load/stack.sh', 'stop', dir]], ['bash', ['scripts/load/run.sh', dir, 'smoke']], ['node', ['scripts/load/seed.ts', '--dir', dir]], ['node', ['scripts/load/count-entries.ts']]] as [string, string[]][]) {
      const r = spawnSync(cmd, args, { cwd: APP, encoding: 'utf8', env, timeout: 30_000 })
      expect(r.status, args[0]).toBe(2)
      expect(r.stderr, args[0]).toMatch(/refusing to start/)
      expect(r.stderr, args[0]).not.toMatch(/must be/) // not the equality line's message
    }
    expect(existsSync(dir)).toBe(false)
  })

  it('no platform script names the real data folder or ~/.qed', async () => {
    const { readFileSync, readdirSync } = await import('node:fs')
    const files = ['scripts/dr-drill.ts', 'scripts/metrics-check.ts', ...readdirSync(join(APP, 'scripts', 'load')).map((f) => `scripts/load/${f}`)]
    for (const f of files) {
      const src = readFileSync(join(APP, f), 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
      expect(src, f).not.toMatch(/['"`]\.qed['"`]|~\/\.qed|keyPaths\(/)
    }
  })
})
