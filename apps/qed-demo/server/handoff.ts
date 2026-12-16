/**
 * ADR-6 decision 5 with amendments A2 and A3: the key-encryption key crosses a network only sealed to the installation's
 * receiving key (`id-MLKEM1024-ECDH-P384-SHA3-256`, format 2 suite 1, server/pq.ts).
 *
 *   The receiving key: made by the host at its first start, in a folder of its own (`<data>/handoff`, QED_HANDOFF_DIR;
 *     mode 700), never inside the keys, backup or application folder, in no backup, archive or off-site copy. Its private
 *     halves are two PKCS #8 keys in one file; its public half and name are what the operator reads (`handoff.ts public`).
 *   Sealing (`handoff.ts seal`, on the owner's computer): the key record of `keys:init` sealed to that public key for that
 *     installation, as one line of text for the variable QED_KEK_HANDOFF. The name is never QED_KEK: a release without the
 *     hand-off does not know it and stops for want of a key.
 *   Opening (the supervisor, before the keyrings are prepared and before any child starts): refused together with QED_KEK
 *     or QED_KEY_FILE; the installation id inside the authenticated header is compared with this installation's first
 *     (A2); what comes out must be a key record. Then, in `paper` and `sandbox`, today's file `<secrets>/qed.kek` (mode 600
 *     in a folder of mode 700); in `live` no file at all: the key is held in memory and handed to the processes over
 *     pipes (A3, server/kek-pipe.ts). The type of the mount that holds the secrets folder is logged at every start.
 *   `live` takes its key only this way: a plain QED_KEK, or any key file, is refused there (decision 5).
 *
 * What it gives, and what not (decision 5): secrecy in transit against a recorder; no proof of the sender at a first
 * start (the operator compares the key's id with what keys:init printed). The receiving key is a plain file on the volume.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { KEK_RECORD } from './kek-handoff.ts'
import { keyPaths } from './key-config.ts'
import { holdKek } from './kek-pipe.ts'
import { ensurePrivateFolder, inside, replacePrivateFile } from './keys.ts'
import { modeRules, type MoneyMode } from './mode.ts'
import { newReceivingKey, openHandOff, PqError, readReceivingKeyFile, receivingKeyFile, sealHandOff, type ReceivingKey } from './pq.ts'
import { besideKeys, makeInstallation, signingDir, type Env, type Installation } from './signing-keys.ts'

export const HANDOFF_PURPOSE = 'qed/hand-off/kek/v1'
const RECEIVING_FILE = 'receiving.key.json'
const TEXT_PREFIX = 'qedho1:'
export const handoffDir = (env: Env = process.env): string => besideKeys(env, 'QED_HANDOFF_DIR', 'handoff')

/**
 * The folders a receiving key may not be inside (the rule for key files, server/keys.ts checkLocation, applied to it): the
 * application, the key folder, the backup folder and the database's folder, each as configured OR by its default (the key
 * and backup folders under ~/.qed, the database under the application's data folder), so that an unset setting is no gap.
 */
export function forbiddenFor(env: Env, app: string): string[] {
  const p = keyPaths(env)
  const db = env.QED_DB !== undefined && env.QED_DB !== '' ? env.QED_DB : join(app, 'data', 'qed.db')
  return [resolve(app), p.dir, p.backupDir, dirname(resolve(db))]
}
/** The receiving key: read, or made once and kept (mode 600 in a folder of mode 700). */
export function ensureReceivingKey(dir: string, forbidden: string[]): { key: ReceivingKey; made: boolean } {
  for (const f of forbidden) if (inside(resolve(dir), f)) throw new PqError('pq_key', `the hand-off folder ${dir} is inside ${f}; it must be a folder of its own`)
  ensurePrivateFolder(dir, 'The hand-off folder')
  const p = join(dir, RECEIVING_FILE)
  if (existsSync(p)) return { key: readReceivingKeyFile(readFileSync(p)), made: false }
  const key = newReceivingKey()
  replacePrivateFile(p, receivingKeyFile(key))
  return { key, made: true }
}
export interface PublicHandOff { format: 'qed-receiving-key-public/1'; installation: string; receivingKey: string; publicKey: string }
export const publicHandOff = (k: ReceivingKey, installation: string): PublicHandOff => ({ format: 'qed-receiving-key-public/1', installation, receivingKey: k.id, publicKey: k.publicKey.toString('base64') })

/** On the owner's computer: a key record sealed to an installation's receiving key, as one line of text. */
export function sealKekForHandOff(recordText: string, to: PublicHandOff): string {
  if (!KEK_RECORD.test(recordText.trim())) throw new PqError('pq_key', 'what was given to seal is not a key-encryption key record (qedkek1:..., made by npm run keys:init)')
  if (to.format !== 'qed-receiving-key-public/1') throw new PqError('pq_key', 'the public half is not a receiving key\'s (node scripts/handoff.ts public prints it)')
  const pub = Buffer.from(to.publicKey, 'base64')
  return `${TEXT_PREFIX}${sealHandOff(pub, HANDOFF_PURPOSE, Buffer.from(recordText.trim(), 'utf8'), { installation: to.installation }).toString('base64url')}`
}
/** On the host: the key record out of the sealed text, for this installation only (A2: its id is compared first). */
export function openKekHandOff(text: string, k: ReceivingKey, installation: string): string {
  const t = text.trim()
  if (!t.startsWith(TEXT_PREFIX)) throw new PqError('pq_format', 'QED_KEK_HANDOFF is not a sealed hand-off (it starts with qedho1:)')
  const plain = openHandOff(k, Buffer.from(t.slice(TEXT_PREFIX.length), 'base64url'), { installation, purpose: HANDOFF_PURPOSE })
  const rec = plain.toString('utf8')
  plain.fill(0)
  if (!KEK_RECORD.test(rec)) throw new PqError('pq_key', 'the hand-off opened, and what it holds is not a key-encryption key record')
  return rec
}

