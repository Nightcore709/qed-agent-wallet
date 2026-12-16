/**
 * Operators and permit signing (R17, ADR-1 decision 8 and amendment A5). A `live` installation whose requirements are not all met starts in PREFLIGHT-ONLY mode: it serves no money
 * route at all; operators can sign in, enrol and sign permits, and that is all.
 *
 *   - Enrolment is open only to the people the configuration names (QED_OPERATORS, a list of handles; empty by default: the owner names them at the gate).
 *   - A permit signature is a WebAuthn assertion by the signer's own passkey whose CHALLENGE is the permit's hash, made by the server from the item, the reference and the expiry and
 *     checked by the server; a hash a client submits is not a signature.
 *   - A permit counts only with the signatures of TWO DIFFERENT PEOPLE, told apart by the identity provider's SUBJECT (and by passkey), each VERIFIED by an identity check. No identity
 *     provider is live in this build, so no operator has a subject and none can be verified: enrolment is itself a recorded missing item and `live` cannot be reached by one person with
 *     deployment access. There is deliberately no function here that marks an operator verified or gives one a subject; they arrive with the identity provider.
 *   - The item a permit is for is one of the recorded requirements of server/live-preflight.ts, by exact id.
 *
 * Rows live in the key-value table (`meta`): `operator.<person>` and `permit-signature.<item>.<person>`. Lookups are by exact key or by a prefix compared with substr, never LIKE.
 */
import { type Db, j, parse } from './core.ts'
import { requirements } from './live-preflight.ts'
import { assertionProblem } from './approval-proof.ts'
import { assertionOrigins, previousRpIdHashes } from './origin-switch.ts'
import { permitHash } from './legal.ts'
import { sha256hex } from './receipts.ts'

export interface OperatorRow { personId: string; credentialId: string | null; enrolledAt: number; verified: boolean; subject: string | null }
export const OPERATOR_PREFIX = 'operator.'
/** The first string after every string that starts with `prefix` (its last character, a dot, becomes the next character): a range, so no engine-specific string function is needed. */
const upper = (prefix: string): string => `${prefix.slice(0, -1)}${String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1)}`
export const IDENTITY_NEEDS = 'An operator counts only after an identity check, and no identity provider is live in this build, so every enrolment stays unverified and the two operators a live start needs cannot exist yet.'

export function operators(db: Db): OperatorRow[] {
  return db.all<{ key: string; value: string }>('SELECT key, value FROM meta WHERE key >= ? AND key < ? ORDER BY key', OPERATOR_PREFIX, upper(OPERATOR_PREFIX))
    .map((r) => ({ personId: r.key.slice(OPERATOR_PREFIX.length), ...parse<Omit<OperatorRow, 'personId'>>(r.value, { credentialId: null, enrolledAt: 0, verified: false, subject: null }) }))
}
export const isOperator = (db: Db, personId: string): boolean => !!db.get('SELECT 1 FROM meta WHERE key = ?', `${OPERATOR_PREFIX}${personId}`)
/** The operators that count: verified, with an identity provider's subject, and distinct in person, in subject AND in passkey. None can be verified in this build. */
export function countedOperators(db: Db): OperatorRow[] {
  const people = new Set<string>(), subjects = new Set<string>(), keys = new Set<string>(), out: OperatorRow[] = []
  for (const o of operators(db)) {
    if (!o.verified || !o.subject || !o.credentialId || people.has(o.personId) || subjects.has(o.subject) || keys.has(o.credentialId)) continue
    people.add(o.personId); subjects.add(o.subject); keys.add(o.credentialId); out.push(o)
  }
  return out
}
/** Enrols the signed-in person (the caller has checked the configuration's list and required a fresh passkey): recorded once, unverified, with no subject. */
export function enrolOperator(db: Db, personId: string, credentialId: string | null, now: number): { enrolled: boolean; operators: number; counted: number; needs: string } {
  const key = `${OPERATOR_PREFIX}${personId}`
  const first = db.tx(() => {
    if (db.get('SELECT 1 FROM meta WHERE key = ?', key)) return false
    db.run('INSERT INTO meta (key, value) VALUES (?, ?)', key, j({ credentialId, enrolledAt: now, verified: false, subject: null }))
    return true
  })
  return { enrolled: first, operators: operators(db).length, counted: countedOperators(db).length, needs: IDENTITY_NEEDS }
}

