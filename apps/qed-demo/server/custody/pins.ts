/**
 * Pinned public keys and signing purposes (R17 CUSTODY round 2, review M1 and M4).
 *
 * M1: "the signature verifies under the key the custodian just named" proves nothing when one answer carries both. A key reference's expected public key is PINNED
 * (from configuration, or recorded once by the start check, `recordPins`), and a signature is accepted only when the key that made it equals the pin. A swapped
 * helper, another key left in the token under the same label, or a service answering with another key all fail here, and the router verifies the signature itself under
 * the pin.
 *
 * M4: a key reference signs only messages that begin with its purpose's own prefix (default `QED-SIGN-V1:<purpose>:`, the purpose being the reference's first part). A
 * purpose may register its own prefix (the post-quantum lane's composite registers its standard's fixed prefix for `signer`). Until the framework's approval fix lands,
 * `sign` is not exposed to agents or flows; the prefix keeps one purpose's key from signing another purpose's bytes.
 */
import type { KeyCustodyPort } from '../ports/key-custody.ts'
import { custodyFailure, type CustodyCode } from './types.ts'

export type Pins = Readonly<Record<string, string>>
/** A pin source that decides for itself (the persistent store raises the incident): `check` throws. */
export interface PinCheck { check(keyRef: string, publicKeyHex: string, o: { required: boolean }): void; snapshot(): Pins; record?(keyRef: string, publicKeyHex: string, reason: string): void }
export type PinSource = Pins | PinCheck
const isCheck = (p: PinSource | undefined): p is PinCheck => p !== undefined && typeof (p as PinCheck).check === 'function'
/** A reference with no pin signs nothing. */
export function requirePinned(pins: PinSource | undefined, keyRef: string): void { if (isCheck(pins) ? pins.snapshot()[keyRef] === undefined : (pins as Pins | undefined)?.[keyRef] === undefined) throw custodyFailure('refused', 'unpinned', `No public key is pinned for ${keyRef}: it signs nothing until the key ceremony has recorded one.`) }
export function checkPin(source: PinSource | undefined, keyRef: string, publicKeyHex: string, o: { required: boolean }): void {
  if (isCheck(source)) return source.check(keyRef, publicKeyHex, o)
  const pins = source
  const pin = pins?.[keyRef]
  if (pin === undefined) { if (o.required) throw custodyFailure('refused', 'unpinned' satisfies CustodyCode, `No public key is pinned for ${keyRef}: it signs nothing until the start check has recorded one.`); return }
  if (pin !== publicKeyHex) throw custodyFailure('refused', 'key_changed' satisfies CustodyCode, `The key behind ${keyRef} is not the key pinned for it: nothing was signed or accepted.`)
}
/** A one-off snapshot of what a custodian says NOW (tests, and to produce the record an operator compares with the key ceremony's). It is trust on first use and is NOT a pin source for live: live pins come from the persistent, audited `PinStore` (pin-store.ts). */
export async function recordPins(custodian: KeyCustodyPort, keyRefs: readonly string[]): Promise<Pins> {
  const out: Record<string, string> = {}
  for (const r of keyRefs) out[r] = (await custodian.publicKey(r)).publicKeyHex
  return out
}

export type Purposes = Readonly<Record<string, Uint8Array>>
export const purposeOf = (keyRef: string): string => keyRef.split('/')[0]!
export const prefixOf = (keyRef: string, purposes?: Purposes): Buffer => Buffer.from(purposes?.[purposeOf(keyRef)] ?? Buffer.from(`QED-SIGN-V1:${purposeOf(keyRef)}:`, 'utf8'))
export function assertPurpose(keyRef: string, message: Buffer, purposes?: Purposes): void {
  const p = prefixOf(keyRef, purposes)
  if (message.length < p.length || !message.subarray(0, p.length).equals(p)) throw custodyFailure('refused', 'wrong_purpose' satisfies CustodyCode, `${keyRef} signs only messages that begin with its purpose's prefix.`)
}
/** The message a caller builds for a reference: the purpose's prefix, then the body. */
export const forPurpose = (keyRef: string, body: Buffer, purposes?: Purposes): Buffer => Buffer.concat([prefixOf(keyRef, purposes), body])
