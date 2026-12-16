/**
 * The proof that an approval was given by a passkey (R15 AUTHFIX, review F-1; D-094: every approval is a passkey
 * signature over the exact terms; directive section 4: "Independent components must enforce owner-signed terms").
 *
 * Until R15 the engine carried out what an approval ROW said was confirmed. Whoever could write the database, a
 * compromised API process included, could author a payment by writing `confirmed_at` (review O10). Now an approval counts,
 * wherever money or authority moves on it, only if this file's check passes on what is stored:
 *
 *   (a) it was confirmed with a passkey (`method = 'passkey'`);
 *   (b) every signature on it is an assertion by a credential that belongs to the account (the workspace's own person, or a
 *       member whose role may sign), that existed, was neither removed nor suspended and had approval authority when it
 *       signed, and that was not in its cool-off for a request above the new-passkey limit at that time; and (D-225) whose
 *       passkey can STILL approve: not removed or suspended since (sinceSigned), so what rests on a passkey the owner later
 *       suspends or removes stops at its next use;
 *   (c) the assertion's challenge is exactly approvalChallenge(id, doc_hash) (for a vault's terms: the digest the owner
 *       account checks, which the document lists), made for the relying party and at an origin the server expects, with
 *       the user present and verified, and its signature checks against the credential's stored public key;
 *   (d) the stored document hashes to the stored fingerprint, and (for an owner's order or payment, and for an instruction's
 *       authority) what the engine is about to act on is what that document says.
 *
 * One implementation: `assertionProblem` is the same function the API runs when it accepts a signature (signApproval, for
 * every approval and every vault entry) and the engine runs before it acts. The API also verifies each assertion with
 * @simplewebauthn/server (verifyAssertion, which also advances the signature counter); this check is synchronous, so the
 * engine's decision stays a pure function of recorded state, and it is independent of any flag the API wrote.
 *
 * Limit, stated plainly: a writer of the database can also add a credential row. This binds an approval to a credential
 * on record and makes a forged row need a forged credential too; it is not a record of enrolled keys that the API cannot
 * write. On the vault path the chain is that record (the owner account checks the same assertions itself).
 * Limit of that sentence (FIN-B re-review K-1, 28 Nov; D-230): on this installation the chain is a simulator (Anvil) run
 * inside the same container, and its control port answers any local process without a credential, the API's user
 * included. A process that reaches it can rewrite the chain (balances, storage, code, clock) and so needs neither the
 * co-signer's key nor the owner's passkey. Its tokens are test tokens of no value. On a real chain the same contracts would
 * hold these rules against everyone, the operator included. Release 12 had no boundary here either: the API and the wallet
 * service ran as one user. Comment only; nothing in this module depends on it.
 */
import { createHash, createPublicKey, verify } from 'node:crypto'
import { type Db, loadConfig, parse } from './core.ts'
import { approvalDocumentProblem, documentVersionProblem, readDocument, tryReadApprovalDocument, tryReadDocument } from './document-versions.ts'
import { approvalChallenge, type Credential, NEW_PASSKEY_LIMIT_PAISE, p256Coordinates, type RelyingParty, relyingParty } from './passkeys.ts'
import { documentLimit, format3StoreProblem } from './document-format3.ts'
import { authorityOrNull, readAuthority, tryReadAuthority } from './document-versions.ts' // R17 EXCHANGE (review M2): the one door for an authority
import { householdHome } from './home-currency.ts'
import { sha256hex } from './receipts.ts'
import { vaultOf } from './rail.ts'
import { assertionOrigins, previousRpIdHashes } from './origin-switch.ts'
import { canonical } from '../shared/sha256.ts'
import { storeMode } from './mode.ts'

// ---------------------------------------------------------------------------------------------- the relying party expected

const expected = new WeakMap<Db, RelyingParty>()
/** The relying party this process serves, for approvals read from this database (the API and the engine set it at start). */
export function expectRelyingParty(db: Db, rp: RelyingParty): void { expected.set(db, rp) }
/** The one this process was configured for; without a registration, the one its configuration gives (loadConfig). */
export function expectedRelyingParty(db: Db): RelyingParty {
  const rp = expected.get(db)
  if (rp) return rp
  let fallback: RelyingParty
  try { fallback = relyingParty(loadConfig()) } catch { fallback = relyingParty({ apiPort: Number(process.env.QED_API_PORT ?? 5175) }) }
  expected.set(db, fallback)
  return fallback
}

