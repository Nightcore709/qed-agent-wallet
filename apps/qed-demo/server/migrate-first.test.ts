/**
 * Every start path runs `main.ts migrate` to completion before the engine and the API start, and refuses to start them if it fails
 * (the ledger lane's O-26: register writes are refused on a store whose books predate the register until migrate has recorded the cut-over).
 * stack.sh is run for real on a database that cannot be opened; the supervisor and the entrypoint are held to their order in the source,
 * because a supervised start needs root and the container's users. QED_SEED_FAIL=1 flips the last test.
 */
import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const APP = join(import.meta.dirname, '..')
const read = (p: string): string => readFileSync(join(APP, p), 'utf8')

describe('the supervisor', () => {
  const s = read('scripts/deploy/supervise.ts')
  it('runs migrate to completion, stops on a failure, and only then starts the engine and the API', () => {
    const mig = s.indexOf("runOnce('migrate'"), gate = s.indexOf('if (m.code !== 0) fatal(', mig), eng = s.indexOf('engine.start()'), api = s.indexOf('api.start()')
    expect(mig).toBeGreaterThan(0)
    expect(s.slice(mig - 40, mig)).toMatch(/await/)
    expect(gate).toBeGreaterThan(mig)
    expect(s.slice(gate, gate + 220)).toMatch(/engine and the API were not started/)
    expect(eng).toBeGreaterThan(gate)
    expect(api).toBeGreaterThan(gate)
  })
  it('is the only thing the container entrypoint starts (so the entrypoint cannot start the engine or the API without migrating)', () => {
    const e = read('scripts/deploy/entrypoint.sh')
    expect(e).toMatch(/exec node "\$supervisor"/)
    expect(e).not.toMatch(/main\.ts (engine|api)/)
  })
})

describe('stack.sh', () => {
  const runStart = (mk: (dir: string) => void) => {
    const dir = mkdtempSync(join(tmpdir(), 'qed-migfirst-')), run = join(dir, 'run')
    mkdirSync(run, { recursive: true })
    mk(run)
    const env = { PATH: process.env.PATH ?? '', TMPDIR: tmpdir(), QED_DB: join(run, 'qed.db'), HOME: join(run, 'home') }
    const r = spawnSync('bash', ['scripts/load/stack.sh', 'start', run, '14907'], { cwd: APP, encoding: 'utf8', env, timeout: 90_000 })
    const out = { status: r.status, err: r.stderr, started: existsSync(join(run, 'engine.pid')) || existsSync(join(run, 'api.pid')), log: existsSync(join(run, 'migrate.log')) }
    rmSync(dir, { recursive: true, force: true })
    return out
  }
  it('refuses to start the engine and the API when migrate fails (a file that is not a database)', () => {
    const r = runStart((run) => writeFileSync(join(run, 'qed.db'), 'this is not a sqlite database, so migrate cannot open it'.repeat(40)))
    expect(r.status).toBe(1)
    expect(r.err).toMatch(/migrate failed/)
    expect(r.log).toBe(true)
    expect(r.started).toBe(false)
  })
  it('orders migrate before every start line in the script', () => {
    const s = read('scripts/load/stack.sh')
    const mig = s.indexOf('main.ts migrate'), eng = s.indexOf('main.ts engine'), api = s.indexOf('main.ts api')
    expect(mig).toBeGreaterThan(0); expect(eng).toBeGreaterThan(mig); expect(api).toBeGreaterThan(mig)
    expect(s.slice(mig, eng)).toMatch(/migrate failed[^\n]*exit 1/)
  })
})

/**
 * R17 G-START (O-26, 14 Dec): the review build started the engine and the API without migrate, so on the owner's store (books from
 * before the register) the cut-over was never recorded. Its own functions are sourced (QED_REVIEW_BUILD_LIB=1) with stubs that only
 * record their calls, as server/review-build-seal.test.ts does: no port is used (5174 to 5176 are the owner's), nothing is built,
 * archived, sealed, migrated or started.
 */
describe('the review build (scripts/review-build.sh)', () => {
  function start(migrate: number): { rc: number; err: string; calls: string[] } {
    const dir = mkdtempSync(join(tmpdir(), 'qed-review-migrate-')), calls = join(dir, 'calls')
    try {
      const stubs = [
        'pid_on() { return 0; }', 'kek_present() { return 0; }', 'logs_private() { :; }', 'status() { :; }',
        `build_interface() { echo build >> "${calls}"; }`,
        `backup_rail() { echo archive >> "${calls}"; return 0; }`,
        `prepare_seal() { echo prepare >> "${calls}"; return 0; }`,
        `migrate_db() { echo migrate >> "${calls}"; return ${migrate}; }`,
        `launch_wallet() { echo "wallet seal=$1" >> "${calls}"; }`,
        `launch_engine_api() { echo "engine and api" >> "${calls}"; }`,
        `launch_dev() { echo dev >> "${calls}"; }`,
      ].join('\n')
      const r = spawnSync('bash', ['-c', `QED_REVIEW_BUILD_LIB=1 source "${join(APP, 'scripts', 'review-build.sh')}"\n${stubs}\nif start; then echo "rc=0"; else echo "rc=$?"; fi`], { encoding: 'utf8', env: { ...process.env, QED_LOG_DIR: dir } })
      const rc = Number(/rc=(\d+)\s*$/.exec(r.stdout)?.[1] ?? -1)
      let made: string[] = []
      try { made = readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean) } catch { /* nothing was called */ }
      return { rc, err: r.stderr, calls: made }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }
  it('runs migrate after its sealed copy and before the wallet service, the engine and the API', () => {
    const r = start(0)
    expect(r.rc).toBe(0)
    expect(r.calls).toEqual(['build', 'archive', 'prepare', 'migrate', 'wallet seal=1', 'engine and api', 'dev'])
  })
  it('a failed migrate starts nothing, and says why and what to do', () => {
    const r = start(1)
    expect(r.rc).toBe(1)
    expect(r.calls).toEqual(['build', 'archive', 'prepare', 'migrate'])
    expect(r.err).toMatch(/could not be opened or migrated/)
    expect(r.err).toMatch(/Nothing was started/)
  })
  it('migrate_db runs the real command, with the engine\'s and the API\'s settings, its output kept in the API\'s log', () => {
    const s = read('scripts/review-build.sh')
    expect(s).toMatch(/migrate_db\(\) \{ QED_WEB_PORT=5174 node server\/main\.ts migrate >> "\$LOGS\/review-migrate\.log" 2>&1 < \/dev\/null; \}/)
  })
})

