/**
 * Round 3 (re-review): the database's file names in the supervisor, the backup status file's mode under umask 077, the scratch root,
 * children started without keys or adapter credentials, the load's own entries, and the real request path of /api/metrics.
 * Each test was run on the previous head (9009fd9b) and seen to fail before its fix. QED_SEED_FAIL=1 flips the last test.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import vm from 'node:vm'
import { dbNames, plantedLinks } from '../scripts/deploy/db-names.ts'
import { scratchProblems } from '../scripts/lib/scratch-only.ts'
import { startApi, type Api } from './api.ts'
import { loadConfig, openDb } from './core.ts'
import { post } from './ledger.ts'
import { buildFixture } from './backup-fixture.ts'
import { sqliteOnly } from './pg-sql.fixtures.ts'
const only = sqliteOnly('its count-entries command runs in a process with an environment of its own, on the SQLite store file')

const APP = join(import.meta.dirname, '..')
const read = (p: string): string => readFileSync(join(APP, p), 'utf8')
const tmp = (): string => mkdtempSync(join(tmpdir(), 'qed-r3-'))

describe('BLOCKER: the supervisor\'s list of the database\'s names', () => {
  it('the DB_NAMES line in supervise.ts evaluates to basename(dbPath) plus each suffix, ending in qed.db.outbox-lock (a comment may not swallow the .map)', () => {
    const line = read('scripts/deploy/supervise.ts').split('\n').find((l) => l.startsWith('const DB_NAMES'))!
    const names = vm.runInNewContext(line.replace(/^const DB_NAMES = /, ''), { basename, dbPath: '/data/app/qed.db', dbNames }) as string[]
    expect(names).toEqual(['qed.db', 'qed.db-wal', 'qed.db-shm', 'qed.db-journal', 'qed.db.engine-lock', 'qed.db.engine-lock-journal', 'qed.db.outbox-lock-journal', 'qed.db.outbox-lock'])
    expect(names.at(-1)).toBe('qed.db.outbox-lock')
  })

  it('the link check refuses a planted link named like the database (and is what the supervisor calls)', () => {
    const dir = tmp()
    try {
      writeFileSync(join(dir, 'qed.db'), 'x'); symlinkSync('/etc/hosts', join(dir, 'qed.db-wal')); symlinkSync('/etc/hosts', join(dir, 'qed.db.outbox-lock'))
      const found = plantedLinks(join(dir, 'qed.db'))
      expect(found).toHaveLength(2)
      expect(found.join()).toMatch(/qed\.db-wal.*qed\.db\.outbox-lock/)
      expect(plantedLinks(join(dir, 'other.db'))).toEqual([])
    } finally { rmSync(dir, { recursive: true, force: true }) }
    const sup = read('scripts/deploy/supervise.ts')
    expect(sup).toMatch(/found\.push\(\.\.\.plantedLinks\(dbPath\)\)/)
    expect(sup).toMatch(/^const DB_NAMES = dbNames\(dbPath\)/m)
  })
})

describe('MAJOR: the backup status file is readable by the API\'s group even under umask 077', () => {
  it('written by a process under umask 077 it is mode 0640', () => {
    const dir = tmp()
    try {
      mkdirSync(join(dir, 'b'))
      writeFileSync(join(dir, 'b', 'a.manifest.json'), JSON.stringify({ snapshotAtMs: 5 }))
      const f = join(dir, 'backup-status.json')
      const r = spawnSync('sh', ['-c', `umask 077; exec "${process.execPath}" -e "import('${join(APP, 'server', 'backup-status.ts')}').then((m) => m.writeBackupStatus('${f}', '${join(dir, 'b')}', 1))"`], { encoding: 'utf8' })
      expect(r.status, r.stderr).toBe(0)
      expect(statSync(f).mode & 0o777).toBe(0o640)
      expect(JSON.parse(readFileSync(f, 'utf8')).newestSnapshotAtMs).toBe(5)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('MINOR: QED_SCRATCH_ROOT and the places a scratch path may never be', () => {
  const base = tmp()
  const ok = { QED_DB: join(base, 'qed.db'), HOME: join(base, 'home') }
  it('a scratch root outside the system temporary folder is refused; one inside it narrows, never widens', () => {
    expect(scratchProblems({ ...ok, QED_SCRATCH_ROOT: join(homedir(), 'Documents') }).join()).toMatch(/QED_SCRATCH_ROOT/)
    expect(scratchProblems({ ...ok, QED_SCRATCH_ROOT: '/' }).join()).toMatch(/QED_SCRATCH_ROOT/)
    expect(scratchProblems({ ...ok, QED_SCRATCH_ROOT: 'relative/dir' }).join()).toMatch(/QED_SCRATCH_ROOT/)
    expect(scratchProblems({ ...ok, QED_SCRATCH_ROOT: base })).toEqual([])
    expect(scratchProblems({ ...ok, QED_SCRATCH_ROOT: join(base, 'only-this') }).join()).toMatch(/not inside a scratch folder/) // the pair lies outside the narrowed root
  })
  it('refuses a path inside a .claude/worktrees folder, ~/.qed, ~/qed-approved-release, or any checkout\'s data/, wherever it is', () => {
    const bad: [string, string][] = [
      ['a worktree', join(base, '.claude', 'worktrees', 'x', 'qed.db')],
      ['~/.qed', join(homedir(), '.qed', 'x', 'qed.db')],
      ['the approved release', join(homedir(), 'qed-approved-release', 'qed.db')],
      ['a checkout\'s data folder (under the temporary folder)', join(base, 'apps', 'qed-demo', 'data', 'qed.db')],
    ]
    for (const [what, p] of bad) {
      expect(scratchProblems({ ...ok, QED_DB: p }).length, what).toBeGreaterThan(0)
      expect(scratchProblems({ ...ok, HOME: p }).length, `${what} as HOME`).toBeGreaterThan(0)
    }
    expect(scratchProblems({ ...ok, QED_DB: join(base, '.claude', 'worktrees', 'x', 'qed.db') }).join()).toMatch(/worktrees/)
  })
  afterAll(() => rmSync(base, { recursive: true, force: true }))
})

describe('MINOR: the children stack.sh starts have no key variable and no adapter credential', () => {
  const PORT = 14903
  it('started with QED_KEY_DIR, QED_KEY_FILE, QED_KEK and an adapter variable set, none reaches migrate, the engine or the API', () => {
    const dir = tmp(), bin = join(dir, 'bin'), logs = join(dir, 'logs')
    mkdirSync(bin); mkdirSync(logs); mkdirSync(join(dir, 'run'))
    writeFileSync(join(dir, 'run', 'qed.db'), '')
    const real = process.execPath
    writeFileSync(join(bin, 'node'), `#!/bin/sh
case "$*" in
  *scratch-only.ts*) exec "${real}" "$@" ;;
  *"server/main.ts migrate"*) env > "${logs}/migrate.env"; exit 0 ;;
  *"server/main.ts engine"*) env > "${logs}/engine.env"; exec sleep 60 ;;
  *"server/main.ts api"*) env > "${logs}/api.env"; exec "${real}" -e "require('http').createServer((q,s)=>s.end('ok')).listen(${PORT},'127.0.0.1')" ;;
esac
`)
    chmodSync(join(bin, 'node'), 0o755)
    const run = join(dir, 'run')
    const env = { PATH: `${bin}:${process.env.PATH}`, TMPDIR: tmpdir(), QED_DB: join(run, 'qed.db'), HOME: join(run, 'home'), QED_KEY_DIR: '/x/keys', QED_KEY_FILE: '/x/kek', QED_KEK: 'qedkek1:a:b:c', ['QED_ADAPTER' + '_TOKEN']: 'adapter-secret' }
    try {
      const up = spawnSync('bash', ['scripts/load/stack.sh', 'start', run, String(PORT)], { cwd: APP, encoding: 'utf8', env, timeout: 60_000 })
      expect(up.status, up.stderr).toBe(0)
      for (const who of ['migrate', 'engine', 'api']) {
        const e = readFileSync(join(logs, `${who}.env`), 'utf8')
        expect(e, who).toContain('QED_DB=') // the child does get its own scratch variables
        expect(e, who).not.toMatch(/QED_KEY_DIR|QED_KEY_FILE|QED_KEK|QED_ADAPTER_|qedkek1|adapter-secret/)
      }
    } finally {
      spawnSync('bash', ['scripts/load/stack.sh', 'stop', run], { cwd: APP, env, encoding: 'utf8' })
      rmSync(dir, { recursive: true, force: true })
    }
  }, 90_000)
})

describe('MINOR: the load\'s own ledger entries are counted apart from the engine\'s', () => {
  describe.skipIf(only.skip)('SQLite file' + only.note, () => { it('count-entries --own counts only in:key:k6- entries; the plain count also counts every other posting', () => {
    const dir = tmp(), db = join(dir, 'qed.db')
    try {
      const fx = buildFixture(db, { households: 1, entries: 5 })
      const d = openDb(db)
      const baseline = Number(d.get<{ n: number }>('SELECT COUNT(*) n FROM entries')!.n)
      const lines = (n: bigint) => [{ account: 'bank', amount: n }, { account: 'inc:other', amount: -n }]
      for (let i = 0; i < 3; i++) post(d, { userId: fx.users[0]!, ts: 1_800_000_000_000 + i, kind: 'paper-topup', ref: `in:key:k6-1-${i}-x`, memo: 'load', lines: lines(100n) })
      for (let i = 0; i < 4; i++) post(d, { userId: fx.users[0]!, ts: 1_800_000_100_000 + i, kind: 'interest', ref: `bank:engine-${i}`, memo: 'engine', lines: lines(7n) }) // the engine posts during a run
      d.close()
      const env = { PATH: process.env.PATH ?? '', TMPDIR: tmpdir(), QED_DB: db, HOME: join(dir, 'home') }
      const count = (...a: string[]) => Number(spawnSync(process.execPath, ['scripts/load/count-entries.ts', ...a], { cwd: APP, encoding: 'utf8', env }).stdout.trim())
      expect(count('--own')).toBe(3)
      expect(count() - baseline).toBe(3 + 4) // every posting, the engine's included
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }) })
})

describe('MINOR (M3 wiring): /api/metrics through the real request path under a public origin', () => {
  const PORT = 14904, ORIGIN = 'https://wallet.example.in', TOKEN = 't'.repeat(40)
  let dir = '', api: Api
  const get = (headers: Record<string, string>) => new Promise<{ status: number; body: string }>((ok, bad) => { const q = request({ host: '127.0.0.1', port: PORT, path: '/api/metrics', headers: { Host: 'wallet.example.in', ...headers } }, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => ok({ status: r.statusCode!, body: b })) }); q.on('error', bad); q.end() })
  beforeAll(() => {
    dir = tmp()
    process.env.QED_METRICS_TOKEN = TOKEN
    api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT), QED_PUBLIC_ORIGIN: ORIGIN, QED_AI_PROVIDER: 'none', QED_RAIL_TOKEN_FILE: join(dir, 'none') }))
  })
  afterAll(() => { api.close(); delete process.env.QED_METRICS_TOKEN; rmSync(dir, { recursive: true, force: true }) })
  it('a forwarded request without the token is refused; so is a plain loopback request (the address is not enough under a public origin); the token opens it', async () => {
    expect((await get({ 'X-Forwarded-For': '8.8.8.8' })).status).toBe(404)
    expect((await get({ 'X-Forwarded-Proto': 'https' })).status).toBe(404)
    const bare = await get({})
    expect(bare.status).toBe(404)
    expect(bare.body).not.toContain('qed_')
    const ok = await get({ Authorization: `Bearer ${TOKEN}` })
    expect(ok.status).toBe(200)
    expect(ok.body).toContain('qed_engine_up')
    expect((await get({ Authorization: `Bearer ${TOKEN}x` })).status).toBe(404)
  })
})

describe('the suite can fail', () => {
  it('SEEDED FAILURE: with QED_SEED_FAIL=1 a scratch root in the home folder is expected to be accepted, which it is not', () => {
    const base = tmp()
    try { expect(scratchProblems({ QED_DB: join(base, 'q.db'), HOME: join(base, 'h'), QED_SCRATCH_ROOT: join(homedir(), 'Documents') }).length === 0).toBe(process.env.QED_SEED_FAIL === '1') } finally { rmSync(base, { recursive: true, force: true }) }
  })
})
