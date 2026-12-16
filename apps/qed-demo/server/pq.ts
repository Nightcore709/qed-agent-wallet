/**
 * ADR-6 (accepted 10 Dec 2026 with amendments A1 to A9): the ONE module that builds QED's post-quantum hybrids. Every
 * primitive comes from node:crypto (OpenSSL 3.5); no dependency is added (decision 17). Nothing outside this file may use
 * ML-KEM, ML-DSA or SLH-DSA, or use P-384 or Ed25519 as a half of a hybrid: server/crypto-algorithms.r17-pq.test.ts holds
 * that rule (decision 16).
 *
 *   Key establishment (decisions 1 and 4): `id-MLKEM1024-ECDH-P384-SHA3-256` of Composite ML-KEM draft 24. ML-KEM-1024
 *     beside an ephemeral ECDH on P-384; the shared secret is SHA3-256(mlkemSS || tradSS || tradCT || tradPK || label).
 *     Against an attacker with a large quantum computer it rests on ML-KEM-1024 alone; P-384 is the hedge against a flaw
 *     in ML-KEM or in its code.
 *   The envelope, format 2 (decision 3), for new things only (the hand-off, the signing-key files):
 *       "QEDC" | format u8 = 2 | suite u16 | purpose length u8 | purpose | key id length u8 | key id | nonce (12) |
 *       plaintext length u32 | key material length u16 | key material | metadata length u16 | metadata (JSON) |
 *       ciphertext | tag (16)
 *     Every byte before the ciphertext is the associated data of AES-256-GCM. Suite 1, the hand-off: the content key is
 *     HKDF-SHA-256(the KEM secret, "qed/envelope/2/hand-off", SHA-256(header)), so the header (the KEM ciphertext in it)
 *     is bound twice. Suite 2, a file sealed under the key-encryption key: HKDF-SHA-256(KEK, "qed/envelope/2/kek",
 *     purpose || 0x00 || key id). Format 1 (server/keys.ts) is untouched and refuses format 2 by name.
 *   QED's own signatures (decisions 6 and 7): RFC 10073's `id-MLDSA65-Ed25519-SHA512`, both halves must verify:
 *     M' = "CompositeAlgorithmSignatures2025" || label || len(ctx) || ctx || SHA-512(M); ML-DSA-65 signs M' with the label
 *     as its own context; Ed25519 signs M'; the signature is the two, ML-DSA first. ctx is the record's purpose. Beside it
 *     on the long-lived record kinds, SLH-DSA-SHA2-192s over the record with the purpose as its context.
 *   Closed lists (decision 1): suites, envelope purposes and signature purposes. Anything else is refused by name.
 *   One key, one purpose (decision 8, A1): a key is made for one purpose and refuses to sign or verify for another.
 *
 * Keys are kept as PKCS #8 and SubjectPublicKeyInfo (DER), the formats Node documents with no stability mark of their
 * own; the raw formats (Stability 1.1) are never used. No function here logs or returns key material in an error.
 */
import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, decapsulate, diffieHellman, encapsulate, generateKeyPairSync, hkdfSync, randomBytes, sign, verify, type KeyObject } from 'node:crypto'

export type PqErrorCode =
  | 'pq_format' | 'pq_suite' | 'pq_purpose' | 'pq_length' | 'pq_truncated' | 'pq_metadata' | 'pq_installation'
  | 'pq_key' | 'pq_point' | 'pq_authentication' | 'pq_signature'
/** A refusal. Messages name formats, suites, purposes, lengths and ids; never key material or plaintext. */
export class PqError extends Error {
  readonly code: PqErrorCode
  constructor(code: PqErrorCode, message: string) { super(message); this.name = 'PqError'; this.code = code }
}

// ---------------------------------------------------------------------------------------------- the closed lists
export const SUITE_HAND_OFF = 1
export const SUITE_KEK_FILE = 2
export const KEM_ID = 'id-MLKEM1024-ECDH-P384-SHA3-256'
const KEM_LABEL = Buffer.from('MLKEM1024-P384', 'ascii')
/** Sizes of the hand-off's KEM (Composite ML-KEM draft 24, Table 3): public key and ciphertext 1,568 + 97 bytes. */
export const KEM = { mlkemPublic: 1568, mlkemCiphertext: 1568, point: 97, publicKey: 1665, ciphertext: 1665 } as const
/** Suite number: what the content key comes from, and the exact length of the key material. */
export const SUITES: ReadonlyMap<number, { name: string; keyMaterial: number }> = new Map([
  [SUITE_HAND_OFF, { name: `the hand-off: ${KEM_ID}, HKDF-SHA-256 over the header, AES-256-GCM`, keyMaterial: KEM.ciphertext }],
  [SUITE_KEK_FILE, { name: 'a file under the key-encryption key: HKDF-SHA-256, AES-256-GCM', keyMaterial: 0 }],
])
/** Every purpose an envelope may have, each with the one suite it may use. */
export const ENVELOPE_PURPOSES: ReadonlyMap<string, number> = new Map([
  ['qed/hand-off/kek/v1', SUITE_HAND_OFF],
  ['qed/signing-key/stamp/v1', SUITE_KEK_FILE],
  ['qed/signing-key/checkpoint/v1', SUITE_KEK_FILE],
  ['qed/signing-key/checkpoint-daily/v1', SUITE_KEK_FILE],
])
export type SignaturePurpose = 'qed/stamp/v1' | 'qed/checkpoint/v1' | 'qed/checkpoint-daily/v1' | 'qed/release/v1' | 'qed/key/v1'
/**
 * Every purpose QED signs for. `slh`: the record also carries an SLH-DSA-SHA2-192s signature (decision 7). `holder`: an
 * installation's key, or one of the owner's two keys (A1: release lists and key statements by two different keys).
 */
