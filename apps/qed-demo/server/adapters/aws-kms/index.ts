/**
 * AWS Key Management Service behind the Key custody port (R17 CUSTODY lane; ADR-3 section 2, "a cloud key service"). It holds either half of an ADR-6 composite
 * signing key: ECC_NIST_EDWARDS25519 (Ed25519) and ML_DSA_65 are both KMS key specs, and ECC_NIST_P256 is the third algorithm of the port.
 *
 * Read 10 Dec 2026:
 *   Sign        https://docs.aws.amazon.com/kms/latest/APIReference/API_Sign.html            (KeyId, Message 1 to 4096 bytes, MessageType RAW, SigningAlgorithm
 *               ECDSA_SHA_256 | ED25519_SHA_512 | ML_DSA_SHAKE_256; the answer's Signature is base64 and for ECDSA a DER object; errors NotFoundException,
 *               DisabledException, KMSInvalidStateException, InvalidKeyUsageException (all HTTP 400), KeyUnavailableException, KMSInternalException,
 *               DependencyTimeoutException (HTTP 500, "can be retried"))
 *   GetPublicKey https://docs.aws.amazon.com/kms/latest/APIReference/API_GetPublicKey.html  (the answer's PublicKey is a DER SubjectPublicKeyInfo; KeySpec includes
 *               ECC_NIST_P256, ECC_NIST_EDWARDS25519, ML_DSA_65; KeyUsage SIGN_VERIFY)
 *   CreateKey / CreateAlias https://docs.aws.amazon.com/kms/latest/APIReference/API_CreateAlias.html (alias pattern ^alias/[a-zA-Z0-9/_-]+$)
 *   Errors      https://docs.aws.amazon.com/kms/latest/APIReference/CommonErrors.html        (AccessDeniedException 403, UnrecognizedClientException 403,
 *               IncompleteSignature 403, ExpiredTokenException 403, ThrottlingException 400, ServiceUnavailable 503, InternalFailure 500)
 *   Signing     https://docs.aws.amazon.com/IAM/latest/UserGuide/create-signed-request.html  (Signature Version 4: canonical request, string to sign, derived key)
 *   Endpoints   https://docs.aws.amazon.com/general/latest/gr/kms.html                       (Asia Pacific (Mumbai) ap-south-1: kms.ap-south-1.amazonaws.com)
 * The request shape (POST /, `X-Amz-Target: TrentService.<Action>`, `Content-Type: application/x-amz-json-1.1`, JSON body) is the AWS JSON 1.1 protocol; the
 * pages above do not print the header values, so they are NOT VERIFIED against a page (the simulator and this adapter agree because they were written together).
 *
 * No test environment: AWS has no test-only host and no test-only access-key format, so there is none (README step 3); the simulator stands in until the
 * owner's account exists. The live address is a constant (Mumbai, where an Indian launch keeps its keys: IN-098); another region is a code change, not a setting.
 *
 * Every signature is checked here against the public key the service itself returns before it is handed on; a signature that does not verify is refused.
 */
import { createPublicKey } from 'node:crypto'
import { CallFailure, type Abilities, type Keyed } from '../../ports/common.ts'
import type { KeyCustodyPort } from '../../ports/key-custody.ts'
import { type Algorithm, contextOf, derToP1363, isKeyRef, messageOf, PUBLIC_KEY_BYTES, verifySignature, verifyVia } from '../../custody/algorithms.ts'
import { assertPurpose, checkPin, type Pins, type Purposes } from '../../custody/pins.ts'
import { custodyFailure, sha256Hex, type SignListener } from '../../custody/types.ts'
import { transportFailure } from '../http.ts'
import type { AdapterContext, AdapterInstance, AdapterModule } from '../types.ts'
import { signV4 } from './sigv4.ts'

export const KMS_HOST = 'kms.ap-south-1.amazonaws.com'
export const KMS_REGION = 'ap-south-1'
/** The credentials AWS's own documentation uses in its examples: the simulator accepts exactly these and no real credential is ever the simulator's. */
export const DOC_EXAMPLE_CREDENTIAL = 'AKIAIOSFODNN7EXAMPLE:wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'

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

/** A credential is `<access key id>:<secret access key>[:<session token>]`; the documented format of an access key id (20 characters, AKIA or ASIA) says it is a real account's. */
const CRED = /^(AKIA|ASIA)[A-Z0-9]{16}:[A-Za-z0-9/+=]{40}(:[A-Za-z0-9/+=_-]{16,2048})?$/
export function proveCredential(secret: string): 'test' | 'live' | 'unknown' { return CRED.test(secret) && !secret.split(':')[0]!.includes('EXAMPLE') ? 'live' : 'unknown' } // the documentation's example credential proves nothing: it is the simulator's, never `live`

