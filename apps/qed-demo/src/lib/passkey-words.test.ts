/**
 * What the sign-in and sign-up pages say the device will ask for (R12: the words promise no particular biometric method;
 * R15, owner 28 Nov: the same words on every platform, naming no one vendor's feature).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebAuthnError } from '@simplewebauthn/browser'
import { ApiError } from './core.ts'
import { deviceWords, explain } from './passkey.ts'

const as = (userAgent: string, platform = '') => vi.stubGlobal('navigator', { userAgent, userAgentData: { platform } })
afterEach(() => { vi.unstubAllGlobals() })

describe('deviceWords', () => {
  it('is the same on every platform, names examples with one that is not a biometric, and names no vendor\'s feature', () => {
    const agents: [string, string][] = [
      ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', ''],
      ['Mozilla/5.0 (Linux; Android 15)', 'Android'],
      ['Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0)', 'macOS'],
      ['Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Windows'],
      ['Mozilla/5.0 (X11; Linux x86_64)', 'Linux'],
    ]
    const seen = new Set<string>()
    for (const [ua, platform] of agents) {
      as(ua, platform)
      const w = deviceWords()
      seen.add(w)
      expect(w, ua).toMatch(/^its usual check, such as /)
      expect(w, ua).toMatch(/PIN/)
      expect(w, ua).not.toMatch(/Touch ID|Face ID|Windows Hello|Mac|iPhone|Android|Apple|Google|Microsoft/)
    }
    expect(seen.size).toBe(1)
  })
})

describe('a passkey this device already holds (G-WALK W-12)', () => {
  it('says what happened, what was kept, and what to do next', () => {
    let said: unknown
    try { explain(new WebAuthnError({ message: 'The authenticator was previously registered', code: 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED', cause: new Error('InvalidStateError') })) } catch (e) { said = e }
    expect(said).toBeInstanceOf(ApiError)
    const m = (said as ApiError).message
    expect((said as ApiError).code).toBe('passkey_exists')
    expect(m).toMatch(/^This device already holds a passkey for this account, so nothing was added\./)
    expect(m).toMatch(/To add another, use a different device/)
    expect(m).toMatch(/phone or a security key/)
    expect(m).not.toMatch(/Touch ID|Face ID|Windows Hello|iPhone|Android|Apple|Google|Microsoft/)
  })
})
