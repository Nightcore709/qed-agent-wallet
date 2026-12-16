/**
 * ADR-6 decision 8 with amendment A1: an installation's signing keys, ONE KEY FOR ONE PURPOSE without exception, and EACH
 * HALF OF A COMPOSITE KEY UNDER A KEY REFERENCE OF ITS OWN, signed through a custodian (the custody port of the CUSTODY
 * lane, `server/ports/key-custody.ts` and its router), so that the two halves can be held in two places:
 *
 *   qed/stamp/v1              signer/stamp/ml-dsa-65, signer/stamp/ed25519
 *   qed/checkpoint/v1         signer/checkpoint/ml-dsa-65, signer/checkpoint/ed25519                  (hourly)
 *   qed/checkpoint-daily/v1   signer/checkpoint-daily/ml-dsa-65, signer/checkpoint-daily/ed25519,
 *                             and signer/checkpoint-daily/slh-dsa-sha2-192s beside them (decision 7)
 *   The owner's two keys (release lists; key statements: A1) are made by the owner's ceremony and kept by the owner.
 *
 * The custodian this file provides keeps each half in a file of its own in the signing folder (QED_SIGNING_DIR, default
 * `signing` beside the key folder: the container's /data/signing, mode 700, the supervisor's user): PKCS #8 inside a
 * format-2 envelope (suite 2) under the key-encryption key, bound to the signing purpose and the key reference. The files
 * belong to no keyring and are in no backup, archive or off-site copy. The custody router may hold any composite half
 * elsewhere (a hardware module, a key service); the SLH-DSA key stays here, since the port lists no SLH-DSA algorithm.
 * The custodian here refuses to sign for any purpose but its key's: a composite half signs only an RFC 10073 M' whose
 * context is that purpose, and the SLH-DSA key only with that purpose as its context.
 *
 * The custody port as built signs ML-DSA with an EMPTY context, and RFC 10073 needs the composite's label as the ML-DSA
 * half's context: until the port carries a context, a half routed there fails compositeSignVia's check and nothing is
 * signed (server/pq.ts). The custodian here takes `contextHex`, which the port can adopt as it is.
 *
 * What vouches for a verifying key is never its place (decision 8): only the owner's key-statement key's signature over
 * its statement (A1: `qed/key/v1`, the composite with SLH-DSA beside it), or, until the owner has made that key, its
 * fingerprint equal to one the owner kept. The key-encryption key keeps the private halves secret at rest and does
 * nothing else for them: it signs nothing and vouches for nothing.
 */
import { createHash, randomBytes, type KeyObject } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { assertPrivate, ensurePrivateFolder, replacePrivateFile } from './keys.ts'
import {
  COMPOSITE, COMPOSITE_ID, COMPOSITE_PREFIX, compositeKeyId, compositeMessageContext, compositeSignVia, compositeVerify, HALF, halfFromPkcs8, halfPkcs8, halfPublic, halfSign,
  HALF_NAMES, isHalfAlgorithm, newHalfKey, openUnderKek, PqError, sealUnderKek, SIGNATURE_PURPOSES, SLH_ID, slhKeyId, verifyRecord,
  type HalfAlgorithm, type HalfSigner, type RecordSignatures, type SignaturePurpose,
} from './pq.ts'

export type Env = Record<string, string | undefined>
const set = (v: string | undefined): v is string => v !== undefined && v !== ''
/**
 * The signing folder: QED_SIGNING_DIR; else `signing` beside the key folder (QED_KEY_DIR); else `<data>/signing`
 * (QED_DATA_DIR, the container's volume, where the key folder is `<data>/keys`); else ~/.qed/signing.
 */
export function signingDir(env: Env = process.env): string { return besideKeys(env, 'QED_SIGNING_DIR', 'signing') }
/** A folder of its own beside the key folder, found the same way as the signing folder. */
export function besideKeys(env: Env, setting: string, name: string): string {
  if (set(env[setting])) return resolve(env[setting]!)
  if (set(env.QED_KEY_DIR)) return join(dirname(resolve(env.QED_KEY_DIR)), name)
  if (set(env.QED_DATA_DIR)) return join(resolve(env.QED_DATA_DIR), name)
  return join(set(env.HOME) ? env.HOME : homedir(), '.qed', name)
}