/** The file-system type of the mount that holds `path`, from /proc/self/mountinfo; 'unknown' where there is none. */
export function mountTypeOf(path: string, mountinfo: string | null = (() => { try { return readFileSync('/proc/self/mountinfo', 'utf8') } catch { return null } })()): string {
  if (mountinfo === null) return 'unknown'
  let best = { point: '', type: 'unknown' }
  for (const line of mountinfo.split('\n')) {
    const f = line.split(' ')
    const sep = f.indexOf('-')
    if (f.length < 10 || sep < 0) continue
    const point = f[4]!.replace(/\\040/g, ' ')
    if ((path === point || path.startsWith(point.endsWith('/') ? point : `${point}/`)) && point.length >= best.point.length) best = { point, type: f[sep + 1]! }
  }
  return best.type
}

export type HandOffOutcome = { via: 'none' } | { via: 'file'; file: string } | { via: 'pipe' }
/**
 * At the supervisor's start, before the keyrings: the receiving key made if missing and named; the secrets folder's mount
 * type logged; a hand-off opened if one is set. Changes `env`: QED_KEY_FILE (file; in live the key is held), and removes
 * QED_KEK_HANDOFF from it and from process.env. Throws a sentence naming the fault.
 */
export function takeKekHandOff(env: Env, o: { moneyMode: MoneyMode; secretsDir: string; app: string; log: (level: 'info' | 'warn', event: string, fields: Record<string, unknown>) => void }): HandOffOutcome {
  const pipe = modeRules(o.moneyMode).preflight
  const secrets = resolve(o.secretsDir)
  const mount = mountTypeOf(existsSync(secrets) ? secrets : dirname(secrets))
  const sealed = env.QED_KEK_HANDOFF
  let key: ReceivingKey, made: boolean, inst: Installation
  try {
    ({ key, made } = ensureReceivingKey(handoffDir(env), forbiddenFor(env, o.app)))
    // the installation's id is fixed at its first start, for one money mode for life (ADR-1 decision 6): a hand-off names it
    inst = makeInstallation(signingDir(env), o.moneyMode)
  } catch (e) {
    // review of stage 1: outside live, with no hand-off to open, a start does not fail on these; it records why and goes on
    if (pipe || (sealed !== undefined && sealed !== '')) throw e
    o.log('warn', 'the receiving key or installation record could not be made: recorded, and the start goes on (a hand-off cannot be taken until they can be)', { reason: (e as Error).message, folder: secrets, type: mount })
    return { via: 'none' }
  }
  o.log('info', made ? 'receiving key made (first start): seal the key-encryption key to it' : 'receiving key', { receivingKey: key.id, installation: inst.id, public: 'node scripts/handoff.ts public' })
  if (sealed === undefined || sealed === '') {
    if (pipe) throw new Error('a live installation takes its key-encryption key only by hand-off (QED_KEK_HANDOFF, ADR-6 decision 5): a plain QED_KEK or a key file is refused here')
    o.log(mount === 'tmpfs' ? 'info' : 'warn', 'secrets folder mount', { folder: secrets, type: mount, memoryOnly: mount === 'tmpfs' })
    return { via: 'none' }
  }
  if (env.QED_KEK || env.QED_KEY_FILE) throw new Error('QED_KEK_HANDOFF is set together with QED_KEK or QED_KEY_FILE; set the hand-off alone')
  const rec = openKekHandOff(sealed, key, inst.id)
  delete env.QED_KEK_HANDOFF
  delete process.env.QED_KEK_HANDOFF
  if (pipe) {
    if (!env.QED_API_UID) throw new Error('a live installation hands its key to processes over pipes only where the API and the engine run as a user of their own (QED_API_UID)')
    holdKek(rec) // handed on a pipe only to the children marked to receive it (scripts/deploy/children.ts, the supervisor's one-off commands)
    o.log('info', 'key-encryption key taken by hand-off, held in memory and handed over pipes (no file)', { installation: inst.id, receivingKey: key.id, secretsMount: mount })
    return { via: 'pipe' }
  }
  mkdirSync(secrets, { recursive: true, mode: 0o700 })
  chmodSync(secrets, 0o700)
  const file = join(secrets, 'qed.kek')
  writeFileSync(file, `${rec}\n`, { mode: 0o600 })
  chmodSync(file, 0o600)
  env.QED_KEY_FILE = file
  o.log(mount === 'tmpfs' ? 'info' : 'warn', 'key-encryption key taken by hand-off into the secrets folder', { installation: inst.id, receivingKey: key.id, folder: secrets, type: mount, memoryOnly: mount === 'tmpfs' })
  return { via: 'file', file }
}
