/**
 * The lead's item of 14 Dec (R17 H-CLEAR, after H-DEMO's one-tap example household): inside an example, no prompt points to a
 * step an example account is refused. Home's "Finish setting up" checklist, its "Add a passkey" need and the approve sheet's
 * "Add one under Security" are not shown; the step that works is offered instead: "Create your own account", which ends the
 * example at once and opens account creation, as the example's own banner does (H-DEMO, src/ui/example.tsx).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { inExample } from './example-exit.tsx'
import type { SessionInfo } from './kit.tsx'

const SRC = join(import.meta.dirname, '..')
const read = (f: string): string => readFileSync(join(SRC, f), 'utf8')
const session = (x: Record<string, unknown>): SessionInfo => x as unknown as SessionInfo

describe('inside an example household, the step that works instead of one that is refused', () => {
  it('an example is the session GET /api/session marks with example.endsAt, nothing else', () => {
    expect(inExample(session({ example: { endsAt: 1_800_000_000_000 } }))).toBe(true)
    expect(inExample(session({}))).toBe(false)
    expect(inExample(session({ example: null }))).toBe(false)
    expect(inExample(session({ example: {} }))).toBe(false)
  })
  it('"Create your own account" ends the example at once, then opens account creation', () => {
    const s = read('ui/example-exit.tsx')
    expect(s).toContain("await api('POST', '/api/auth/example/end')")
    expect(s).toContain("navigate('/?start=new', true)")
    expect(s).toMatch(/>Create your own account</)
  })
  it('Home: no "Finish setting up" checklist and no "Add a passkey" need in an example; the panel offers an own account', () => {
    const s = read('screens/Home.tsx')
    expect(s).toMatch(/\{showSetup && !example \? <SetupSteps /)
    expect(s).toMatch(/\{example \? <OwnAccountStep \/> : null\}/)
    expect(s).toMatch(/h\.needsYou\.filter\(\(n\) => !\(example && n\.type === 'account-safety'\)\)/)
  })
  it('the approve sheet: in an example it offers an own account, never "Add one under Security"', () => {
    const s = read('ui/instrument.tsx')
    // R17 H-DEMO3: the example approves its own payments, orders and rules (the example's approval); any other step offers an own account
    expect(s).toMatch(/noPasskey \? \(example \? \(exampleSigns \? <Note tone="ok" title="The example's approval">.*<CreateOwnAccount \/>.*<Note tone="wait" title="Approve on your own account">/)
    expect(s).toMatch(/<CreateOwnAccount \/>/)
  })
})
