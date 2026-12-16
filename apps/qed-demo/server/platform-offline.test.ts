/**
 * Test stacks make no outside calls: stack.sh sets presentation mode (synthetic prices, no live provider), and offline-check.sh proves on a running
 * stack that every socket its processes hold is loopback. The check itself is shown to fail on an outside connection (a stubbed lsof: no real traffic).
 * QED_SEED_FAIL=1 flips the last test.
 */
import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const APP = join(import.meta.dirname, '..')
const tmp = (): string => mkdtempSync(join(tmpdir(), 'qed-offline-'))

describe('stack.sh starts presentation mode', () => {
  it('sets QED_PRESENTATION=1 for the engine and the API (synthetic prices only)', () => {
    const s = readFileSync(join(APP, 'scripts', 'load', 'stack.sh'), 'utf8')
    expect(s).toMatch(/QED_PRESENTATION=1/)
  })
})

describe('offline-check.sh', () => {
  const run = (lsofOut: string) => {
    const dir = tmp(), bin = join(dir, 'bin')
    mkdirSync(bin)
    writeFileSync(join(dir, 'api.pid'), '111\n')
    writeFileSync(join(bin, 'lsof'), `#!/bin/sh\ncat <<'EOF'\nCOMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME\n${lsofOut}\nEOF\n`)
    chmodSync(join(bin, 'lsof'), 0o755)
    const r = spawnSync('bash', ['scripts/load/offline-check.sh', dir], { cwd: APP, encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}` } })
    rmSync(dir, { recursive: true, force: true })
    return r
  }
  it('passes listeners and loopback connections', () => {
    const r = run('node 111 u 20u IPv4 0x1 0t0 TCP 127.0.0.1:14906 (LISTEN)\nnode 111 u 21u IPv4 0x2 0t0 TCP 127.0.0.1:50000->127.0.0.1:14906 (ESTABLISHED)\nnode 111 u 22u IPv6 0x3 0t0 TCP [::1]:50001->[::1]:14906 (ESTABLISHED)')
    expect(r.status, r.stdout).toBe(0)
  })
  it('FAILS on an outside connection of any kind (TCP, or the UDP of a name lookup)', () => {
    for (const bad of ['node 111 u 23u IPv4 0x4 0t0 TCP 10.0.0.5:50002->93.184.216.34:443 (ESTABLISHED)', 'node 111 u 24u IPv4 0x5 0t0 UDP 10.0.0.5:50003->8.8.8.8:53', 'node 111 u 25u IPv4 0x6 0t0 TCP 10.0.0.5:50004->192.0.2.1:9 (SYN_SENT)']) {
      const r = run(`node 111 u 20u IPv4 0x1 0t0 TCP 127.0.0.1:14906 (LISTEN)\n${bad}`)
      expect(r.status, bad).toBe(1)
      expect(r.stdout).toMatch(/FAILED: an outside connection/)
    }
  })
  it('exits 2 when there is no stack to look at', () => {
    const dir = tmp()
    try { expect(spawnSync('bash', ['scripts/load/offline-check.sh', dir], { cwd: APP, encoding: 'utf8' }).status).toBe(2) } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('a real stack started by stack.sh holds no outside socket', () => {
  const PORT = 14906
  it('three households, the API and the engine running for a dozen seconds: every socket is loopback', () => {
    const dir = tmp(), run = join(dir, 'run')
    const env = { PATH: process.env.PATH ?? '', TMPDIR: tmpdir(), QED_DB: join(run, 'qed.db'), HOME: join(run, 'home') }
    try {
      const seed = spawnSync(process.execPath, ['scripts/load/seed.ts', '--dir', run, '--households', '3', '--entries', '3', '--sessions', '1'], { cwd: APP, encoding: 'utf8', env })
      expect(seed.status, seed.stderr).toBe(0)
      const up = spawnSync('bash', ['scripts/load/stack.sh', 'start', run, String(PORT)], { cwd: APP, encoding: 'utf8', env, timeout: 90_000 })
      expect(up.status, up.stderr).toBe(0)
      spawnSync('sleep', ['12']) // the engine's ticks, its providers and its clock check all run in this time
      const r = spawnSync('bash', ['scripts/load/offline-check.sh', run], { cwd: APP, encoding: 'utf8' })
      expect(r.status, r.stdout + r.stderr).toBe(0)
      expect(r.stdout).toMatch(/every socket is loopback/)
    } finally {
      spawnSync('bash', ['scripts/load/stack.sh', 'stop', run], { cwd: APP, env, encoding: 'utf8' })
      rmSync(dir, { recursive: true, force: true })
    }
  }, 150_000)
})

describe('the suite can fail', () => {
  it('SEEDED FAILURE: with QED_SEED_FAIL=1 an outside connection is expected to pass the check, which it does not', () => {
    const dir = tmp(), bin = join(dir, 'bin')
    mkdirSync(bin); writeFileSync(join(dir, 'api.pid'), '1\n')
    writeFileSync(join(bin, 'lsof'), "#!/bin/sh\necho 'COMMAND PID'\necho 'node 1 u 3u IPv4 0x1 0t0 TCP 10.0.0.5:1->93.184.216.34:443 (ESTABLISHED)'\n")
    chmodSync(join(bin, 'lsof'), 0o755)
    const r = spawnSync('bash', ['scripts/load/offline-check.sh', dir], { cwd: APP, encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}` } })
    rmSync(dir, { recursive: true, force: true })
    expect(r.status === 0).toBe(process.env.QED_SEED_FAIL === '1')
  })
})
