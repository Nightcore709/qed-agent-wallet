/**
 * The algorithms a custodian signs with, in ONE place (R17 CUSTODY lane; ADR-3 key custody port, ADR-6 decision on the composite signature).
 *
 * Every custodian (the sealed file, PKCS#11, a cloud key service) signs the MESSAGE it is given, never a digest the caller made: Ed25519 (RFC 8032, pure)
 * and ML-DSA (FIPS 204, the pure external interface) sign a message by definition, and ECDSA P-256 signs it under SHA-256. The port therefore says
 * `messageHex`, and the one signature form each algorithm has here is the one every custodian returns, so a signature from any custodian verifies with
 * `verifySignature` below and with node:crypto alone:
 *   ed25519     public key 32 bytes (raw), signature 64 bytes
 *   ecdsa-p256  public key 65 bytes (uncompressed point), signature 64 bytes (r then s, IEEE P1363; not DER)
 *   ml-dsa-65   public key 1,952 bytes (raw), signature 3,309 bytes
 */
import { createPublicKey, generateKeyPairSync, verify, type KeyObject } from 'node:crypto'

export const ALGORITHMS = ['ed25519', 'ecdsa-p256', 'ml-dsa-65'] as const
export type Algorithm = (typeof ALGORITHMS)[number]
export const isAlgorithm = (a: unknown): a is Algorithm => typeof a === 'string' && (ALGORITHMS as readonly string[]).includes(a)

export const PUBLIC_KEY_BYTES: Readonly<Record<Algorithm, number>> = { ed25519: 32, 'ecdsa-p256': 65, 'ml-dsa-65': 1952 }
export const SIGNATURE_BYTES: Readonly<Record<Algorithm, number>> = { ed25519: 64, 'ecdsa-p256': 64, 'ml-dsa-65': 3309 }
/** The most a custodian signs in one call: a cloud service takes 4,096 bytes (Sign: "Messages can be 0-4096 bytes"); the others are held to the same. */
export const MAX_MESSAGE_BYTES = 4096

/** A key reference: QED's own name for a key, never a file name or a provider's id. Lower-case letters, digits and `. _ -`, parts joined by `/`. */
const KEY_REF = /^[a-z0-9][a-z0-9._-]{0,31}(\/[a-z0-9][a-z0-9._-]{0,31}){0,3}$/
export const isKeyRef = (s: unknown): s is string => typeof s === 'string' && KEY_REF.test(s)
export function assertKeyRef(s: unknown): string {
  if (!isKeyRef(s)) throw new Error('A key reference is up to four parts of lower-case letters, digits and . _ - joined by "/".')
  return s
}

/** The message a caller asked to sign: hex, an even number of digits, at least one byte, at most MAX_MESSAGE_BYTES. */
export function messageOf(hex: unknown): Buffer {
  if (typeof hex !== 'string' || hex.length < 2 || hex.length > MAX_MESSAGE_BYTES * 2 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/.test(hex)) throw new Error(`A message is lower-case hex of 1 to ${MAX_MESSAGE_BYTES} bytes.`)
  return Buffer.from(hex, 'hex')
}

/** FIPS 204's context string: 0 to 255 bytes, hex. Absent is empty. Only ML-DSA has one. */
export const MAX_CONTEXT_BYTES = 255
export function contextOf(hex: unknown): Buffer {
  if (hex === undefined) return Buffer.alloc(0)
  if (typeof hex !== 'string' || hex.length > MAX_CONTEXT_BYTES * 2 || hex.length % 2 !== 0 || !/^[0-9a-f]*$/.test(hex)) throw new Error(`A context is lower-case hex of 0 to ${MAX_CONTEXT_BYTES} bytes.`)
  return Buffer.from(hex, 'hex')
}

/** SubjectPublicKeyInfo prefixes, to rebuild a key from its raw bytes for verification with node:crypto. */
export function publicKeyObject(algorithm: Algorithm, rawHex: string): KeyObject {
  const raw = Buffer.from(rawHex, 'hex')
  if (raw.length !== PUBLIC_KEY_BYTES[algorithm]) throw new Error(`A ${algorithm} public key is ${PUBLIC_KEY_BYTES[algorithm]} bytes.`)
  if (algorithm === 'ecdsa-p256') return createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33, 65).toString('base64url') }, format: 'jwk' })
  return createPublicKey({ key: raw, format: 'raw-public', asymmetricKeyType: algorithm })
}

