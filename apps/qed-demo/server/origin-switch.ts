/**
 * R17 G-DEPLOY: moving the public site to a new name (its .tech address, the No Excuses Fund's rule 2.6) without stranding a
 * passkey. ADR: docs/research/qed-systems-architect/adr/0017-public-origin-switch-and-passkey-continuity.md; the owner's steps:
 * docs/handoff/r17/tech-switch.md.
 *
 * A passkey belongs to one relying-party id. The ones made before the move belong to the old address's id. After the move:
 *   - passkeys are made only for the new id, at the public origin (passkeys.ts relyingParty: `id`, `origins`);
 *   - each earlier id (QED_PREVIOUS_RP_IDS, core.ts) is ALSO accepted in an assertion: from the public origin, where a browser
 *     that supports WebAuthn Level 3 Related Origin Requests may use it because the old host answers /.well-known/webauthn
 *     naming the public origin; and from the old origin itself, for approvals signed there before the move;
 *   - every other check is unchanged: the challenge, user presence and verification, the credential's own public key, its
 *     authority and suspension, and the account it belongs to (passkeys.ts verifyAssertion, approval-proof.ts assertionProblem).
 * Which id a browser prompt asks for is a hint (rpIdOf, reauthRpId): a wrong hint fails a prompt, never accepts anything.
 */
import { createHash } from 'node:crypto'
import { type Db, parse } from './core.ts'
import type { RelyingParty } from './passkeys.ts'

/** What these rules read of a relying party (operators.ts passes this much). */
type Rp = Pick<RelyingParty, 'id'> & { origins: readonly string[]; previous?: readonly string[] }

/** The path a browser fetches from a relying-party id's host to learn which other origins may use that id (W3C WebAuthn L3, 5.11). */
export const WELL_KNOWN_WEBAUTHN = '/.well-known/webauthn'

/** The relying-party ids an assertion may be for: the current one, then each earlier one. */
export const assertionRpIds = (rp: Rp): string[] => [rp.id, ...(rp.previous ?? [])]
/** The origins an assertion may come from: the public origin, then each earlier id's own https origin (approvals signed there before the move). */
export const assertionOrigins = (rp: Rp): string[] => [...rp.origins, ...(rp.previous ?? []).map((id) => `https://${id}`)]
/** The SHA-256 of each earlier id, as an authenticator data's first 32 bytes carry it (approval-proof.ts assertionProblem). */
export const previousRpIdHashes = (rp: Rp): Buffer[] => (rp.previous ?? []).map((id) => createHash('sha256').update(id, 'utf8').digest())

/**
 * The body /.well-known/webauthn answers on an earlier id's host: the one origin that may use that id now, the public origin. JSON
 * with an `origins` list, served as application/json with status 200 (W3C WebAuthn Level 3, 5.11 and 5.11.1, read 14 Dec 2026). A
 * browser fetches it without credentials; server/api.ts answers it on that host itself, before the redirect, so it does not depend on
 * how a browser treats a redirect there.
 */
export const wellKnownWebauthn = (publicOrigin: string): string => JSON.stringify({ origins: [publicOrigin] })

/** The relying-party id the authenticator data of an assertion was made for, among `ids`; null when none (base64url or bytes). */
export function signedForRpId(authenticatorData: string | Uint8Array, ids: readonly string[]): string | null {
  const ad = typeof authenticatorData === 'string' ? Buffer.from(authenticatorData, 'base64url') : Buffer.from(authenticatorData)
  if (ad.length < 32) return null
  const head = ad.subarray(0, 32)
  return ids.find((id) => createHash('sha256').update(id, 'utf8').digest().equals(head)) ?? null
}

// ---------------------------------------------------------------------------------------------- which id a prompt asks for

const SERVED_KEY = 'passkeys.relying_party_served'
interface Served { id: string; since: number }
const served = (db: Db): Served | null => parse<Served | null>(db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', SERVED_KEY)?.value ?? '', null)

/**
 * The API records, when it starts, the relying-party id it makes passkeys for and since when (only when the id changes). A passkey
 * made before that instant was made for the id in force before it. Written in the meta table, so no column is added and a build
 * from before this one reads the database as it did.
 */
export function recordServedRelyingParty(db: Db, rp: Rp, now: number): void {
  const s = served(db)
  if (s && s.id === rp.id) return
  db.tx(() => { db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', SERVED_KEY, JSON.stringify({ id: rp.id, since: now })) })
}

/** The id a passkey made at `createdAt` was most likely made for: the current id, or (made before the move) the first earlier id. */
export function rpIdOf(db: Db, rp: Rp, createdAt: number): string {
  const earlier = rp.previous?.[0]
  if (!earlier) return rp.id
  const s = served(db)
  if (!s || s.id !== rp.id) return rp.id
  return createdAt >= s.since ? rp.id : earlier
}

/**
 * The id a confirmation asks for, given the passkeys it offers: the current id when one of them was made for it, unless every one of
 * those is still in its first day (cool-off) and a settled one made before the move is offered, which is then asked for instead, so
 * that adding a passkey at the new name never holds a confirmation back. A browser prompt covers one id at a time.
 */
export function reauthRpId(db: Db, rp: Rp, creds: readonly { created_at: number; cool_off_until?: number | null }[], now: number): string {
  if (!rp.previous?.length) return rp.id
  const here = creds.filter((c) => rpIdOf(db, rp, c.created_at) === rp.id)
  const before = creds.filter((c) => rpIdOf(db, rp, c.created_at) !== rp.id)
  if (!before.length) return rp.id
  const earlier = rpIdOf(db, rp, before[0]!.created_at)
  if (!here.length) return earlier
  const settled = (c: { cool_off_until?: number | null }): boolean => c.cool_off_until == null || c.cool_off_until <= now
  return here.some(settled) || !before.some(settled) ? rp.id : earlier
}

/** Whether this person may sign in only with passkeys made before the move: the interface then offers to add one at the new name. */
export function onlyEarlierPasskeys(db: Db, rp: Rp, personId: string): boolean {
  if (!rp.previous?.length) return false
  const rows = db.all<{ created_at: number }>('SELECT created_at FROM webauthn_credentials WHERE person_id = ? AND removed_at IS NULL AND suspended_at IS NULL', personId)
  return rows.length > 0 && rows.every((c) => rpIdOf(db, rp, c.created_at) !== rp.id)
}