// ---------------------------------------------------------------------------------------------- the keys, by reference
type Role = 'stamp' | 'checkpoint' | 'checkpoint-daily'
const ROLE: Readonly<Record<Role, SignaturePurpose>> = { stamp: 'qed/stamp/v1', checkpoint: 'qed/checkpoint/v1', 'checkpoint-daily': 'qed/checkpoint-daily/v1' }
export const keyRef = (role: Role, alg: HalfAlgorithm): string => `signer/${role}/${alg}`
const roleOf = (purpose: SignaturePurpose): Role => {
  const r = (Object.keys(ROLE) as Role[]).find((k) => ROLE[k] === purpose)
  if (!r) throw new PqError('pq_purpose', `"${purpose}" is not a purpose an installation signs for`)
  return r
}
/** Every key an installation keeps: one per half, one purpose each (A1). */
export const INSTALLATION_KEYS: readonly { purpose: SignaturePurpose; keyRef: string; algorithm: HalfAlgorithm }[] = [
  ...(['stamp', 'checkpoint', 'checkpoint-daily'] as const).flatMap((r) => [HALF_NAMES.mldsa, HALF_NAMES.ed25519].map((alg) => ({ purpose: ROLE[r], keyRef: keyRef(r, alg), algorithm: alg }))),
  { purpose: 'qed/checkpoint-daily/v1', keyRef: keyRef('checkpoint-daily', HALF_NAMES.slh), algorithm: HALF_NAMES.slh },
]
const keyOf = (ref: string): { purpose: SignaturePurpose; keyRef: string; algorithm: HalfAlgorithm } => {
  const k = INSTALLATION_KEYS.find((x) => x.keyRef === ref)
  if (!k) throw new PqError('pq_key', `"${String(ref).slice(0, 60)}" is not a key reference of this installation`)
  return k
}
const fileOf = (ref: string): string => `${ref.replaceAll('/', '.')}.qedkey`

/**
 * What the custody port offers (server/ports/key-custody.ts on claude/r17-custody: the router satisfies it), plus the
 * context RFC 10073's ML-DSA half needs (`contextHex`), which the port does not carry yet.
 */
export interface HalfCustody {
  publicKey(keyRef: string): Promise<{ readonly keyRef: string; readonly algorithm: string; readonly publicKeyHex: string }>
  sign(req: { readonly keyRef: string; readonly messageHex: string; readonly idempotencyKey: string; readonly contextHex?: string }): Promise<{ readonly signatureHex: string }>
}

