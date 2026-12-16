/**
 * ADR-6 (accepted, amendments A1 to A9): the hybrid module's tests, on the product's own code (A9). Known answers from the
 * standards' files and from QED's Python known answer (server/pq-vectors.json); then every refusal the record claims:
 * either half alone, wrong lengths, the closed lists, a changed header byte, the installation id (A2), one key one purpose
 * (A1), and the dual signature of the long-lived purposes. The same cases ran first on the models in
 * docs/handoff/r17/pq-probe/layer.mjs; here they run on server/pq.ts.
 */
import { createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, sign } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  COMPOSITE, KEM, PqError, SLH, compositeSign, compositeVerify, compositeVerifyContext, encodeHeader, handOffKey, kekFileKey, kemCombine,
  kemDecapsulate, kemEncapsulate, newCompositeKey, newReceivingKey, newSlhKey, openHandOff, openUnderKek, openWithKey,
  parseEnvelope, publicOnly, readReceivingKeyFile, receivingKeyFile, sealHandOff, sealUnderKek, sealWithKey, signRecord,
  slhSign, slhVerify, verifyRecord, compositeSignVia, compositeMessage, compositeMessageContext, halfSign, halfPkcs8, halfFromPkcs8, halfVerify, type ReceivingKey,
} from './pq.ts'
import { pqVectors } from './pq-selftest.ts'

const v = pqVectors()
const hex = (s: string): Buffer => Buffer.from(s, 'hex'), b64 = (s: string): Buffer => Buffer.from(s, 'base64')
const der = (tag: number, ...parts: Buffer[]): Buffer => { const b = Buffer.concat(parts); const l = b.length < 128 ? [b.length] : b.length < 256 ? [0x81, b.length] : [0x82, b.length >> 8, b.length & 255]; return Buffer.concat([Buffer.from([tag, ...l]), b]) }
const oid = (s: string): Buffer => { const a = s.split('.').map(Number); const out = [40 * a[0]! + a[1]!]; for (let n of a.slice(2)) { const st = [n & 0x7f]; n = Math.floor(n / 128); while (n > 0) { st.unshift((n & 0x7f) | 0x80); n = Math.floor(n / 128) } out.push(...st) } return der(0x06, Buffer.from(out)) }
const code = (fn: () => unknown): string => { try { fn(); return 'accepted' } catch (e) { return e instanceof PqError ? e.code : `other: ${(e as Error).message}` } }
const INST = 'inst_0000000000000000', PURPOSE = 'qed/hand-off/kek/v1'
const RECORD = Buffer.from('qedkek1:kek_0000000000000000:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA:AAAAAAAA\n')

