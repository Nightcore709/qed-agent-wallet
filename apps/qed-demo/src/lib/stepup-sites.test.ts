/**
 * R17 G-STEPUP (14 Dec 2026). The owner could not resume QED because the status sheet decided from a session it had loaded
 * minutes before whether to ask for the passkey; the server then said "Confirm with your passkey" and nothing was behind it.
 * The same decision was made at every site below. A confirmation older than five minutes looks fresh to the page (or the
 * reverse) and the action failed. Now each site sends the action first and, when the server asks, the passkey is asked for
 * once and the action sent again (lib/stepup.ts withPasskeyIfAsked). The server's rules are untouched.
 *
 * Two kinds of test. The helper is run with a server that holds an old confirmation: one prompt, then the action succeeds.
 * Each site is read for the decision from the page's snapshot, which is what failed on 535350ea.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

const prompt = vi.fn(async () => {})
vi.mock('./passkey.ts', () => ({ confirmWithPasskey: () => prompt() }))
const { withPasskeyIfAsked } = await import('./stepup.ts')
const { ApiError } = await import('./core.ts')

describe('an action after a confirmation older than five minutes', () => {
  it('asks for the passkey once and then succeeds', async () => {
    prompt.mockClear()
    let confirmed = false
    prompt.mockImplementationOnce(async () => { confirmed = true })
    const call = vi.fn(async () => { if (!confirmed) throw new ApiError(401, 'stepup_required', 'Confirm with your passkey to continue.'); return 'done' })
    expect(await withPasskeyIfAsked(call, true)).toBe('done')
    expect(prompt).toHaveBeenCalledTimes(1)
    expect(call).toHaveBeenCalledTimes(2)
  })
  it('asks for nothing when the server holds a fresh confirmation the page did not know of', async () => {
    prompt.mockClear()
    expect(await withPasskeyIfAsked(async () => 'done', true)).toBe('done')
    expect(prompt).not.toHaveBeenCalled()
  })
})

const sites: [string, string][] = [
  ['Safeguards (cancel a waiting change, save the floor, end every session)', 'src/screens/Safeguards.tsx'],
  ['Workspace (create, add, cancel, role, remove, policy)', 'src/screens/Workspace.tsx'],
  ['DisputePack (release)', 'src/screens/DisputePack.tsx'],
  ['Security (strongly, add, end all, password, guardian, vault)', 'src/screens/Security.tsx'],
]
describe('no site decides from the page\'s snapshot whether to ask for the passkey', () => {
  for (const [name, file] of sites) {
    it(name, () => {
      const src = readFileSync(file, 'utf8')
      const bad = src.split('\n').map((l, i) => [i + 1, l] as const).filter(([, l]) => /!\s*(session\.)?stepUpFresh\)\s*await confirmWithPasskey|fresh\(session\.stepUpFresh\)|if \(!fresh\)|withPasskey\(fresh\(\)|stepUpFresh\)\s*await confirmWithPasskey|!session\.stepUpFresh\) \{? ?await confirmWithPasskey|passkey && !session\.stepUpFresh/.test(l))
      expect(bad.map(([n]) => n)).toEqual([])
    })
  }
})