/** The custodian of this installation's sealed half files. */
export class SealedHalfCustodian implements HalfCustody {
  private readonly dir: string
  private readonly kek: KeyObject | Buffer
  constructor(dir: string, kek: KeyObject | Buffer) { this.dir = dir; this.kek = kek }
  /** Makes the key of a reference if it has none; returns whether it made one. */
  ensure(ref: string): boolean {
    const k = keyOf(ref)
    ensurePrivateFolder(this.dir, 'The signing folder')
    const p = join(this.dir, fileOf(ref))
    if (existsSync(p)) return false
    const priv = newHalfKey(k.algorithm)
    const der = halfPkcs8(priv)
    const plain = Buffer.from(JSON.stringify({ format: 'qed-signing-half/1', keyRef: ref, algorithm: k.algorithm, purpose: k.purpose, pkcs8: der.toString('base64'), publicKey: halfPublic(k.algorithm, priv).toString('base64') }), 'utf8')
    try { replacePrivateFile(p, sealUnderKek(this.kek, SIGNATURE_PURPOSES.get(k.purpose)!.keyFile!, ref, plain)) } finally { plain.fill(0); der.fill(0) }
    return true
  }
  private open(ref: string): { key: KeyObject; publicKey: Buffer; algorithm: HalfAlgorithm; purpose: SignaturePurpose } {
    const k = keyOf(ref)
    const p = join(this.dir, fileOf(ref))
    if (!existsSync(p)) throw new PqError('pq_key', `no key for ${ref} in ${this.dir}`)
    assertPrivate(p, 'file', `The key of ${ref}`)
    const plain = openUnderKek(this.kek, readFileSync(p), SIGNATURE_PURPOSES.get(k.purpose)!.keyFile!)
    let j: Record<string, unknown>
    try { j = JSON.parse(plain.toString('utf8')) as Record<string, unknown> } catch { throw new PqError('pq_key', `the file of ${ref} holds no key`) } finally { plain.fill(0) }
    if (j.format !== 'qed-signing-half/1' || j.keyRef !== ref || j.algorithm !== k.algorithm || j.purpose !== k.purpose || typeof j.pkcs8 !== 'string' || typeof j.publicKey !== 'string') throw new PqError('pq_key', `the file of ${ref} is not that key`)
    const key = halfFromPkcs8(k.algorithm, Buffer.from(j.pkcs8, 'base64'))
    const publicKey = halfPublic(k.algorithm, key)
    if (!publicKey.equals(Buffer.from(j.publicKey, 'base64'))) throw new PqError('pq_key', `the file of ${ref}: its public half does not match its key`)
    return { key, publicKey, algorithm: k.algorithm, purpose: k.purpose }
  }
  /** A4: the same key sealed again under a new key-encryption key (a routine change; never for an exposed key, which is retired). */
  resealUnder(ref: string, next: KeyObject | Buffer): void {
    const o = this.open(ref), der = halfPkcs8(o.key)
    const plain = Buffer.from(JSON.stringify({ format: 'qed-signing-half/1', keyRef: ref, algorithm: o.algorithm, purpose: o.purpose, pkcs8: der.toString('base64'), publicKey: o.publicKey.toString('base64') }), 'utf8')
    try { replacePrivateFile(join(this.dir, fileOf(ref)), sealUnderKek(next, SIGNATURE_PURPOSES.get(o.purpose)!.keyFile!, ref, plain)) } finally { plain.fill(0); der.fill(0) }
  }
  async publicKey(ref: string): Promise<{ keyRef: string; algorithm: HalfAlgorithm; publicKeyHex: string }> {
    const o = this.open(ref)
    return { keyRef: ref, algorithm: o.algorithm, publicKeyHex: o.publicKey.toString('hex') }
  }
  /** Signs for its key's purpose only: a composite half an M' whose context is that purpose; SLH-DSA with that purpose as its context. */
  async sign(req: { keyRef: string; messageHex: string; idempotencyKey: string; contextHex?: string }): Promise<{ signatureHex: string }> {
    const o = this.open(req.keyRef)
    const message = Buffer.from(req.messageHex, 'hex'), context = req.contextHex ? Buffer.from(req.contextHex, 'hex') : null
    if (o.algorithm === HALF_NAMES.slh) { if (context?.toString('latin1') !== o.purpose) throw new PqError('pq_purpose', `${req.keyRef} signs with "${o.purpose}" as its context and nothing else`) }
    else if (compositeMessageContext(message) !== o.purpose) throw new PqError('pq_purpose', `${req.keyRef} signs only RFC 10073 messages for "${o.purpose}" (one key, one purpose)`)
    return { signatureHex: halfSign(o.algorithm, o.key, message, context).toString('hex') }
  }
}

/**
 * The custodian each half is signed through. By default every half is in the sealed custodian (the owner's gate list, row
 * 3: both halves in one sealed folder on the host). Given another custodian for the Ed25519 halves (the CUSTODY lane's
 * router, holding them in a hardware module or a key service), those go there and the ML-DSA halves stay sealed here, so a
 * forger needs both places. The ML-DSA halves cannot go through the router as built: it signs and verifies ML-DSA with an
 * EMPTY context, and RFC 10073's ML-DSA half has the label as its context, so the router refuses a right signature and
 * would pass a wrong one (which compositeSignVia then refuses). The SLH-DSA key stays here: the port lists no SLH-DSA.
 */