describe('known answers (ADR-6 section 2; the self-test carries the same)', () => {
  it('the combiner reproduces Composite ML-KEM draft 24\'s worked example for id-MLKEM1024-ECDH-P384-SHA3-256 (Appendix F)', () => {
    const e = (v.compositeKem as unknown as { combinerExample: Record<string, string> }).combinerExample
    expect(Buffer.from(e.Label!, 'hex').toString('ascii')).toBe('MLKEM1024-P384')
    expect(kemCombine(hex(e.mlkemSS!), hex(e.tradSS!), hex(e.tradCT!), hex(e.tradPK!)).toString('hex')).toBe(e.ss)
  })
  it('kemDecapsulate opens the draft\'s own vector for the pair to its secret', () => {
    const dk = b64(v.compositeKem.dk)
    const mlkem = createPrivateKey({ key: der(0x30, der(0x02, Buffer.from([0])), der(0x30, oid('2.16.840.1.101.3.4.4.3')), der(0x04, der(0x80, dk.subarray(0, 64)))), format: 'der', type: 'pkcs8' })
    const ecdh = createPrivateKey({ key: dk.subarray(64), format: 'der', type: 'sec1' })
    expect(kemDecapsulate({ mlkem, ecdh }, b64(v.compositeKem.c)).toString('base64')).toBe(v.compositeKem.k)
  })
  it('compositeVerifyContext verifies RFC 10073\'s vector for id-MLDSA65-Ed25519-SHA512, without and with its context', () => {
    const c = v.compositeSignature
    expect(compositeVerifyContext(b64(c.pk), b64(c.m), b64(c.s), Buffer.alloc(0))).toBe(true)
    expect(compositeVerifyContext(b64(c.pk), b64(c.m), b64(c.sWithContext), b64(c.ctx))).toBe(true)
    expect(compositeVerifyContext(b64(c.pk), b64(c.m), b64(c.sWithContext), Buffer.alloc(0))).toBe(false)
  })
  it('QED\'s own layer reproduces the Python known answer byte for byte, its real P-384 exchange included (A2)', () => {
    const h = v.layer.handOff as typeof v.layer.handOff & { p384: { receivingScalar: string; ephemeralScalar: string }; keyId: string; inputs: { mlkemCT: string; purpose: string; metadata: string; suite: number } }
    const i = h.inputs
    const scalar = (s: string) => createPrivateKey({ key: der(0x30, der(0x02, Buffer.from([1])), der(0x04, hex(s)), der(0xa0, oid('1.3.132.0.34'))), format: 'der', type: 'sec1' })
    const point = (p: string) => createPublicKey({ key: der(0x30, der(0x30, oid('1.2.840.10045.2.1'), oid('1.3.132.0.34')), der(0x03, Buffer.from([0]), hex(p))), format: 'der', type: 'spki' })
    expect(diffieHellman({ privateKey: scalar(h.p384.receivingScalar), publicKey: point(i.tradCT) }).toString('hex')).toBe(i.tradSS)
    expect(diffieHellman({ privateKey: scalar(h.p384.ephemeralScalar), publicKey: point(i.tradPK) }).toString('hex')).toBe(i.tradSS)
    const combined = kemCombine(hex(i.mlkemSS), hex(i.tradSS), hex(i.tradCT), hex(i.tradPK))
    expect(combined.toString('hex')).toBe(h.combined)
    const fields = { suite: i.suite, purpose: i.purpose, keyId: h.keyId, nonce: hex(i.nonce), keyMaterial: Buffer.concat([hex(i.mlkemCT), hex(i.tradCT)]), metadata: JSON.parse(i.metadata) as Record<string, unknown> }
    const header = encodeHeader({ ...fields, plaintextLength: hex(i.plaintext).length })
    expect(header.toString('hex')).toBe(h.header)
    expect(handOffKey(combined, header).toString('hex')).toBe(h.contentKey)
    const sealed = sealWithKey(handOffKey(combined, header), fields, hex(i.plaintext))
    expect(sealed.toString('hex')).toBe(h.header + h.ciphertext + h.tag)
    expect(openWithKey(hex(h.contentKey), parseEnvelope(sealed)).toString('hex')).toBe(i.plaintext)
  })
  it('a signing-key file under the key-encryption key reproduces its known answer', () => {
    const f = v.layer.signingKeyFile as typeof v.layer.signingKeyFile & { inputs: { nonce: string; plaintext: string }; header: string; ciphertext: string; tag: string }
    expect(kekFileKey(hex(f.inputs.kek), f.inputs.purpose, f.inputs.keyId).toString('hex')).toBe(f.contentKey)
    expect(sealUnderKek(hex(f.inputs.kek), f.inputs.purpose, f.inputs.keyId, hex(f.inputs.plaintext), hex(f.inputs.nonce)).toString('hex')).toBe(f.header + f.ciphertext + f.tag)
  })
})