export const SIGNATURE_PURPOSES: ReadonlyMap<SignaturePurpose, { slh: boolean; holder: 'installation' | 'owner'; keyFile: string | null }> = new Map([
  ['qed/stamp/v1', { slh: false, holder: 'installation', keyFile: 'qed/signing-key/stamp/v1' }],
  ['qed/checkpoint/v1', { slh: false, holder: 'installation', keyFile: 'qed/signing-key/checkpoint/v1' }],
  ['qed/checkpoint-daily/v1', { slh: true, holder: 'installation', keyFile: 'qed/signing-key/checkpoint-daily/v1' }],
  ['qed/release/v1', { slh: true, holder: 'owner', keyFile: null }],
  ['qed/key/v1', { slh: true, holder: 'owner', keyFile: null }],
] as const)
const NAME = /^[A-Za-z0-9_./-]{1,200}$/
export function signaturePurpose(p: unknown): SignaturePurpose {
  if (typeof p !== 'string' || !SIGNATURE_PURPOSES.has(p as SignaturePurpose)) throw new PqError('pq_purpose', `"${safe(p)}" is not a purpose QED signs for`)
  return p as SignaturePurpose
}
const safe = (v: unknown): string => String(v).replace(/[^\x20-\x7e]/g, '?').slice(0, 60)

// ---------------------------------------------------------------------------------------------- DER, for the stable formats
const der = (tag: number, ...parts: Buffer[]): Buffer => {
  const b = Buffer.concat(parts)
  const l = b.length < 128 ? [b.length] : b.length < 256 ? [0x81, b.length] : [0x82, b.length >> 8, b.length & 255]
  return Buffer.concat([Buffer.from([tag, ...l]), b])
}
const oid = (s: string): Buffer => {
  const a = s.split('.').map(Number)
  const out = [40 * a[0]! + a[1]!]
  for (let n of a.slice(2)) { const st = [n & 0x7f]; n = Math.floor(n / 128); while (n > 0) { st.unshift((n & 0x7f) | 0x80); n = Math.floor(n / 128) } out.push(...st) }
  return der(0x06, Buffer.from(out))
}
const OID = { mlkem1024: '2.16.840.1.101.3.4.4.3', mldsa65: '2.16.840.1.101.3.4.3.18', slh192s: '2.16.840.1.101.3.4.3.22', ed25519: '1.3.101.112', ecPublicKey: '1.2.840.10045.2.1', p384: '1.3.132.0.34' } as const
/** A public key from its raw bytes, as SubjectPublicKeyInfo. */
function spki(alg: 'mlkem1024' | 'mldsa65' | 'slh192s' | 'ed25519', raw: Buffer): KeyObject {
  return createPublicKey({ key: der(0x30, der(0x30, oid(OID[alg])), der(0x03, Buffer.from([0]), raw)), format: 'der', type: 'spki' })
}
/** A P-384 public point (uncompressed, 97 bytes), as SubjectPublicKeyInfo; anything that is not a point on the curve is refused. */
function p384Point(point: Buffer): KeyObject {
  if (point.length !== KEM.point || point[0] !== 0x04) throw new PqError('pq_point', 'the ECDH part is not an uncompressed P-384 point')
  try { return createPublicKey({ key: der(0x30, der(0x30, oid(OID.ecPublicKey), oid(OID.p384)), der(0x03, Buffer.from([0]), point)), format: 'der', type: 'spki' }) } catch { throw new PqError('pq_point', 'the ECDH part is not a point on P-384') }
}
/** The raw public key of a key object: the end of its SubjectPublicKeyInfo. */
function rawPublic(k: KeyObject, length: number): Buffer {
  const d = (k.type === 'public' ? k : createPublicKey(k)).export({ type: 'spki', format: 'der' })
  return Buffer.from(d.subarray(d.length - length))
}
const pkcs8 = (k: KeyObject): Buffer => k.export({ type: 'pkcs8', format: 'der' })
const fromPkcs8 = (d: Buffer, what: string): KeyObject => { try { return createPrivateKey({ key: d, format: 'der', type: 'pkcs8' }) } catch { throw new PqError('pq_key', `${what} is not a private key this runtime reads`) } }
const sha256 = (b: Buffer | string): Buffer => createHash('sha256').update(b).digest()
const same = (a: Buffer, b: Buffer): boolean => a.length === b.length && Buffer.compare(a, b) === 0

