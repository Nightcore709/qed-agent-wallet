/**
 * ADR-6 decision 5 with A2 and A3 (test 7 of "What the tests show"), on the product's code: the receiving key in a folder
 * of its own; sealing and opening, the installation id compared first (A2); at the supervisor's start, today's file in
 * `paper` and `sandbox`, and in `live` no file at all: the key held in memory and handed over a pipe to a process of the
 * keys' user only, never to one started as the API's user (A3); `live` refusing a plain key; the mount type read.
 * Every folder is a temporary one: nothing here reads or writes the real ~/.qed.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { ensureReceivingKey, forbiddenFor, handoffDir, mountTypeOf, openKekHandOff, publicHandOff, sealKekForHandOff, takeKekHandOff } from './handoff.ts'
import { kekHeld, spawnWithKek } from './kek-pipe.ts'
import { newKekRecord } from './keys.ts'
import { PqError } from './pq.ts'
import { makeInstallation, signingDir } from './signing-keys.ts'

const APP = join(import.meta.dirname, '..')
const root = mkdtempSync(join(tmpdir(), 'qed-handoff-'))
afterAll(() => { rmSync(root, { recursive: true, force: true }) })
const code = (fn: () => unknown): string => { try { fn(); return 'accepted' } catch (e) { return e instanceof PqError ? e.code : (e as Error).message } }
const quiet = () => { /* the start's log lines */ }
const RECORD = newKekRecord()
const idOf = (rec: string): string => rec.split(':')[1]!

/** A host: its data folder with keys, signing and hand-off folders beside each other. */
function host(name: string, mode: 'paper' | 'sandbox' | 'live') {
  const data = join(root, name)
  const env: Record<string, string | undefined> = { HOME: data, QED_DATA_DIR: data, QED_KEY_DIR: join(data, 'keys'), QED_BACKUP_DIR: join(data, 'backups'), QED_DB: join(data, 'app', 'qed.db') }
  const inst = makeInstallation(signingDir(env), mode)
  const { key } = ensureReceivingKey(handoffDir(env), forbiddenFor(env, APP))
  return { data, env, inst, key, pub: publicHandOff(key, inst.id), secrets: join(data, 'run-qed') }
}

describe('the receiving key and the sealed record (decision 5, A2)', () => {
  const h = host('one', 'paper')
  it('lives in a folder of its own, mode 700, its file mode 600; a second start reads the same key', () => {
    const dir = handoffDir(h.env)
    expect(dir).toBe(join(h.data, 'handoff'))
    expect(statSync(dir).mode & 0o777).toBe(0o700)
    expect(statSync(join(dir, 'receiving.key.json')).mode & 0o777).toBe(0o600)
    expect(ensureReceivingKey(dir, []).key.id).toBe(h.key.id)
  })
  it('a hand-off folder inside the key, backup, database or application folder is refused', () => {
    for (const inside of [join(h.data, 'keys', 'handoff'), join(h.data, 'backups', 'handoff'), join(h.data, 'app', 'handoff'), join(APP, 'handoff')]) expect(code(() => ensureReceivingKey(inside, forbiddenFor(h.env, APP))), inside).toBe('pq_key')
  })
  it('the sealed line opens to the record on its own installation; the record is not in the line', () => {
    const line = sealKekForHandOff(RECORD, h.pub)
    expect(line).toMatch(/^qedho1:[A-Za-z0-9_-]+$/)
    expect(line).not.toContain(RECORD.split(':')[2])
    expect(openKekHandOff(line, h.key, h.inst.id)).toBe(RECORD)
  })
  it('A2: sealed for another installation, it is refused by name before anything is derived (even with its KEM part broken)', () => {
    const line = sealKekForHandOff(RECORD, { ...h.pub, installation: 'inst_00000000000000aa' })
    expect(code(() => openKekHandOff(line, h.key, h.inst.id))).toBe('pq_installation')
    const raw = Buffer.from(line.slice('qedho1:'.length), 'base64url'); raw[raw.length - 300]! ^= 1; raw[200]! ^= 0
    const header = Buffer.from(raw); header[150]! ^= 0
    expect(code(() => openKekHandOff(`qedho1:${header.toString('base64url')}`, h.key, h.inst.id))).toBe('pq_installation')
  })
  it('what is not a key record is not sealed, and a line that is not a hand-off is refused', () => {
    expect(code(() => sealKekForHandOff('not a record', h.pub))).toBe('pq_key')
    expect(code(() => openKekHandOff(RECORD, h.key, h.inst.id))).toBe('pq_format')
    const other = host('two', 'paper')
    expect(code(() => openKekHandOff(sealKekForHandOff(RECORD, other.pub), h.key, h.inst.id))).toBe('pq_installation')
  })
  it('the operator\'s commands: public on the host, seal on the owner\'s computer; the record never on the output', () => {
    const env = { PATH: process.env.PATH ?? '', ...Object.fromEntries(Object.entries(h.env).filter(([, x]) => x !== undefined)) as Record<string, string> }
    const pub = spawnSync(process.execPath, [join(APP, 'scripts', 'handoff.ts'), 'public'], { encoding: 'utf8', env, cwd: h.data })
    expect(pub.status, pub.stderr).toBe(0)
    expect(JSON.parse(pub.stdout)).toMatchObject({ installation: h.inst.id, receivingKey: h.key.id })
    writeFileSync(join(h.data, 'public.json'), pub.stdout); writeFileSync(join(h.data, 'kek.record'), `${RECORD}\n`, { mode: 0o600 })
    const sealed = spawnSync(process.execPath, [join(APP, 'scripts', 'handoff.ts'), 'seal', '--to', join(h.data, 'public.json'), '--kek-file', join(h.data, 'kek.record')], { encoding: 'utf8', env, cwd: h.data })
    expect(sealed.status, sealed.stderr).toBe(0)
    expect(`${sealed.stdout}${sealed.stderr}`).not.toContain(RECORD.split(':')[2])
    expect(openKekHandOff(sealed.stdout.trim(), h.key, h.inst.id)).toBe(RECORD)
  }, 60_000)
})