describe('the hand-off (decisions 4 and 5; amendment A2)', () => {
  const rk = newReceivingKey(), other = newReceivingKey()
  const sealed = sealHandOff(rk.publicKey, PURPOSE, RECORD, { installation: INST })
  const own = { installation: INST, purpose: PURPOSE }
  const h = parseEnvelope(sealed)
  const rebuilt = (change: Partial<Parameters<typeof encodeHeader>[0]>): Buffer => Buffer.concat([encodeHeader({ suite: h.suite, purpose: h.purpose, keyId: h.keyId, nonce: h.nonce, plaintextLength: h.plaintextLength, keyMaterial: h.keyMaterial, metadata: h.metadata, ...change }), h.body, h.tag])
  it('sizes: public key, KEM ciphertext and key material 1,665 bytes', () => {
    expect(rk.publicKey.length).toBe(KEM.publicKey)
    expect(h.keyMaterial.length).toBe(KEM.ciphertext)
    expect(kemEncapsulate(rk.publicKey).ciphertext.length).toBe(KEM.ciphertext)
  })
  it('opens to the same bytes for its own installation, purpose and receiving key', () => {
    expect(openHandOff(rk, sealed, own).equals(RECORD)).toBe(true)
  })
  it('A2: another installation\'s id is refused by name, before anything is derived', () => {
    expect(code(() => openHandOff(rk, sealed, { installation: 'inst_1111111111111111', purpose: PURPOSE }))).toBe('pq_installation')
    expect(() => openHandOff(rk, sealed, { installation: 'inst_1111111111111111', purpose: PURPOSE })).toThrow(/for installation "inst_0000000000000000", not for this one/)
    expect(code(() => openHandOff(other, rebuilt({ metadata: { installation: 'inst_2222222222222222' } }), own))).toBe('pq_installation')
  })
  it('a hand-off with no installation is not even sealed', () => {
    expect(code(() => sealHandOff(rk.publicKey, PURPOSE, RECORD, { installation: '' }))).toBe('pq_installation')
  })
  it('another receiving key: refused by name', () => { expect(code(() => openHandOff(other, sealed, own))).toBe('pq_key') })
  it('either half alone is not enough: the right ML-KEM key with another ECDH key, and the reverse, are refused', () => {
    const swapEc: ReceivingKey = { ...rk, ecdh: other.ecdh }, swapMl: ReceivingKey = { ...rk, mlkem: other.mlkem }
    expect(code(() => openHandOff(swapEc, sealed, own))).toBe('pq_authentication')
    expect(code(() => openHandOff(swapMl, sealed, own))).toBe('pq_authentication')
  })
  it('every byte of the header changed in turn is refused, the 1,665 bytes of KEM ciphertext among them', () => {
    let accepted = 0
    for (let i = 0; i < h.header.length; i++) { const b = Buffer.from(sealed); b[i]! ^= 0x01; try { openHandOff(rk, b, own); accepted++ } catch { /* refused */ } }
    expect(accepted).toBe(0)
  })
  it('a changed ciphertext byte, a changed tag byte, a cut last byte and an added byte are refused', () => {
    const c = Buffer.from(sealed); c[h.header.length + 3]! ^= 1
    const t = Buffer.from(sealed); t[t.length - 1]! ^= 1
    expect(code(() => openHandOff(rk, c, own))).toBe('pq_authentication')
    expect(code(() => openHandOff(rk, t, own))).toBe('pq_authentication')
    expect(code(() => openHandOff(rk, sealed.subarray(0, sealed.length - 1), own))).toBe('pq_truncated')
    expect(code(() => openHandOff(rk, Buffer.concat([sealed, Buffer.from([0])]), own))).toBe('pq_length')
  })
  it('wrong key-material lengths are refused by name: ML-KEM ciphertext one byte short or long, none, only one half', () => {
    expect(code(() => openHandOff(rk, rebuilt({ keyMaterial: h.keyMaterial.subarray(1) }), own))).toBe('pq_length')
    expect(code(() => openHandOff(rk, rebuilt({ keyMaterial: Buffer.concat([Buffer.from([0]), h.keyMaterial]) }), own))).toBe('pq_length')
    expect(code(() => openHandOff(rk, rebuilt({ keyMaterial: Buffer.alloc(0) }), own))).toBe('pq_length')
    expect(code(() => openHandOff(rk, rebuilt({ keyMaterial: h.keyMaterial.subarray(KEM.mlkemCiphertext) }), own))).toBe('pq_length')
    expect(code(() => openHandOff(rk, rebuilt({ keyMaterial: h.keyMaterial.subarray(0, KEM.mlkemCiphertext) }), own))).toBe('pq_length')
  })
  it('the closed lists: another suite, an unlisted suite, format 1, an unlisted purpose and the other suite\'s purpose are refused by name', () => {
    expect(code(() => openHandOff(rk, rebuilt({ suite: 2 }), own))).toBe('pq_purpose')
    expect(code(() => openHandOff(rk, rebuilt({ suite: 3 }), own))).toBe('pq_suite')
    const f1 = Buffer.from(sealed); f1[4] = 1
    expect(code(() => openHandOff(rk, f1, own))).toBe('pq_format')
    expect(code(() => openHandOff(rk, rebuilt({ purpose: 'qed/hand-off/kek/v2' }), own))).toBe('pq_purpose')
    expect(code(() => openHandOff(rk, rebuilt({ purpose: 'qed/signing-key/stamp/v1' }), own))).toBe('pq_purpose')
    expect(code(() => openUnderKek(Buffer.alloc(32, 7), sealed, 'qed/signing-key/stamp/v1'))).toBe('pq_suite')
  })
  it('an ECDH part that is another point, off the curve, all zero or compressed is refused', () => {
    const withPoint = (pt: Buffer) => rebuilt({ keyMaterial: Buffer.concat([h.keyMaterial.subarray(0, KEM.mlkemCiphertext), pt]) })
    const another = generateKeyPairSync('ec', { namedCurve: 'P-384' }).publicKey.export({ type: 'spki', format: 'der' })
    const offCurve = Buffer.from(h.keyMaterial.subarray(KEM.mlkemCiphertext)); offCurve[96]! ^= 1
    const compressed = Buffer.from(h.keyMaterial.subarray(KEM.mlkemCiphertext)); compressed[0] = 0x02
    expect(code(() => openHandOff(rk, withPoint(another.subarray(another.length - 97)), own))).toBe('pq_authentication')
    expect(code(() => openHandOff(rk, withPoint(offCurve), own))).toBe('pq_point')
    expect(code(() => openHandOff(rk, withPoint(Buffer.alloc(97)), own))).toBe('pq_point')
    expect(code(() => openHandOff(rk, withPoint(compressed), own))).toBe('pq_point')
  })
  it('the receiving key file round-trips, and one whose halves do not match its public key is refused', () => {
    const back = readReceivingKeyFile(receivingKeyFile(rk))
    expect(back.id).toBe(rk.id)
    expect(openHandOff(back, sealed, own).equals(RECORD)).toBe(true)
    const j = JSON.parse(receivingKeyFile(rk).toString('utf8')) as Record<string, string>
    j.ecdh = JSON.parse(receivingKeyFile(other).toString('utf8')).ecdh as string
    expect(code(() => readReceivingKeyFile(Buffer.from(JSON.stringify(j))))).toBe('pq_key')
  })
})

