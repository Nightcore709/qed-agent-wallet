/**
 * R17 K-FIX (QA-JOURNEYS m8): ending the example in one tab left another tab on the signed-out first page, scrolled mid-page at its old
 * address, with no word that the example had ended. A tab whose example session ends elsewhere goes to the first page that says so.
 */
import { describe, expect, it } from 'vitest'
import type { SessionInfo } from '../ui/kit.tsx'
import { whereAfterSignedOut } from './App.tsx'

const example = { authenticated: true, example: { endsAt: Date.now() + 3_600_000 } } as unknown as SessionInfo
const own = { authenticated: true, example: null } as unknown as SessionInfo

describe('a tab whose session ended elsewhere', () => {
  it('goes to the first page that says the example ended; an own account\'s tab is left to the sign-in, as before', () => {
    expect(whereAfterSignedOut(example)).toBe('/?ended=example')
    expect(whereAfterSignedOut(own)).toBeNull()
    expect(whereAfterSignedOut(null)).toBeNull()
  })
})
