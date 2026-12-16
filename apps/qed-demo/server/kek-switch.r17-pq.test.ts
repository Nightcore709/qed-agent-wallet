/**
 * ADR-6 amendment A4, on the product's commands (scripts/kek-switch.ts), each with its way back, in folders of their own
 * (never the real ~/.qed): the new key-encryption key arrives sealed to the receiving key; every keyring, its copies and
 * every signing-key file are re-wrapped in ONE STEP OR NONE (a write that fails half-way puts every file back under the
 * old key); `undo` is the way back until `finish`; `verify` and `finish` need the new key in use; `--exposed` retires the
 * signing keys instead of sealing them again; `revoke` refuses until its three conditions hold.
 */
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { ensureReceivingKey, forbiddenFor, handoffDir, publicHandOff, sealKekForHandOff } from './handoff.ts'
import { initKeys } from './key-config.ts'
import { FileKekProvider, Keyring, newKekRecord, parseKekRecord } from './keys.ts'
import { ensureSigningKeys, INSTALLATION_KEYS, makeInstallation, readStatements, SealedHalfCustodian, signingDir } from './signing-keys.ts'

const APP = join(import.meta.dirname, '..')
const root = mkdtempSync(join(tmpdir(), 'qed-kek-switch-'))
afterAll(() => { rmSync(root, { recursive: true, force: true }) })

/** A host with a key file, three keyrings, a keyring copy beside the backups, its installation, signing keys and receiving key. */
async function host(name: string) {
  const data = join(root, name)
  const env: Record<string, string> = { PATH: process.env.PATH ?? '', HOME: data, QED_KEY_DIR: join(data, 'keys'), QED_BACKUP_DIR: join(data, 'backups'), QED_DB: join(data, 'app', 'qed.db') }
  FileKekProvider.generate(join(data, 'keys', 'qed.kek'))
  const old = new FileKekProvider(join(data, 'keys', 'qed.kek')).load()
  initKeys({ env, purposes: ['backup', 'migration-copy', 'wallet-secret'] })
  mkdirSync(join(data, 'backups'), { recursive: true, mode: 0o700 })
  const backupRing = Keyring.load(join(data, 'keys', 'backup.keyring.json'), old, 'backup')
  backupRing.copyTo(join(data, 'backups', 'keyring.json'))
  const sdir = signingDir(env)
  const inst = makeInstallation(sdir, 'paper')
  await ensureSigningKeys(sdir, new SealedHalfCustodian(sdir, old.key), inst)
  const { key } = ensureReceivingKey(handoffDir(env), forbiddenFor(env, APP))
  const nextRecord = newKekRecord(), next = parseKekRecord(nextRecord, 'test')
  writeFileSync(join(data, 'sealed.line'), `${sealKekForHandOff(nextRecord, publicHandOff(key, inst.id))}\n`)
  const run = (args: string[], extra: Record<string, string> = {}, nodeArgs: string[] = []) => {
    const r = spawnSync(process.execPath, [...nodeArgs, join(APP, 'scripts', 'kek-switch.ts'), ...args], { encoding: 'utf8', env: { ...env, ...extra }, cwd: data, timeout: 300_000 })
    return { code: r.status, signal: r.signal, out: `${r.stdout}${r.stderr}` }
  }
  const opensUnder = async (k: typeof old): Promise<boolean> => {
    try {
      for (const p of ['backup', 'migration-copy', 'wallet-secret'] as const) Keyring.load(join(data, 'keys', `${p}.keyring.json`), k, p)
      JSON.parse(readFileSync(join(data, 'backups', 'keyring.json'), 'utf8'))
      Keyring.load(join(data, 'backups', 'keyring.json'), k, 'backup')
      const c = new SealedHalfCustodian(sdir, k.key)
      for (const h of INSTALLATION_KEYS) await c.publicKey(h.keyRef)
      return true
    } catch { return false }
  }
  return { data, env, sdir, inst, old, next, nextRecord, run, opensUnder, line: join(data, 'sealed.line') }
}

/**
 * A preload for the command's process (test only): it counts the renames every atomic replacement ends with and, at the
 * Nth, either KILLS the process (SIGKILL: no handler, no clean-up) or makes the file just written and its folder read-only,
 * so that the rest of the re-wrap and the put-back of that file both fail.
 */