/**
 * The running engine records the relying party it checks approvals against, so that the API's readiness can say whether the
 * two agree (server/probes.ts 'approval-origins'): an engine given another public origin or relying-party id than the API
 * refuses every approval the API accepts (docs/DEPLOY.md, section 7).
 */
const ENGINE_RP_KEY = 'engine.relying_party'
// R17 G-DEPLOY: the earlier relying-party ids are part of what the two must agree on (they change which approvals are accepted); absent, the text is as before
const rpText = (rp: RelyingParty): string => JSON.stringify({ id: rp.id, origins: [...rp.origins].sort(), ...(rp.previous?.length ? { previous: [...rp.previous].sort() } : {}) })
export function recordEngineRelyingParty(db: Db): void {
  db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', ENGINE_RP_KEY, rpText(expectedRelyingParty(db)))
}
/** Whether the engine's recorded relying party is this one; null when no engine has recorded one. */
export function engineAgrees(db: Db, rp: RelyingParty): { agrees: boolean | null; engine: { id: string; origins: string[] } | null } {
  const v = db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', ENGINE_RP_KEY)?.value
  if (!v) return { agrees: null, engine: null }
  return { agrees: v === rpText(rp), engine: parse<{ id: string; origins: string[] } | null>(v, null) }
}

// ---------------------------------------------------------------------------------------------- one assertion

const sha256 = (b: Uint8Array | string): Buffer => createHash('sha256').update(b).digest()
const UP = 0x01, UV = 0x04, BE = 0x08, BS = 0x10

export interface AssertionParts { authenticatorData: Buffer; clientDataJSON: Buffer; signature: Buffer }
/** `previousRpIdHashes` (R17 G-DEPLOY): the hashes of the relying-party ids passkeys were made under before the public origin moved, also accepted. */
export interface AssertionExpect { challenge: Uint8Array; origins: readonly string[]; rpIdHash: Buffer; previousRpIdHashes?: readonly Buffer[] }

/**
 * Why this WebAuthn assertion does not verify for this credential, or null when it does (W3C WebAuthn Level 3, 7.2, steps
 * 11-21 without the counter): the client data is a `webauthn.get` over exactly the expected challenge at an accepted origin;
 * the authenticator data is for the expected relying party with the user present and verified; the ES256 signature over
 * authenticatorData || SHA-256(clientDataJSON) checks against the stored COSE public key.
 */
export function assertionProblem(publicKey: Uint8Array, parts: AssertionParts, want: AssertionExpect): string | null {
  // What is kept, and what is not. Kept: this function's own answer, which depends on its arguments only (the client data's type,
  // challenge and origin, the authenticator data's relying party and flags, and the ES256 arithmetic over them against this public
  // key). Never kept: whether the passkey may approve NOW (removed, suspended, its authority, its owner's membership), the
  // approval's own state, or anything read from the database: approvalProof and sinceSigned read those on every call. The key is
  // a canonical encoding of every argument (each part length-prefixed, the origins as a counted list), so two different inputs
  // never share one; a verdict, failing or not, is returned only for the very input it was computed for. Bounded: the oldest goes
  // first. Home and the lists prove every instruction on each read, and the ES256 verification is the costly part (the API's
  // per-address time budget, server/guard.ts, counts it).
  const key = verdictKey(publicKey, parts, want)
  const seen = verdicts.get(key)
  if (seen !== undefined) return seen
  const v = assertionProblemUncached(publicKey, parts, want)
  if (verdicts.size >= VERDICT_BOUND) verdicts.delete(verdicts.keys().next().value!)
  verdicts.set(key, v)
  return v
}
/** How many verdicts are kept at most. */
export const VERDICT_BOUND = 5000
const verdicts = new Map<string, string | null>()
const lp = (b: Uint8Array): Buffer => { const n = Buffer.alloc(4); n.writeUInt32BE(b.length); return Buffer.concat([n, Buffer.from(b)]) }
/**
 * The canonical, unambiguous key of one call: each part length-prefixed, in a fixed order, the origins as a counted list. AR5-2: each
 * origin as its UTF-16 code units (utf16le), not UTF-8, which would turn every lone surrogate into U+FFFD; so two different origin
 * strings, well formed or not, never share a key.
 */