/** Verify one signature the way the algorithm defines it. Returns false for any malformed input; never throws on a bad signature. */
export function verifySignature(algorithm: Algorithm, publicKeyHex: string, message: Buffer, signatureHex: string, context: Buffer = Buffer.alloc(0)): boolean {
  try {
    const sig = Buffer.from(signatureHex, 'hex')
    if (sig.length !== SIGNATURE_BYTES[algorithm]) return false
    const key = publicKeyObject(algorithm, publicKeyHex)
    if (context.length > 0 && algorithm !== 'ml-dsa-65') return false // only ML-DSA has a context; a verify with one elsewhere is never a match
    if (algorithm === 'ml-dsa-65') return verify(null, message, { key, context }, sig)
    return algorithm === 'ecdsa-p256' ? verify('sha256', message, { key, dsaEncoding: 'ieee-p1363' }, sig) : verify(null, message, key, sig)
  } catch { return false }
}

/** An ECDSA signature in DER (what a cloud key service returns) as r then s, 32 bytes each. */
export function derToP1363(der: Buffer): Buffer {
  let i = 0
  const need = (c: boolean): void => { if (!c) throw new Error('The ECDSA signature is not a DER SEQUENCE of two INTEGERs.') }
  need(der[i++] === 0x30)
  let len = der[i++]!; if (len & 0x80) { const n = len & 0x7f; need(n >= 1 && n <= 2); len = 0; for (let k = 0; k < n; k++) len = (len << 8) | der[i++]! }
  need(i + len === der.length)
  const out = Buffer.alloc(64)
  for (const half of [0, 32]) {
    need(der[i++] === 0x02)
    const l = der[i++]!; need(l >= 1 && l <= 33 && i + l <= der.length)
    let v = der.subarray(i, i + l); i += l
    if (v.length === 33) { need(v[0] === 0); v = v.subarray(1) }
    need(v.length <= 32)
    v.copy(out, half + 32 - v.length)
  }
  need(i === der.length)
  return out
}
/** r then s as DER, for a service or a test that speaks it. */
export function p1363ToDer(sig: Buffer): Buffer {
  const int = (b: Buffer): Buffer => { let v = b; while (v.length > 1 && v[0] === 0) v = v.subarray(1); if (v[0]! & 0x80) v = Buffer.concat([Buffer.from([0]), v]); return Buffer.concat([Buffer.from([0x02, v.length]), v]) }
  const body = Buffer.concat([int(sig.subarray(0, 32)), int(sig.subarray(32, 64))])
  return Buffer.concat([Buffer.from([0x30, body.length]), body])
}

/** A new key pair of the algorithm, in this process's memory (the sealed-file custodian, which seals it at once). */
export function generateKeys(algorithm: Algorithm): { publicKey: KeyObject; privateKey: KeyObject } {
  if (algorithm === 'ecdsa-p256') return generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  return algorithm === 'ed25519' ? generateKeyPairSync('ed25519') : generateKeyPairSync('ml-dsa-65')
}

/** The port's `verify` for a custodian that can name its key's public half: local verification, with the context rule (a non-empty context needs a custodian that can apply one). */
export async function verifyVia(publicKey: (keyRef: string) => Promise<{ algorithm: string; publicKeyHex: string }>, req: { keyRef: string; messageHex: string; signatureHex: string; contextHex?: string }, canApplyContext: boolean, refuse: (code: 'bad_request' | 'context_unsupported', message: string) => Error): Promise<{ valid: boolean }> {
  let message: Buffer, context: Buffer
  try { message = messageOf(req.messageHex); context = contextOf(req.contextHex) } catch (e) { throw refuse('bad_request', (e as Error).message) }
  if (context.length > 0 && !canApplyContext) throw refuse('context_unsupported', 'This custodian cannot apply a context string: it does not verify with an empty one instead.')
  const k = await publicKey(req.keyRef)
  if (context.length > 0 && k.algorithm !== 'ml-dsa-65') throw refuse('context_unsupported', `${k.algorithm} has no context string.`)
  return { valid: verifySignature(k.algorithm as Algorithm, k.publicKeyHex, message, req.signatureHex, context) }
}