export function installationCustody(sealed: SealedHalfCustodian, o: { ed25519?: HalfCustody } = {}): HalfCustody {
  const far = o.ed25519
  if (!far) return sealed
  const pick = (ref: string): HalfCustody => (keyOf(ref).algorithm === HALF_NAMES.ed25519 ? far : sealed)
  return { publicKey: (ref) => pick(ref).publicKey(ref), sign: (req) => pick(req.keyRef).sign(req) }
}
/** The custody router's prefix for the `signer` purpose (its pins.ts): the fixed start of every M' (RFC 10073). */
export const SIGNER_PREFIX: Uint8Array = Uint8Array.from(COMPOSITE_PREFIX)
/**
 * The custody router's pins for the composite halves: each half's public key as the statement in force states it (what
 * the owner's fingerprint or key-statement key vouches for), never a custodian's own answer.
 */
export function pinnedHalves(dir: string): { keyRef: string; algorithm: HalfAlgorithm; publicKeyHex: string }[] {
  const all = readStatements(dir), out: { keyRef: string; algorithm: HalfAlgorithm; publicKeyHex: string }[] = []
  for (const r of ['stamp', 'checkpoint', 'checkpoint-daily'] as const) {
    const st = currentStatement(all, ROLE[r], 'composite')
    if (!st) continue
    const pub = Buffer.from(st.publicKey, 'base64')
    out.push({ keyRef: keyRef(r, HALF_NAMES.mldsa), algorithm: HALF_NAMES.mldsa, publicKeyHex: pub.subarray(0, HALF[HALF_NAMES.mldsa].publicKey).toString('hex') })
    out.push({ keyRef: keyRef(r, HALF_NAMES.ed25519), algorithm: HALF_NAMES.ed25519, publicKeyHex: pub.subarray(HALF[HALF_NAMES.mldsa].publicKey).toString('hex') })
  }
  return out
}

/** A half's signer through any custodian with the port's shape. */
export function halfSigner(custody: HalfCustody, ref: string): HalfSigner {
  return async (message, context) => {
    const idempotencyKey = `pq.${createHash('sha256').update(ref).update('\0').update(message).update('\0').update(context ?? Buffer.alloc(0)).digest('hex').slice(0, 40)}`
    const r = await custody.sign({ keyRef: ref, messageHex: message.toString('hex'), idempotencyKey, ...(context && context.length ? { contextHex: context.toString('hex') } : {}) })
    return Buffer.from(r.signatureHex, 'hex')
  }
}
async function publicOf(custody: HalfCustody, ref: string): Promise<Buffer> {
  const k = await custody.publicKey(ref), want = keyOf(ref).algorithm
  if (k.algorithm !== want || !isHalfAlgorithm(k.algorithm)) throw new PqError('pq_key', `${ref} is held as ${k.algorithm}, not ${want}`)
  const raw = Buffer.from(k.publicKeyHex, 'hex')
  if (raw.length !== HALF[want].publicKey) throw new PqError('pq_length', `${ref}'s public key is ${raw.length} bytes, not ${HALF[want].publicKey}`)
  return raw
}

// ---------------------------------------------------------------------------------------------- the installation
export interface Installation { format: 'qed-installation/1'; id: string; mode: string; createdAt: string }
const INSTALLATION_FILE = 'installation.json'
const ID_RE = /^inst_[0-9a-f]{16}$/
export function readInstallation(dir: string): Installation | null {
  const p = join(dir, INSTALLATION_FILE)
  if (!existsSync(p)) return null
  const j = JSON.parse(readFileSync(p, 'utf8')) as Partial<Installation>
  if (j.format !== 'qed-installation/1' || typeof j.id !== 'string' || !ID_RE.test(j.id) || typeof j.mode !== 'string' || typeof j.createdAt !== 'string') throw new PqError('pq_key', `${p} is not an installation record`)
  return j as Installation
}
/** The installation's id, made once at its first start (ADR-1 decision 6: one installation, one mode, for life). */
export function makeInstallation(dir: string, mode: string, now: Date = new Date()): Installation {
  ensurePrivateFolder(dir, 'The signing folder')
  const have = readInstallation(dir)
  if (have) { if (have.mode !== mode) throw new PqError('pq_key', `this installation (${have.id}) was made for the ${have.mode} money mode and this start is ${mode}: one installation, one mode, for life`); return have }
  const inst: Installation = { format: 'qed-installation/1', id: `inst_${randomBytes(8).toString('hex')}`, mode, createdAt: now.toISOString() }
  replacePrivateFile(join(dir, INSTALLATION_FILE), Buffer.from(`${JSON.stringify(inst)}\n`, 'utf8'))
  return inst
}
/**
 * A restore on a new host keeps the installation the copy came from: its id and mode, from a checkpoint set that was
 * checked. An installation that exists already is kept, and one of another id is refused.
 */