export function verdictKey(publicKey: Uint8Array, parts: AssertionParts, want: AssertionExpect): string {
  const origins = Buffer.concat([lp(Buffer.from(String(want.origins.length))), ...want.origins.map((o) => lp(Buffer.from(o, 'utf16le')))])
  const earlier = want.previousRpIdHashes?.length ? [lp(Buffer.concat([lp(Buffer.from(String(want.previousRpIdHashes.length))), ...want.previousRpIdHashes.map((h) => lp(h))]))] : []
  return sha256(Buffer.concat([lp(Buffer.from('qed/assertion-verdict/v2')), lp(publicKey), lp(parts.authenticatorData), lp(parts.clientDataJSON), lp(parts.signature), lp(want.challenge), lp(origins), lp(want.rpIdHash), ...earlier])).toString('base64')
}
/** Test only: what is kept now (key to verdict), oldest first. */
export const keptVerdictsForTest = (): ReadonlyMap<string, string | null> => verdicts
function assertionProblemUncached(publicKey: Uint8Array, parts: AssertionParts, want: AssertionExpect): string | null {
  try {
    const cd = JSON.parse(parts.clientDataJSON.toString('utf8')) as { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown }
    if (cd.type !== 'webauthn.get') return 'it is not a passkey assertion'
    if (cd.challenge !== Buffer.from(want.challenge).toString('base64url')) return 'it was made over another challenge than these terms'
    if (typeof cd.origin !== 'string' || !want.origins.includes(cd.origin)) return `it was made at ${typeof cd.origin === 'string' ? cd.origin : 'no origin'}, which is not an origin QED accepts`
    if (cd.crossOrigin === true) return 'it was made inside another site\'s frame'
    const ad = parts.authenticatorData
    if (ad.length < 37) return 'its authenticator data is malformed'
    if (!ad.subarray(0, 32).equals(want.rpIdHash) && !(want.previousRpIdHashes ?? []).some((h) => ad.subarray(0, 32).equals(h))) return 'it was made for another relying party'
    if ((ad[32]! & UP) === 0) return 'the user was not present'
    if ((ad[32]! & UV) === 0) return 'the user was not verified'
    // WebAuthn Level 3, 6.1.3: a credential that says it is backed up must be backup eligible (R15 re-review R-3); a synced
    // passkey sets both, and its signature counter may stay at zero (counters are not read here)
    if ((ad[32]! & BS) !== 0 && (ad[32]! & BE) === 0) return 'its authenticator data says it is backed up but not that it may be'
    const { x, y } = p256Coordinates(publicKey)
    const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: Buffer.from(x, 'hex').toString('base64url'), y: Buffer.from(y, 'hex').toString('base64url') }, format: 'jwk' })
    const ok = verify('sha256', Buffer.concat([ad, sha256(parts.clientDataJSON)]), { key, dsaEncoding: 'der' }, parts.signature)
    return ok ? null : 'its signature does not verify against the passkey\'s public key'
  } catch {
    return 'it could not be read'
  }
}

// ---------------------------------------------------------------------------------------------- one signer's signature

export interface ApprovalForProof { id: string; user_id: string; purpose: string; subject: string; document: string; doc_hash: string; created_at: number; expires_at: number; confirmed_at: number | null; method: string | null; required_signers: number; size_paise?: number | null; evidence_json?: string | null }
export interface SignatureForProof { personId: string | null; credentialId: string; evidence: unknown; signedAt: number }

const b64u = (s: unknown): Buffer | null => (typeof s === 'string' && /^[A-Za-z0-9_-]*={0,2}$/.test(s) && s.length > 0 ? Buffer.from(s, 'base64url') : null)
const hex = (s: unknown): Buffer | null => (typeof s === 'string' && /^0x([0-9a-fA-F]{2})+$/.test(s) ? Buffer.from(s.slice(2), 'hex') : null)
const sizeOfDoc = (a: Pick<ApprovalForProof, 'purpose' | 'document' | 'size_paise'>): number | null => {
  if (a.size_paise) return a.size_paise
  const r = tryReadApprovalDocument<{ sizePaise?: unknown }>(a)
  if ('problem' in r) return Infinity // a document this build cannot read has no size it can vouch for: it is held to the strictest limit
  const n = Number(r.doc.sizePaise ?? 0)
  return Number.isFinite(n) && n > 0 ? n : null
}
/** The digests a vault's terms ask the owner account to check (server/rail.ts itemsOf), by position. */
const vaultDigests = (a: { purpose: string; document: string }): string[] => {
  const r = tryReadApprovalDocument<{ terms?: { toSign?: unknown } }>(a)
  if ('problem' in r) return []
  const t = r.doc.terms?.toSign
  return Array.isArray(t) ? t.map((x) => (x && typeof (x as { digest?: unknown }).digest === 'string' ? String((x as { digest: string }).digest).toLowerCase() : '')) : []
}