describe('the package scripts (README: npm run engine, npm run api)', () => {
  it('npm run engine and npm run api run migrate to completion first, and start nothing if it fails', () => {
    const s = (JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts
    expect(s.migrate).toBe('node server/main.ts migrate')
    expect(s.engine).toBe('node server/main.ts migrate && exec node server/main.ts engine')
    expect(s.api).toBe('node server/main.ts migrate && exec node server/main.ts api')
  })
})

describe('every other path that starts the engine and the API', () => {
  // the paths found on 14 Dec: each starts its own engine and API on its own scratch store
  const STARTERS = ['scripts/away.ts', 'scripts/prod-rehearsal.ts', 'scripts/recovery.ts', 'scripts/security.ts', 'scripts/smoke.ts', 'scripts/vault-journey.ts', 'browser/support/stack.ts']
  const FIRST_START = /start\('(engine|api)'|for \(const cmd of \['engine', 'api'\]\)/g
  it.each(STARTERS)('%s runs migrate to completion before every first start of the engine and the API', (p) => {
    const s = read(p)
    const starts = [...s.matchAll(FIRST_START)].map((m) => m.index!)
    expect(starts.length, 'it starts them').toBeGreaterThan(0)
    // each group of starts (in stack.ts, the suite's stack and a journey's own) has a migrate before it, and after the group before
    const groups = p === 'browser/support/stack.ts' ? [starts[0]!, starts[1]!] : [starts[0]!]
    let from = 0
    for (const at of groups) {
      const mig = s.lastIndexOf('migrateFirst(', at)
      expect(mig, `migrateFirst( before the start at offset ${at}`).toBeGreaterThanOrEqual(from)
      from = at
    }
    expect(s).toMatch(/import \{ migrateFirst \} from '[./]+scripts\/lib\/migrate-first\.ts'|import \{ migrateFirst \} from '\.\/lib\/migrate-first\.ts'/)
  })
  it('the helper runs the real command, waits for it, and throws on a failure, so nothing is started', () => {
    const s = read('scripts/lib/migrate-first.ts')
    expect(s).toMatch(/spawnSync\(process\.execPath, \[join\(app, 'server', 'main\.ts'\), 'migrate'\]/)
    expect(s).toMatch(/if \(r\.status !== 0\) throw new Error/)
  })
  it('a store that is not a database: the helper throws and names what failed', async () => {
    const { migrateFirst } = await import('../scripts/lib/migrate-first.ts')
    const dir = mkdtempSync(join(tmpdir(), 'qed-migfirst-lib-'))
    try {
      writeFileSync(join(dir, 'qed.db'), 'this is not a sqlite database, so migrate cannot open it'.repeat(40))
      expect(() => migrateFirst(APP, { PATH: process.env.PATH ?? '', TMPDIR: tmpdir(), QED_DB: join(dir, 'qed.db'), HOME: join(dir, 'home') })).toThrow(/migrate failed .*the engine and the API were not started/)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
  it('no other file under scripts/ or browser/support/ starts the engine or the API', () => {
    const KNOWN = new Set([...STARTERS, 'scripts/review-build.sh', 'scripts/load/stack.sh', 'scripts/engine-load/stack.sh', 'scripts/deploy/children.ts', 'scripts/deploy/supervise.ts'])
    const found: string[] = []
    const walk = (rel: string): void => {
      for (const n of readdirSync(join(APP, rel))) {
        const p = `${rel}/${n}`
        if (statSync(join(APP, p)).isDirectory()) { if (n !== 'node_modules') walk(p); continue }
        if (!/\.(ts|sh|mjs)$/.test(n) || /\.(test|spec)\.ts$/.test(n)) continue
        if (/main\.ts['"]?\)?,? *(engine|api)\b|main\.ts'\), *cmd\]|main\.ts'\), '(engine|api)'|run -s (engine|api)\b/.test(readFileSync(join(APP, p), 'utf8'))) found.push(p)
      }
    }
    walk('scripts'); walk('browser/support')
    expect(found.filter((p) => !KNOWN.has(p)), 'a new start path: run migrate before it, and list it here').toEqual([])
  })
})

describe('the suite can fail', () => {
  it('SEEDED FAILURE: with QED_SEED_FAIL=1 a supervisor that starts the engine before migrating is expected to pass, which it does not', () => {
    const s = read('scripts/deploy/supervise.ts')
    expect(s.indexOf('engine.start()') < s.indexOf("runOnce('migrate'")).toBe(process.env.QED_SEED_FAIL === '1')
  })
})
