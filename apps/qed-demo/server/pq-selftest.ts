/**
 * ADR-6 decision 13 (amendment A8): the post-quantum self-test, run at every start of every process that signs, opens or
 * verifies, in EVERY money mode. Eleven known answers from the standards' own files and from QED's Python known answer
 * (server/pq-vectors.json, made by docs/handoff/r17/pq-probe/fixtures.mjs). Every check of a cipher, a KEM or a signature
 * also proves that one changed byte is refused, so a primitive that accepted everything would fail. A failed check names
 * its primitive and the start stops: there is no fallback and no second try. The runtime's own error rarely names the
 * algorithm (an unknown key type is "DECODER routines::unsupported"), so the name comes from the checks: what every failed
 * check uses and no passing check does.
 *
 * This file and server/pq.ts are the only ones that may touch ML-KEM, ML-DSA or SLH-DSA (decision 16).
 */
import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, decapsulate, diffieHellman, hkdfSync, sign, verify, type KeyObject } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { compositeMessage, handOffKey, kemCombine, kekFileKey } from './pq.ts'

export const PRIMITIVES = ['ML-KEM-1024', 'ML-DSA-65', 'SLH-DSA-SHA2-192s', 'ECDH-P-384', 'Ed25519', 'SHA-256', 'SHA-512', 'SHA3-256', 'HKDF-SHA-256', 'AES-256-GCM'] as const
export type Primitive = (typeof PRIMITIVES)[number]
export interface SelfTestCheck { name: string; primitives: Primitive[]; ok: boolean; ms: number; error?: string }
export interface SelfTestResult { ok: boolean; missing: Primitive[]; checks: SelfTestCheck[]; totalMs: number }

type Hex = string
interface Vectors {
  digests: { message: Hex; sha256: Hex; sha512: Hex; sha3_256: Hex }
  hkdf: { ikm: Hex; salt: Hex; info: Hex; length: number; okm: Hex }
  gcm: { key: Hex; nonce: Hex; plaintext: Hex; ciphertext: Hex; tag: Hex }
  mlkem1024: { dk: Hex; c: Hex; k: Hex }
  mldsa65: { pk: Hex; message: Hex; context: Hex; signature: Hex }
  slhdsaSha2_192s: { pk: Hex; message: Hex; context: Hex; signature: Hex }
  compositeKem: { ek: string; dk: string; c: string; k: string }
  compositeSignature: { m: string; ctx: string; pk: string; sk: string; s: string; sWithContext: string }
  layer: { handOff: { inputs: { mlkemSS: Hex; tradSS: Hex; tradCT: Hex; tradPK: Hex; nonce: Hex; plaintext: Hex }; combined: Hex; header: Hex; contentKey: Hex; ciphertext: Hex; tag: Hex }; signingKeyFile: { inputs: { kek: Hex; purpose: string; keyId: string }; contentKey: Hex } }
}
let cached: Vectors | null = null
/** The known answers, read once from the file beside this one. */
export function pqVectors(): Vectors {
  cached ??= JSON.parse(readFileSync(join(import.meta.dirname, 'pq-vectors.json'), 'utf8')) as Vectors
  return cached
}

const hex = (s: string): Buffer => Buffer.from(s, 'hex'), b64 = (s: string): Buffer => Buffer.from(s, 'base64')
const same = (a: Buffer, b: Buffer): boolean => a.length === b.length && Buffer.compare(a, b) === 0
const flip = (b: Buffer, i: number): Buffer => { const c = Buffer.from(b); c[i % c.length]! ^= 1; return c }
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

/**
 * Runs the eleven checks once. `unknown` exists for the tests alone: it swaps that primitive's object identifier or name
 * for one the runtime does not have, so a test sees what a runtime without it would meet. Production never passes it.
 */
