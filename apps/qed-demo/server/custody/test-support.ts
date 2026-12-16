/** Test support for the custody lane: scratch folders inside the worktree's ignored `data/` folder, a real keyring, a SoftHSM token. Tests only. */
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { FileKekProvider, Keyring } from '../keys.ts'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
/** `apps/qed-demo/data/` is ignored by git; the SoftHSM token store and every key made here live under it, never in a home folder. */
export const SCRATCH_ROOT = join(APP, 'data', 'custody-scratch')

const made: string[] = []
export function scratchDir(prefix: string): string {
  mkdirSync(SCRATCH_ROOT, { recursive: true, mode: 0o700 })
  const d = mkdtempSync(join(SCRATCH_ROOT, `${prefix}-`))
  chmodSync(d, 0o700)
  made.push(d)
  return d
}
export function removeScratch(): void { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }) }

/** A real keyring of purpose wallet-secret in a scratch folder (the form the wallet service's own keys are sealed under). */
export function walletKeyring(root: string): Keyring {
  return Keyring.create(join(root, 'wallet-secret.keyring.json'), FileKekProvider.generate(join(root, 'qed.kek')).load(), 1_000, 'wallet-secret')
}

export const SOFTHSM_LIBRARY = '/opt/homebrew/lib/softhsm/libsofthsm2.so'
export const softHsmInstalled = (): boolean => existsSync(SOFTHSM_LIBRARY) && spawnSync('softhsm2-util', ['--version']).status === 0
export interface Token { readonly library: string; readonly confPath: string; readonly label: string; readonly pin: string; readonly soPin: string }
/** A SoftHSM 2.7 token with its store in a scratch folder (SOFTHSM2_CONF names it; the user's own token store is never touched). Synthetic PINs. */
export function softHsmToken(root: string, label = 'qedtest'): Token {
  const store = join(root, 'tokens')
  mkdirSync(store, { recursive: true, mode: 0o700 })
  const confPath = join(root, 'softhsm2.conf')
  writeFileSync(confPath, `directories.tokendir = ${store}/\nobjectstore.backend = file\nobjectstore.umask = 0077\nlog.level = ERROR\nslots.removable = false\n`)
  const t: Token = { library: SOFTHSM_LIBRARY, confPath, label, pin: '87654321', soPin: '12345678' }
  const r = spawnSync('softhsm2-util', ['--init-token', '--free', '--label', label, '--so-pin', t.soPin, '--pin', t.pin], { env: { ...process.env, SOFTHSM2_CONF: confPath }, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`softhsm2-util could not make the test token: ${r.stderr}`)
  return t
}