export function adoptInstallation(dir: string, id: string, mode: string, now: Date = new Date()): Installation {
  ensurePrivateFolder(dir, 'The signing folder')
  const have = readInstallation(dir)
  if (have) { if (have.id !== id) throw new PqError('pq_installation', `this host is installation ${have.id}, and the copy is of ${id}`); return have }
  if (!ID_RE.test(id)) throw new PqError('pq_installation', 'the copy names no installation id')
  const inst: Installation = { format: 'qed-installation/1', id, mode, createdAt: now.toISOString() }
  replacePrivateFile(join(dir, INSTALLATION_FILE), Buffer.from(`${JSON.stringify(inst)}\n`, 'utf8'))
  return inst
}

// ---------------------------------------------------------------------------------------------- key statements
export interface KeyStatement {
  format: 'qed-key-statement/1'
  installation: string; mode: string; purpose: SignaturePurpose; algorithm: string; keyId: string
  /** The raw public key (RFC 10073's serialisation for a composite; 48 bytes for SLH-DSA-SHA2-192s), base64. */
  publicKey: string
  from: string; sequence: number; replaces: string | null; reason: string
}
/** The bytes a statement's fingerprint and its signature cover: its fields in a fixed order. */
export const statementBytes = (s: KeyStatement): Buffer => Buffer.from(JSON.stringify(['qed-key-statement/1', s.installation, s.mode, s.purpose, s.algorithm, s.keyId, s.publicKey, s.from, s.sequence, s.replaces, s.reason]), 'utf8')
export const statementFingerprint = (s: KeyStatement): string => createHash('sha256').update(statementBytes(s)).digest('hex')
const STATEMENTS_FILE = 'statements.json'
export function readStatements(dir: string): KeyStatement[] {
  const p = join(dir, STATEMENTS_FILE)
  if (!existsSync(p)) return []
  const j = JSON.parse(readFileSync(p, 'utf8')) as { format?: unknown; statements?: unknown }
  if (j.format !== 'qed-key-statements/1' || !Array.isArray(j.statements)) throw new PqError('pq_key', `${p} is not a log of key statements`)
  return j.statements as KeyStatement[]
}
/** The statement in force for one purpose and kind: the newest, which no later statement replaces. */
export function currentStatement(statements: readonly KeyStatement[], purpose: SignaturePurpose, kind: 'composite' | 'slh'): KeyStatement | null {
  const algorithm = kind === 'composite' ? COMPOSITE_ID : SLH_ID
  const replaced = new Set(statements.map((s) => s.replaces).filter((x): x is string => x !== null))
  const mine = statements.filter((s) => s.purpose === purpose && s.algorithm === algorithm && !replaced.has(statementFingerprint(s)))
  return mine.length ? mine.reduce((a, b) => (b.sequence > a.sequence ? b : a)) : null
}

// ---------------------------------------------------------------------------------------------- making the keys
/**
 * Makes, in the sealed custodian, every half that is routed to it and missing (the SLH-DSA key always); then states every
 * key whose public key has no statement in force (a new key, or a half its custodian replaced), naming the statement it
 * replaces. Returns the statements made now: the operator shows their fingerprints, for the owner to keep.
 */
