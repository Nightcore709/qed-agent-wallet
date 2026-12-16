/**
 * The STAMP of a store (R17, ADR-1 decision 6 and amendment A4) behind ONE signing interface. A stamp says which installation, which store and which money mode a database (or the wallet
 * service's registry) belongs to, signed by the supervisor with a private key that the API's and the engine's operating-system user cannot read: they hold only the public side, so
 * they can verify a stamp and cannot make one. Rules, each tested (server/stamp.r17-mode.test.ts): a stamp edited by hand fails; one copied from another installation, store or mode
 * is refused; a store with no stamp is accepted, as paper, ONLY if its schema is older than the stamping version, and at or above it a missing stamp stops the start, so a live store
 * with its stamp removed cannot come back as paper.
 *
 * NO ALGORITHM IS CHOSEN HERE. The signature suite is the one thing left to plug in, through `registerSigningSuite`, when the post-quantum decision (ADR-6) is made; until then
 * no suite is installed, a stamp cannot be made, and nothing at start depends on one (the stamping version is not yet set). Key rotation re-signs every stamp with `makeStamp`.
 */
import { canonical } from '../shared/sha256.ts'
import type { MoneyMode, StoreWrite } from './mode.ts'

/** The one signing interface. Whatever suite the decision names implements these two functions and an id. */
export interface SigningSuite {
  id: string
  sign(message: Uint8Array): Uint8Array
  verify(message: Uint8Array, signature: Uint8Array): boolean
}
export interface StampBody { v: 1; installationId: string; store: string; mode: MoneyMode; createdAt: number }
export interface Stamp { suite: string; body: StampBody; signature: string }
export const STAMP_KEY = 'stamp'

const suites = new Map<string, SigningSuite>()
/** Plugs a suite in, once by id. */
export function registerSigningSuite(s: SigningSuite): void {
  if (suites.has(s.id)) throw new Error(`The signing suite "${s.id}" is already registered.`)
  suites.set(s.id, s)
}
export const installedSuites = (): string[] => [...suites.keys()]

const bytes = (stamp: { suite: string; body: StampBody }): Uint8Array => new TextEncoder().encode(canonical({ stamp: 'qed-store-stamp-v1', suite: stamp.suite, body: stamp.body }))
export function makeStamp(body: StampBody, suite: SigningSuite): Stamp {
  if (!suite) throw new Error('A stamp cannot be made: no signature suite is installed (the suite is plugged in with registerSigningSuite when the post-quantum decision is taken).')
  return { suite: suite.id, body, signature: Buffer.from(suite.sign(bytes({ suite: suite.id, body }))).toString('base64') }
}
export interface StampExpectation { installationId: string; store: string; mode: MoneyMode }
export function verifyStamp(stamp: Stamp, suite: SigningSuite, want: StampExpectation): { ok: true } | { ok: false; reason: string } {
  if (!stamp || typeof stamp !== 'object' || !stamp.body || typeof stamp.signature !== 'string') return { ok: false, reason: 'the stamp is not a stamp' }
  if (stamp.suite !== suite.id) return { ok: false, reason: `the stamp is signed under the suite "${String(stamp.suite).slice(0, 40)}", and this process holds "${suite.id}"` }
  if (stamp.body.installationId !== want.installationId) return { ok: false, reason: 'the stamp was made for another installation' }
  if (stamp.body.store !== want.store) return { ok: false, reason: `the stamp is for another store (${String(stamp.body.store).slice(0, 40)}), not ${want.store}` }
  if (stamp.body.mode !== want.mode) return { ok: false, reason: `the stamp is for the ${String(stamp.body.mode)} money mode and this start is ${want.mode}` }
  let sig: Uint8Array
  try { sig = Buffer.from(stamp.signature, 'base64') } catch { return { ok: false, reason: 'the stamp\'s signature is not readable' } }
  if (!suite.verify(bytes(stamp), sig)) return { ok: false, reason: 'the stamp\'s signature does not verify: it was edited, or made under another key' }
  return { ok: true }
}

export function readStamp(db: Pick<StoreWrite, 'get'>): Stamp | null {
  const v = db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', STAMP_KEY)?.value
  if (v === undefined) return null
  try { return JSON.parse(v) as Stamp } catch { return { suite: '?', body: null as never, signature: '' } }
}
/** Written once, beside the mode row; never replaced here (a rotation re-signs by an explicit operation). */
export function writeStamp(db: StoreWrite, stamp: Stamp): void {
  db.tx(() => {
    if (db.get('SELECT 1 FROM meta WHERE key = ?', STAMP_KEY)) throw new Error('This store already has its stamp.')
    db.run('INSERT INTO meta (key, value) VALUES (?, ?)', STAMP_KEY, JSON.stringify(stamp))
  })
}
export interface StampCheck extends StampExpectation { suite: SigningSuite; schemaVersion: number; stampingVersion: number }
/** What a start asks of a store's stamp. */
export function checkStoreStamp(db: Pick<StoreWrite, 'get'>, c: StampCheck): { ok: boolean; why: string } {
  const stamp = readStamp(db)
  if (stamp === null) {
    if (c.schemaVersion < c.stampingVersion) return c.mode === 'paper' ? { ok: true, why: 'an older store with no stamp is a paper store' } : { ok: false, why: `an older store with no stamp can only be a paper store, not ${c.mode}` }
    return { ok: false, why: `this store is at schema ${c.schemaVersion}, which is stamped from ${c.stampingVersion}, and it has no stamp: a missing stamp stops the start` }
  }
  const v = verifyStamp(stamp, c.suite, c)
  return v.ok ? { ok: true, why: 'the stamp verifies' } : { ok: false, why: v.reason }
}
