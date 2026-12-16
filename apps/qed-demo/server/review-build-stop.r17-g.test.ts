// @vitest-environment node
/**
 * R17 G (14 Dec, 17:42 IST): `scripts/review-build.sh stop` ended after stopping 5174 and 5175, leaving the engine, the wallet
 * service and the local chain running, so moving the review build stopped half-way. Its `engine_pid` looks at every
 * `node server/main.ts engine` on the machine (block 2's, the lanes'); under `set -euo pipefail` its loop ends on a failed
 * `[ … ] && echo` whenever the last engine found is another worktree's, the pipeline fails, and `p=$(engine_pid)` stops the
 * script. The lookup must answer (an empty line, or the review build's own engine) whatever else runs, and never fail.
 */
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

const SCRIPT = join(import.meta.dirname, '..', 'scripts', 'review-build.sh')
const dir = mkdtempSync(join(tmpdir(), 'qed-review-stop-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** The script's own two lookups, cut from it, run as the script runs them: `set -euo pipefail`. */
function lookups(): string {
  const src = readFileSync(SCRIPT, 'utf8').split('\n')
  const pick = (name: string): string => { const l = src.find((x) => x.startsWith(`${name}() {`)); if (!l) throw new Error(`${name} not found in review-build.sh`); return l }
  return [pick('pid_on'), pick('engine_pid')].join('\n')
}

describe('review-build.sh engine_pid, with other engines on the machine', () => {
  it('answers empty, and does not stop the script, when every engine found belongs to another worktree', () => {
    // a process standing for another worktree's engine: its working folder is not the review build's
    const other = spawn('sleep', ['30'], { cwd: dir, stdio: 'ignore' })
    try {
      const bin = join(dir, 'bin'); spawnSync('mkdir', ['-p', bin])
      writeFileSync(join(bin, 'pgrep'), `#!/bin/sh\necho ${other.pid}\n`); chmodSync(join(bin, 'pgrep'), 0o755)
      // the script's own shell options (-e, -u, -o pipefail) as flags, the build's folder as the environment's
      const body = [lookups(), 'p=$(engine_pid)', 'echo "after:[$p]"'].join('\n')
      const r = spawnSync('bash', ['-e', '-u', '-o', 'pipefail', '-c', body], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, APP: '/nonexistent/review/apps/qed-demo' }, encoding: 'utf8' })
      expect(r.status, r.stderr).toBe(0)
      expect(r.stdout.trim()).toBe('after:[]')
    } finally { other.kill() }
  })
})
