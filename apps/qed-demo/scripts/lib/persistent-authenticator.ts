/**
 * A software authenticator whose key survives between runs of a script, so a second run of the demo seed can sign in with
 * the passkey the first run made. The key, the credential id, the user handle and the signature counter are written to the
 * seed's git-ignored mode-600 file (data/demo-accounts.json) and nowhere else. It is the same SoftAuthenticator the tests use
 * (server/softauthn.ts, which is not changed): it answers as Touch ID would and never reaches a browser.
 */
import { createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto'
import { SoftAuthenticator } from '../../server/softauthn.ts'

export interface SavedAuthenticator { credentialId: string; privateKeyPem: string; userHandle: string; counter: number }

export class PersistentAuthenticator extends SoftAuthenticator {
  constructor(origin: string, saved?: SavedAuthenticator) {
    super({ origin })
    if (!saved) return
    const key = createPrivateKey(saved.privateKeyPem)
    const jwk = createPublicKey(key).export({ format: 'jwk' }) as { x: string; y: string }
    // the base class holds these as readonly fields set in its constructor; a restored key replaces the fresh one
    Object.assign(this as unknown as Record<string, unknown>, { key, x: Buffer.from(jwk.x, 'base64url'), y: Buffer.from(jwk.y, 'base64url'), credentialId: Buffer.from(saved.credentialId, 'base64url'), counter: saved.counter })
    this.userHandle = saved.userHandle
  }
  /**
   * The signature counter follows the clock (hundredths of a second since 1 Jan 2026), so a script that signs in after another process
   * has signed with this key always presents a larger counter than the server last saw, and a run never needs the file to be current.
   */
  override get(options: { challenge: string; rpId?: string }, overrides: { origin?: string; type?: string } = {}): Record<string, unknown> {
    const self = this as unknown as { counter: number }
    self.counter = Math.max(self.counter, Math.floor((Date.now() - Date.UTC(2026, 0, 1)) / 10) - 1)
    return super.get(options, overrides)
  }
  snapshot(): SavedAuthenticator {
    const self = this as unknown as { key: KeyObject; counter: number }
    return { credentialId: this.id, privateKeyPem: self.key.export({ type: 'pkcs8', format: 'pem' }).toString(), userHandle: this.userHandle, counter: self.counter }
  }
}