/**
 * R17 review M1: the limit a passkey in its cool-off was held to WHEN IT SIGNED, read from what was recorded beside the signature
 * (approvals.ts signApproval), never worked out again now: a past verdict must not move with the code's rates. A signature with no
 * record (made before R17) was held to the rule then, NEW_PASSKEY_LIMIT_PAISE as a count of minor units. A recorded figure is never
 * trusted above that count, so a writer of the database gains nothing over the earlier rule.
 */
const limitAppliedAtSigning = (evidence: unknown): number => {
  const p = (evidence as { newPasskeyLimit?: { paise?: unknown } } | null)?.newPasskeyLimit?.paise
  return typeof p === 'number' && Number.isFinite(p) && p >= 0 ? Math.min(p, NEW_PASSKEY_LIMIT_PAISE) : NEW_PASSKEY_LIMIT_PAISE
}
/**
 * R17 EXCHANGE (ADR-5 A1, A5): a format-3 document carries the limit it was made under, and is judged by it: the smaller of that and
 * whatever the signature's record says (a record is never trusted above the document, nor the document above its table: the one door).
 * A document of format 1 or 2 is judged by its signature's record, as before.
 */
const coolOffLimit = (a: Pick<ApprovalForProof, 'purpose' | 'document'>, evidence: unknown): number => {
  const own = documentLimit(a, 'newPasskeyLimit')
  return own === null ? limitAppliedAtSigning(evidence) : Math.min(own, limitAppliedAtSigning(evidence))
}

/** The credential, checked as of the moment it signed: why it may not sign this approval, or null. */
function credentialProblem(db: Db, a: ApprovalForProof, credentialId: string, personId: string | null, at: number, evidence: unknown = null): { why: string } | { cred: Credential } {
  const cred = db.get<Credential>('SELECT * FROM webauthn_credentials WHERE id = ?', credentialId)
  if (!cred) return { why: 'the passkey that signed it is not on record' }
  if (personId !== null && cred.person_id !== personId) return { why: 'the passkey that signed it belongs to someone else than the recorded signer' }
  const member = cred.person_id === a.user_id || !!db.get(`SELECT 1 FROM memberships WHERE workspace_id = ? AND person_id = ? AND role IN ('owner', 'admin', 'approver') AND created_at <= ? AND (removed_at IS NULL OR removed_at > ?)`, a.user_id, cred.person_id, at, at)
  if (!member) return { why: 'the passkey that signed it does not belong to this account' }
  if (cred.created_at > at) return { why: 'the passkey was added after the time it is said to have signed' }
  if (cred.removed_at !== null && cred.removed_at <= at) return { why: 'the passkey had been removed when it signed' }
  if (cred.suspended_at !== null && cred.suspended_at <= at) return { why: 'the passkey was suspended when it signed' }
  if (cred.authority !== 'full') return { why: 'the passkey signs in only; it cannot approve' }
  // a passkey whose authority was restored after it signed could not approve when it signed (R12 restoration)
  // R3A-9: said truly in each case. Asked for before the signature: it could only sign in then. Asked for after: it had
  // approval authority when it signed, lost it later, and was given it back; either way what it signed before does not count
  const restored = db.get<{ requested_at: number }>(`SELECT requested_at FROM scheduled_changes WHERE kind = 'restore-authority' AND subject = ? AND applied_at IS NOT NULL AND applied_at > ? ORDER BY applied_at NULLS FIRST LIMIT 1`, cred.id, at)
  if (restored) return { why: restored.requested_at <= at ? 'the passkey could only sign in when it signed' : 'the passkey lost its approval authority after it signed, and what it signed before that does not count again now that it has it back' }
  const size = sizeOfDoc(a)
  if (cred.cool_off_until != null && cred.cool_off_until > at && size !== null && size > coolOffLimit(a, evidence)) return { why: 'the passkey was in its first 24 hours and this is above what a new passkey may approve' }
  return { cred }
}

/** The passkeys a recorded signature was made with (a vault's terms: one per device). */
const credentialsOf = (s: SignatureForProof): string[] => {
  const v = (s.evidence as { vault?: { credentialId?: unknown }[] } | null)?.vault
  return Array.isArray(v) ? [...new Set(v.map((e) => String(e.credentialId)))] : [s.credentialId]
}
/**
 * D-225 (R15 re-review R-1): why a signature that was good when it was given no longer counts, or null. Its passkey has since
 * been removed, or suspended (now, or at any time after it signed: a passkey allowed again after a suspension does not bring
 * back what it signed before), or can no longer approve. The words are the one plain reason the person is given.
 */
