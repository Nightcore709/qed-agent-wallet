/**
 * R15-FA-11: the spending total's full coverage line (and so its text alternative) says that a conversion's spread is not
 * counted, and, where the example history is in the record, that it works loan interest on the balance after each
 * instalment; the short line under the total is not lengthened. SYNTHETIC inputs only.
 */
import { describe, expect, it } from 'vitest'
import { coverageLine, spendingView } from './spending.ts'
import { withHome } from './home-currency.ts'
import { makeKit } from './testkit.ts'

describe('R15-FA-11: what the total leaves out is said where the record is described', () => {
  it('the full line and the text alternative name the spread; the short line does not grow', () => {
    const k = makeKit()
    const v = spendingView(k.db, k.userId, k.clock.now())
    expect(v.coverage.line).toContain('the spread inside its rate is not counted')
    expect(v.text).toContain('the spread inside its rate is not counted')
    expect(v.coverage.short).not.toMatch(/spread|interest/)
  })
  it('without example history, nothing is said about its interest', () => {
    const k = makeKit()
    expect(withHome(k.db, k.userId, () => coverageLine(k.db, k.userId, 'Asia/Kolkata')).line).not.toMatch(/example history works/)
  })
})
