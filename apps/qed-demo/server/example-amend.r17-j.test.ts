/**
 * R17 J-QA (the H15 walk, QA-JOURNEYS M1 and M2): in the example household, "Amend" on a signed goal, and signing an Ask proposal after
 * accepting a contradiction, ended in "The example household keeps to itself": both save a new draft of the example's own instruction
 * (POST /api/programs/:id/draft, src/screens/Compose.tsx), which the example's writes did not list. The route loads only the
 * household's own instruction (server/api.ts), so the example may save it; a write the example never makes is still refused.
 */
import { describe, expect, it } from 'vitest'
import { FakeClock } from './core.ts'
import { Engine } from './engine.ts'
import { exampleRefusal, startExample } from './example-account.ts'

describe('the example household amends its own instruction (QA-JOURNEYS M1, M2)', () => {
  it('saving a new draft of its own instruction is not refused; a write the example never makes still is', () => {
    const clock = new FakeClock(Date.parse('2026-12-15T15:00:00Z'))
    const e = new Engine({ dbPath: ':memory:', moneyMode: 'paper' }, { clock, live: false })
    const ex = startExample(e.db, 'paper', { ip: '192.0.2.77', ua: 'test' }, clock.now()).personId
    expect(exampleRefusal(e.db, ex, 'POST', '/api/programs/prg_1/draft')).toBeNull()
    expect(exampleRefusal(e.db, ex, 'POST', '/api/programs/prg_1/approval')).toBeNull()
    expect(exampleRefusal(e.db, ex, 'POST', '/api/programs/prg_1/draftx')).toMatch(/keeps to itself/)
    expect(exampleRefusal(e.db, ex, 'POST', '/api/security/passkeys/begin')).toMatch(/keeps to itself/)
  })
})