export function sinceSigned(db: Db, credentialIds: string[], at: number, workspaceId?: string, approvalId?: string): string | null {
  for (const id of credentialIds) {
    const c = db.get<{ removed_at: number | null; suspended_at: number | null; authority: string }>('SELECT removed_at, suspended_at, authority FROM webauthn_credentials WHERE id = ?', id)
    if (!c) return 'it was signed by a passkey that is no longer on record'
    if (c.removed_at !== null) return 'it was signed by a passkey that has since been removed'
    if (c.suspended_at !== null || db.get(`SELECT 1 FROM scheduled_changes WHERE kind = 'unsuspend-passkey' AND subject = ? AND applied_at IS NOT NULL AND applied_at > ?`, id, at)) return 'it was signed by a passkey that has since been suspended'
    if (c.authority !== 'full') return 'it was signed by a passkey that can no longer approve'
    // R3A-3: and by someone who may still approve for this workspace NOW (removal is the stronger case of lowering)
    const person = db.get<{ p: string }>('SELECT person_id p FROM webauthn_credentials WHERE id = ?', id)?.p
    if (workspaceId && person && person !== workspaceId && !db.get(`SELECT 1 FROM memberships WHERE workspace_id = ? AND person_id = ? AND removed_at IS NULL AND role IN ('owner', 'admin', 'approver')`, workspaceId, person)) return 'it was signed by a member who can no longer approve for this workspace'
    // R15-L4 (D-260): and WITHOUT A BREAK since they signed. Any removal, and any spell in a role that may not sign, after the
    // signature ends it for good; a later grant starts a new period (only what they sign from then on counts). A change between
    // signing roles (owner to approver, approver to admin) is no break. Read from the audit trail, which is append-only (schema
    // triggers audit_no_update, audit_no_delete) and so cannot be rewritten by the next grant: workspaces.ts writes member.remove
    // on every removal and member.narrow, with the new role, on every lowering (removeMember, changeRole, through narrowed)
    // AR5-1: "after" is decided by the audit trail's own order, which cannot tie: the removal's row against the row signApproval wrote
    // for this signature (approval.sign). A signature with no such row (one recorded before it, or written directly) falls back to
    // the clock, where a removal in the same millisecond counts as after: it ends the signature (fails closed)
    const signedSeq = workspaceId && person && approvalId ? db.get<{ id: number | null }>(`SELECT MIN(id) id FROM audit WHERE user_id = ? AND action = 'approval.sign' AND json_extract(detail_json, '$.approvalId') = ? AND json_extract(detail_json, '$.signer') = ?`, workspaceId, approvalId, person)?.id ?? null : null
    const after = signedSeq !== null ? 'id > ?' : 'ts >= ?'
    if (workspaceId && person && person !== workspaceId && db.get(`SELECT 1 FROM audit WHERE user_id = ? AND subject = ? AND ${after} AND (action = 'member.remove' OR (action = 'member.narrow' AND COALESCE(json_extract(detail_json, '$.role'), '') NOT IN ('owner', 'admin', 'approver')))`, workspaceId, person, signedSeq ?? at)) return 'it was signed by a member whose authority for this workspace was interrupted after they signed (removed, or lowered to a role that may not sign); a new grant does not bring back what they signed before'
  }
  return null
}

