/**
 * Key custody port (ADR-3 section 2): a public key and a signature by key reference; the private key never leaves the custodian. Sealed file (paper), PKCS#11 (SoftHSM in tests, a hardware module in live), a cloud key service (live).
 *
 * R17 CUSTODY lane changes to this interface (the one the brief allows when a provider's documented behaviour cannot be expressed):
 *  - `sign` takes the MESSAGE (`messageHex`), not a digest (`digestHex`). PKCS#11's CKM_EDDSA signs a message (RFC 8032 pure Ed25519 hashes it inside), a cloud key service's
 *    ED25519_SHA_512 and ML_DSA_SHAKE_256 sign a message (`MessageType RAW`), and the ADR-6 composite signs one prepared message M' with both of its halves, so a digest field could not
 *    be honoured by any of them without signing the wrong bytes. ECDSA P-256 signs the message under SHA-256. A custodian that cannot sign the message as given refuses.
 *  - `contextHex` (round 3, from the post-quantum lane): the FIPS 204 context string, 0 to 255 bytes, in BOTH `sign` and `verify`. RFC 10073's composite signs its ML-DSA half with a
 *    non-empty context. Only ML-DSA has one; a custodian that cannot apply a context (PKCS#11, whose tokens hold no ML-DSA; AWS KMS, whose Sign has no context parameter) REFUSES a non-empty one
 *    with the code `context_unsupported`: it never signs or verifies with an empty context instead. A sign and a verify with different contexts do not match.
 *  - `verify` (a read): is this signature valid for this message under the key behind this reference, with this context.
 * `server/custody/algorithms.ts` fixes the algorithm names, sizes and encodings.
 */
import { definePort, type Keyed } from './common.ts'

export interface KeyCustodyPort {
  publicKey(keyRef: string): Promise<{ readonly keyRef: string; readonly algorithm: string; readonly publicKeyHex: string }>
  sign(req: Keyed<{ keyRef: string; messageHex: string; contextHex?: string }>): Promise<{ readonly signatureHex: string }>
  verify(req: { keyRef: string; messageHex: string; signatureHex: string; contextHex?: string }): Promise<{ readonly valid: boolean }>
}
export const PORT = definePort({ id: 'key-custody', reads: ['publicKey', 'verify'], changes: ['sign'] })
