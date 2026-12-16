/**
 * R17 G-DEPLOY: signing in at the new address with a passkey made at the earlier one (ADR-0017). The sign-in asks the server for the
 * earlier relying-party id; a browser that cannot use it there refuses before any prompt, and the person reads what happened, that
 * nothing was signed, and the three ways that work now, with no internal code. A sign-in where every passkey was made at the earlier
 * address says so, so the interface offers one made here.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@simplewebauthn/browser', async (orig) => ({ ...(await orig<typeof import('@simplewebauthn/browser')>()), startAuthentication: vi.fn(), startRegistration: vi.fn() }))
vi.mock('./core.ts', async (orig) => ({ ...(await orig<typeof import('./core.ts')>()), api: vi.fn(), setCsrf: vi.fn() }))
vi.mock('./update.ts', () => ({ duringCeremony: <T>(f: () => Promise<T>) => f() }))

const browserLib = await import('@simplewebauthn/browser')
const core = await import('./core.ts')
const { signInWithEarlierPasskey } = await import('./passkey.ts')
const api = vi.mocked(core.api)
const start = vi.mocked(browserLib.startAuthentication)

afterEach(() => { vi.clearAllMocks() })

describe('signInWithEarlierPasskey', () => {
  it('asks for the earlier relying-party id, and reports that every passkey was made there', async () => {
    api.mockResolvedValueOnce({ challengeId: 'ch_1', options: { challenge: 'c', rpId: 'old.example' } })
    api.mockResolvedValueOnce({ csrf: 'k', addPasskeyHere: true })
    start.mockResolvedValueOnce({ id: 'cred' } as never)
    await expect(signInWithEarlierPasskey('old.example')).resolves.toEqual({ addPasskeyHere: true })
    expect(api.mock.calls[0]).toEqual(['POST', '/api/auth/passkey/login/begin', { passkeyMadeAt: 'previous' }])
    expect(api.mock.calls[1]![1]).toBe('/api/auth/passkey/login/finish')
  })
  it('a browser that cannot use it here: what happened, nothing signed, the ways that work now, and no internal code', async () => {
    api.mockResolvedValueOnce({ challengeId: 'ch_2', options: { challenge: 'c', rpId: 'old.example' } })
    start.mockRejectedValueOnce(new browserLib.WebAuthnError({ message: 'The RP ID "old.example" is invalid for this domain', code: 'ERROR_INVALID_RP_ID', cause: new Error('SecurityError') }))
    const e = (await signInWithEarlierPasskey('old.example').then(() => null, (x: unknown) => x)) as { code: string; message: string }
    expect(e.code).toBe('passkey_earlier_unsupported')
    expect(e.message).toMatch(/^This browser cannot use a passkey made at old\.example\. Nothing was signed\./)
    expect(e.message).toMatch(/password/); expect(e.message).toMatch(/recovery code/); expect(e.message).toMatch(/another browser/)
    expect(e.message).not.toMatch(/ERROR_|RP ID|rpId|SecurityError/)
    expect(api).toHaveBeenCalledTimes(1) // nothing was sent to finish
  })
})
