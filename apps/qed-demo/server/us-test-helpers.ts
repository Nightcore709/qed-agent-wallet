/**
 * How the US tests make approvals, in one place (R15). The engine verifies the stored passkey assertion over an approval's document, so a
 * test must not write an approval row or confirm one by hand: an owner's order goes through the kit's own ownerAction, and a prepared
 * conversion is signed by the owner's software passkey through the API's own path (server/test-passkey.ts approveWithPasskey).
 */
import type { NewAction } from './execute.ts'
import { approveWithPasskey } from './test-passkey.ts'
import type { Kit } from './testkit.ts'

export function confirmPrepared(k: Kit, q: { approvalId: string; docHash: string }): void {
  approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now())
}
/** An owner's order as the API makes one: a passkey-signed document of exactly this order (server/testkit.ts ownerAction). */
export function ownerOrder(k: Kit, n: Omit<NewAction, 'approvalId'>) {
  return k.ownerAction(n)
}