describe('QED\'s own signatures (decisions 6 to 8; amendment A1)', () => {
  const k = newCompositeKey('qed/stamp/v1'), other = newCompositeKey('qed/stamp/v1')
  const record = Buffer.from(JSON.stringify({ installation: INST, mode: 'paper', store: 'main' }))
  const sig = compositeSign(k, record, 'qed/stamp/v1')
  const mOnly = sig.subarray(0, 3309), tOnly = sig.subarray(3309)
  it('sizes: signature 3,373 bytes, public key 1,984', () => { expect(sig.length).toBe(COMPOSITE.signature); expect(k.publicKey.length).toBe(COMPOSITE.publicKey) })
  it('a signature over a record verifies for its purpose', () => { expect(compositeVerify(k.publicKey, record, sig, 'qed/stamp/v1')).toBe(true) })
  it('the classical half alone is refused, bare or beside a zeroed ML-DSA half', () => {
    expect(code(() => compositeVerify(k.publicKey, record, tOnly, 'qed/stamp/v1'))).toBe('pq_length')
    expect(compositeVerify(k.publicKey, record, Buffer.concat([Buffer.alloc(3309), tOnly]), 'qed/stamp/v1')).toBe(false)
  })
  it('the post-quantum half alone is refused, bare or beside a zeroed Ed25519 half', () => {
    expect(code(() => compositeVerify(k.publicKey, record, mOnly, 'qed/stamp/v1'))).toBe('pq_length')
    expect(compositeVerify(k.publicKey, record, Buffer.concat([mOnly, Buffer.alloc(64)]), 'qed/stamp/v1')).toBe(false)
  })
  it('an Ed25519 signature over the record itself (not over M\'), beside a valid ML-DSA half, is refused', () => {
    expect(compositeVerify(k.publicKey, record, Buffer.concat([mOnly, sign(null, record, k.ed25519!)]), 'qed/stamp/v1')).toBe(false)
  })
  it('wrong lengths of signature and public key are refused by name', () => {
    expect(code(() => compositeVerify(k.publicKey, record, sig.subarray(0, sig.length - 1), 'qed/stamp/v1'))).toBe('pq_length')
    expect(code(() => compositeVerify(k.publicKey, record, Buffer.concat([sig, Buffer.from([0])]), 'qed/stamp/v1'))).toBe('pq_length')
    expect(code(() => compositeVerify(k.publicKey.subarray(1), record, sig, 'qed/stamp/v1'))).toBe('pq_length')
    expect(code(() => compositeVerify(Buffer.concat([k.publicKey, Buffer.from([0])]), record, sig, 'qed/stamp/v1'))).toBe('pq_length')
  })
  it('another key, one key\'s halves mixed with another\'s, and a changed record are refused', () => {
    expect(compositeVerify(other.publicKey, record, sig, 'qed/stamp/v1')).toBe(false)
    expect(compositeVerify(Buffer.concat([k.publicKey.subarray(0, 1952), other.publicKey.subarray(1952)]), record, sig, 'qed/stamp/v1')).toBe(false)
    const r = Buffer.from(record); r[5]! ^= 1
    expect(compositeVerify(k.publicKey, r, sig, 'qed/stamp/v1')).toBe(false)
  })
  it('a stamp\'s signature read as a checkpoint\'s, and a purpose outside the list, are refused', () => {
    expect(compositeVerify(k.publicKey, record, sig, 'qed/checkpoint/v1')).toBe(false)
    expect(code(() => compositeVerify(k.publicKey, record, sig, 'qed/stamp/v2' as never))).toBe('pq_purpose')
  })
  it('A1: one key, one purpose: the stamp key refuses to sign anything else, and keys are made for listed purposes only', () => {
    expect(code(() => compositeSign(k, record, 'qed/checkpoint/v1'))).toBe('pq_purpose')
    expect(code(() => newCompositeKey('qed/anything/v1' as never))).toBe('pq_purpose')
    expect(code(() => compositeSign(publicOnly(k), record, 'qed/stamp/v1'))).toBe('pq_key')
  })
  it('the same key signing the same record twice gives two different valid signatures: nothing may name a record by its signature', () => {
    const again = compositeSign(k, record, 'qed/stamp/v1')
    expect(again.equals(sig)).toBe(false)
    expect(compositeVerify(k.publicKey, record, again, 'qed/stamp/v1')).toBe(true)
  })
  it('the long-lived purposes carry SLH-DSA beside the composite; taking it away, or one made for another purpose, is refused', () => {
    const ck = newCompositeKey('qed/checkpoint-daily/v1'), sk = newSlhKey('qed/checkpoint-daily/v1')
    const daily = Buffer.from(JSON.stringify({ sequence: 42 }))
    const s = signRecord({ composite: ck, slh: sk }, daily, 'qed/checkpoint-daily/v1')
    expect(s.slh!.length).toBe(SLH.signature)
    expect(verifyRecord({ composite: ck.publicKey, slh: sk.publicKey }, daily, s, 'qed/checkpoint-daily/v1')).toBe(true)
    expect(code(() => verifyRecord({ composite: ck.publicKey, slh: sk.publicKey }, daily, { composite: s.composite, slh: null }, 'qed/checkpoint-daily/v1'))).toBe('pq_signature')
    expect(code(() => signRecord({ composite: ck }, daily, 'qed/checkpoint-daily/v1'))).toBe('pq_key')
    expect(code(() => slhSign(sk, daily, 'qed/release/v1'))).toBe('pq_purpose')
    expect(slhVerify(sk.publicKey, daily, s.slh!, 'qed/release/v1')).toBe(false)
    expect(code(() => newSlhKey('qed/stamp/v1'))).toBe('pq_purpose')
  }, 30_000)
})