// ---------------------------------------------------------------------------------------------- the hand-off's KEM
/** SHA3-256(mlkemSS || tradSS || tradCT || tradPK || label): Composite ML-KEM draft 24, section 3.4. */
export function kemCombine(mlkemSS: Buffer, tradSS: Buffer, tradCT: Buffer, tradPK: Buffer): Buffer {
  return createHash('sha3-256').update(mlkemSS).update(tradSS).update(tradCT).update(tradPK).update(KEM_LABEL).digest()
}
export interface ReceivingKey { id: string; publicKey: Buffer; mlkem: KeyObject; ecdh: KeyObject }
/** The receiving key's name: "rk_" and the first 32 hex digits of the SHA-256 of its 1,665-byte public key. */
export const receivingKeyId = (publicKey: Buffer): string => `rk_${sha256(publicKey).toString('hex').slice(0, 32)}`
export function newReceivingKey(): ReceivingKey {
  const m = generateKeyPairSync('ml-kem-1024'), e = generateKeyPairSync('ec', { namedCurve: 'P-384' })
  const publicKey = Buffer.concat([rawPublic(m.publicKey, KEM.mlkemPublic), rawPublic(e.publicKey, KEM.point)])
  return { id: receivingKeyId(publicKey), publicKey, mlkem: m.privateKey, ecdh: e.privateKey }
}
/** The receiving key as a file: its two private halves as PKCS #8, and its public key. Not sealed: it is what opens the hand-off. */
export function receivingKeyFile(k: ReceivingKey): Buffer {
  return Buffer.from(`${JSON.stringify({ format: 'qed-receiving-key/1', kem: KEM_ID, id: k.id, publicKey: k.publicKey.toString('base64'), mlkem: pkcs8(k.mlkem).toString('base64'), ecdh: pkcs8(k.ecdh).toString('base64') })}\n`, 'utf8')
}
export function readReceivingKeyFile(b: Buffer): ReceivingKey {
  let j: { format?: unknown; kem?: unknown; id?: unknown; publicKey?: unknown; mlkem?: unknown; ecdh?: unknown }
  try { j = JSON.parse(b.toString('utf8')) } catch { throw new PqError('pq_key', 'the receiving key file is not JSON') }
  if (j.format !== 'qed-receiving-key/1' || j.kem !== KEM_ID || typeof j.publicKey !== 'string' || typeof j.mlkem !== 'string' || typeof j.ecdh !== 'string') throw new PqError('pq_key', `the receiving key file is not a ${KEM_ID} receiving key`)
  const mlkem = fromPkcs8(Buffer.from(j.mlkem, 'base64'), 'its ML-KEM half'), ecdh = fromPkcs8(Buffer.from(j.ecdh, 'base64'), 'its ECDH half')
  if (mlkem.asymmetricKeyType !== 'ml-kem-1024' || ecdh.asymmetricKeyType !== 'ec' || ecdh.asymmetricKeyDetails?.namedCurve !== 'secp384r1') throw new PqError('pq_key', 'the receiving key file holds keys of the wrong kind')
  const publicKey = Buffer.concat([rawPublic(mlkem, KEM.mlkemPublic), rawPublic(ecdh, KEM.point)])
  if (!same(publicKey, Buffer.from(j.publicKey, 'base64')) || j.id !== receivingKeyId(publicKey)) throw new PqError('pq_key', 'the receiving key file\'s public key or name does not match its private halves')
  return { id: receivingKeyId(publicKey), publicKey, mlkem, ecdh }
}
/** Encapsulation to a 1,665-byte public key: the shared secret and the 1,665-byte ciphertext. */
export function kemEncapsulate(publicKey: Buffer): { sharedSecret: Buffer; ciphertext: Buffer } {
  if (publicKey.length !== KEM.publicKey) throw new PqError('pq_length', `a ${KEM_ID} public key is ${KEM.publicKey} bytes, not ${publicKey.length}`)
  const pkM = publicKey.subarray(0, KEM.mlkemPublic), pkT = Buffer.from(publicKey.subarray(KEM.mlkemPublic))
  const m = encapsulate(spki('mlkem1024', pkM))
  const eph = generateKeyPairSync('ec', { namedCurve: 'P-384' }), ctT = rawPublic(eph.publicKey, KEM.point)
  const tradSS = diffieHellman({ privateKey: eph.privateKey, publicKey: p384Point(pkT) })
  return { sharedSecret: kemCombine(m.sharedKey, tradSS, ctT, pkT), ciphertext: Buffer.concat([m.ciphertext, ctT]) }
}
/** Decapsulation. A changed ML-KEM ciphertext gives another secret (FIPS 203's implicit rejection), never an error. */
export function kemDecapsulate(k: Pick<ReceivingKey, 'mlkem' | 'ecdh'>, ciphertext: Buffer): Buffer {
  if (ciphertext.length !== KEM.ciphertext) throw new PqError('pq_length', `a ${KEM_ID} ciphertext is ${KEM.ciphertext} bytes, not ${ciphertext.length}`)
  const ctT = Buffer.from(ciphertext.subarray(KEM.mlkemCiphertext)), point = p384Point(ctT)
  const mlkemSS = decapsulate(k.mlkem, ciphertext.subarray(0, KEM.mlkemCiphertext))
  return kemCombine(mlkemSS, diffieHellman({ privateKey: k.ecdh, publicKey: point }), ctT, rawPublic(k.ecdh, KEM.point))
}