const PRELOAD = join(root, 'stop-at-rename.mjs')
writeFileSync(PRELOAD, `import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
const real = fs.renameSync
let n = 0
fs.renameSync = function (from, to) {
  if (process.env.TEST_KILL_BEFORE_TO && to.endsWith(process.env.TEST_KILL_BEFORE_TO)) process.kill(process.pid, 'SIGKILL')
  const r = real.call(fs, from, to)
  if (++n === Number(process.env.TEST_AT_RENAME)) {
    if (process.env.TEST_LOCK === '1') { fs.chmodSync(to, 0o400); fs.chmodSync(to.slice(0, to.lastIndexOf('/')), 0o500) }
    else process.kill(process.pid, 'SIGKILL')
  }
  return r
}
syncBuiltinESMExports()
`)
const atRename = (n: number, lock = false) => ({ env: { TEST_AT_RENAME: String(n), ...(lock ? { TEST_LOCK: '1' } : {}) }, node: ['--import', `file://${PRELOAD}`] })
/** Killed just BEFORE the first atomic replacement of a file whose name ends so (its new content written aside, not yet in place). */
const beforeRenameTo = (suffix: string) => ({ env: { TEST_KILL_BEFORE_TO: suffix }, node: ['--import', `file://${PRELOAD}`] })
/** Leftovers of an atomic replacement that was killed: `.<name>.<12 hex>.tmp`. */
const leftovers = (dir: string): string[] => readdirSync(dir).filter((n) => /^\..+\.[0-9a-f]{12}\.tmp$/.test(n))
/** No leftover of an atomic replacement anywhere a re-wrap or an undo writes: the keys, the backups and the signing folder. */
const noLeftovers = (h: { data: string; sdir: string }): string[] => [join(h.data, 'keys'), join(h.data, 'backups'), h.sdir].flatMap((d) => leftovers(d).map((n) => join(d, n)))