/** Why one recorded signature does not prove this approval, or null when it does. */
export function signatureProblem(db: Db, a: ApprovalForProof, s: SignatureForProof): string | null {
  if (s.signedAt < a.created_at || s.signedAt > a.expires_at) return 'it is dated outside the time the request was open'
  const ev = (s.evidence ?? {}) as { credentialId?: unknown; authenticatorData?: unknown; clientDataJSON?: unknown; signature?: unknown; vault?: unknown }
  // a vault's terms: one assertion per digest (two of one person's passkeys each, where the vault asks for two devices)
  if (Array.isArray(ev.vault)) {
    const digests = vaultDigests(a)
    if (!digests.length || !ev.vault.length) return 'it carries no assertion over the vault\'s terms'
    const req: { origin?: unknown; rpIdHash?: unknown } = vaultOf(db, a.user_id)?.request ?? {}
    const rpIdHash = hex(req.rpIdHash)
    if (typeof req.origin !== 'string' || !rpIdHash) return 'the vault it was signed for is not on record'
    for (const e of ev.vault as { item?: unknown; digest?: unknown; credentialId?: unknown; authenticatorData?: unknown; clientDataJSON?: unknown; signature?: unknown; publicKey?: { x?: unknown; y?: unknown } }[]) {
      const i = Number(e.item)
      if (!Number.isInteger(i) || digests[i] === undefined || digests[i] !== String(e.digest).toLowerCase()) return 'one of its assertions is over a digest the terms do not list'
      const c = credentialProblem(db, a, String(e.credentialId), s.personId, s.signedAt, s.evidence)
      if ('why' in c) return c.why
      const { x, y } = p256Coordinates(c.cred.public_key)
      if (typeof e.publicKey?.x !== 'string' || typeof e.publicKey?.y !== 'string' || BigInt(e.publicKey.x) !== BigInt(`0x${x}`) || BigInt(e.publicKey.y) !== BigInt(`0x${y}`)) return 'one of its assertions names another key than the passkey on record'
      const ad = hex(e.authenticatorData), sig = hex(e.signature)
      if (!ad || !sig || typeof e.clientDataJSON !== 'string') return 'one of its assertions is malformed'
      const why = assertionProblem(c.cred.public_key, { authenticatorData: ad, clientDataJSON: Buffer.from(e.clientDataJSON, 'utf8'), signature: sig }, { challenge: Buffer.from(digests[i]!.slice(2), 'hex'), origins: [req.origin], rpIdHash })
      if (why) return why
    }
    return null
  }
  if (typeof ev.credentialId === 'string' && ev.credentialId !== s.credentialId) return 'its assertion names another passkey than the one recorded'
  const c = credentialProblem(db, a, s.credentialId, s.personId, s.signedAt, s.evidence)
  if ('why' in c) return c.why
  const ad = b64u(ev.authenticatorData), cd = b64u(ev.clientDataJSON), sig = b64u(ev.signature)
  if (!ad || !cd || !sig) return 'no passkey assertion is on record for it'
  const rp = expectedRelyingParty(db)
  return assertionProblem(c.cred.public_key, { authenticatorData: ad, clientDataJSON: cd, signature: sig }, { challenge: approvalChallenge(a.id, a.doc_hash), origins: assertionOrigins(rp), rpIdHash: sha256(rp.id), previousRpIdHashes: previousRpIdHashes(rp) })
}

// ---------------------------------------------------------------------------------------------- the whole approval

export interface Proof { ok: boolean; detail: string }
const no = (why: string): Proof => ({ ok: false, detail: `The approval is not proven by a passkey: ${why}. Nothing is done on it; approve it again with your passkey.` })

/**
 * Whether this confirmed approval is proven by passkey signatures over its exact terms ((a) to (c), and the document's own
 * fingerprint). Every signature recorded must verify, and at least as many different people as the request needed must have
 * signed. An approval confirmed before signatures were recorded one per row is read from its own evidence (one signer).
 */
