/**
 * Review C (ADR-6 A3): which child receives the key-encryption key's pipe is said by an explicit flag on the child, false
 * by default, never inferred from how the child switches user. Tested on the supervisor's REAL children
 * (scripts/deploy/children.ts, which the supervisor builds them from): the API and the engine are never marked, so with the
 * key held they get no pipe and no QED_KEK_FD, whatever their command line; the wallet service is marked. And every one-off
 * command the supervisor marks reads the pipe (its imports reach server/kek-pipe.ts, which reads it at once); the others
 * are not marked.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { asApiUser, withoutCaps } from '../chain/rail/caps.ts'
import { childSpecs } from '../scripts/deploy/children.ts'
import { buildFixture } from './backup-fixture.ts'
import { holdKek, keyPipePlan, spawnWithKek } from './kek-pipe.ts'
import { newKekRecord } from './keys.ts'
import { roomDecision, runHelperProcess } from './start-room.ts'

const APP = join(import.meta.dirname, '..')
const specs = childSpecs(APP)
holdKek(newKekRecord())
const BASE = { stdio: ['ignore', 'pipe', 'pipe'] as ('ignore' | 'pipe')[], env: { PATH: process.env.PATH ?? '', QED_KEK_FD: '3' } }

describe('which child receives the key (review C)', () => {
  it('only the wallet service is marked; the API and the engine are not, and false is the default', () => {
    expect(Object.keys(specs).sort()).toEqual(['api', 'engine', 'wallet'])
    expect(specs.wallet.receivesKey).toBe(true)
    expect(specs.api.receivesKey ?? false).toBe(false)
    expect(specs.engine.receivesKey ?? false).toBe(false)
  })
  it('the REAL api and engine commands get no pipe and no QED_KEK_FD, with a user of their own or without one (no --reuid)', () => {
    for (const name of ['api', 'engine'] as const) {
      for (const ids of [{ QED_API_UID: '1001', QED_API_GID: '1001' }, {}]) {
        const cmd = asApiUser(process.execPath, specs[name].args, ids)
        const plan = keyPipePlan(cmd.args, { ...BASE, env: { ...BASE.env, ...ids } }, specs[name].receivesKey === true)
        expect(plan.pipe, `${name} ${JSON.stringify(ids)}`).toBe(false)
        expect(plan.stdio).toHaveLength(3)
        expect(plan.env.QED_KEK_FD).toBeUndefined()
      }
    }
  })
  it('the wallet service gets the pipe; a marked child with --reuid in its arguments is still refused it', () => {
    const w = keyPipePlan(withoutCaps(process.execPath, specs.wallet.args, {}).args, BASE, specs.wallet.receivesKey === true)
    expect(w.pipe).toBe(true)
    expect(w.stdio).toHaveLength(4)
    expect(w.env.QED_KEK_FD).toBe('3')
    expect(keyPipePlan(['--reuid=1001', 'x'], BASE, true).pipe).toBe(false)
  })
  it('a real child that is not marked gets no key pipe and no name; one that is marked gets both (the probe\'s control)', async () => {
    // the key pipe is a socket pair on descriptor 3; node's own descriptors in a child are never a socket
    const probe = "const fs = require('node:fs'); let fd3 = 'none'; try { fd3 = fs.fstatSync(3).isSocket() ? 'socket' : 'not a socket' } catch {} ; console.log(JSON.stringify({ fd3, name: process.env.QED_KEK_FD ?? null }))"
    const see = (marked: boolean) => new Promise<Record<string, unknown>>((done) => {
      const c = spawnWithKek(process.execPath, ['-e', probe], BASE, marked)
      let o = ''
      c.stdout!.on('data', (d: Buffer) => { o += d.toString() })
      c.on('exit', () => done(JSON.parse(o.trim()) as Record<string, unknown>))
    })
    const not = await see(false), marked = await see(true)
    expect(not.fd3).not.toBe('socket')
    expect(not.name).toBeNull()
    expect(marked).toEqual({ fd3: 'socket', name: '3' })
  })
  it('the supervisor builds its api, engine and wallet children from these specs, and adds no key flag of its own', () => {
    const sup = readFileSync(join(APP, 'scripts', 'deploy', 'supervise.ts'), 'utf8')
    expect(sup).toMatch(/const CHILDREN = childSpecs\(APP\)/)
    for (const n of ['wallet', 'engine', 'api']) {
      const line = sup.split('\n').find((l) => l.startsWith(`const ${n} = new Child(`))!
      expect(line, n).toMatch(new RegExp(`new Child\\(\\{ name: '${n}', \\.\\.\\.CHILDREN\\.${n},`))
      expect(line, n).not.toMatch(/receivesKey/)
    }
  })
})

describe('the supervisor\'s one-off commands (scripts/deploy/supervise.ts runOnce)', () => {
  const t = readFileSync(join(APP, 'scripts', 'deploy', 'supervise.ts'), 'utf8')
  /** Each call of runOnce: its service, its script, its arguments' text and its last top-level argument (the key flag). */
  const calls = [...t.matchAll(/runOnce\('([a-z-]+)', \[join\(APP, '(scripts|server)', '([a-z-]+\.ts)'\)/g)].map((m) => {
    let depth = 0, i = m.index! + 'runOnce'.length, args: string[] = [], cur = ''
    for (; i < t.length; i++) {
      const ch = t[i]!
      if ('([{'.includes(ch)) { depth++; if (depth === 1) continue }
      if (')]}'.includes(ch)) { depth--; if (depth === 0) { args.push(cur.trim()); break } }
      if (ch === ',' && depth === 1) { args.push(cur.trim()); cur = ''; continue }
      cur += ch
    }
    return { svc: m[1]!, script: `${m[2]}/${m[3]}`, rest: args[1] ?? '', tail: `, ${args.at(-1) ?? ''}`, count: args.length }
  })
  /** Does this file, through its relative imports, load server/kek-pipe.ts (which reads the pipe at once)? */
  const reaches = (file: string, seen = new Set<string>()): boolean => {
    if (seen.has(file)) return false
    seen.add(file)
    if (file.endsWith(join('server', 'kek-pipe.ts'))) return true
    if (!existsSync(file)) return false
    const text = readFileSync(file, 'utf8')
    return [...text.matchAll(/^import [^'"]*['"](\.{1,2}\/[^'"]+\.ts)['"]/gm)].some((m) => reaches(resolve(dirname(file), m[1]!), seen))
  }
  it('every call is found and says whether it receives the key', () => {
    expect(calls.length).toBeGreaterThanOrEqual(12)
    for (const c of calls) expect(c.tail, c.svc).toMatch(/, (true|false|step === 'prune')$/)
  })
  it('each command given the key reads it; the verify and the off-site check and push are given none', () => {
    for (const c of calls.filter((x) => /, (true|step === 'prune')$/.test(x.tail))) expect(reaches(join(APP, c.script)), `${c.svc} ${c.script}`).toBe(true)
    expect(calls.find((c) => c.svc === 'verify')!.tail).toMatch(/, false$/)
    expect(calls.filter((c) => c.svc === 'offsite' && /'check'|'drill'/.test(c.rest)).map((c) => [c.rest.includes("'drill'"), c.tail.endsWith('true')])).toEqual(expect.arrayContaining([[false, false], [true, true]]))
  })
})

describe('round 3: helpers and the off-site steps', () => {
  it('the REAL room-check spawn (runHelperProcess with the supervisor\'s command) never passes QED_KEK_FD: a helper whose environment names it still runs', async () => {
    const home = mkdtempSync(join(tmpdir(), 'qed-room-helper-'))
    try {
      const db = join(home, 'app', 'qed.db')
      buildFixture(db, { households: 1, entries: 2 })
      const env = { PATH: process.env.PATH ?? '', HOME: home, QED_DB: db, QED_KEY_DIR: join(home, 'keys'), QED_BACKUP_DIR: join(home, 'backups'), QED_KEK_FD: '3' }
      const cmd = withoutCaps(process.execPath, [join(APP, 'scripts', 'start-room.ts'), 'migration', '--db', db], env)
      const r = await runHelperProcess(cmd.file, cmd.args, { cwd: APP, env, timeoutMs: 60_000 })
      expect(r.code, r.out).toBe(0)
      expect(r.out).toMatch(/room to start/)
      expect(roomDecision(r).stop).toBe(false)
    } finally { rmSync(home, { recursive: true, force: true }) }
  }, 120_000)
  it('the off-site steps: prune and drill read the key (prune proves a newer wallet archive opens before an older one goes; drill decrypts); push and check read none', () => {
    const off = readFileSync(join(APP, 'scripts', 'backup-offsite.ts'), 'utf8')
    const step = (name: string) => off.slice(off.indexOf(`case '${name}':`), off.indexOf('case ', off.indexOf(`case '${name}':`) + 6))
    expect(step('prune')).toMatch(/archiveVerifier\(/)
    for (const name of ['push', 'check']) expect(step(name), name).not.toMatch(/archiveVerifier|openKeyring|kekProvider|Keyring\./)
    const sup = readFileSync(join(APP, 'scripts', 'deploy', 'supervise.ts'), 'utf8')
    expect(sup).toMatch(/runOnce\('offsite', \[join\(APP, 'scripts', 'backup-offsite\.ts'\), step\], offsiteSecrets, step === 'prune'\)/)
    expect(sup).toMatch(/runOnce\('offsite', \[join\(APP, 'scripts', 'backup-offsite\.ts'\), 'drill'\], offsiteSecrets, true\)/)
    expect(sup).toMatch(/runOnce\('offsite', \[join\(APP, 'scripts', 'backup-offsite\.ts'\), 'check'\], offsiteSecrets, false\)/)
    expect(sup).toMatch(/prune reads the key[^\n]*push and check read none/)
  })
})