describe('review A: a key switch that is killed, or cannot put a file back', () => {
  it('KILLED mid-re-wrap (after the first keyring is written): undo puts every file back under the old key', async () => {
    const h = await host('killed')
    const k = atRename(3) // the journal (staging), the journal (applying), the first keyring
    const r = h.run(['rewrap', '--handoff', h.line], k.env, k.node)
    expect(r.signal).toBe('SIGKILL')
    expect(await h.opensUnder(h.old)).toBe(false) // half-way: the first keyring is under the new key
    const u = h.run(['undo'])
    expect(u.code, u.out).toBe(0)
    expect(await h.opensUnder(h.old)).toBe(true)
    expect(existsSync(join(h.data, 'keys', '.kek-switch'))).toBe(false)
    expect(noLeftovers(h)).toEqual([])
  }, 300_000)
  it('a put-back that fails KEEPS the staging folder (the only old-key copies) and says so; undo later completes', async () => {
    if (process.getuid?.() === 0) return // root writes anywhere
    const h = await host('stuck')
    const k = atRename(3, true)
    const r = h.run(['rewrap', '--handoff', h.line], k.env, k.node)
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/could NOT be put back[^]*kept in/)
    expect(existsSync(join(h.data, 'keys', '.kek-switch'))).toBe(true)
    chmodSync(join(h.data, 'keys'), 0o700); chmodSync(join(h.data, 'keys', 'backup.keyring.json'), 0o600)
    const u = h.run(['undo'])
    expect(u.code, u.out).toBe(0)
    expect(await h.opensUnder(h.old)).toBe(true)
    expect(existsSync(join(h.data, 'keys', '.kek-switch'))).toBe(false)
  }, 300_000)
  it('a corrupt journal makes no command throw: each refuses in words, keeps the staged copies, and verify still checks the keys', async () => {
    const h = await host('corrupt')
    expect(h.run(['rewrap', '--handoff', h.line]).code).toBe(0)
    writeFileSync(join(h.data, 'keys', '.kek-switch', 'journal.json'), '{"state": "applied", "files": [', { mode: 0o600 })
    for (const args of [['rewrap', '--handoff', h.line], ['undo'], ['finish']]) {
      const r = h.run(args, { QED_KEK: h.nextRecord })
      expect(r.code, args[0]).toBe(1)
      expect(r.out, args[0]).toMatch(/journal[^]*cannot be read[^]*kept/)
      expect(r.out, args[0]).not.toMatch(/SyntaxError|at JSON\.parse|\n\s+at /)
    }
    rmSync(join(h.data, 'keys', 'qed.kek'))
    const v = h.run(['verify'], { QED_KEK: h.nextRecord })
    expect(v.code, v.out).toBe(0)
    expect(v.out).toMatch(/cannot be read/)
    expect(existsSync(join(h.data, 'keys', '.kek-switch'))).toBe(true)
  }, 300_000)
  it('round 3: KILLED between a keyring and its .generation file; undo puts both back and leaves no half-written file', async () => {
    const h = await host('between-generation')
    const k = beforeRenameTo('.generation')
    const r = h.run(['rewrap', '--handoff', h.line], k.env, k.node)
    expect(r.signal).toBe('SIGKILL')
    expect(() => Keyring.load(join(h.data, 'keys', 'backup.keyring.json'), h.next, 'backup')).not.toThrow() // the keyring moved, its .generation did not
    expect(leftovers(join(h.data, 'keys')).length).toBeGreaterThan(0)
    const u = h.run(['undo'])
    expect(u.code, u.out).toBe(0)
    expect(await h.opensUnder(h.old)).toBe(true)
    expect(noLeftovers(h)).toEqual([])
  }, 300_000)
  it('round 3: KILLED during --exposed after the old signing-key files are deleted and before any new one exists; undo brings the old ones and their statements back', async () => {
    const h = await host('exposed-gap')
    const before = readFileSync(join(h.sdir, 'statements.json'), 'utf8')
    const k = beforeRenameTo('.qedkey')
    const r = h.run(['rewrap', '--handoff', h.line, '--exposed'], k.env, k.node)
    expect(r.signal).toBe('SIGKILL')
    expect(readdirSync(h.sdir).filter((n) => n.endsWith('.qedkey'))).toEqual([]) // the gap: no signing key at all
    const u = h.run(['undo'])
    expect(u.code, u.out).toBe(0)
    expect(await h.opensUnder(h.old)).toBe(true)
    expect(readFileSync(join(h.sdir, 'statements.json'), 'utf8')).toBe(before)
    expect(noLeftovers(h)).toEqual([])
  }, 300_000)
  it('round 3: KILLED during undo\'s own put-back; a second undo completes it', async () => {
    const h = await host('undo-killed')
    expect(h.run(['rewrap', '--handoff', h.line]).code).toBe(0)
    const k = atRename(1)
    const first = h.run(['undo'], k.env, k.node)
    expect(first.signal).toBe('SIGKILL')
    expect(existsSync(join(h.data, 'keys', '.kek-switch'))).toBe(true)
    const second = h.run(['undo'])
    expect(second.code, second.out).toBe(0)
    expect(await h.opensUnder(h.old)).toBe(true)
    expect(existsSync(join(h.data, 'keys', '.kek-switch'))).toBe(false)
    expect(noLeftovers(h)).toEqual([])
  }, 300_000)
  it('the journal is written by atomic replacement', () => {
    const t = readFileSync(join(APP, 'scripts', 'kek-switch.ts'), 'utf8')
    expect(t).toMatch(/const writeJournal = \(j: Journal\): void => replacePrivateFile\(JOURNAL,/)
    expect(t).not.toMatch(/writeFileSync\(JOURNAL/)
  })
})

describe('the full procedure\'s commands (A4)', () => {
  it('rewrap from the sealed form: every keyring, its copy and every signing-key file move to the new key together; undo is the way back', async () => {
    const h = await host('undo')
    const r = h.run(['rewrap', '--handoff', h.line])
    expect(r.code, r.out).toBe(0)
    expect(r.out).toMatch(/The switch, in this order: set QED_KEK_HANDOFF to the same sealed line; remove QED_KEK and any old key file; restart/)
    expect(await h.opensUnder(h.next)).toBe(true)
    expect(await h.opensUnder(h.old)).toBe(false)
    expect(h.run(['rewrap', '--handoff', h.line]).out).toMatch(/a switch is already staged/)
    const u = h.run(['undo'])
    expect(u.code, u.out).toBe(0)
    expect(await h.opensUnder(h.old)).toBe(true)
    expect(await h.opensUnder(h.next)).toBe(false)
    expect(existsSync(join(h.data, 'keys', '.kek-switch'))).toBe(false)
  }, 300_000)
  it('verify and finish need the new key in use; finish removes the old-key copies', async () => {
    const h = await host('finish')
    expect(h.run(['rewrap', '--handoff', h.line]).code).toBe(0)
    const stale = h.run(['verify']) // under the old key file: the keyrings no longer open
    expect(stale.code).toBe(1)
    expect(stale.out).toMatch(/wrong_key|does not open|not wrapped/i)
    expect(h.run(['finish']).out).toMatch(new RegExp(`the key in use is ${h.old.id}, not ${h.next.id}`))
    rmSync(join(h.data, 'keys', 'qed.kek'))
    const v = h.run(['verify'], { QED_KEK: h.nextRecord })
    expect(v.code, v.out).toBe(0)
    expect(v.out).toMatch(new RegExp(`The key in use, ${h.next.id}, opens every keyring and every signing-key file`))
    const f = h.run(['finish'], { QED_KEK: h.nextRecord })
    expect(f.code, f.out).toBe(0)
    expect(existsSync(join(h.data, 'keys', '.kek-switch'))).toBe(false)
  }, 300_000)
  it('ONE STEP OR NONE: a write that fails half-way puts every file back under the old key', async () => {
    if (process.getuid?.() === 0) return // root writes anywhere: the failure cannot be made this way
    const h = await host('half-way')
    chmodSync(join(h.data, 'backups'), 0o500) // the keyring copy beside the backups cannot be rewritten
    try {
      const r = h.run(['rewrap', '--handoff', h.line])
      expect(r.code).toBe(1)
      expect(r.out).toMatch(/the re-wrap failed[^]*every file was put back under the old key \(A4: one step or none\)/)
    } finally { chmodSync(join(h.data, 'backups'), 0o700) }
    expect(await h.opensUnder(h.old)).toBe(true)
    expect(await h.opensUnder(h.next)).toBe(false)
    expect(existsSync(join(h.data, 'keys', '.kek-switch'))).toBe(false)
  }, 300_000)
  it('--exposed: the signing keys are retired, not sealed again; new ones under the new key, their statements naming what they replace', async () => {
    const h = await host('exposed')
    const before = readStatements(h.sdir)
    const r = h.run(['rewrap', '--handoff', h.line, '--exposed'])
    expect(r.code, r.out).toBe(0)
    expect(r.out).toMatch(/retired, not sealed again/)
    const after = readStatements(h.sdir)
    expect(after.length).toBe(before.length + 4)
    expect(after.slice(-4).every((s) => s.replaces !== null && /retired with a key-encryption key/.test(s.reason))).toBe(true)
    expect(after.slice(-4).map((s) => s.publicKey)).not.toEqual(before.map((s) => s.publicKey))
    expect(await h.opensUnder(h.next)).toBe(true)
  }, 300_000)
  it('a hand-off sealed for another installation, or the key already in use, changes nothing', async () => {
    const h = await host('refused')
    const other = await host('refused-other')
    const r = h.run(['rewrap', '--handoff', other.line])
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/is for installation|sealed to rk_/)
    expect(await h.opensUnder(h.old)).toBe(true)
    expect(readdirSync(join(h.data, 'keys')).some((n) => n === '.kek-switch')).toBe(false)
  }, 300_000)
  it('revoke refuses until its three conditions hold, and names each one missing; nothing is revoked', async () => {
    const h = await host('revoke')
    writeFileSync(join(h.data, 'wrong.kek'), `${newKekRecord()}\n`, { mode: 0o600 })
    const r = h.run(['revoke', '--purpose', 'backup', '--version', '1', '--escrow-file', join(h.data, 'wrong.kek')])
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/nothing was revoked \(A4\)[^]*restore drill under the new keys did not pass[^]*the escrow copy is kek_/)
    expect(Keyring.load(join(h.data, 'keys', 'backup.keyring.json'), h.old, 'backup').list().every((k) => k.state !== 'revoked')).toBe(true)
  }, 300_000)
})
