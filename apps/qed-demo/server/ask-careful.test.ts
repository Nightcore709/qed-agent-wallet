/**
 * Ask's claim check against answers written the way a careful person writes from the screens (R15, round 4). Without a model: the fixture
 * (server/ask-careful-fixture.ts) is written by the author, on a sanitised household. Every true sentence must be kept; the wrong-figure
 * sentences must still be removed (the reviewer's CB1 to CB10 stay in server/ask-claims.r15-review.test.ts and still pass).
 */
import { describe, expect, it } from 'vitest'
import { SNAPSHOT, TRUE_ANSWERS, WRONG_ANSWERS } from './ask-careful-fixture.ts'
import { factsFromContext, reviewReply } from './ask-claims.ts'

const facts = factsFromContext(SNAPSHOT, { workspace: 'wks_fixture', home: 'INR', own: ['INR'], asOf: SNAPSHOT.asOf })
const review = (text: string, said: string[] = []) => reviewReply({ texts: [text], facts, said, proposalsMade: 0, cites: { unresolved: 0 } })

describe('answers written from the screens\' own names', () => {
  it('has at least twenty answers, with the demonstration\'s two opening questions among them', () => {
    expect(TRUE_ANSWERS.length).toBeGreaterThanOrEqual(20)
    expect(TRUE_ANSWERS.map((a) => a.question)).toEqual(expect.arrayContaining(['After I pay Friday\'s rent, how much can I invest?', 'Invest ₹60,000 in the same fund instead']))
  })
  it.each(TRUE_ANSWERS.map((a) => [a.question, a] as const))('keeps every true sentence: %s', (_q, a) => {
    const r = review(a.answer, a.said)
    expect(r.review.removed, a.answer).toEqual([])
    expect(r.texts[0]).not.toContain('[QED removed')
  })
  it('the deck\'s first answer is found figure by figure, each bound to the record the screens show under that name', () => {
    const r = review(TRUE_ANSWERS[0]!.answer)
    expect(r.review.figures.map((f) => [f.text, f.bound?.path])).toEqual([['₹1,08,000', 'position.bank'], ['₹24,849', 'qedCalculations.dueInNext30DaysTotal'], ['₹59,493.54', 'position.bankReserve.freeBeyondThat']])
  })
  it.each(WRONG_ANSWERS.map((w) => [w.why, w] as const))('still removes a wrong figure: %s', (_why, w) => {
    expect(review(w.answer).texts[0]).toContain('[QED removed')
  })
})