/** The item of a permit, by EXACT id, must be one of the recorded requirements. */
export function permitItem(item: string): string {
  const r = requirements().find((x) => x.id === item)
  if (!r) throw new Error(`"${item.slice(0, 60)}" is not a requirement of the live preflight: a permit is for one of them, by its exact id.`)
  if (r.kind !== 'recorded') throw new Error(`"${item}" is a requirement the program checks; a permit is for a recorded requirement.`)
  return r.id
}
/** The permit the operators sign, made by the SERVER: the item, the reference, the expiry, and no installation id yet (none exists in this build). */
export function permitBody(item: string, reference: string, expiresAt: string): { item: string; reference: string; installationId: string; expiresAt: string; hash: string } {
  const body = { item: permitItem(item), reference, installationId: 'none-yet', expiresAt }
  return { ...body, hash: permitHash(body) }
}
/** The challenge of the WebAuthn assertion: it covers the permit's hash and nothing else. */
export const permitChallenge = (item: string, hash: string): Uint8Array => new Uint8Array(Buffer.from(sha256hex(`qed/launch-permit/v1\n${item}\n${hash}`), 'hex'))

/** The assertion that signed a permit, kept with it so the signature can be checked again from these bytes alone (base64url, as the browser gave them). */
export interface PermitAssertion { credentialId: string; publicKey: string; authenticatorData: string; clientDataJSON: string; signature: string }
export interface StoredPermit extends PermitAssertion { item: string; hash: string; at: number; reference: string; expiresAt: string }

/** An enrolled operator's signature on a permit, recorded after the server checked the assertion, with the assertion itself. It counts for nothing until the operator is verified. */
export function recordPermitSignature(db: Db, item: string, personId: string, hash: string, now: number, assertion?: PermitAssertion, body?: { reference: string; expiresAt: string }): { recorded: boolean; signatures: number; counted: number } {
  permitItem(item)
  if (!isOperator(db, personId)) return { recorded: false, signatures: 0, counted: 0 }
  const key = `permit-signature.${item}.${personId}`
  db.tx(() => { if (!db.get('SELECT 1 FROM meta WHERE key = ?', key)) db.run('INSERT INTO meta (key, value) VALUES (?, ?)', key, j({ hash, at: now, ...(body ?? {}), ...(assertion ?? {}) })) })
  const prefix = `permit-signature.${item}.`
  const sigs = db.all<{ key: string }>('SELECT key FROM meta WHERE key >= ? AND key < ?', prefix, upper(prefix))
  const counted = new Set(countedOperators(db).map((o) => o.personId))
  return { recorded: true, signatures: sigs.length, counted: sigs.filter((r) => counted.has(r.key.slice(prefix.length))).length }
}

/** The stored permit signature of one operator for one item, or null. */
export function readStoredPermit(db: Db, item: string, personId: string): StoredPermit | null {
  const v = db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', `permit-signature.${item}.${personId}`)?.value
  if (v === undefined) return null
  const o = parse<Partial<StoredPermit>>(v, {})
  return typeof o.reference === 'string' && typeof o.expiresAt === 'string' && typeof o.signature === 'string' && typeof o.authenticatorData === 'string' && typeof o.clientDataJSON === 'string' && typeof o.publicKey === 'string' && typeof o.hash === 'string' && typeof o.credentialId === 'string'
    ? { item, hash: o.hash, at: Number(o.at ?? 0), reference: o.reference, expiresAt: o.expiresAt, credentialId: o.credentialId, publicKey: o.publicKey, authenticatorData: o.authenticatorData, clientDataJSON: o.clientDataJSON, signature: o.signature } : null
}
/**
 * Re-checks a stored permit signature from the stored record alone: the hash is REBUILT from the permit's own body (item, reference, expiry) and must be the stored one; the assertion's
 * challenge must be exactly the permit's own, at an accepted origin, for this relying party, with the user present and verified; the signature must verify under the stored public
 * key. With the credential table (`db`), the stored credential id and public key must still be the ones that table holds, so a REPLACED key fails. Returns why it does not verify, or null.
 */
export function verifyStoredPermit(p: StoredPermit, rp: { id: string; origins: readonly string[]; previous?: readonly string[] }, db?: Db): string | null {
  try {
    const rebuilt = permitBody(p.item, p.reference, p.expiresAt)
    if (rebuilt.hash !== p.hash) return 'the permit\'s own reference and expiry do not make the hash that was signed'
    if (db) {
      const row = db.get<{ public_key: Buffer }>('SELECT public_key FROM webauthn_credentials WHERE id = ?', p.credentialId)
      if (!row) return 'the credential that signed is not in the credential table'
      if (Buffer.from(row.public_key).toString('base64url') !== p.publicKey) return 'the credential\'s public key is not the one that signed: the key was replaced'
    }
    return assertionProblem(Buffer.from(p.publicKey, 'base64url'), { authenticatorData: Buffer.from(p.authenticatorData, 'base64url'), clientDataJSON: Buffer.from(p.clientDataJSON, 'base64url'), signature: Buffer.from(p.signature, 'base64url') },
      { challenge: permitChallenge(rebuilt.item, rebuilt.hash), origins: assertionOrigins(rp), rpIdHash: Buffer.from(sha256hex(rp.id), 'hex'), previousRpIdHashes: previousRpIdHashes(rp) })
  } catch (e) { return e instanceof Error ? e.message : 'the stored permit cannot be read' }
}
