/**
 * R17 H-DEMO3 (DELTA-H H-06, H-07): inside the example household, Protect and Security describe the example as it is, in one short
 * plain line: opened with one tap, no passkey, password or Google sign-in of its own, approving on paper with the example's own
 * approval. Never "Google", "a password" or "a passkey" for how it was opened, and never a step it cannot take.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { eventWords } from './Security.tsx'

const read = (f: string): string => readFileSync(join(import.meta.dirname, f), 'utf8')

describe('the example household described as it is', () => {
  it('Protect: the passkeys card says the example approves on paper with one tap, never that approving is out of reach', () => {
    const s = read('Protect.tsx')
    expect(s).toContain('line="The example approves on paper with one tap, without a passkey. Your own account approves with its passkey."')
    expect(s).not.toContain('In an example, QED prepares and checks; approving takes your own account and its passkey.')
  })
  it('Security: the passkeys part says what the example is, with no Google, password or passkey step to take', () => {
    const s = read('Security.tsx')
    expect(s).toMatch(/\{!session\.hasPasskey \? <div className="sy-part">\{example \? <Note tone="ok" title="The example household">It opened with one tap and signs in with nothing else: no passkey, password or Google\. It approves on paper with the example's own approval\. Your own account signs in and approves with its passkey\.<div><CreateOwnAccount \/><\/div><\/Note>/)
  })
  it("Security's lead offers no saved-code step to an example (it makes no codes)", () => {
    const s = read('Security.tsx')
    expect(s).toMatch(/<SecurityHead wait=\{wait\} codesLeft=\{s\.recoveryCodesLeft\} usable=\{usable\.length\} example=\{example\} \/>/)
    expect(s).toMatch(/\{codesLeft === 0 && wait && !example \? ` Note: \$\{suspendWords\(codesLeft, usable\)\}` : ''\}/)
  })
  it('the session and its opening are named as the example, not as a password or a passkey', () => {
    const s = read('Security.tsx')
    expect(s).toMatch(/x\.method === 'example' \? 'one tap, as the example'/)
    expect(eventWords({ kind: 'account-created', detail: { method: 'example' } } as never)).toBe('Example household opened with one tap')
  })
})
