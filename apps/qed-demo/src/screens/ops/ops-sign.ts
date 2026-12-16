/**
 * The device's passkey prompt for the operator console (R17 OPS), over a challenge the server made: the hash of a proposal, for its
 * proposer or its approver. @simplewebauthn/browser 14: startAuthentication({ optionsJSON }) (simplewebauthn.dev, read 10 Dec 2026).
 */
import { startAuthentication, WebAuthnError } from '@simplewebauthn/browser'
import { ApiError } from '../../lib/core.ts'

export type Begin = { challengeId: string; options: Record<string, unknown> }

/** A closed or timed-out prompt signs nothing, and says so. */
export async function signWithPasskey(b: Begin): Promise<unknown> {
  try { return await startAuthentication({ optionsJSON: b.options as never }) } catch (e) {
    throw new ApiError(0, 'passkey_cancelled', e instanceof WebAuthnError && e.name === 'NotAllowedError' ? 'The passkey prompt was closed or timed out. Nothing was signed.' : 'Your device could not sign with the passkey. Nothing was signed.')
  }
}