describe('a file under the key-encryption key (suite 2): test 4 for a signing-key file', () => {
  const kek = Buffer.alloc(32, 5), plain = Buffer.from('{"format":"qed-signing-half/1"}')
  const sealed = sealUnderKek(kek, 'qed/signing-key/stamp/v1', 'signer/stamp/ed25519', plain)
  const h = parseEnvelope(sealed)
  it('opens for its purpose; every header byte changed in turn, a body byte, a tag byte, a cut and an added byte are refused', () => {
    expect(openUnderKek(kek, sealed, 'qed/signing-key/stamp/v1').equals(plain)).toBe(true)
    let accepted = 0
    for (let i = 0; i < h.header.length; i++) { const b = Buffer.from(sealed); b[i]! ^= 0x01; try { openUnderKek(kek, b, 'qed/signing-key/stamp/v1'); accepted++ } catch { /* refused */ } }
    expect(accepted).toBe(0)
    for (const i of [h.header.length, sealed.length - 1]) { const b = Buffer.from(sealed); b[i]! ^= 1; expect(code(() => openUnderKek(kek, b, 'qed/signing-key/stamp/v1'))).toBe('pq_authentication') }
    expect(code(() => openUnderKek(kek, sealed.subarray(0, sealed.length - 1), 'qed/signing-key/stamp/v1'))).toBe('pq_truncated')
    expect(code(() => openUnderKek(kek, Buffer.concat([sealed, Buffer.from([0])]), 'qed/signing-key/stamp/v1'))).toBe('pq_length')
    expect(code(() => openUnderKek(Buffer.alloc(32, 6), sealed, 'qed/signing-key/stamp/v1'))).toBe('pq_authentication')
  })
})