// ---------------------------------------------------------------------------------------------- the envelope, format 2
const MAGIC = Buffer.from('QEDC', 'ascii'), FORMAT = 2, NONCE = 12, TAG = 16
export interface EnvelopeFields { suite: number; purpose: string; keyId: string; nonce: Buffer; plaintextLength: number; keyMaterial: Buffer; metadata: Record<string, unknown> }
export interface Envelope extends EnvelopeFields { header: Buffer; body: Buffer; tag: Buffer }
export function encodeHeader(f: EnvelopeFields): Buffer {
  const p = Buffer.from(f.purpose, 'ascii'), k = Buffer.from(f.keyId, 'ascii'), m = Buffer.from(JSON.stringify(f.metadata), 'utf8')
  if (!NAME.test(f.purpose) || !NAME.test(f.keyId) || p.length > 255 || k.length > 255) throw new PqError('pq_purpose', 'a purpose or key id has characters or a length an envelope cannot hold')
  if (f.nonce.length !== NONCE || f.plaintextLength > 0xffffffff || f.keyMaterial.length > 0xffff || m.length > 0xffff) throw new PqError('pq_length', 'a field is longer than an envelope can hold')
  const s = Buffer.alloc(2); s.writeUInt16BE(f.suite, 0)
  const n = Buffer.alloc(6); n.writeUInt32BE(f.plaintextLength, 0); n.writeUInt16BE(f.keyMaterial.length, 4)
  const ml = Buffer.alloc(2); ml.writeUInt16BE(m.length, 0)
  return Buffer.concat([MAGIC, Buffer.from([FORMAT]), s, Buffer.from([p.length]), p, Buffer.from([k.length]), k, f.nonce, n, f.keyMaterial, ml, m])
}
/** Reads an envelope's header without any key, refusing by name anything outside the lists or of the wrong shape. */
export function parseEnvelope(blob: Buffer): Envelope {
  const need = (n: number): void => { if (blob.length < n) throw new PqError('pq_truncated', `the envelope ends inside its header (${blob.length} bytes)`) }
  need(8)
  if (!blob.subarray(0, 4).equals(MAGIC)) throw new PqError('pq_format', 'its first bytes are not "QEDC"')
  if (blob[4] !== FORMAT) throw new PqError('pq_format', `format ${blob[4]} is not format 2`)
  const suite = blob.readUInt16BE(5), s = SUITES.get(suite)
  if (!s) throw new PqError('pq_suite', `suite ${suite} is not in the list`)
  let o = 7
  const pl = blob[o++]!; need(o + pl + 1)
  const purpose = blob.toString('latin1', o, o + pl); o += pl
  if (!NAME.test(purpose) || !ENVELOPE_PURPOSES.has(purpose)) throw new PqError('pq_purpose', `purpose "${safe(purpose)}" is not in the list`)
  if (ENVELOPE_PURPOSES.get(purpose) !== suite) throw new PqError('pq_purpose', `purpose "${purpose}" may not use suite ${suite}`)
  const kl = blob[o++]!; need(o + kl + NONCE + 6)
  const keyId = blob.toString('latin1', o, o + kl); o += kl
  if (!NAME.test(keyId)) throw new PqError('pq_format', 'its key id has characters a key id cannot have')
  const nonce = Buffer.from(blob.subarray(o, o + NONCE)); o += NONCE
  const plaintextLength = blob.readUInt32BE(o); o += 4
  const kml = blob.readUInt16BE(o); o += 2
  if (kml !== s.keyMaterial) throw new PqError('pq_length', `suite ${suite} carries ${s.keyMaterial} bytes of key material, not ${kml}`)
  need(o + kml + 2)
  const keyMaterial = Buffer.from(blob.subarray(o, o + kml)); o += kml
  const ml = blob.readUInt16BE(o); o += 2; need(o + ml)
  let metadata: unknown
  try { metadata = JSON.parse(blob.toString('utf8', o, o + ml)) } catch { throw new PqError('pq_metadata', 'its metadata is not JSON') }
  if (typeof metadata !== 'object' || metadata === null || Array.isArray(metadata)) throw new PqError('pq_metadata', 'its metadata is not an object')
  o += ml
  const want = o + plaintextLength + TAG
  if (blob.length < want) throw new PqError('pq_truncated', `the envelope is truncated: ${blob.length} bytes where its header declares ${want}`)
  if (blob.length > want) throw new PqError('pq_length', `the envelope has ${blob.length - want} bytes after its tag`)
  return { suite, purpose, keyId, nonce, plaintextLength, keyMaterial, metadata: metadata as Record<string, unknown>, header: Buffer.from(blob.subarray(0, o)), body: Buffer.from(blob.subarray(o, o + plaintextLength)), tag: Buffer.from(blob.subarray(o + plaintextLength)) }
}
/** The cipher layer under a given content key (exported for the known answer, which fixes the key and the nonce). */
export function sealWithKey(contentKey: Buffer, fields: Omit<EnvelopeFields, 'plaintextLength'>, plaintext: Buffer): Buffer {
  return gcmSeal(contentKey, fields.nonce, encodeHeader({ ...fields, plaintextLength: plaintext.length }), plaintext)
}
export function openWithKey(contentKey: Buffer, e: Envelope): Buffer { return gcmOpen(contentKey, e) }
function gcmSeal(key: Buffer, nonce: Buffer, header: Buffer, plaintext: Buffer): Buffer {
  const c = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG })
  c.setAAD(header)
  const body = Buffer.concat([c.update(plaintext), c.final()])
  return Buffer.concat([header, body, c.getAuthTag()])
}
function gcmOpen(key: Buffer, e: Envelope): Buffer {
  const d = createDecipheriv('aes-256-gcm', key, e.nonce, { authTagLength: TAG })
  d.setAAD(e.header); d.setAuthTag(e.tag)
  const out = d.update(e.body)
  try { d.final() } catch { out.fill(0); throw new PqError('pq_authentication', 'the envelope failed authentication: it was altered, or it was sealed for another key') }
  return out
}
const hkdf = (ikm: Buffer | KeyObject, salt: string, info: Buffer): Buffer => Buffer.from(hkdfSync('sha256', ikm, Buffer.from(salt, 'ascii'), info, 32))
/** The hand-off's content key: the combined secret, bound to every byte of the header. */
export const handOffKey = (sharedSecret: Buffer, header: Buffer): Buffer => hkdf(sharedSecret, 'qed/envelope/2/hand-off', sha256(header))
/** A suite-2 file's content key: the key-encryption key (its 32 bytes, or the key object that holds them), bound to the purpose and key id. */
export const kekFileKey = (kek: Buffer | KeyObject, purpose: string, keyId: string): Buffer => hkdf(kek, 'qed/envelope/2/kek', Buffer.concat([Buffer.from(purpose, 'ascii'), Buffer.from([0]), Buffer.from(keyId, 'ascii')]))
const kekSize = (kek: Buffer | KeyObject): number => (Buffer.isBuffer(kek) ? kek.length : (kek.symmetricKeySize ?? 0))