export function pqSelfTest(o: { unknown?: Primitive } = {}): SelfTestResult {
  const v = pqVectors()
  const OIDS: Record<string, [string, string]> = { 'ML-KEM-1024': ['2.16.840.1.101.3.4.4.3', '2.16.840.1.101.3.4.4.99'], 'ML-DSA-65': ['2.16.840.1.101.3.4.3.18', '2.16.840.1.101.3.4.3.98'], 'SLH-DSA-SHA2-192s': ['2.16.840.1.101.3.4.3.22', '2.16.840.1.101.3.4.3.97'], Ed25519: ['1.3.101.112', '1.3.101.199'], 'ECDH-P-384': ['1.3.132.0.34', '1.3.132.0.199'] }
  const NAMES: Record<string, [string, string]> = { 'SHA-256': ['sha256', 'sha255'], 'SHA-512': ['sha512', 'sha511'], 'SHA3-256': ['sha3-256', 'sha3-255'], 'HKDF-SHA-256': ['sha256', 'sha255'], 'AES-256-GCM': ['aes-256-gcm', 'aes-256-gcx'] }
  const oidOf = (p: Primitive): string => OIDS[p]![o.unknown === p ? 1 : 0]
  const nameOf = (p: Primitive): string => NAMES[p]![o.unknown === p ? 1 : 0]
  const spki = (p: Primitive, raw: Buffer): KeyObject => createPublicKey({ key: der(0x30, der(0x30, oid(oidOf(p))), der(0x03, Buffer.from([0]), raw)), format: 'der', type: 'spki' })
  const ecPub = (point: Buffer): KeyObject => createPublicKey({ key: der(0x30, der(0x30, oid('1.2.840.10045.2.1'), oid(oidOf('ECDH-P-384'))), der(0x03, Buffer.from([0]), point)), format: 'der', type: 'spki' })
  const mlkemExpanded = (dk: Buffer): KeyObject => createPrivateKey({ key: der(0x30, der(0x02, Buffer.from([0])), der(0x30, oid(oidOf('ML-KEM-1024'))), der(0x04, der(0x04, dk))), format: 'der', type: 'pkcs8' })
  const mlkemSeed = (seed: Buffer): KeyObject => createPrivateKey({ key: der(0x30, der(0x02, Buffer.from([0])), der(0x30, oid(oidOf('ML-KEM-1024'))), der(0x04, der(0x80, seed))), format: 'der', type: 'pkcs8' })
  const edPrivate = (raw: Buffer): KeyObject => createPrivateKey({ key: der(0x30, der(0x02, Buffer.from([0])), der(0x30, oid(oidOf('Ed25519'))), der(0x04, der(0x04, raw))), format: 'der', type: 'pkcs8' })
  const digest = (p: Primitive, b: Buffer): Buffer => createHash(nameOf(p)).update(b).digest()
  const checks: SelfTestCheck[] = []
  const check = (name: string, primitives: Primitive[], fn: () => boolean): void => {
    const t0 = process.hrtime.bigint()
    let ok = false, error: string | undefined
    try { ok = fn() === true; if (!ok) error = 'the known answer or the refusal did not hold' } catch (e) { error = `${(e as { code?: string }).code ?? (e as Error).name}: ${String((e as Error).message).split('\n')[0]!.slice(0, 140)}` }
    checks.push({ name, primitives, ok, ms: Number(process.hrtime.bigint() - t0) / 1e6, ...(error ? { error } : {}) })
  }
  const t0 = process.hrtime.bigint()
  const abc = hex(v.digests.message)
  check('SHA-256: the digest of "abc" (FIPS 180-4)', ['SHA-256'], () => same(digest('SHA-256', abc), hex(v.digests.sha256)))
  check('SHA-512: the digest of "abc" (FIPS 180-4)', ['SHA-512'], () => same(digest('SHA-512', abc), hex(v.digests.sha512)))
  check('SHA3-256: the digest of "abc" (FIPS 202)', ['SHA3-256'], () => same(digest('SHA3-256', abc), hex(v.digests.sha3_256)))
  check('HKDF-SHA-256: RFC 5869, test case 1', ['HKDF-SHA-256'], () => same(Buffer.from(hkdfSync(nameOf('HKDF-SHA-256'), hex(v.hkdf.ikm), hex(v.hkdf.salt), hex(v.hkdf.info), v.hkdf.length)), hex(v.hkdf.okm)))
  check('AES-256-GCM: the GCM specification\'s test case 14; a changed tag is refused', ['AES-256-GCM'], () => {
    const c = createCipheriv(nameOf('AES-256-GCM') as 'aes-256-gcm', hex(v.gcm.key), hex(v.gcm.nonce), { authTagLength: 16 })
    const body = Buffer.concat([c.update(hex(v.gcm.plaintext)), c.final()]), tag = c.getAuthTag()
    const d = createDecipheriv(nameOf('AES-256-GCM') as 'aes-256-gcm', hex(v.gcm.key), hex(v.gcm.nonce), { authTagLength: 16 }); d.setAuthTag(flip(tag, 0)); d.update(body)
    let refused = false
    try { d.final() } catch { refused = true }
    return same(body, hex(v.gcm.ciphertext)) && same(tag, hex(v.gcm.tag)) && refused
  })
  check('ML-KEM-1024: a NIST decapsulation vector; a changed ciphertext gives another secret', ['ML-KEM-1024'], () => {
    const k = mlkemExpanded(hex(v.mlkem1024.dk))
    return same(decapsulate(k, hex(v.mlkem1024.c)), hex(v.mlkem1024.k)) && !same(decapsulate(k, flip(hex(v.mlkem1024.c), 7)), hex(v.mlkem1024.k))
  })
  check('ML-DSA-65: a NIST verification vector; a changed signature is refused', ['ML-DSA-65'], () => {
    const key = { key: spki('ML-DSA-65', hex(v.mldsa65.pk)), context: hex(v.mldsa65.context) }
    return verify(null, hex(v.mldsa65.message), key, hex(v.mldsa65.signature)) && !verify(null, hex(v.mldsa65.message), key, flip(hex(v.mldsa65.signature), 40))
  })
  check('SLH-DSA-SHA2-192s: a NIST verification vector; a changed signature is refused', ['SLH-DSA-SHA2-192s'], () => {
    const key = { key: spki('SLH-DSA-SHA2-192s', hex(v.slhdsaSha2_192s.pk)), context: hex(v.slhdsaSha2_192s.context) }
    return verify(null, hex(v.slhdsaSha2_192s.message), key, hex(v.slhdsaSha2_192s.signature)) && !verify(null, hex(v.slhdsaSha2_192s.message), key, flip(hex(v.slhdsaSha2_192s.signature), 40))
  })
  check('the hand-off\'s KEM, id-MLKEM1024-ECDH-P384-SHA3-256: Composite ML-KEM draft 24\'s vector; a changed ML-KEM ciphertext gives another secret', ['ML-KEM-1024', 'ECDH-P-384', 'SHA3-256'], () => {
    const ek = b64(v.compositeKem.ek), dk = b64(v.compositeKem.dk), c = b64(v.compositeKem.c)
    const tradPK = ek.subarray(1568), tradCT = c.subarray(1568)
    const ecdh = createPrivateKey({ key: dk.subarray(64), format: 'der', type: 'sec1' })
    const tradSS = diffieHellman({ privateKey: ecdh, publicKey: ecPub(tradCT) })
    const ss = (ct: Buffer): Buffer => {
      if (o.unknown === 'SHA3-256') createHash(nameOf('SHA3-256'))
      return kemCombine(decapsulate(mlkemSeed(dk.subarray(0, 64)), ct.subarray(0, 1568)), tradSS, tradCT, tradPK)
    }
    return same(ss(c), b64(v.compositeKem.k)) && !same(ss(flip(c, 5)), b64(v.compositeKem.k))
  })
  check('the composite signature, id-MLDSA65-Ed25519-SHA512: RFC 10073\'s vector in both halves, without and with its context; its Ed25519 half reproduced; a changed signature is refused', ['ML-DSA-65', 'Ed25519', 'SHA-512'], () => {
    const label = Buffer.from('COMPSIG-MLDSA65-Ed25519-SHA512', 'ascii')
    const m = b64(v.compositeSignature.m), ctx = b64(v.compositeSignature.ctx), pk = b64(v.compositeSignature.pk), sk = b64(v.compositeSignature.sk)
    if (o.unknown === 'SHA-512') createHash(nameOf('SHA-512'))
    const ok = (s: Buffer, context: Buffer): boolean => {
      const mp = compositeMessage(m, context)
      return verify(null, mp, { key: spki('ML-DSA-65', pk.subarray(0, 1952)), context: label }, s.subarray(0, 3309)) && verify(null, mp, spki('Ed25519', pk.subarray(1952)), s.subarray(3309))
    }
    const s = b64(v.compositeSignature.s), sc = b64(v.compositeSignature.sWithContext)
    return ok(s, Buffer.alloc(0)) && ok(sc, ctx) && same(sign(null, compositeMessage(m, Buffer.alloc(0)), edPrivate(sk.subarray(32))), s.subarray(3309)) && !ok(flip(s, 100), Buffer.alloc(0)) && !ok(flip(s, 3320), Buffer.alloc(0))
  })
  check('QED\'s own layer: the combiner, the content key bound to the header and the sealed bytes equal the Python known answer; a changed tag is refused', ['SHA3-256', 'HKDF-SHA-256', 'AES-256-GCM'], () => {
    const h = v.layer.handOff, i = h.inputs, header = hex(h.header)
    if (o.unknown === 'SHA3-256') createHash(nameOf('SHA3-256'))
    if (o.unknown === 'HKDF-SHA-256') hkdfSync(nameOf('HKDF-SHA-256'), Buffer.alloc(32), Buffer.alloc(0), Buffer.alloc(0), 32)
    const combined = kemCombine(hex(i.mlkemSS), hex(i.tradSS), hex(i.tradCT), hex(i.tradPK))
    const key = handOffKey(combined, header)
    const c = createCipheriv(nameOf('AES-256-GCM') as 'aes-256-gcm', key, hex(i.nonce), { authTagLength: 16 }); c.setAAD(header)
    const body = Buffer.concat([c.update(hex(i.plaintext)), c.final()]), tag = c.getAuthTag()
    const opens = (t: Buffer): boolean => { const d = createDecipheriv('aes-256-gcm', key, hex(i.nonce), { authTagLength: 16 }); d.setAAD(header); d.setAuthTag(t); d.update(body); try { d.final(); return true } catch { return false } }
    const f = v.layer.signingKeyFile
    return same(combined, hex(h.combined)) && same(key, hex(h.contentKey)) && same(body, hex(h.ciphertext)) && same(tag, hex(h.tag)) && opens(tag) && !opens(flip(tag, 3)) && same(kekFileKey(hex(f.inputs.kek), f.inputs.purpose, f.inputs.keyId), hex(f.contentKey))
  })
  const totalMs = Number(process.hrtime.bigint() - t0) / 1e6
  const failed = checks.filter((c) => !c.ok)
  const passing = new Set(checks.filter((c) => c.ok).flatMap((c) => c.primitives))
  const shared = failed.length ? failed.map((c) => c.primitives).reduce((a, b) => a.filter((x) => b.includes(x))).filter((p) => !passing.has(p)) : []
  const rest = [...new Set(failed.flatMap((c) => c.primitives))]
  const missing = shared.length ? shared : rest.filter((p) => !passing.has(p)).length ? rest.filter((p) => !passing.has(p)) : rest
  return { ok: failed.length === 0, missing, checks, totalMs }
}

/** The sentence a start stops with when the self-test fails: it names what is missing and what to do. */
export function selfTestRefusal(r: SelfTestResult, where: string): string | null {
  if (r.ok) return null
  return `${where} stops: the post-quantum self-test failed for ${r.missing.join(', ')} (ADR-6, decision 13). This runtime lacks a primitive QED needs or computes it wrongly; nothing was signed, opened or verified. Run it on the Node version the project requires (package.json "engines"). ${r.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.error ?? 'failed'}`).join('; ')}`
}