export async function ensureSigningKeys(dir: string, sealed: SealedHalfCustodian, inst: Installation, o: { custody?: HalfCustody; now?: Date; reason?: string } = {}): Promise<KeyStatement[]> {
  ensurePrivateFolder(dir, 'The signing folder')
  const custody = o.custody ?? sealed
  for (const k of INSTALLATION_KEYS) if (custody === sealed || k.algorithm === HALF_NAMES.slh) sealed.ensure(k.keyRef)
  const all = readStatements(dir), made: KeyStatement[] = []
  const state = (purpose: SignaturePurpose, kind: 'composite' | 'slh', publicKey: Buffer, keyId: string): void => {
    const cur = currentStatement([...all, ...made], purpose, kind)
    if (cur && cur.publicKey === publicKey.toString('base64')) return
    made.push({ format: 'qed-key-statement/1', installation: inst.id, mode: inst.mode, purpose, algorithm: kind === 'composite' ? COMPOSITE_ID : SLH_ID, keyId, publicKey: publicKey.toString('base64'), from: (o.now ?? new Date()).toISOString(), sequence: all.length + made.length + 1, replaces: cur ? statementFingerprint(cur) : null, reason: o.reason ?? (cur ? 'a half of this key was replaced in its custodian' : 'made at the installation\'s start') })
  }
  for (const r of ['stamp', 'checkpoint', 'checkpoint-daily'] as const) {
    const pub = Buffer.concat([await publicOf(custody, keyRef(r, HALF_NAMES.mldsa)), await publicOf(custody, keyRef(r, HALF_NAMES.ed25519))])
    state(ROLE[r], 'composite', pub, compositeKeyId(ROLE[r], pub))
  }
  const slh = await publicOf(sealed, keyRef('checkpoint-daily', HALF_NAMES.slh))
  state('qed/checkpoint-daily/v1', 'slh', slh, slhKeyId('qed/checkpoint-daily/v1', slh))
  if (made.length) replacePrivateFile(join(dir, STATEMENTS_FILE), Buffer.from(`${JSON.stringify({ format: 'qed-key-statements/1', statements: [...all, ...made] }, null, 1)}\n`, 'utf8'))
  return made
}

// ---------------------------------------------------------------------------------------------- signing for a purpose
export interface PurposeSigner {
  purpose: SignaturePurpose
  composite: { keyId: string; publicKey: Buffer }
  slh: { keyId: string; publicKey: Buffer } | null
  statements: KeyStatement[]
  /** The record's signatures for this purpose: the composite through its two halves' custodians, SLH-DSA beside it where the purpose says. */
  sign(message: Buffer): Promise<RecordSignatures>
}
/**
 * The signer of one purpose: its halves' public keys read through their custodians and checked against the statements in
 * force (a half whose key is not the stated one is refused), and every signature checked before it is returned.
 */
export async function purposeSigner(dir: string, purpose: SignaturePurpose, sealed: SealedHalfCustodian, custody: HalfCustody = sealed): Promise<PurposeSigner> {
  assertPrivate(dir, 'folder', 'The signing folder')
  const role = roleOf(purpose), all = readStatements(dir)
  const c = currentStatement(all, purpose, 'composite')
  const pub = Buffer.concat([await publicOf(custody, keyRef(role, HALF_NAMES.mldsa)), await publicOf(custody, keyRef(role, HALF_NAMES.ed25519))])
  if (!c || c.publicKey !== pub.toString('base64')) throw new PqError('pq_key', `the composite key for "${purpose}" is not the one its statement names (${c?.keyId ?? 'no statement'})`)
  const needSlh = SIGNATURE_PURPOSES.get(purpose)!.slh
  let slh: PurposeSigner['slh'] = null
  const statements = [c]
  if (needSlh) {
    const s = currentStatement(all, purpose, 'slh')
    const spub = await publicOf(sealed, keyRef(role, HALF_NAMES.slh))
    if (!s || s.publicKey !== spub.toString('base64')) throw new PqError('pq_key', `the SLH-DSA key for "${purpose}" is not the one its statement names`)
    slh = { keyId: s.keyId, publicKey: spub }
    statements.push(s)
  }
  const halves = { mldsa: halfSigner(custody, keyRef(role, HALF_NAMES.mldsa)), ed25519: halfSigner(custody, keyRef(role, HALF_NAMES.ed25519)) }
  const slhSigner = needSlh ? halfSigner(sealed, keyRef(role, HALF_NAMES.slh)) : null
  return {
    purpose, composite: { keyId: c.keyId, publicKey: pub }, slh, statements,
    async sign(message) {
      const composite = await compositeSignVia(halves, pub, message, purpose)
      const s = slhSigner ? await slhSigner(message, Buffer.from(purpose, 'ascii')) : null
      const sigs = { composite, slh: s }
      if (!verifyRecord({ composite: pub, slh: slh?.publicKey ?? null }, message, sigs, purpose)) throw new PqError('pq_signature', `the signatures for "${purpose}" do not verify`)
      return sigs
    },
  }
}
/** The files of the signing folder sealed under the key-encryption key (A4: re-wrapped in one step with the keyrings). */
export const sealedKeyFiles = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith('.qedkey')).sort().map((n) => join(dir, n)) : [])