const SPECS: Readonly<Record<string, { algorithm: Algorithm; signing: string }>> = {
  ECC_NIST_P256: { algorithm: 'ecdsa-p256', signing: 'ECDSA_SHA_256' },
  ECC_NIST_EDWARDS25519: { algorithm: 'ed25519', signing: 'ED25519_SHA_512' },
  ML_DSA_65: { algorithm: 'ml-dsa-65', signing: 'ML_DSA_SHAKE_256' },
}
/** A key reference becomes an alias QED created: `alias/qed/<reference>`. A "." is not in the alias pattern, so such a reference is refused, never rewritten. */
export const aliasOf = (keyRef: string): string => `alias/qed/${keyRef}`

export interface KmsClient extends KeyCustodyPort { readonly kind: 'cloud-kms' }

export function createAwsKms(ctx: AdapterContext, onSign?: SignListener, purposes?: Purposes): AdapterInstance {
  const [accessKey, secretKey, sessionToken] = (ctx.secret ?? DOC_EXAMPLE_CREDENTIAL).split(':') as [string, string, string | undefined]
  const url = new URL(`${ctx.baseUrl}/`)
  const region = ctx.settings.region ?? KMS_REGION
  // review M1: the expected public key of each reference, `pin.<reference>` = hex, from configuration or the start check's record (custody/pins.ts `recordPins`)
  const pins: Pins = Object.fromEntries(Object.entries(ctx.settings).filter(([k]) => k.startsWith('pin.')).map(([k, v]) => [k.slice(4), v]))

  async function call(target: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const payload = JSON.stringify(body)
    const headers = signV4({ method: 'POST', url, region, service: 'kms', accessKey, secretKey, sessionToken, now: ctx.now(), headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': `TrentService.${target}` }, body: payload })
    let res: Response
    try { res = await ctx.transport(url, { method: 'POST', headers, body: payload }) } catch (e) { throw transportFailure(e, 'AWS KMS') }
    let text: string
    try { text = (await res.text()).slice(0, 200_000) } catch (e) { throw transportFailure(e, 'AWS KMS') }
    let json: Record<string, unknown> = {}
    try { json = JSON.parse(text) as Record<string, unknown> } catch { /* handled by status below */ }
    if (res.status === 200) return json
    const type = String(json.__type ?? res.headers.get('x-amzn-errortype') ?? '').split(/[#:]/).pop() ?? ''
    const status = res.status
    if (type === 'NotFoundException') throw custodyFailure('refused', 'unknown_key', 'AWS KMS holds no key under that alias.')
    if (['DisabledException', 'KMSInvalidStateException', 'InvalidKeyUsageException'].includes(type)) throw custodyFailure('refused', 'denied', `AWS KMS refused: the key is not usable for signing (${type}).`)
    if (['AccessDeniedException', 'UnrecognizedClientException', 'IncompleteSignature', 'ExpiredTokenException', 'NotAuthorized', 'InvalidSignatureException'].includes(type) || status === 401 || status === 403) throw custodyFailure('refused', 'denied', `AWS KMS did not accept the credential or its permissions (${type || status}).`)
    // Only the shared transport decides "not sent" (lead's rule, 10 Dec): a documented "rejected, retry" answer (throttling, an internal or unavailable-key error) is still IN DOUBT here.
    if (type === 'ThrottlingException' || type === 'KeyUnavailableException' || type === 'KMSInternalException' || type === 'DependencyTimeoutException' || status === 503 || status === 500 || status === 408 || status === 409 || status === 425 || status === 429) throw new CallFailure('in-doubt', `AWS KMS declined the request for now (${type || status}); a signature is repeated by asking again, never assumed.`, { status, code: 'unavailable' })
    if (type === 'ValidationException' || type === 'ValidationError' || status === 400) throw custodyFailure('refused', 'bad_request', `AWS KMS found the request invalid (${type || status}).`)
    throw new CallFailure('in-doubt', `AWS KMS answered HTTP ${status} in a form that is not documented.`, { status })
  }

  async function publicKey(keyRef: string): Promise<{ keyRef: string; algorithm: Algorithm; publicKeyHex: string; signing: string }> {
    if (!isKeyRef(keyRef) || keyRef.includes('.')) throw custodyFailure('refused', 'bad_request', 'That is not a key reference a KMS alias can carry (letters, digits, "-", "_" and "/").')
    const j = await call('GetPublicKey', { KeyId: aliasOf(keyRef) })
    const spec = SPECS[String(j.KeySpec)]
    if (spec?.algorithm === 'ml-dsa-65') throw custodyFailure('refused', 'wrong_algorithm', 'This adapter does not hold ML-DSA keys: the composite signs its ML-DSA half with a context string, and KMS Sign has no context parameter, so it would sign with an empty one.')
    if (!spec || j.KeyUsage !== 'SIGN_VERIFY' || typeof j.PublicKey !== 'string') throw custodyFailure('refused', 'wrong_algorithm', 'The key is not an Ed25519, ECDSA P-256 or ML-DSA-65 signing key.')
    let raw: Buffer<ArrayBufferLike>
    try {
      const k = createPublicKey({ key: Buffer.from(j.PublicKey, 'base64'), format: 'der', type: 'spki' })
      raw = k.export(spec.algorithm === 'ecdsa-p256' ? { format: 'raw-public', type: 'uncompressed' } : { format: 'raw-public' })
    } catch { throw custodyFailure('refused', 'wrong_algorithm', 'AWS KMS returned a public key that is not a valid SubjectPublicKeyInfo.') }
    if (raw.length !== PUBLIC_KEY_BYTES[spec.algorithm]) throw custodyFailure('refused', 'wrong_algorithm', 'AWS KMS returned a public key of the wrong size for its key spec.')
    checkPin(pins, keyRef, raw.toString('hex'), { required: false })
    return { keyRef, algorithm: spec.algorithm, publicKeyHex: raw.toString('hex'), signing: spec.signing }
  }

  async function verify(req: { keyRef: string; messageHex: string; signatureHex: string; contextHex?: string }): Promise<{ readonly valid: boolean }> {
    return verifyVia((r) => publicKey(r), req, false, (code, m) => custodyFailure('refused', code, m))
  }
  async function sign(req: Keyed<{ keyRef: string; messageHex: string; contextHex?: string }>): Promise<{ readonly signatureHex: string }> {
    try { if (contextOf(req.contextHex).length > 0) throw custodyFailure('refused', 'context_unsupported', 'AWS KMS Sign has no context parameter: a non-empty context is refused, never replaced by an empty one.') } catch (e) { if ((e as { name?: string }).name === 'CallFailure') throw e; throw custodyFailure('refused', 'bad_request', (e as Error).message) }
    let message: Buffer
    try { message = messageOf(req.messageHex) } catch (e) { throw custodyFailure('refused', 'bad_request', (e as Error).message) }
    assertPurpose(req.keyRef, message, purposes) // round 4: the adapter enforces the purpose prefix itself, so a key used without the router still signs only its own purpose's messages
    checkPin(pins, req.keyRef, pins[req.keyRef] ?? '', { required: true }) // a key with no pin signs nothing
    const pk = await publicKey(req.keyRef) // refuses a key that is not the pinned one
    checkPin(pins, req.keyRef, pk.publicKeyHex, { required: true })
    const j = await call('Sign', { KeyId: aliasOf(req.keyRef), Message: message.toString('base64'), MessageType: 'RAW', SigningAlgorithm: pk.signing })
    if (typeof j.Signature !== 'string' || j.SigningAlgorithm !== pk.signing) throw new CallFailure('in-doubt', 'AWS KMS answered a signature in a form that is not documented.')
    let sig: Buffer<ArrayBufferLike> = Buffer.from(j.Signature, 'base64')
    try { if (pk.algorithm === 'ecdsa-p256') sig = derToP1363(sig) } catch { throw custodyFailure('refused', 'tampered', 'AWS KMS returned an ECDSA signature that is not DER.') }
    const signatureHex = sig.toString('hex')
    if (!verifySignature(pk.algorithm, pk.publicKeyHex, message, signatureHex)) throw custodyFailure('refused', 'tampered', 'AWS KMS returned a signature that does not verify under the public key it published for that alias.')
    onSign?.({ custodian: 'cloud-kms', keyRef: req.keyRef, algorithm: pk.algorithm, idempotencyKey: req.idempotencyKey, messageSha256: sha256Hex(message), at: ctx.now() })
    return { signatureHex }
  }

  const port: KmsClient = { kind: 'cloud-kms', verify, publicKey: async (r) => { const { signing: _s, ...k } = await publicKey(r); return k }, sign }
  return { ports: { 'key-custody': port } }
}

export const adapter: AdapterModule = {
  id: 'aws-kms', name: 'AWS Key Management Service (key custody)', ports: ['key-custody'], abilities, proveCredential,
  flavours: {
    simulator: { path: '/aws-kms' },
    'test-environment': null,
    live: { baseUrl: `https://${KMS_HOST}`, hosts: [KMS_HOST], credential: 'required' },
  },
  create: (ctx) => createAwsKms(ctx),
}