const INSTALLATION = /^[A-Za-z0-9_-]{1,80}$/
/** Seals to a receiving key's public half (suite 1). The metadata names the installation; it is authenticated with the rest. */
export function sealHandOff(recipientPublicKey: Buffer, purpose: string, plaintext: Buffer, metadata: { installation: string } & Record<string, string>): Buffer {
  if (ENVELOPE_PURPOSES.get(purpose) !== SUITE_HAND_OFF) throw new PqError('pq_purpose', `purpose "${safe(purpose)}" is not a hand-off's`)
  if (!INSTALLATION.test(String(metadata.installation))) throw new PqError('pq_installation', 'a hand-off must name the installation it is for')
  const { sharedSecret, ciphertext } = kemEncapsulate(recipientPublicKey)
  const nonce = randomBytes(NONCE)
  const header = encodeHeader({ suite: SUITE_HAND_OFF, purpose, keyId: receivingKeyId(recipientPublicKey), nonce, plaintextLength: plaintext.length, keyMaterial: ciphertext, metadata })
  try { return gcmSeal(handOffKey(sharedSecret, header), nonce, header, plaintext) } finally { sharedSecret.fill(0) }
}
/**
 * Opens a hand-off (amendment A2): first the installation id in the authenticated header against this installation's own,
 * refused by name on a mismatch before anything is derived; then the receiving key's name; then the KEM and the cipher.
 */
export function openHandOff(k: ReceivingKey, blob: Buffer, own: { installation: string; purpose: string }): Buffer {
  const e = parseEnvelope(blob)
  if (e.suite !== SUITE_HAND_OFF) throw new PqError('pq_suite', `a hand-off is suite ${SUITE_HAND_OFF}, not suite ${e.suite}`)
  if (e.metadata.installation !== own.installation) throw new PqError('pq_installation', `this hand-off is for installation "${safe(e.metadata.installation)}", not for this one ("${safe(own.installation)}")`)
  if (e.purpose !== own.purpose) throw new PqError('pq_purpose', `this hand-off is for "${e.purpose}", not "${safe(own.purpose)}"`)
  if (e.keyId !== k.id) throw new PqError('pq_key', `this hand-off is sealed to ${safe(e.keyId)}, not to this installation's receiving key ${k.id}`)
  const ss = kemDecapsulate(k, e.keyMaterial)
  try { return gcmOpen(handOffKey(ss, e.header), e) } finally { ss.fill(0) }
}
export function sealUnderKek(kek: Buffer | KeyObject, purpose: string, keyId: string, plaintext: Buffer, nonce: Buffer = randomBytes(NONCE)): Buffer {
  if (kekSize(kek) !== 32) throw new PqError('pq_key', 'a key-encryption key is 32 bytes')
  if (ENVELOPE_PURPOSES.get(purpose) !== SUITE_KEK_FILE) throw new PqError('pq_purpose', `purpose "${safe(purpose)}" is not sealed under the key-encryption key`)
  const header = encodeHeader({ suite: SUITE_KEK_FILE, purpose, keyId, nonce, plaintextLength: plaintext.length, keyMaterial: Buffer.alloc(0), metadata: {} })
  const key = kekFileKey(kek, purpose, keyId)
  try { return gcmSeal(key, nonce, header, plaintext) } finally { key.fill(0) }
}
export function openUnderKek(kek: Buffer | KeyObject, blob: Buffer, purpose: string): Buffer {
  const e = parseEnvelope(blob)
  if (e.suite !== SUITE_KEK_FILE) throw new PqError('pq_suite', `suite ${e.suite} is not sealed under the key-encryption key`)
  if (e.purpose !== purpose) throw new PqError('pq_purpose', `this file is for "${e.purpose}", not "${safe(purpose)}"`)
  const key = kekFileKey(kek, e.purpose, e.keyId)
  try { return gcmOpen(key, e) } finally { key.fill(0) }
}

