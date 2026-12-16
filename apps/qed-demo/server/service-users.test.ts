/**
 * Each process its own operating-system user (R17 platform lane, ADR-3 A1): the plan the supervisor checks, the setpriv command it
 * builds for each role, and that the Dockerfile, the entrypoint and the supervisor say what the plan assumes. A real container is the image gate's
 * (tooling/release-checks/image-gate.sh); this reads the files and runs the pure code. QED_SEED_FAIL=1 fails the last test on purpose.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync as rf, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { judgeServiceUsers, type Proc } from '../scripts/deploy/isolation-check.ts'
import { outboxEntryProblem, planUsers, roleIds, serviceCommand } from '../scripts/deploy/service-users.ts'

const AD = 'QED_ADAPTER' + '_' // built, so the settings scan does not count a test's fake variable
const read = (p: string): string => readFileSync(join(import.meta.dirname, '..', p), 'utf8')
const ENV = { QED_IN_IMAGE: '1', QED_API_UID: '2001', QED_API_GID: '2001', QED_ENGINE_UID: '2002', QED_ENGINE_GID: '2002', QED_OUTBOX_UID: '2003', QED_OUTBOX_GID: '2003', QED_DB_GID: '2001', QED_TOKEN_GID: '2010', QED_SETPRIV: '/usr/bin/setpriv' }

describe('the plan', () => {
  it('accepts three distinct users with their shared groups', () => {
    const p = planUsers(ENV, ['api', 'engine', 'outbox'], 1000)
    expect(p.problems).toEqual([])
    expect(p.ids.api?.groups).toEqual([2001, 2010])
    expect(p.ids.engine?.groups).toEqual([2001, 2010])
    expect(p.ids.outbox?.groups).toEqual([2001]) // the outbox worker is not in the token's group
  })

  it('refuses two roles with one user, one primary group, a shared group as a private one, the supervisor\'s user, or no database group', () => {
    const sameUser = planUsers({ ...ENV, QED_ENGINE_UID: '2001' }, ['api', 'engine'], 1000).problems
    expect(sameUser.join()).toMatch(/api and the engine run as the same user/)
    expect(planUsers({ ...ENV, QED_ENGINE_GID: '2001' }, ['api', 'engine'], 1000).problems.join()).toMatch(/share a primary group/)
    expect(planUsers({ ...ENV, QED_OUTBOX_GID: '2010' }, ['api', 'outbox'], 1000).problems.join()).toMatch(/outbox's own group .* shared/)
    expect(planUsers({ ...ENV, QED_ENGINE_UID: '1000' }, ['engine'], 1000).problems.join()).toMatch(/supervisor's own user/)
    const { QED_DB_GID: _gone, ...noDb } = ENV
    expect(planUsers(noDb, ['api', 'engine'], 1000).problems.join()).toMatch(/QED_DB_GID is not set/)
  })

  it('in the image a role with no ids is a problem (one user for two services is what this forbids); outside it, the checkout runs as one user', () => {
    const { QED_ENGINE_UID: _u, QED_ENGINE_GID: _g, ...noEngine } = ENV
    expect(planUsers(noEngine, ['api', 'engine'], 1000).problems.join()).toMatch(/the engine has no user of its own/)
    expect(planUsers({}, ['api', 'engine'], 1000).problems).toEqual([])
    expect(planUsers({ QED_IN_IMAGE: '1' }, ['api', 'engine', 'outbox'], 1000).problems).toHaveLength(3)
  })

  it('refuses ids that are zero, text, or half set', () => {
    expect(() => roleIds('engine', { QED_ENGINE_UID: '0', QED_ENGINE_GID: '5' })).toThrow(/not 0/)
    expect(() => roleIds('engine', { QED_ENGINE_UID: '5' })).toThrow(/numeric ids/)
    expect(() => roleIds('api', { QED_API_UID: 'root', QED_API_GID: '5' })).toThrow(/numeric ids/)
    expect(() => roleIds('api', { QED_API_UID: '5', QED_API_GID: '5', QED_DB_GID: '0' })).toThrow(/QED_DB_GID/)
    expect(roleIds('api', {})).toBeNull()
  })
})

describe('the command each service is started with', () => {
  const node = '/usr/local/bin/node'
  it('the API, the engine and the outbox worker each get their own user and ONLY their groups, no capability, no new privilege', () => {
    expect(serviceCommand('api', node, ['x.ts'], ENV)).toEqual({ file: '/usr/bin/setpriv', args: ['--reuid=2001', '--regid=2001', '--groups=2001,2010', '--inh-caps=-all', '--ambient-caps=-all', '--no-new-privs', '--', node, 'x.ts'] })
    expect(serviceCommand('engine', node, ['x.ts'], ENV).args.slice(0, 3)).toEqual(['--reuid=2002', '--regid=2002', '--groups=2001,2010'])
    const ob = serviceCommand('outbox', node, ['w.ts'], ENV)
    expect(ob.args.slice(0, 3)).toEqual(['--reuid=2003', '--regid=2003', '--groups=2001'])
    for (const role of ['api', 'engine', 'outbox'] as const) {
      const c = serviceCommand(role, node, [], ENV).args
      expect(c).toContain('--no-new-privs'); expect(c).toContain('--inh-caps=-all'); expect(c).toContain('--ambient-caps=-all')
      expect(c.join(' ')).not.toMatch(/--reuid=0|--regid=0/)
    }
    expect(serviceCommand('outbox', node, [], ENV).args.join(' ')).not.toContain('2010') // never the token's group
  })

  it('with no database group (an older entrypoint) the groups are cleared, as before; with no ids, the fallback decides', () => {
    const { QED_DB_GID: _d, QED_TOKEN_GID: _t, ...old } = ENV
    expect(serviceCommand('api', node, [], old).args).toContain('--clear-groups')
    expect(serviceCommand('engine', node, ['e'], {}, (f, a) => ({ file: 'fallback', args: [f, ...a] }))).toEqual({ file: 'fallback', args: [node, 'e'] })
  })
})

const proc = (pid: number, uid: number, gid: number, groups: string, over: Partial<Proc> = {}): Proc => ({ pid, ppid: 1, uid, gid, cmd: `node ${pid}`, capEff: 0n, capPrm: 0n, capAmb: 0n, noNewPrivs: true, groups, ...over })
const GOOD = { init: null as Proc | null, api: proc(10, 2001, 2001, '2001 2010'), engine: proc(11, 2002, 2002, '2002 2001 2010'), outbox: proc(12, 2003, 2003, '2003 2001'), wallet: proc(5, 1000, 1000, '1000 2001', { capEff: 0xdn }), co: proc(6, 999, 999, ''), dbGid: 2001, tokGid: 2010, envOf: (_pid: number): string[] => [], credFiles: [{ path: '/run/qed-outbox/' + AD + 'A', uid: 2003, mode: 0o400 }], credDirExists: true }
const failing = (o: Partial<typeof GOOD>): string[] => judgeServiceUsers({ ...GOOD, ...o }).filter((r) => !r.ok).map((r) => r.name)

describe('M1: check 6 for separate users (the isolation check\'s own judge)', () => {
  it('passes three services with their own users, exactly their groups, no capability, no adapter credential outside the outbox worker, 0400 credential files', () => {
    expect(failing({})).toEqual([])
    expect(judgeServiceUsers(GOOD).map((r) => r.name)).toEqual(expect.arrayContaining(['each service has a user of its own', 'API groups', 'engine groups', 'outbox worker groups', 'outbox worker capabilities']))
  })

  it('fails when the API and the engine share a user, or a service has a capability', () => {
    expect(failing({ engine: proc(11, 2001, 2001, '2001 2010') })).toContain('each service has a user of its own')
    expect(failing({ engine: proc(11, 2002, 2002, '2002 2001 2010', { capEff: 1n }) })).toContain('engine capabilities')
    expect(failing({ outbox: proc(12, 1000, 1000, '1000 2001') })).toContain('each service has a user of its own') // the outbox worker as the wallet service's user
  })

  it('fails on a group a service should not have (the outbox worker in the token group; the engine without it)', () => {
    expect(failing({ outbox: proc(12, 2003, 2003, '2003 2001 2010') })).toContain('outbox worker groups')
    expect(failing({ engine: proc(11, 2002, 2002, '2002 2001') })).toContain('engine groups')
    expect(failing({ api: proc(10, 2001, 2001, '') })).toContain('API groups')
  })

  it('round 3: fails when process 1 (tini) holds an adapter credential\'s environment', () => {
    expect(failing({ init: proc(1, 0, 0, '', {}), envOf: (pid) => (pid === 1 ? [AD + 'A=x'] : []) })).toEqual(['no adapter credential in any environment but the outbox worker\'s'])
    expect(failing({ init: proc(1, 0, 0, ''), envOf: () => [] })).toEqual([])
  })

  it('M4: fails when an adapter credential is in the environment of the API, the engine, the wallet service or the co-signer, or a credential file is not the worker\'s 0400', () => {
    expect(failing({ envOf: (pid) => (pid === 11 ? [AD + 'A=x'] : []) })).toEqual(['no adapter credential in any environment but the outbox worker\'s'])
    expect(failing({ envOf: (pid) => (pid === 6 ? [AD + 'A=x'] : []) })).toContain('no adapter credential in any environment but the outbox worker\'s')
    expect(failing({ credFiles: [{ path: '/run/qed-outbox/' + AD + 'A', uid: 2003, mode: 0o600 }] })).toContain('the credential files are the outbox worker\'s alone, mode 0400')
    expect(failing({ credFiles: [{ path: '/run/qed-outbox/' + AD + 'A', uid: 1000, mode: 0o400 }] })).toContain('the credential files are the outbox worker\'s alone, mode 0400')
    expect(failing({ credDirExists: false })).toContain('the credential files are the outbox worker\'s alone, mode 0400')
  })
})

describe('M4: the entrypoint moves QED_ADAPTER_* into 0400 files and out of the environment', () => {
  it('runs the entrypoint\'s own loop: files written, variables gone, others kept; the value is in no listing of the environment', () => {
    const ep = read('scripts/deploy/entrypoint.sh')
    const a = ep.indexOf('adapter_vars=$('), b = ep.indexOf('adapter_val=\n', a) + 'adapter_val=\n'.length
    expect(a).toBeGreaterThan(0)
    const dir = mkdtempSync(join(tmpdir(), 'qed-ep-test-'))
    try {
      mkdirSync(join(dir, 'out'))
      const script = `chown() { :; }\noutbox_dir=${join(dir, 'out')}\n${ep.slice(a, b)}\nenv | grep -c '^QED_ADAPTER_' || true\necho "OTHER=$OTHER"\n`
      const r = spawnSync('sh', ['-c', script], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', [AD + 'PROVIDER_KEY']: 'value-one', [AD + 'B']: 'two words', OTHER: 'kept' } })
      expect(r.status).toBe(0)
      expect(r.stdout.trim().split('\n')).toEqual(['0', 'OTHER=kept'])
      expect(rf(join(dir, 'out', AD + 'PROVIDER_KEY'), 'utf8')).toBe('value-one')
      expect(rf(join(dir, 'out', AD + 'B'), 'utf8')).toBe('two words')
      expect(statSync(join(dir, 'out', AD + 'B')).mode & 0o777).toBe(0o400)
    } finally { rmSync(dir, { recursive: true, force: true }) }
    expect(ep).toMatch(/chown -h qedoutbox:qedoutbox "\$outbox_dir\/\$adapter_var"\n\s+chmod 0400/)
    // round 3: in the FIRST pass, as process 1, before tini is exec'd: /proc/1/environ never holds them
    expect(ep.indexOf('unset "$adapter_var"')).toBeLessThan(ep.indexOf('exec /usr/bin/tini'))
    expect(ep.indexOf('unset "$adapter_var"')).toBeLessThan(ep.indexOf('exec setpriv'))
    expect(ep.match(/rm -rf "\$outbox_dir"/g)).toHaveLength(1) // made once, in that pass: the later pass must not wipe the files
  })
})

describe('m8: QED_OUTBOX_ENTRY is a script inside the app\'s own code folder', () => {
  it('accepts server/ and scripts/ files; refuses the data folder, outside paths, climbing, links out, and non-scripts', () => {
    const root = mkdtempSync(join(tmpdir(), 'qed-entry-'))
    try {
      for (const d of ['app/server', 'app/scripts', 'app/data', 'elsewhere']) mkdirSync(join(root, d), { recursive: true })
      for (const f of ['app/server/outbox-worker.ts', 'app/data/evil.ts', 'elsewhere/evil.ts', 'app/server/notes.txt']) writeFileSync(join(root, f), 'x')
      symlinkSync(join(root, 'elsewhere', 'evil.ts'), join(root, 'app', 'server', 'link.ts'))
      const app = join(root, 'app'), data = [join(root, 'app', 'data')]
      const check = (e: string) => outboxEntryProblem(e, app, data, realpathSync)
      expect(check('server/outbox-worker.ts')).toBeNull()
      expect(check('data/evil.ts')).toMatch(/not inside/)
      expect(check(join(root, 'elsewhere', 'evil.ts'))).toMatch(/not inside/)
      expect(check('server/../data/evil.ts')).toMatch(/not inside|climbs/)
      expect(check('server/link.ts')).toMatch(/not inside/) // a link out is judged by where it points
      expect(check('server/notes.txt')).toMatch(/not a script/)
      expect(check('server/missing.ts')).toMatch(/does not exist/)
    } finally { rmSync(root, { recursive: true, force: true }) }
    expect(read('scripts/deploy/supervise.ts')).toMatch(/if \(outboxProblem\) fatal\('not starting: QED_OUTBOX_ENTRY is refused'/)
  })
})

describe('the files say what the plan assumes', () => {
  const df = read('Dockerfile'), ep = read('scripts/deploy/entrypoint.sh'), sup = read('scripts/deploy/supervise.ts')
  it('the Dockerfile makes one user per service; the outbox worker is not in the token group; the database group is qedapp', () => {
    for (const u of ['qedapp', 'qedengine', 'qedoutbox']) expect(df).toMatch(new RegExp(`useradd --system --user-group [^\\n]* ${u}`))
    expect(df).toMatch(/groupadd --system qedtok/)
    expect(df).toMatch(/usermod -a -G qedapp,qedtok qedengine/)
    expect(df).toMatch(/usermod -a -G qedapp qedoutbox/)
    expect(df).not.toMatch(/usermod -a -G [^\n]*qedtok[^\n]* qedoutbox/)
    expect(df).toMatch(/usermod -a -G qedtok qedapp/)
  })

  it('the entrypoint exports every id the plan reads, gives the token copy to qedtok and the credentials folder to the outbox user alone', () => {
    for (const n of ['QED_ENGINE_UID', 'QED_ENGINE_GID', 'QED_OUTBOX_UID', 'QED_OUTBOX_GID', 'QED_DB_GID', 'QED_TOKEN_GID', 'QED_API_UID', 'QED_API_GID']) expect(ep, n).toMatch(new RegExp(`export [^\\n]*\\b${n}\\b`))
    expect(ep).toMatch(/chown node:qedtok "\$api_dir"\n  chmod 2750 "\$api_dir"/)
    expect(ep).toMatch(/mkdir -m 750 "\$outbox_dir"\n\s+fi\n\s+chown node:qedoutbox "\$outbox_dir"\n\s+chmod 2750 "\$outbox_dir"/)
    expect(ep).toMatch(/chown -h node:qedapp "\$app"\n  chmod 3770 "\$app"/) // the database folder: unchanged
  })

  it('the supervisor starts each role as its own, the outbox worker only when named, and stops it first', () => {
    expect(sup).toMatch(/name: 'engine'[^\n]*role: 'engine'/)
    expect(sup).toMatch(/name: 'api'[^\n]*role: 'api'/)
    expect(sup).toMatch(/const worker = new Child\(\{ name: 'worker'[^\n]*role: 'outbox'/)
    expect(sup.indexOf('await worker.stop()')).toBeGreaterThan(0)
    expect(sup.indexOf('await worker.stop()')).toBeLessThan(sup.indexOf('await api.stop()'))
    expect(sup).toMatch(/for \(const role of wantedRoles\)/) // the probe runs as every role
    expect(sup).toMatch(/if \(apiUser && userPlan\.problems\.length\) \{\n  if \(env\.QED_ALLOW_SHARED_USER !== '1'\) fatal\(/)
  })

  it('SEEDED FAILURE: with QED_SEED_FAIL=1 a plan with a shared user is judged clean, which is false', () => {
    const shared = planUsers({ ...ENV, QED_ENGINE_UID: '2001' }, ['api', 'engine'], 1000)
    expect(shared.problems.length === 0).toBe(process.env.QED_SEED_FAIL === '1')
  })
})