describe('one key per half, and the composite from two custodians (compositeSignVia)', () => {
  const k = newCompositeKey('qed/stamp/v1')
  const local = { mldsa: async (m: Buffer, c: Buffer | null) => halfSign('ml-dsa-65', k.mldsa!, m, c), ed25519: async (m: Buffer, c: Buffer | null) => halfSign('ed25519', k.ed25519!, m, c) }
  it('two halves signed apart give RFC 10073\'s composite, which verifies', async () => {
    const sig = await compositeSignVia(local, k.publicKey, Buffer.from('r'), 'qed/stamp/v1')
    expect(compositeVerify(k.publicKey, Buffer.from('r'), sig, 'qed/stamp/v1')).toBe(true)
    expect(compositeMessageContext(compositeMessage(Buffer.from('r'), Buffer.from('qed/stamp/v1')))).toBe('qed/stamp/v1')
    expect(compositeMessageContext(Buffer.from('not one'))).toBeNull()
  })
  it('an ML-DSA half signed without the label as its context, a half over other bytes, and a half of another key are caught', async () => {
    await expect(compositeSignVia({ ...local, mldsa: async (m) => halfSign('ml-dsa-65', k.mldsa!, m, null) }, k.publicKey, Buffer.from('r'), 'qed/stamp/v1')).rejects.toThrow(/label as its context/)
    await expect(compositeSignVia({ ...local, ed25519: async () => halfSign('ed25519', k.ed25519!, Buffer.from('other'), null) }, k.publicKey, Buffer.from('r'), 'qed/stamp/v1')).rejects.toThrow(/do not verify/)
    const other = newCompositeKey('qed/stamp/v1')
    await expect(compositeSignVia({ ...local, ed25519: async (m) => halfSign('ed25519', other.ed25519!, m, null) }, k.publicKey, Buffer.from('r'), 'qed/stamp/v1')).rejects.toThrow(/do not verify/)
    await expect(compositeSignVia({ ...local, ed25519: async () => Buffer.alloc(10) }, k.publicKey, Buffer.from('r'), 'qed/stamp/v1')).rejects.toThrow(/came back/)
  })
  it('pure Ed25519 takes no context; each half reads back from PKCS #8 as its own algorithm only', () => {
    expect(code(() => halfSign('ed25519', k.ed25519!, Buffer.from('m'), Buffer.from('ctx')))).toBe('pq_purpose')
    const der = halfPkcs8(k.mldsa!)
    expect(halfFromPkcs8('ml-dsa-65', der).asymmetricKeyType).toBe('ml-dsa-65')
    expect(code(() => halfFromPkcs8('ed25519', der))).toBe('pq_key')
    expect(halfVerify('ed25519', k.publicKey.subarray(1952), Buffer.from('m'), halfSign('ed25519', k.ed25519!, Buffer.from('m'), null), null)).toBe(true)
  })
})
