/** What every custodian shares (R17 CUSTODY lane): the sign event for the audit log, the failure shape, and the admin side the port does not have. */
import { createHash } from 'node:crypto'
import { CallFailure } from '../ports/common.ts'
import type { KeyCustodyPort } from '../ports/key-custody.ts'
import type { Algorithm } from './algorithms.ts'

/** What a `Keyring` offers; anything that seals and opens with a bound context will do. */
export interface Sealer { encrypt(plain: Buffer, context: string): Buffer; decrypt(blob: Buffer, context: string): Buffer }

export interface PublicKeyInfo { readonly keyRef: string; readonly algorithm: Algorithm; readonly publicKeyHex: string }

/**
 * One signature made, for the audit trail (never a key, never the message itself: its SHA-256 only). The caller wires `onSign` to `audit()` so that a
 * signature without a record cannot happen where QED signs; a custodian with no listener signs nothing in `live` (the live start check refuses it).
 */
export interface SignEvent { readonly custodian: string; readonly keyRef: string; readonly algorithm: Algorithm; readonly idempotencyKey: string; readonly messageSha256: string; readonly at: number }
export type SignListener = (e: SignEvent) => void
export const sha256Hex = (b: Buffer): string => createHash('sha256').update(b).digest('hex')

/** What a custodian can do beyond the port: make a key, list the keys it holds. Operator commands, never an API route. */
export interface Custodian extends KeyCustodyPort {
  readonly kind: 'sealed-file' | 'pkcs11' | 'cloud-kms'
  /** Make a new key under this reference; an existing one is never replaced. */
  generate?(keyRef: string, algorithm: Algorithm): Promise<PublicKeyInfo>
  list?(): Promise<PublicKeyInfo[]>
}

export type CustodyCode = 'context_required' | 'context_unsupported' | 'unpinned' | 'key_changed' | 'wrong_purpose' | 'bad_request' | 'unknown_key' | 'key_exists' | 'tampered' | 'unavailable' | 'denied' | 'wrong_algorithm'
export const custodyFailure = (kind: CallFailure['kind'], code: CustodyCode, message: string): CallFailure => new CallFailure(kind, message, { code })
