/**
 * The simulator of AWS KMS's signing subset (the documented subset server/adapters/aws-kms uses): `POST /` with `X-Amz-Target: TrentService.GetPublicKey` or
 * `TrentService.Sign`, a JSON body, Signature Version 4 on the request. It signs with REAL keys (node:crypto): Ed25519 for ECC_NIST_EDWARDS25519, P-256 for
 * ECC_NIST_P256 (DER signature, as the documentation says), ML-DSA-65 for ML_DSA_65, so an adapter's signature check is not a rubber stamp. Errors are the
 * documented names and statuses. It verifies the request's SigV4 signature itself, from the received request, not from the adapter's code.
 *
 * Read 10 Dec 2026 (the same pages as the adapter): API_Sign, API_GetPublicKey, CommonErrors, create-signed-request. Offers exactly the adapter's abilities.
 * The JSON error body (`{"__type": "<Name>", "message": "..."}`) is the AWS JSON 1.1 convention, not printed on those pages: NOT VERIFIED against a page.
 */
import { createHash, createHmac, generateKeyPairSync, sign as nodeSign, timingSafeEqual, type KeyObject } from 'node:crypto'
import type { Abilities } from '../../server/ports/common.ts'
import type { SimProvider, SimRequest, SimResponse } from '../host.ts'

export const abilities: Abilities = {
  lookupByReference: false, idempotency: { supported: false, windowMs: null }, refunds: false, partFills: false, webhooks: false, statements: false, retentionMs: null,
  source: [
    { url: 'https://docs.aws.amazon.com/kms/latest/APIReference/API_Sign.html', readOn: '2026-12-10' },
    { url: 'https://docs.aws.amazon.com/kms/latest/APIReference/API_GetPublicKey.html', readOn: '2026-12-10' },
    { url: 'https://docs.aws.amazon.com/kms/latest/APIReference/CommonErrors.html', readOn: '2026-12-10' },
    { url: 'https://docs.aws.amazon.com/IAM/latest/UserGuide/create-signed-request.html', readOn: '2026-12-10' },
    { url: 'https://docs.aws.amazon.com/general/latest/gr/kms.html', readOn: '2026-12-10' },
  ],
}

export type KeySpec = 'ECC_NIST_P256' | 'ECC_NIST_EDWARDS25519' | 'ML_DSA_65'
const SIGNING: Readonly<Record<KeySpec, string>> = { ECC_NIST_P256: 'ECDSA_SHA_256', ECC_NIST_EDWARDS25519: 'ED25519_SHA_512', ML_DSA_65: 'ML_DSA_SHAKE_256' }
export interface SimKey { alias: string; keyId: string; spec: KeySpec; usage: 'SIGN_VERIFY' | 'ENCRYPT_DECRYPT'; enabled: boolean; priv: KeyObject; spkiDer: Buffer; signs: number }
export interface KmsSim extends SimProvider {
  readonly accessKey: string
  readonly secretKey: string
  readonly keys: Map<string, SimKey>
  /** Make a key under an alias (what the owner does in AWS). */
  createKey(alias: string, spec: KeySpec, o?: { usage?: SimKey['usage']; enabled?: boolean }): SimKey
  /** Corrupt the next signature (flip one byte) to prove the adapter's own check refuses it. */
  corruptNextSignature: boolean
  now: () => number
}

