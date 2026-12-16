/**
 * ADR-6 tests 7 and 8 (A9: "the rollback tests"), with the OLD releases' own code: release 12 (tag release-12) and the live
 * revision (d4ecbab7), their readers taken from the history (`git show`) into a scratch folder and run by Node as they are.
 * A volume written by this release (checkpoints and their statements beside the backups, the signing folder, the hand-off
 * folder) is read with their folder patterns: their off-site plan sends none of the new files and their retention removes
 * none; a keyring this release writes opens with their reader; a signing-key file (format 2) is refused by name by their
 * reader of sealed files. And a host given its key by hand-off only: their key configuration finds no key and stops, and
 * their entry point never takes the sealed line for a key record. Skipped, saying so, where the history is not present.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { ensureReceivingKey, forbiddenFor, handoffDir, publicHandOff, sealKekForHandOff } from './handoff.ts'
import { initKeys } from './key-config.ts'
import { FileKekProvider, newKekRecord } from './keys.ts'
import { ensureSigningKeys, makeInstallation, SealedHalfCustodian, signingDir } from './signing-keys.ts'

const APP = join(import.meta.dirname, '..')
const REPO = join(APP, '..', '..')
const REVISIONS = ['release-12', 'd4ecbab7']
const has = (rev: string): boolean => { try { execFileSync('git', ['-C', REPO, 'cat-file', '-e', `${rev}:apps/qed-demo/server/offsite.ts`], { stdio: 'ignore' }); return true } catch { return false } }
const root = mkdtempSync(join(tmpdir(), 'qed-rollback-readers-'))
afterAll(() => { rmSync(root, { recursive: true, force: true }) })

/** One revision's file and every file it imports by a relative path, written under `to` as they are in the history. */
function extract(rev: string, rel: string, to: string, seen = new Set<string>()): void {
  if (seen.has(rel)) return
  seen.add(rel)
  const text = execFileSync('git', ['-C', REPO, 'show', `${rev}:apps/qed-demo/${rel}`], { encoding: 'utf8' })
  mkdirSync(dirname(join(to, rel)), { recursive: true })
  writeFileSync(join(to, rel), text)
  for (const m of text.matchAll(/from\s+['"](\.{1,2}\/[^'"]+\.ts)['"]/g)) extract(rev, join(dirname(rel), m[1]!).split('\\').join('/'), to, seen)
}

/** A volume as this release leaves it. */
async function newVolume(name: string) {
  const data = join(root, name)
  const env = { HOME: data, QED_DATA_DIR: data, QED_KEY_DIR: join(data, 'keys'), QED_BACKUP_DIR: join(data, 'backups'), QED_DB: join(data, 'app', 'qed.db') }
  FileKekProvider.generate(join(data, 'keys', 'qed.kek'))
  initKeys({ env, purposes: ['backup'] })
  const kek = new FileKekProvider(join(data, 'keys', 'qed.kek')).load()
  const sdir = signingDir(env), inst = makeInstallation(sdir, 'paper')
  await ensureSigningKeys(sdir, new SealedHalfCustodian(sdir, kek.key), inst)
  const { key } = ensureReceivingKey(handoffDir(env), forbiddenFor(env, APP))
  mkdirSync(join(data, 'backups', 'checkpoints'), { recursive: true, mode: 0o700 })
  for (const n of ['cp-00000001-20261210T010000Z-daily.json', 'cp-00000002-20261210T020000Z-hourly.json', 'statements.json', 'refused.jsonl']) writeFileSync(join(data, 'backups', 'checkpoints', n), '{}\n', { mode: 0o600 })
  // two old backups' names, for the retention to choose from (their contents are not read by the folder patterns)
  for (const id of ['bk-20261101T000000Z-aaaaaa', 'bk-20261201T000000Z-bbbbbb']) for (const ext of ['manifest.json', 'qedbak']) writeFileSync(join(data, 'backups', `${id}.${ext}`), '{}', { mode: 0o600 })
  const line = sealKekForHandOff(newKekRecord(), publicHandOff(key, inst.id))
  return { data, env, sdir, line }
}