// ---------------------------------------------------------------------------------------------- signatures
const SIG = { label: Buffer.from('COMPSIG-MLDSA65-Ed25519-SHA512', 'ascii'), prefix: Buffer.from('CompositeAlgorithmSignatures2025', 'ascii'), mldsaPublic: 1952, mldsaSig: 3309, edPublic: 32, edSig: 64 } as const
export const COMPOSITE_ID = 'id-MLDSA65-Ed25519-SHA512'
export const COMPOSITE = { publicKey: SIG.mldsaPublic + SIG.edPublic, signature: SIG.mldsaSig + SIG.edSig } as const
export const SLH_ID = 'SLH-DSA-SHA2-192s'
export const SLH = { publicKey: 48, signature: 16224 } as const
/** M' of RFC 10073, section 2.2: prefix, label, the context's length and the context, then SHA-512 of the message. */
export function compositeMessage(message: Buffer, ctx: Buffer): Buffer {
  if (ctx.length > 255) throw new PqError('pq_purpose', 'a context is at most 255 bytes')
  return Buffer.concat([SIG.prefix, SIG.label, Buffer.from([ctx.length]), ctx, createHash('sha512').update(message).digest()])
}
/**
 * RFC 10073's verification with any context (section 3.3): exact lengths, and BOTH halves verify; there is no path that
 * accepts one half. QED's own records go through compositeVerify, whose context is a purpose from the closed list.
 */