/** r then s (IEEE P1363) as the DER SEQUENCE of two INTEGERs a KMS ECDSA signature is. */
function p1363ToDer(sig: Buffer): Buffer {
  const int = (b: Buffer): Buffer => { let v = b; while (v.length > 1 && v[0] === 0) v = v.subarray(1); if (v[0]! & 0x80) v = Buffer.concat([Buffer.from([0]), v]); return Buffer.concat([Buffer.from([0x02, v.length]), v]) }
  const body = Buffer.concat([int(sig.subarray(0, 32)), int(sig.subarray(32, 64))])
  return Buffer.concat([Buffer.from([0x30, body.length]), body])
}
const sha256 = (b: string | Buffer): string => createHash('sha256').update(b).digest('hex')
const hm = (k: string | Buffer, s: string): Buffer => createHmac('sha256', k).update(s).digest()
const err = (status: number, type: string, message: string): SimResponse => ({ status, headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amzn-errortype': type }, body: JSON.stringify({ __type: type, message }) })
const ok = (o: unknown): SimResponse => ({ status: 200, headers: { 'content-type': 'application/x-amz-json-1.1' }, body: JSON.stringify(o) })
const enc = (s: string): string => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)

export function simulator(o: { now?: () => number } = {}): KmsSim {
  const accessKey = 'AKIAIOSFODNN7EXAMPLE', secretKey = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'
  const s: KmsSim = {
    id: 'aws-kms', abilities, accessKey, secretKey, keys: new Map(), corruptNextSignature: false, now: o.now ?? Date.now,
    createKey(alias, spec, opt = {}) {
      const kp = spec === 'ECC_NIST_P256' ? generateKeyPairSync('ec', { namedCurve: 'prime256v1' }) : spec === 'ECC_NIST_EDWARDS25519' ? generateKeyPairSync('ed25519') : generateKeyPairSync('ml-dsa-65')
      const key: SimKey = { alias, keyId: `1234abcd-12ab-34cd-56ef-${(s.keys.size + 1).toString(16).padStart(12, '0')}`, spec, usage: opt.usage ?? 'SIGN_VERIFY', enabled: opt.enabled ?? true, priv: kp.privateKey, spkiDer: kp.publicKey.export({ format: 'der', type: 'spki' }) as Buffer, signs: 0 }
      s.keys.set(alias, key)
      return key
    },
    reset() { s.keys.clear(); s.corruptNextSignature = false },
    handle(req: SimRequest): SimResponse {
      if (req.method !== 'POST' || req.path !== '/') return err(404, 'UnknownOperationException', 'Not found.')
      // --- Signature Version 4, rebuilt from what was received
      const auth = String(req.headers.authorization ?? '')
      const m = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([a-z0-9-]+)\/kms\/aws4_request, SignedHeaders=([a-z0-9;-]+), Signature=([0-9a-f]{64})$/.exec(auth)
      if (!m) return err(403, 'IncompleteSignature', 'Authorization header requires the Credential, SignedHeaders and Signature parameters.')
      const [, key, day, region, signedList, sig] = m as unknown as [string, string, string, string, string, string]
      if (region !== 'ap-south-1') return err(403, 'InvalidSignatureException', `Credential should be scoped to the Region ap-south-1, not ${region}.`)
      if (key !== accessKey) return err(403, 'UnrecognizedClientException', 'The security token included in the request is invalid.')
      const amz = String(req.headers['x-amz-date'] ?? '')
      if (!/^\d{8}T\d{6}Z$/.test(amz) || amz.slice(0, 8) !== day) return err(403, 'IncompleteSignature', 'Date must be in ISO 8601 basic format and match the credential scope.')
      // a request is good for 5 minutes either side of the signer's clock (the 5-minute window is recalled from AWS's SigV4 description; the pages read on 10 Dec do not print it: NOT VERIFIED)
      const at = Date.UTC(+amz.slice(0, 4), +amz.slice(4, 6) - 1, +amz.slice(6, 8), +amz.slice(9, 11), +amz.slice(11, 13), +amz.slice(13, 15))
      if (Math.abs(s.now() - at) > 5 * 60_000) return err(403, 'InvalidSignatureException', 'Signature expired: the request date is more than 5 minutes from the server\'s time.')
      const names = signedList.split(';')
      if (!names.includes('host') || !names.includes('x-amz-date') || names.join(';') !== [...names].sort().join(';')) return err(403, 'IncompleteSignature', 'SignedHeaders must include host and x-amz-date, in alphabetical order.')
      const query = [...req.query.entries()].map(([k, v]) => [enc(k), enc(v)] as const).sort().map(([k, v]) => `${k}=${v}`).join('&')
      const headerLines = names.map((n) => `${n}:${String(req.headers[n] ?? '').trim()}\n`).join('')
      const canonical = ['POST', `/aws-kms${req.path}`, query, headerLines, signedList, sha256(req.body)].join('\n')
      const kSigning = hm(hm(hm(hm(`AWS4${secretKey}`, day), region), 'kms'), 'aws4_request')
      const want = createHmac('sha256', kSigning).update(['AWS4-HMAC-SHA256', amz, `${day}/${region}/kms/aws4_request`, sha256(canonical)].join('\n')).digest()
      if (!timingSafeEqual(want, Buffer.from(sig, 'hex'))) return err(403, 'InvalidSignatureException', 'The request signature we calculated does not match the signature you provided.')
      // --- the operation
      if (req.headers['content-type'] !== 'application/x-amz-json-1.1') return err(400, 'SerializationException', 'Content-Type must be application/x-amz-json-1.1.')
      const target = String(req.headers['x-amz-target'] ?? '')
      let j: Record<string, unknown>
      try { j = JSON.parse(req.body.toString('utf8')) as Record<string, unknown> } catch { return err(400, 'SerializationException', 'Start of structure or map found where not expected.') }
      const k = typeof j.KeyId === 'string' ? s.keys.get(j.KeyId) ?? [...s.keys.values()].find((x) => x.keyId === j.KeyId) : undefined
      if (target === 'TrentService.GetPublicKey') {
        if (!k) return err(400, 'NotFoundException', `Alias ${String(j.KeyId)} is not found.`)
        return ok({ KeyId: `arn:aws:kms:ap-south-1:111122223333:key/${k.keyId}`, KeySpec: k.spec, CustomerMasterKeySpec: k.spec, KeyUsage: k.usage, PublicKey: k.spkiDer.toString('base64'), SigningAlgorithms: [SIGNING[k.spec]] })
      }
      if (target === 'TrentService.Sign') {
        if (!k) return err(400, 'NotFoundException', `Alias ${String(j.KeyId)} is not found.`)
        if (!k.enabled) return err(400, 'DisabledException', `${k.keyId} is disabled.`)
        if (k.usage !== 'SIGN_VERIFY') return err(400, 'InvalidKeyUsageException', 'The key usage is not SIGN_VERIFY.')
        if (typeof j.Message !== 'string' || j.Message.length === 0) return err(400, 'ValidationException', "1 validation error detected: Value at 'message' failed to satisfy constraint: Member must have length greater than or equal to 1")
        const message = Buffer.from(j.Message, 'base64')
        if (message.length > 4096) return err(400, 'ValidationException', "Value at 'message' failed to satisfy constraint: Member must have length less than or equal to 4096")
        if (j.MessageType !== undefined && j.MessageType !== 'RAW') return err(400, 'ValidationException', 'This simulator signs RAW messages only.')
        if (j.SigningAlgorithm !== SIGNING[k.spec]) return err(400, 'InvalidKeyUsageException', 'The signing algorithm is incompatible with the type of key material in the KMS key (KeySpec).')
        const raw = k.spec === 'ECC_NIST_P256' ? p1363ToDer(nodeSign('sha256', message, { key: k.priv, dsaEncoding: 'ieee-p1363' })) : nodeSign(null, message, k.priv)
        if (s.corruptNextSignature) { s.corruptNextSignature = false; raw[raw.length - 1]! ^= 1 }
        k.signs++
        return ok({ KeyId: `arn:aws:kms:ap-south-1:111122223333:key/${k.keyId}`, Signature: raw.toString('base64'), SigningAlgorithm: SIGNING[k.spec] })
      }
      return err(400, 'UnknownOperationException', 'The action is not recognised.')
    },
  }
  return s
}
