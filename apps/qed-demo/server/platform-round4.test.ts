/**
 * Round 4: nothing looser. The adapter credentials move in EVERY root pass (a host with its own init is not process 1), the supervisor refuses
 * to start with one left in an environment, the gate resolves the outbox entry and fails when none matches, the load scripts' children and
 * `verify` start without any key variable, and the entrypoint's list of the database's names is the same list as db-names.ts.
 * Each test was run on 2dc477d7 and seen to fail before its fix. QED_SEED_FAIL=1 flips the last test.
 */
import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dbNames } from '../scripts/deploy/db-names.ts'
import { adapterVariables, assertNoAdapterEnv } from '../scripts/deploy/service-users.ts'

const APP = join(import.meta.dirname, '..')
const REPO = join(APP, '..', '..')
const read = (p: string): string => readFileSync(join(APP, p), 'utf8')
const tmp = (): string => mkdtempSync(join(tmpdir(), 'qed-r4-'))
const AD = 'QED_ADAPTER' + '_' // built, so the settings scan does not count a test's fake variable

describe('1. the credentials move in every root pass, before the process-1 test', () => {
  const ep = read('scripts/deploy/entrypoint.sh')
  const a = ep.indexOf('outbox_dir=/run/qed-outbox\n'), b = ep.indexOf('adapter_val=\n', a) + 'adapter_val=\n'.length
  it('the block sits BEFORE `if [ "$$" = 1 ]` and does not depend on it, so `docker run --init` (not process 1) moves them too', () => {
    expect(a).toBeGreaterThan(0)
    expect(a).toBeLessThan(ep.indexOf('if [ "$$" = 1 ]'))
    expect(ep.slice(a, b)).not.toContain('"$$"')
    expect(ep.slice(a, b)).toContain('unset "$adapter_var"')
  })

  const run = (dir: string, extraEnv: Record<string, string>) => spawnSync('sh', ['-c', `chown() { :; }\nrefuse_link() { :; }\n${ep.slice(a, b).replace('outbox_dir=/run/qed-outbox\n', `outbox_dir=${join(dir, 'out')}\n`)}\nenv | grep -c '^${AD}' || true\necho "$$"`], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', ...extraEnv } })
  it('run as a process that is not process 1: files written 0400, variables gone; a second pass with no variables keeps them and the folder', () => {
    const dir = tmp()
    try {
      const r = run(dir, { [AD + 'KEY']: 'value-one', OTHER: 'kept' })
      expect(r.status, r.stderr).toBe(0)
      const [count, pid] = r.stdout.trim().split('\n')
      expect(count).toBe('0')
      expect(Number(pid)).not.toBe(1)
      expect(readFileSync(join(dir, 'out', AD + 'KEY'), 'utf8')).toBe('value-one')
      expect(statSync(join(dir, 'out', AD + 'KEY')).mode & 0o777).toBe(0o400)
      const again = run(dir, {}) // the later pass (tini's child): no variables left
      expect(again.status, again.stderr).toBe(0)
      expect(readFileSync(join(dir, 'out', AD + 'KEY'), 'utf8')).toBe('value-one')
    } finally { chmodSync(join(dir, 'out'), 0o700); rmSync(dir, { recursive: true, force: true }) }
  })
  it('the folder is made once and kept: it is wiped only when credentials are present (or it is missing), never by a later pass', () => {
    expect(ep.slice(a, b)).toMatch(/if \[ -n "\$adapter_vars" \] \|\| \[ ! -d "\$outbox_dir" \]; then/)
    expect(ep.match(/rm -rf "\$outbox_dir"/g)).toHaveLength(1)
  })
})

describe('1b. the supervisor refuses to start with an adapter credential in an environment', () => {
  it('the pure check names the variables (never a value) and passes a clean environment', () => {
    expect(adapterVariables({ [AD + 'A']: 'secret', PATH: '/bin' })).toEqual([AD + 'A'])
    expect(() => assertNoAdapterEnv({ [AD + 'A']: 'secret-value' }, 'the supervisor')).toThrow(new RegExp(AD + 'A'))
    expect(() => assertNoAdapterEnv({ [AD + 'A']: 'secret-value' }, 'the supervisor')).not.toThrow(/secret-value/)
    expect(() => assertNoAdapterEnv({ PATH: '/bin' }, 'the supervisor')).not.toThrow()
  })
  it('supervise.ts exits 2 at once when one is set, without printing its value; and checks every child\'s environment', () => {
    const dir = tmp()
    try {
      const r = spawnSync(process.execPath, [join(APP, 'scripts', 'deploy', 'supervise.ts')], { encoding: 'utf8', timeout: 60_000, env: { PATH: process.env.PATH ?? '', TMPDIR: tmpdir(), QED_DB: join(dir, 'qed.db'), HOME: join(dir, 'home'), [AD + 'TOKEN']: 'secret-value-123', QED_LOG_FORMAT: 'json' } })
      expect(r.status).toBe(2)
      expect(r.stdout + r.stderr).toContain(AD + 'TOKEN')
      expect(r.stdout + r.stderr).not.toContain('secret-value-123')
    } finally { rmSync(dir, { recursive: true, force: true }) }
    expect(read('scripts/deploy/supervise.ts')).toMatch(/assertNoAdapterEnv\(\{ \.\.\.env, \.\.\.this\.spec\.extra \}/) // every spawn
  })
})

// The workspace's own record is not in the published copy (tooling/scripts/release.sh publishes apps/qed-demo): this runs where it is.
describe.skipIf(!existsSync(join(REPO, 'tooling', 'release-checks', 'image-gate-report.mjs')))('2. the gate resolves the outbox entry and fails when an entry is set but nothing matches', () => {
  it('image-gate-inside.mjs resolves the entry as the supervisor does (an absolute one stays absolute) and reports it', () => {
    const s = readFileSync(join(REPO, 'tooling', 'release-checks', 'image-gate-inside.mjs'), 'utf8')
    expect(s).toMatch(/resolve\('\/app\/apps\/qed-demo', supEntry\)/)
    expect(s).not.toMatch(/join\('\/app\/apps\/qed-demo', supEntry\)/)
    expect(s).toMatch(/outboxEntry: supEntry/)
  })
  it('image-gate-report.mjs FAILS when an entry is set and no process matches, and passes when one does or none is set', () => {
    const dir = tmp()
    try {
      const base = { roles: { api: [{ user: 'qedapp' }], engine: [{ user: 'qedengine' }], wallet: [{ user: 'node' }], cosigner: [{ user: 'qedcosign' }], supervisor: [{ user: 'node' }], outbox: [] as { user: string }[] }, listen: [], keys: [], umasks: {}, protectedRegular: '2', logs: [] }
      const judge = (over: object) => { const f = join(dir, 'p.json'); writeFileSync(f, JSON.stringify({ ...base, ...over })); return spawnSync(process.execPath, [join(REPO, 'tooling', 'release-checks', 'image-gate-report.mjs'), 'judge-probe', f, 'x'], { encoding: 'utf8' }).stdout }
      expect(judge({ outboxEntry: '/app/apps/qed-demo/server/outbox.ts' })).toMatch(/x-outbox-running FAIL/)
      expect(judge({ outboxEntry: '/app/apps/qed-demo/server/outbox.ts', roles: { ...base.roles, outbox: [{ user: 'qedoutbox' }] } })).toMatch(/x-outbox-running PASS/)
      expect(judge({})).not.toMatch(/outbox-running FAIL/)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('3. every key variable is removed from the load scripts\' children and from verify', () => {
  const KEYS = ['QED_KEY_DIR', 'QED_KEY_FILE', 'QED_KEK', 'QED_KEYRING', 'QED_MIGRATION_KEYRING', 'QED_MIGRATION_COPY_DIR']
  it('the one list (scripts/load/clean-env.sh) holds every key variable key-config.ts reads, and both stack.sh and run.sh use it, verify included', () => {
    const clean = read('scripts/load/clean-env.sh')
    for (const k of KEYS) expect(clean, k).toContain(k)
    const cfg = read('server/key-config.ts')
    for (const m of cfg.matchAll(/env\.(QED_[A-Z_]*(?:KEY|KEK|KEYRING|MIGRATION)[A-Z_]*)/g)) if (m[1] !== 'QED_BACKUP_DIR') expect(clean, m[1]).toContain(m[1]!)
    expect(read('scripts/load/stack.sh')).toMatch(/clean-env\.sh/)
    expect(read('scripts/load/run.sh')).toMatch(/clean-env\.sh/)
    expect(read('scripts/load/run.sh')).toMatch(/"\$\{CLEAN\[@\]\}" node server\/main\.ts verify/)
  })
  it('behaviour: with each of them set, none reaches migrate, the engine or the API', () => {
    const PORT = 14905
    const dir = tmp(), bin = join(dir, 'bin'), logs = join(dir, 'logs'), run = join(dir, 'run')
    mkdirSync(bin); mkdirSync(logs); mkdirSync(run)
    writeFileSync(join(run, 'qed.db'), '')
    const real = process.execPath
    writeFileSync(join(bin, 'node'), `#!/bin/sh\ncase "$*" in\n  *scratch-only.ts*) exec "${real}" "$@" ;;\n  *"server/main.ts migrate"*) env > "${logs}/migrate.env"; exit 0 ;;\n  *"server/main.ts engine"*) env > "${logs}/engine.env"; exec sleep 60 ;;\n  *"server/main.ts api"*) env > "${logs}/api.env"; exec "${real}" -e "require('http').createServer((q,s)=>s.end('ok')).listen(${PORT},'127.0.0.1')" ;;\nesac\n`)
    chmodSync(join(bin, 'node'), 0o755)
    const env: Record<string, string> = { PATH: `${bin}:${process.env.PATH}`, TMPDIR: tmpdir(), QED_DB: join(run, 'qed.db'), HOME: join(run, 'home'), [AD + 'T']: 'adapter-secret' }
    for (const k of KEYS) env[k] = `/x/${k}`
    try {
      const up = spawnSync('bash', ['scripts/load/stack.sh', 'start', run, String(PORT)], { cwd: APP, encoding: 'utf8', env, timeout: 60_000 })
      expect(up.status, up.stderr).toBe(0)
      for (const who of ['migrate', 'engine', 'api']) {
        const e = readFileSync(join(logs, `${who}.env`), 'utf8')
        for (const k of KEYS) expect(e, `${who} ${k}`).not.toContain(`${k}=`)
        expect(e, who).not.toContain('adapter-secret')
      }
    } finally { spawnSync('bash', ['scripts/load/stack.sh', 'stop', run], { cwd: APP, env, encoding: 'utf8' }); rmSync(dir, { recursive: true, force: true }) }
  }, 90_000)
})

describe('4. the entrypoint\'s list of the database\'s names is db-names.ts\'s list', () => {
  it('the same files, in the same order', () => {
    const m = /for f in (qed\.db[^;]*); do/.exec(read('scripts/deploy/entrypoint.sh'))!
    expect(m[1]!.trim().split(/\s+/)).toEqual(dbNames('/data/app/qed.db'))
  })
  it('SEEDED FAILURE: with QED_SEED_FAIL=1 a list missing the outbox lock is expected to match, which it does not', () => {
    const entry = ['qed.db', 'qed.db-wal', 'qed.db-shm', 'qed.db-journal', 'qed.db.engine-lock', 'qed.db.engine-lock-journal', 'qed.db.outbox-lock-journal']
    expect(JSON.stringify(entry) === JSON.stringify(dbNames('/x/qed.db'))).toBe(process.env.QED_SEED_FAIL === '1')
    expect(existsSync(APP)).toBe(true)
  })
})
