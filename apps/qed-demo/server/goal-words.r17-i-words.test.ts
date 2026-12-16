/**
 * R17 I-WORDS (CLAIMS-I Major 6, DELTA-I N-I-06): inside the example household a goal's terms never mention a passkey the
 * example does not use; the example approves with one tap. An own account's terms keep the passkey, as before.
 */
import { describe, expect, it } from 'vitest'
import { buildDraft } from './programs.ts'
import { goalEndWords, parseGoal } from './goals.ts'
import { makeKit, T0 } from './testkit.ts'

const DAY = 86_400_000
const HOLIDAY = { name: 'Holiday in Goa', target: 5_000_000, date: '2027-03-31' }
const draftOf = (example: boolean) => {
  const k = makeKit()
  if (example) k.db.run(`UPDATE users SET kind = 'example' WHERE id = ?`, k.userId)
  return buildDraft(k.ctx, k.userId, 'goal', HOLIDAY, { expiresAt: T0 + 300 * DAY }, T0)
}

describe("a goal's terms say how it is released, true of the household", () => {
  it('inside the example: released by the example, never with a passkey', () => {
    const d = draftOf(true)
    expect(d.analysis.consequences).toContain('The set-aside is not free to use, and no instruction can spend it, this one included. It stays until you release it.')
    expect(d.doc.never).toContain("Move money out of the set-aside: only you can, with the example's one tap.")
    expect([...d.analysis.consequences, ...d.doc.never].join(' ')).not.toMatch(/passkey/)
  })
  it('in an own account: the passkey releases it, as before', () => {
    const d = draftOf(false)
    expect(d.analysis.consequences).toContain('The set-aside is not free to use, and no instruction can spend it, this one included. It stays until you release it with your passkey.')
    expect(d.doc.never).toContain('Move money out of the set-aside: only you can, with your passkey.')
  })
})

describe('when a goal ends, what is set aside stays until it is released: by the example\'s one tap, or the passkey', () => {
  const words = (example: boolean) => {
    const k = makeKit()
    if (example) k.db.run(`UPDATE users SET kind = 'example' WHERE id = ?`, k.userId)
    return goalEndWords(k.db, k.userId, 'prg_none', parseGoal(k.db, k.userId, HOLIDAY, T0), 'reached').body
  }
  it('inside the example: no passkey', () => {
    expect(words(true)).toMatch(/It stays set aside until you release it\.$/)
    expect(words(true)).not.toMatch(/passkey/)
  })
  it('in an own account: releasing needs the passkey, as before', () => {
    expect(words(false)).toMatch(/It stays set aside until you release it, and releasing needs your passkey\.$/)
  })
})