export function compositeVerifyContext(publicKey: Buffer, message: Buffer, signature: Buffer, ctx: Buffer): boolean {
  if (publicKey.length !== COMPOSITE.publicKey) throw new PqError('pq_length', `a ${COMPOSITE_ID} public key is ${COMPOSITE.publicKey} bytes, not ${publicKey.length}`)
  if (signature.length !== COMPOSITE.signature) throw new PqError('pq_length', `a ${COMPOSITE_ID} signature is ${COMPOSITE.signature} bytes, not ${signature.length}`)
  const mp = compositeMessage(message, ctx)
  const a = verify(null, mp, { key: spki('mldsa65', publicKey.subarray(0, SIG.mldsaPublic)), context: SIG.label }, signature.subarray(0, SIG.mldsaSig))
  const b = verify(null, mp, spki('ed25519', publicKey.subarray(SIG.mldsaPublic)), signature.subarray(SIG.mldsaSig))
  return a && b
}
export interface CompositeKey { kind: 'composite'; purpose: SignaturePurpose; keyId: string; publicKey: Buffer; mldsa: KeyObject | null; ed25519: KeyObject | null }
export interface SlhKey { kind: 'slh'; purpose: SignaturePurpose; keyId: string; publicKey: Buffer; slh: KeyObject | null }
const keyIdOf = (purpose: SignaturePurpose, kind: string, publicKey: Buffer): string => `sk_${purpose.split('/')[1]}_${kind}_${sha256(publicKey).toString('hex').slice(0, 24)}`
/** A new composite key for ONE purpose (A1): it signs and verifies for that purpose only. */
export function newCompositeKey(purpose: SignaturePurpose): CompositeKey {
  signaturePurpose(purpose)
  const m = generateKeyPairSync('ml-dsa-65'), e = generateKeyPairSync('ed25519')
  const publicKey = Buffer.concat([rawPublic(m.publicKey, SIG.mldsaPublic), rawPublic(e.publicKey, SIG.edPublic)])
  return { kind: 'composite', purpose, keyId: keyIdOf(purpose, 'c', publicKey), publicKey, mldsa: m.privateKey, ed25519: e.privateKey }
}
export function newSlhKey(purpose: SignaturePurpose): SlhKey {
  if (!SIGNATURE_PURPOSES.get(signaturePurpose(purpose))!.slh) throw new PqError('pq_purpose', `"${purpose}" carries no SLH-DSA signature`)
  const k = generateKeyPairSync('slh-dsa-sha2-192s')
  const publicKey = rawPublic(k.publicKey, SLH.publicKey)
  return { kind: 'slh', purpose, keyId: keyIdOf(purpose, 's', publicKey), publicKey, slh: k.privateKey }
}
const forPurpose = (key: { purpose: string; keyId: string }, purpose: string): void => {
  signaturePurpose(purpose)
  if (key.purpose !== purpose) throw new PqError('pq_purpose', `key ${key.keyId} is for "${key.purpose}" and signs nothing else (one key, one purpose), not "${safe(purpose)}"`)
}
/** RFC 10073, section 3.2: ML-DSA-65 (with the label as its context) and Ed25519, both over M'. */
export function compositeSign(key: CompositeKey, message: Buffer, purpose: SignaturePurpose): Buffer {
  forPurpose(key, purpose)
  if (!key.mldsa || !key.ed25519) throw new PqError('pq_key', `key ${key.keyId} is a public key only; it cannot sign`)
  const mp = compositeMessage(message, Buffer.from(purpose, 'ascii'))
  return Buffer.concat([sign(null, mp, { key: key.mldsa, context: SIG.label }), sign(null, mp, key.ed25519)])
}
/** A record's composite signature for its purpose (the purpose is the context). */
export function compositeVerify(publicKey: Buffer, message: Buffer, signature: Buffer, purpose: SignaturePurpose): boolean {
  return compositeVerifyContext(publicKey, message, signature, Buffer.from(signaturePurpose(purpose), 'ascii'))
}
export function slhSign(key: SlhKey, message: Buffer, purpose: SignaturePurpose): Buffer {
  forPurpose(key, purpose)
  if (!key.slh) throw new PqError('pq_key', `key ${key.keyId} is a public key only; it cannot sign`)
  return sign(null, message, { key: key.slh, context: Buffer.from(purpose, 'ascii') })
}
export function slhVerify(publicKey: Buffer, message: Buffer, signature: Buffer, purpose: SignaturePurpose): boolean {
  signaturePurpose(purpose)
  if (publicKey.length !== SLH.publicKey) throw new PqError('pq_length', `an ${SLH_ID} public key is ${SLH.publicKey} bytes, not ${publicKey.length}`)
  if (signature.length !== SLH.signature) throw new PqError('pq_length', `an ${SLH_ID} signature is ${SLH.signature} bytes, not ${signature.length}`)
  return verify(null, message, { key: spki('slh192s', publicKey), context: Buffer.from(purpose, 'ascii') }, signature)
}
export interface RecordSignatures { composite: Buffer; slh: Buffer | null }
/** Signs a record for its purpose: the composite always; SLH-DSA beside it when the purpose says so (decision 7). */
export function signRecord(keys: { composite: CompositeKey; slh?: SlhKey | null }, message: Buffer, purpose: SignaturePurpose): RecordSignatures {
  const needSlh = SIGNATURE_PURPOSES.get(signaturePurpose(purpose))!.slh
  if (needSlh && !keys.slh) throw new PqError('pq_key', `"${purpose}" is signed with SLH-DSA beside the composite; no SLH-DSA key was given`)
  return { composite: compositeSign(keys.composite, message, purpose), slh: needSlh ? slhSign(keys.slh!, message, purpose) : null }
}
/** Which signatures a record must carry is fixed by its purpose, which is inside what is signed: taking one away refuses it. */
export function verifyRecord(publicKeys: { composite: Buffer; slh?: Buffer | null }, message: Buffer, sigs: RecordSignatures, purpose: SignaturePurpose): boolean {
  const needSlh = SIGNATURE_PURPOSES.get(signaturePurpose(purpose))!.slh
  if (!compositeVerify(publicKeys.composite, message, sigs.composite, purpose)) return false
  if (!needSlh) return true
  if (!publicKeys.slh || !sigs.slh) throw new PqError('pq_signature', `"${purpose}" needs its SLH-DSA signature beside the composite`)
  return slhVerify(publicKeys.slh, message, sigs.slh, purpose)
}

// ---------------------------------------------------------------------------------------------- one key per half
/**
 * Each half of a composite key, and each SLH-DSA key, is a key of its own under a key reference (the custody port's naming,
 * `signer/<role>/<algorithm>`), so that the two halves can be held in two places (the custody router of the CUSTODY lane;
 * ADR-6's gate list, row 3). These are the primitives of a custodian that keeps a half in a sealed file
 * (server/signing-keys.ts); the composite is put together by compositeSignVia, which checks the whole before returning it.
 */