describe.each(REVISIONS)('rolled back to %s', (rev) => {
  const present = has(rev)
  it.skipIf(!present)(`${rev}'s off-site plan and retention neither send nor remove the new files; its keyring reader opens this release's keyring; its sealed-file reader refuses a signing-key file by name`, async () => {
    const v = await newVolume(`vol-${rev}`)
    const old = join(root, `old-${rev}`)
    for (const f of ['server/offsite.ts', 'server/key-config.ts', 'server/kek-handoff.ts']) extract(rev, f, old)
    const probe = join(old, 'probe.mjs')
    writeFileSync(probe, `
const off = await import(${JSON.stringify(join(old, 'server', 'offsite.ts'))})
const keys = await import(${JSON.stringify(join(old, 'server', 'keys.ts'))})
const cfg = await import(${JSON.stringify(join(old, 'server', 'key-config.ts'))})
const kh = await import(${JSON.stringify(join(old, 'server', 'kek-handoff.ts'))})
const { readdirSync, rmSync } = await import('node:fs')
const { join } = await import('node:path')
const data = ${JSON.stringify(v.data)}
const out = {}
out.planned = off.planFiles({ backupDir: join(data, 'backups'), keyring: join(data, 'keys', 'backup.keyring.json') }, 'qed/').files.map((f) => f.remote)
off.pruneLocal(join(data, 'backups'), { hourly: 0, daily: 0, weekly: 0, monthly: 0 }, (f) => rmSync(f), 0, Date.parse('2026-12-10T00:00:00Z'))
out.after = readdirSync(join(data, 'backups', 'checkpoints')).sort()
out.signing = readdirSync(join(data, 'signing')).length
out.handoff = readdirSync(join(data, 'handoff')).length
const k = new keys.FileKekProvider(join(data, 'keys', 'qed.kek')).load()
out.keyringOpens = keys.Keyring.load(join(data, 'keys', 'backup.keyring.json'), k, 'backup').list().length > 0
try { keys.headerOfFile(join(data, 'signing', readdirSync(join(data, 'signing')).find((n) => n.endsWith('.qedkey')))); out.qedkey = 'read' } catch (e) { out.qedkey = e.code ?? e.message }
const env = { HOME: join(data, 'elsewhere'), QED_KEY_DIR: join(data, 'elsewhere', 'keys'), QED_KEK_HANDOFF: ${JSON.stringify(v.line)} }
try { cfg.kekProvider(env).load(); out.handOffOnly = 'a key was found' } catch (e) { out.handOffOnly = e.code ?? e.message }
out.entry = kh.kekHandoff({ QED_KEK_HANDOFF: ${JSON.stringify(v.line)} }, join(data, 'secrets')) === null ? 'not taken' : 'taken'
console.log(JSON.stringify(out))
`)
    const r = spawnSync(process.execPath, [probe], { encoding: 'utf8', cwd: old, env: { PATH: process.env.PATH ?? '', HOME: v.data } })
    expect(r.status, r.stderr).toBe(0)
    const o = JSON.parse(r.stdout.trim().split('\n').pop()!) as Record<string, unknown>
    expect((o.planned as string[]).filter((x) => /checkpoints\/|signing\/|handoff\//.test(x))).toEqual([])
    expect(o.after).toEqual(['cp-00000001-20261210T010000Z-daily.json', 'cp-00000002-20261210T020000Z-hourly.json', 'refused.jsonl', 'statements.json'])
    expect(o.signing).toBe(readdirSync(v.sdir).length)
    expect(o.handoff).toBe(1)
    expect(o.keyringOpens).toBe(true)
    expect(o.qedkey).not.toBe('read')
    expect(o.handOffOnly).toMatch(/key_missing|ENOENT|no key/i)
    expect(o.entry).toBe('not taken')
  }, 120_000)
  it.skipIf(present)(`${rev} is not in this repository's history: the rollback readers could not be run here`, () => { expect(present).toBe(false) })
})