// ---------------------------------------------------------------------------------------------- what vouches for a key
export interface Ground {
  /** Fingerprints the owner kept (from the installation's birth and each key change), until a key-statement key exists. */
  ownerFingerprints?: readonly string[]
  /** The owner's key-statement key (A1) and its signatures over this statement. */
  keyStatementKey?: { composite: Buffer; slh: Buffer }
  signatures?: RecordSignatures
}
/** Is this statement vouched for? Only on the two grounds of decision 8; its place, or a key it replaces, never count. */
export function vouched(st: KeyStatement, g: Ground): { ok: true; by: 'key-statement key' | 'owner fingerprint' } | { ok: false; why: string } {
  if (g.keyStatementKey && g.signatures) {
    try { if (verifyRecord(g.keyStatementKey, statementBytes(st), g.signatures, 'qed/key/v1')) return { ok: true, by: 'key-statement key' } } catch (e) { return { ok: false, why: `the key-statement key's signature does not hold: ${(e as Error).message}` } }
    return { ok: false, why: 'the key-statement key\'s signature over this statement does not verify' }
  }
  if (g.ownerFingerprints?.includes(statementFingerprint(st))) return { ok: true, by: 'owner fingerprint' }
  return { ok: false, why: 'nothing vouches for this key: no signature by the owner\'s key-statement key and no fingerprint the owner kept matches it' }
}

// ---------------------------------------------------------------------------------------------- the stamp's signing suite
/**
 * The suite for the money mode's ONE signing interface (server/stamp.ts on claude/r17-mode: `{ id, sign, verify }`): the
 * composite of decision 6 for `qed/stamp/v1` only, its id naming the algorithm and the key, so that a stamp made under
 * another key is refused by the interface's own check. Signing goes through the halves' custodians and is therefore
 * ASYNCHRONOUS, where the interface's `sign` is synchronous: the interface needs `sign` to return a promise (said in the
 * report). Verifying is synchronous, from the statement alone.
 */
export interface StampSuite { id: string; sign(message: Uint8Array): Promise<Uint8Array>; verify(message: Uint8Array, signature: Uint8Array): boolean }
export function stampSuite(signer: Pick<PurposeSigner, 'purpose' | 'composite' | 'sign'>): StampSuite {
  if (signer.purpose !== 'qed/stamp/v1') throw new PqError('pq_purpose', `a signer for "${signer.purpose}" is not for stamps`)
  return {
    id: `qed-stamp/${COMPOSITE_ID}/${signer.composite.keyId}`,
    sign: async (m) => (await signer.sign(Buffer.from(m))).composite,
    verify: (m, s) => { try { return compositeVerify(signer.composite.publicKey, Buffer.from(m), Buffer.from(s), 'qed/stamp/v1') } catch { return false } },
  }
}
/** The verifying side, from a stamp key's statement (vouched for first: see `vouched`): it cannot sign. */
export function stampSuiteFromStatement(st: KeyStatement): StampSuite {
  if (st.purpose !== 'qed/stamp/v1' || st.algorithm !== COMPOSITE_ID) throw new PqError('pq_purpose', `statement ${st.keyId} is not a stamp key's`)
  const publicKey = Buffer.from(st.publicKey, 'base64')
  if (publicKey.length !== COMPOSITE.publicKey) throw new PqError('pq_length', `statement ${st.keyId} holds no composite public key`)
  return stampSuite({ purpose: 'qed/stamp/v1', composite: { keyId: st.keyId, publicKey }, sign: async () => { throw new PqError('pq_key', `statement ${st.keyId} is a public key only; it cannot sign`) } })
}