export function approvalProof(db: Db, a: ApprovalForProof): Proof {
  if (!a.confirmed_at) return no('it has not been confirmed')
  if (a.method === EXAMPLE_APPROVAL) return exampleApprovalProof(db, a)
  if (a.method !== 'passkey') return no(`it is recorded as confirmed by ${a.method === null ? 'nothing' : `"${a.method}"`}, and only a passkey approves`)
  if (sha256hex(a.document) !== a.doc_hash) return no('the stored terms do not match their fingerprint')
  // R17 DOCV (ADR-5 A1; review m7): integrity first, then purpose and version: a document of a version this build does not read proves nothing, whatever signed it
  const unread = approvalDocumentProblem(a.purpose, a.document)
  if (unread) return no(unread.replace(/\.$/, ''))
  // R17 EXCHANGE (ADR-5 A1): a format-3 document is judged by its own figures: made for this store's money mode, in this household's currency
  const elsewhere = format3StoreProblem(db, a, householdHome(db, a.user_id))
  if (elsewhere) return no(elsewhere)
  const rows = db.all<{ person_id: string; credential_id: string; evidence_json: string; signed_at: number }>('SELECT person_id, credential_id, evidence_json, signed_at FROM approval_signatures WHERE approval_id = ? ORDER BY signed_at', a.id)
  const sigs: SignatureForProof[] = rows.length
    ? rows.map((r) => ({ personId: r.person_id, credentialId: r.credential_id, evidence: parse<unknown>(r.evidence_json, {}), signedAt: r.signed_at }))
    : (() => { const ev = parse<{ credentialId?: unknown }>(a.evidence_json ?? '{}', {}); return [{ personId: null, credentialId: String(ev.credentialId ?? ''), evidence: ev, signedAt: a.confirmed_at! }] })()
  const people = new Set<string>()
  let stale: string | null = null
  for (const s of sigs) {
    if (s.signedAt > a.confirmed_at) return no('a signature is dated after the approval was confirmed')
    const why = signatureProblem(db, a, s)
    if (why) return no(why)
    // D-225: a signature counts only while its passkey can still approve (not removed, not suspended since it signed); a
    // signature that was good when given but whose passkey has since lost that does not count, and never counts again
    const gone = sinceSigned(db, credentialsOf(s), s.signedAt, a.user_id, a.id)
    if (gone) { stale ??= gone; continue }
    people.add(s.personId ?? db.get<{ p: string }>('SELECT person_id p FROM webauthn_credentials WHERE id = ?', s.credentialId)!.p)
  }
  if (people.size < Math.max(1, a.required_signers)) return no(stale ?? `it needed ${a.required_signers} people's signatures and has ${people.size}`)
  return { ok: true, detail: `Signed with a passkey over these exact terms (${a.doc_hash.slice(0, 12)}…)` }
}

/**
 * R17 H-DEMO3: the example household's own approval, the one way an approval counts without a passkey, and only here. An example is
 * an account of its own kind ('example', written only by server/example-account.ts when it opens one, on paper money), with no
 * passkey, password or address, isolated from every other account and ended after two hours. So that a visitor can see a payment
 * made and a rule signed in it, its approval is its one tap, recorded as method 'example' (never 'passkey'). It proves the
 * approval only while ALL of these hold on what is stored, read on every call as the passkey proof is:
 *   the approval's household is an example account (users.kind), and that same account confirmed it; the example has not ended
 *   (no erasure) and is not stopped (no stop_at: ended while money was in flight, or stopped by its visitor); this store holds paper money (storeMode); the purpose is a payment or order ('action') or a rule's version
 *   ('program-version'); one signer; the stored terms match their fingerprint and are a version this build reads; and no passkey
 *   signature row claims it. Every other account kind, every other money mode, every other purpose: proves nothing.
 */
export const EXAMPLE_APPROVAL = 'example'
const EXAMPLE_PURPOSES: readonly string[] = ['action', 'program-version']
function exampleApprovalProof(db: Db, a: ApprovalForProof): Proof {
  const who = db.get<{ kind: string; erased: number; stopped: number }>('SELECT u.kind, EXISTS (SELECT 1 FROM erasures e WHERE e.person_id = u.id) erased, u.stop_at IS NOT NULL stopped FROM users u WHERE u.id = ?', a.user_id)
  if (who?.kind !== 'example') return no('it is recorded as approved the way only the example household approves, and this is not the example household; only a passkey approves here')
  if (who.erased) return no('it was approved in an example household that has ended')
  // R17 H-SECFIX (SEC-I Major 2): an example that has been ended (waiting for money in flight before its erasure) or stopped approves nothing: what it queued does not run
  if (who.stopped) return no('it was approved in an example household that has ended or been stopped')
  if (storeMode(db) !== 'paper') return no('an example household\'s approval counts only where QED holds paper money')
  if (!EXAMPLE_PURPOSES.includes(a.purpose)) return no('an example household approves only its payments, orders and rules')
  if (a.required_signers > 1) return no(`it needed ${a.required_signers} people's signatures`)
  if (sha256hex(a.document) !== a.doc_hash) return no('the stored terms do not match their fingerprint')
  const unread = approvalDocumentProblem(a.purpose, a.document)
  if (unread) return no(unread.replace(/\.$/, ''))
  const elsewhere = format3StoreProblem(db, a, householdHome(db, a.user_id))
  if (elsewhere) return no(elsewhere)
  const ev = parse<{ example?: unknown; personId?: unknown }>(a.evidence_json ?? '{}', {})
  if (ev.example !== true || ev.personId !== a.user_id) return no('it is not recorded as approved by the example household itself')
  if (db.get('SELECT 1 FROM approval_signatures WHERE approval_id = ?', a.id)) return no('a passkey signature is recorded on an example\'s approval')
  return { ok: true, detail: `Approved in the example household, on paper money, without a passkey: the example's own approval over these exact terms (${a.doc_hash.slice(0, 12)}…)` }
}