describe('opening at the supervisor\'s start (decision 5, A3)', () => {
  it('paper and sandbox: today\'s file, mode 600 in a folder of mode 700; the variable is gone from the environment', () => {
    for (const mode of ['paper', 'sandbox'] as const) {
      const h = host(`file-${mode}`, mode)
      const env: Record<string, string | undefined> = { ...h.env, QED_KEK_HANDOFF: sealKekForHandOff(RECORD, h.pub) }
      const r = takeKekHandOff(env, { moneyMode: mode, secretsDir: h.secrets, app: APP, log: quiet })
      expect(r).toEqual({ via: 'file', file: join(h.secrets, 'qed.kek') })
      expect(readFileSync(join(h.secrets, 'qed.kek'), 'utf8').trim()).toBe(RECORD)
      expect(statSync(join(h.secrets, 'qed.kek')).mode & 0o777).toBe(0o600)
      expect(statSync(h.secrets).mode & 0o777).toBe(0o700)
      expect(env.QED_KEY_FILE).toBe(join(h.secrets, 'qed.kek'))
      expect(env.QED_KEK_HANDOFF).toBeUndefined()
    }
  })
  it('refused together with QED_KEK or QED_KEY_FILE, and when sealed for another installation', () => {
    const h = host('refusals', 'paper')
    const line = sealKekForHandOff(RECORD, h.pub)
    expect(code(() => takeKekHandOff({ ...h.env, QED_KEK_HANDOFF: line, QED_KEK: RECORD }, { moneyMode: 'paper', secretsDir: h.secrets, app: APP, log: quiet }))).toMatch(/together with QED_KEK or QED_KEY_FILE/)
    expect(code(() => takeKekHandOff({ ...h.env, QED_KEK_HANDOFF: line, QED_KEY_FILE: '/x' }, { moneyMode: 'paper', secretsDir: h.secrets, app: APP, log: quiet }))).toMatch(/together with QED_KEK or QED_KEY_FILE/)
    expect(code(() => takeKekHandOff({ ...h.env, QED_KEK_HANDOFF: sealKekForHandOff(RECORD, { ...h.pub, installation: 'inst_00000000000000bb' }) }, { moneyMode: 'paper', secretsDir: h.secrets, app: APP, log: quiet }))).toBe('pq_installation')
    expect(existsSync(join(h.secrets, 'qed.kek'))).toBe(false)
  })
  it('live without a hand-off is refused: a plain key, or none', () => {
    const h = host('live-plain', 'live')
    expect(code(() => takeKekHandOff({ ...h.env, QED_API_UID: '1001' }, { moneyMode: 'live', secretsDir: h.secrets, app: APP, log: quiet }))).toMatch(/only by hand-off/)
  })
  it('live without a user of its own for the API and the engine is refused (the pipe would reach them)', () => {
    const h = host('live-shared', 'live')
    expect(code(() => takeKekHandOff({ ...h.env, QED_KEK_HANDOFF: sealKekForHandOff(RECORD, h.pub) }, { moneyMode: 'live', secretsDir: h.secrets, app: APP, log: quiet }))).toMatch(/QED_API_UID/)
  })
  it('A3, live: no file anywhere; the key held in memory; a process of the keys\' user reads it from its pipe; one started as the API\'s user gets neither pipe nor name', () => {
    const h = host('live-pipe', 'live')
    const env: Record<string, string | undefined> = { ...h.env, QED_API_UID: '1001', QED_KEK_HANDOFF: sealKekForHandOff(RECORD, h.pub), PATH: process.env.PATH }
    expect(takeKekHandOff(env, { moneyMode: 'live', secretsDir: h.secrets, app: APP, log: quiet })).toEqual({ via: 'pipe' })
    expect(kekHeld()).toBe(true)
    expect(existsSync(h.secrets) ? readdirSync(h.secrets) : []).toEqual([])
    expect(env.QED_KEK_FD).toBeUndefined() // no name in the supervisor's environment: each child is marked or not (review C)
    const probe = join(h.data, 'probe.mjs')
    writeFileSync(probe, `const { kekProvider } = await import(${JSON.stringify(join(APP, 'server', 'key-config.ts'))})\nlet out\ntry { out = { id: kekProvider().load().id, fdLeft: process.env.QED_KEK_FD ?? null } } catch (e) { out = { error: e.message, fdLeft: process.env.QED_KEK_FD ?? null } }\nconsole.log(JSON.stringify(out))\n`)
    const run = (args: string[]) => new Promise<Record<string, unknown>>((resolve) => {
      const c = spawnWithKek(process.execPath, [probe, ...args], { cwd: h.data, env: env as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'] }, true)
      let out = ''
      c.stdout!.on('data', (d: Buffer) => { out += d.toString() })
      c.on('exit', () => resolve(JSON.parse(out.trim().split('\n').pop() || '{}') as Record<string, unknown>))
    })
    return Promise.all([run([]), run(['--reuid=1001'])]).then(([mine, theirs]) => {
      expect(mine).toEqual({ id: idOf(RECORD), fdLeft: null })
      expect(theirs.id).toBeUndefined()
      expect(String(theirs.error)).not.toMatch(/descriptor 3/)
      expect(theirs.fdLeft).toBeNull()
    })
  }, 60_000)
  it('the type of the mount that holds the secrets folder is read from the mount table', () => {
    const table = ['22 1 0:21 / / rw,relatime - overlay overlay rw', '30 22 0:26 / /run rw,nosuid - tmpfs tmpfs rw', '31 22 0:27 / /data rw - ext4 /dev/vdb rw'].join('\n')
    expect(mountTypeOf('/run/qed', table)).toBe('tmpfs')
    expect(mountTypeOf('/data/handoff', table)).toBe('ext4')
    expect(mountTypeOf('/srv', table)).toBe('overlay')
    expect(mountTypeOf('/run/qed', null)).toBe('unknown')
  })
})

describe('review: the hand-off folder\'s rule and a paper start (also)', () => {
  it('the key folder is forbidden even when QED_KEY_DIR is unset (its default under HOME), and so are the default backup and database folders', () => {
    const home = join(root, 'defaults')
    const f = forbiddenFor({ HOME: home }, APP)
    expect(f).toEqual(expect.arrayContaining([join(home, '.qed', 'keys'), join(home, '.qed', 'backups'), join(APP, 'data')]))
    expect(code(() => ensureReceivingKey(join(home, '.qed', 'keys', 'handoff'), f))).toBe('pq_key')
  })
  it('a paper or sandbox start does not fail when the receiving key or the installation record cannot be made: it records why and goes on; live stops', () => {
    if (process.getuid?.() === 0) return // root writes anywhere
    for (const mode of ['paper', 'sandbox'] as const) {
      const data = join(root, `unwritable-${mode}`)
      mkdirSync(data, { recursive: true, mode: 0o500 })
      const said: string[] = []
      const env = { HOME: data, QED_DATA_DIR: data, QED_KEY_DIR: join(data, 'keys'), QED_BACKUP_DIR: join(data, 'backups'), QED_DB: join(data, 'app', 'qed.db') }
      expect(takeKekHandOff(env, { moneyMode: mode, secretsDir: join(data, 'run'), app: APP, log: (l, e, f) => { said.push(`${l}: ${e} ${JSON.stringify(f)}`) } })).toEqual({ via: 'none' })
      expect(said.join('\n')).toMatch(/warn: .*receiving key or installation record could not be made/)
    }
    const live = join(root, 'unwritable-live'); mkdirSync(live, { recursive: true, mode: 0o500 })
    expect(code(() => takeKekHandOff({ HOME: live, QED_DATA_DIR: live, QED_KEY_DIR: join(live, 'keys'), QED_API_UID: '1001' }, { moneyMode: 'live', secretsDir: join(live, 'run'), app: APP, log: quiet }))).not.toBe('accepted')
  })
})

describe('the supervisor\'s wiring', () => {
  const t = readFileSync(join(APP, 'scripts', 'deploy', 'supervise.ts'), 'utf8')
  it('prepareKeys takes the hand-off before anything else, and every child is started through the spawn that hands the pipe', () => {
    const p = t.slice(t.indexOf('function prepareKeys(): void {'))
    expect(p.indexOf('takeKekHandOff(env,')).toBeGreaterThan(0)
    expect(p.indexOf('takeKekHandOff(env,')).toBeLessThan(p.indexOf('if (env.QED_KEK)'))
    expect(t).toMatch(/import \{ spawnWithKek as spawn \} from '\.\.\/\.\.\/server\/kek-pipe\.ts'/)
    expect(t).not.toMatch(/import \{[^}]*\bspawn\b[^}]*\} from 'node:child_process'/)
  })
})
