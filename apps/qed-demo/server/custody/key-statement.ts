/**
 * The key ceremony's signed key statement (R17 CUSTODY round 4). In LIVE a pin is accepted only when its key is in a statement that verifies against a TRUST ROOT COMPILED INTO
 * THE BUILD. In plain words: until the post-quantum lane's key ceremony produces a signing key for statements and its public half is put in `KEY_CEREMONY_TRUST_ROOT` below
 * (a code change that is reviewed and shipped, never configuration), the build has no trust root and LIVE REFUSES to open a pin store at all. Paper and sandbox do not need one.
 * The statement format here is the minimum this lane needs (`qed-key-statement/1`: the references and their public keys, an Ed25519 signature over their canonical JSON); the
 * post-quantum lane may replace the format, keeping `verifyKeyStatement`'s contract: it returns the verified keys or throws.
 */
import { createPublicKey, sign as edSign, verify as edVerify, type KeyObject } from 'node:crypto'

/** The raw Ed25519 public key (hex) of the key ceremony. NULL until the ceremony exists: live refuses. */
export const KEY_CEREMONY_TRUST_ROOT: string | null = null
/**
 * The raw Ed25519 public key (hex) that checks the pins' signed ANCHOR (pin-store.ts): a BUILD CONSTANT, like the trust root, never configuration. NULL until the supervisor's anchor
 * signing key exists. WHILE IT IS NULL: pins are protected against accidental change, not against the API's own user, until the anchor key is built in.
 */
export const PIN_ANCHOR_PUBLIC_KEY: string | null = null

/** `seq` rises with every statement the ceremony issues; the pins remember the highest seen, so an older signed statement cannot be replayed. */
export interface KeyStatement { readonly format: 'qed-key-statement/1'; readonly seq: number; readonly keys: Readonly<Record<string, string>>; readonly signature: string }
const payload = (keys: Readonly<Record<string, string>>, seq: number): Buffer => Buffer.from(JSON.stringify({ format: 'qed-key-statement/1', seq, keys: Object.fromEntries(Object.entries(keys).sort(([a], [b]) => (a < b ? -1 : 1))) }))

export function signStatement(keys: Readonly<Record<string, string>>, privateKey: KeyObject, seq = 1): KeyStatement {
  if (!Number.isSafeInteger(seq) || seq < 1) throw new Error('A statement\'s sequence number is a whole number from 1.')
  return { format: 'qed-key-statement/1', seq, keys, signature: edSign(null, payload(keys, seq), privateKey).toString('hex') }
}
/** The statement's keys when its signature verifies under the trust root; otherwise it throws (it never returns a partial answer). */
export function verifyKeyStatement(s: unknown, trustRootHex: string): { keys: Readonly<Record<string, string>>; seq: number } {
  const bad = (): never => { throw new Error('The key ceremony\'s key statement is missing or does not verify against the trust root.') }
  if (typeof s !== 'object' || s === null) return bad()
  const st = s as Partial<KeyStatement>
  if (st.format !== 'qed-key-statement/1' || typeof st.signature !== 'string' || !Number.isSafeInteger(st.seq) || (st.seq as number) < 1 || typeof st.keys !== 'object' || st.keys === null) return bad()
  try {
    const root = createPublicKey({ key: Buffer.from(trustRootHex, 'hex'), format: 'raw-public', asymmetricKeyType: 'ed25519' })
    if (!edVerify(null, payload(st.keys, st.seq as number), root, Buffer.from(st.signature, 'hex'))) return bad()
  } catch { return bad() }
  return { keys: st.keys, seq: st.seq as number }
}