/** The same, for an approval read by id (null when there is none for this account). */
export function approvalProofById(db: Db, userId: string, approvalId: string): Proof {
  const a = db.get<ApprovalForProof>('SELECT * FROM approvals WHERE id = ? AND user_id = ?', approvalId, userId)
  return a ? approvalProof(db, a) : no('it does not exist for this account')
}

/**
 * (d) for an owner's order or payment: the action the engine is about to send is the one the approved document describes,
 * kind, venue and parameters, read from the document whose fingerprint was signed (not from the action's own row).
 */
export function actionMatchesDocument(document: string, act: { kind: string; venue: string; params: unknown; economic_id: string }): boolean {
  const r = tryReadDocument<{ economicId?: unknown; action?: { kind?: unknown; venue?: unknown; params?: unknown } }>('action', document) // R17 DOCV: not a version this build reads matches nothing
  if ('problem' in r) return false
  const doc = r.doc
  return doc.economicId === act.economic_id && doc.action?.kind === act.kind && doc.action?.venue === act.venue && canonical(doc.action?.params ?? null) === canonical(act.params)
}

/**
 * A standing instruction's authority: the version in force was put in force by an approval proven by a passkey, given for
 * exactly that version, whose document is that version's, and whose document states the very limits and parameters the
 * engine reads (authority_json, params_json). An instruction whose approval does not verify does not run.
 */
export function programAuthorityProof(db: Db, userId: string, programId: string, version: number): Proof {
  const v = db.get<{ document: string; approval_id: string | null; authority_json: string; params_json: string }>('SELECT document, approval_id, authority_json, params_json FROM program_versions WHERE program_id = ? AND version = ?', programId, version)
  if (!v) return no('the signed version is missing')
  if (!v.approval_id) return no('no approval is recorded for the version in force')
  const a = db.get<ApprovalForProof>('SELECT * FROM approvals WHERE id = ? AND user_id = ?', v.approval_id, userId)
  if (!a) return no('the approval recorded for the version in force does not exist for this account')
  if (a.subject !== `program:${programId}@${version}`) return no('the approval recorded was given for something else')
  if (a.doc_hash !== sha256hex(v.document)) return no('the version in force is not the document that was approved')
  const read = tryReadDocument<{ authority?: unknown; params?: unknown }>('instruction', v.document) // R17 DOCV
  if ('problem' in read) return no(read.problem.replace(/\.$/, ''))
  const doc = read.doc
  // R17 EXCHANGE (review M2): the stored limits are read through the one door: a version this build does not read proves nothing
  const stored = tryReadAuthority(v.authority_json)
  if ('problem' in stored) return no(stored.problem.replace(/\.$/, ''))
  if (canonical(doc.authority ?? null) !== canonical(stored) || canonical(doc.params ?? null) !== canonical(parse<unknown>(v.params_json, null))) return no('the limits on record differ from those in the approved document')
  return approvalProof(db, a)
}

/**
 * A commerce mandate in force (server/commerce.ts activateMandate): it was put in force by an approval proven by a passkey,
 * whose document states the very limits and services the purchase checks read from the mandate's row.
 */
export function mandateAuthorityProof(db: Db, userId: string, m: { approvalId: string; docHash: string; perPurchase: number; perMonth: number; services: string[] }): Proof {
  const a = db.get<ApprovalForProof>('SELECT * FROM approvals WHERE id = ? AND user_id = ?', m.approvalId, userId)
  if (!a) return no('the approval recorded for the mandate in force does not exist for this account')
  if (a.purpose !== 'commerce-mandate') return no('the approval recorded was given for something else')
  const read = tryReadApprovalDocument<{ economicId?: unknown; terms?: { perPurchase?: unknown; perMonth?: unknown; services?: unknown } }>(a) // R17 DOCV: integrity, purpose, version
  if ('problem' in read) return no(read.problem.replace(/\.$/, ''))
  const doc = read.doc
  if (a.subject !== `commerce-mandate:${String(doc.economicId)}` || a.doc_hash !== m.docHash) return no('the approval recorded was given for something else')
  if (doc.terms?.perPurchase !== m.perPurchase || doc.terms?.perMonth !== m.perMonth || canonical(doc.terms?.services ?? null) !== canonical(m.services)) return no('the limits on record differ from those in the approved document')
  return approvalProof(db, a)
}