export type HalfAlgorithm = 'ml-dsa-65' | 'ed25519' | 'slh-dsa-sha2-192s'
/** The halves' names, for files outside this module to name them through it (the inventory check by algorithm allows the names here only). */
export const HALF_NAMES = { mldsa: 'ml-dsa-65', ed25519: 'ed25519', slh: 'slh-dsa-sha2-192s' } as const satisfies Record<string, HalfAlgorithm>
export const HALF: Readonly<Record<HalfAlgorithm, { publicKey: number; signature: number; spki: 'mldsa65' | 'ed25519' | 'slh192s' }>> = {
  'ml-dsa-65': { publicKey: SIG.mldsaPublic, signature: SIG.mldsaSig, spki: 'mldsa65' },
  ed25519: { publicKey: SIG.edPublic, signature: SIG.edSig, spki: 'ed25519' },
  'slh-dsa-sha2-192s': { publicKey: SLH.publicKey, signature: SLH.signature, spki: 'slh192s' },
}
export const isHalfAlgorithm = (a: unknown): a is HalfAlgorithm => typeof a === 'string' && Object.hasOwn(HALF, a)
/** The context RFC 10073's ML-DSA half signs with: the composite's label. */
export const COMPOSITE_LABEL: Buffer = Buffer.from(SIG.label)
/** The fixed start of every M' this module builds (RFC 10073's prefix, then the label): a custodian can refuse any other bytes. */
export const COMPOSITE_PREFIX: Buffer = Buffer.concat([SIG.prefix, SIG.label])
export const newHalfKey = (alg: HalfAlgorithm): KeyObject => (alg === 'ed25519' ? generateKeyPairSync('ed25519') : alg === 'ml-dsa-65' ? generateKeyPairSync('ml-dsa-65') : generateKeyPairSync('slh-dsa-sha2-192s')).privateKey
export const halfPkcs8 = (k: KeyObject): Buffer => pkcs8(k)
export function halfFromPkcs8(alg: HalfAlgorithm, der: Buffer): KeyObject {
  const k = fromPkcs8(der, `the ${alg} key`)
  if (k.asymmetricKeyType !== alg) throw new PqError('pq_key', `the key is ${String(k.asymmetricKeyType)}, not ${alg}`)
  return k
}
export const halfPublic = (alg: HalfAlgorithm, k: KeyObject): Buffer => rawPublic(k, HALF[alg].publicKey)
/** One half's signature. Pure Ed25519 takes no context; ML-DSA and SLH-DSA sign with the one they are given (FIPS 204, 205). */
export function halfSign(alg: HalfAlgorithm, k: KeyObject, message: Buffer, context: Buffer | null): Buffer {
  if (k.asymmetricKeyType !== alg) throw new PqError('pq_key', `the key is not ${alg}`)
  if (alg === 'ed25519') { if (context && context.length) throw new PqError('pq_purpose', 'pure Ed25519 takes no context'); return sign(null, message, k) }
  return sign(null, message, { key: k, context: context ?? Buffer.alloc(0) })
}
export function halfVerify(alg: HalfAlgorithm, publicRaw: Buffer, message: Buffer, signature: Buffer, context: Buffer | null): boolean {
  if (publicRaw.length !== HALF[alg].publicKey || signature.length !== HALF[alg].signature) return false
  const key = spki(HALF[alg].spki, publicRaw)
  return alg === 'ed25519' ? !(context && context.length) && verify(null, message, key, signature) : verify(null, message, { key, context: context ?? Buffer.alloc(0) }, signature)
}
/** The context inside RFC 10073's M' (QED puts the purpose there), or null when the bytes are not an M'. */
export function compositeMessageContext(mp: Buffer): string | null {
  const head = Buffer.concat([SIG.prefix, SIG.label])
  if (mp.length < head.length + 1 + 64 || !mp.subarray(0, head.length).equals(head)) return null
  const n = mp[head.length]!
  return mp.length === head.length + 1 + n + 64 ? mp.toString('latin1', head.length + 1, head.length + 1 + n) : null
}
export const compositeKeyId = (purpose: SignaturePurpose, publicKey: Buffer): string => keyIdOf(purpose, 'c', publicKey)
export const slhKeyId = (purpose: SignaturePurpose, publicKey: Buffer): string => keyIdOf(purpose, 's', publicKey)
/** One half's signer, wherever the half is held: the message and the context it must sign with. */
export type HalfSigner = (message: Buffer, context: Buffer | null) => Promise<Buffer>
/**
 * RFC 10073's signature (section 3.2) from two halves held wherever their custodians hold them: M' is prepared here; the
 * ML-DSA half signs it with the label as its context and the Ed25519 half signs it bare; the two are joined and the whole
 * is verified against the composite public key before it is returned. A custodian that signed other bytes, or signed the
 * ML-DSA half without the label as its context, is caught here, and nothing is returned.
 */
export async function compositeSignVia(halves: { mldsa: HalfSigner; ed25519: HalfSigner }, publicKey: Buffer, message: Buffer, purpose: SignaturePurpose): Promise<Buffer> {
  const mp = compositeMessage(message, Buffer.from(signaturePurpose(purpose), 'ascii'))
  const [a, b] = await Promise.all([halves.mldsa(mp, COMPOSITE_LABEL), halves.ed25519(mp, null)])
  if (a.length !== SIG.mldsaSig || b.length !== SIG.edSig) throw new PqError('pq_signature', `a half came back ${a.length} and ${b.length} bytes long, not ${SIG.mldsaSig} and ${SIG.edSig}`)
  const sig = Buffer.concat([a, b])
  if (!compositeVerify(publicKey, message, sig, purpose)) throw new PqError('pq_signature', 'the two halves do not verify as RFC 10073\'s composite: a custodian signed other bytes, or signed the ML-DSA half without the composite\'s label as its context')
  return sig
}
/** The public side of a key, to hand to processes that verify only. */
export function publicOnly<K extends CompositeKey | SlhKey>(k: K): K {
  return (k.kind === 'composite' ? { ...k, mldsa: null, ed25519: null } : { ...k, slh: null }) as K
}
