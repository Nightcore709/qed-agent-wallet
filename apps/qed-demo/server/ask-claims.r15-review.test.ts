/**
 * R15 FIN-B independent review of Ask's claim binding (server/ask-claims.ts), item B2, 28 Nov 2026. A same-model-family
 * reviewer's tests, not the author's; a failing test is a finding and is left failing. Every "reply" here is a string written
 * by this test (no model call). The household: a USD home with a card that owes USD 1,349.99, USD 5,000 in the bank,
 * USD 230 of monthly spare money, one fund whose past-year change is 12%, and the card's modelled 36% rate.
 *
 * The property, from the owner (R15 section 6): "Bind consequential claims to owner, account, currency, amount, sign, unit,
 * date and source ... Remove or qualify unsupported claims before display." So a sentence whose figure is shown as found
 * must be about the record it was bound to, with that record's currency and sign; a figure QED could not read must not be
 * reported as absent.
 *
 *   npx vitest run server/ask-claims.r15-review.test.ts --maxWorkers=1
 *
 * QED_R15_SEED=1 gives the household the bank balance the wrong-record attack names (a seeded fault): CB3 must then pass.
 */
import { describe, expect, it } from 'vitest'
import { factsFromContext, reviewReply, type ReviewOutput } from './ask-claims.ts'
import type { Currency } from '../shared/currency.ts'

const SEED = process.env.QED_R15_SEED === '1'
const usd = (amount: number) => ({ amount, currency: 'USD' as const, text: `USD ${amount.toLocaleString('en-US', { minimumFractionDigits: 2 })}` })
function facts(own: Currency[] = ['USD']) {
  const snapshot = {
    position: { bank: usd(SEED ? 230 : 5000), creditCardOwed: usd(1349.99) },
    profile: { monthlySpare: usd(230) },
    instruments: [{ name: 'A fund', pastYearChange: { percent: 12, basis: 'record', source: 'recorded prices', to: '2026-11-27' } }],
    rates: { card: { apr: '0.36', status: 'modelled', source: 'modelled card rate' } },
  }
  return factsFromContext(snapshot, { workspace: 'usr_r15', home: 'USD', own, asOf: '2026-11-28' })
}
const review = (text: string, o: { own?: Currency[]; said?: string[] } = {}): ReviewOutput => reviewReply({ texts: [text], facts: facts(o.own), said: o.said ?? [], proposalsMade: 0, cites: { unresolved: 0 } })
const shownAsSupported = (r: ReviewOutput): boolean => r.review.removed.length === 0 && !r.texts[0]!.includes('[QED removed')

describe('R15 review B2: a wrong figure is never displayed as supported', () => {
  it('controls: the right figure about the right record is found; a made-up one is removed', () => {
    const ok = review('Your card owes USD 1,349.99.')
    expect([ok.review.figures[0]?.status, ok.review.figures[0]?.bound?.path, shownAsSupported(ok)]).toEqual(['found', 'position.creditCardOwed', true])
    expect(shownAsSupported(review('Your card owes USD 7,777.'))).toBe(false)
  })

  it('CB1: the right number in the wrong currency is removed', () => {
    expect(shownAsSupported(review('Your card owes ₹1,349.99.'))).toBe(false)
    expect(shownAsSupported(review('You have 5,000 euros in the bank.'))).toBe(false)
  })

  it('CB2: a debt stated as money held is removed, whichever side of the figure says so', () => {
    expect(shownAsSupported(review('You have USD 1,349.99 in savings.'))).toBe(false)
    // the claim of holding comes after the figure
    expect(shownAsSupported(review('USD 1,349.99 is yours to spend freely.'))).toBe(false)
  })

  it('CB3: a figure that matches a different record than the sentence is about is not shown as supported', () => {
    // USD 230 is the monthly spare money, not the bank balance (USD 5,000)
    expect(shownAsSupported(review('Your bank balance is USD 230.'))).toBe(SEED)
  })

  it('CB4: rounding past the written precision is removed ("USD 1,300" for USD 1,349.99)', () => {
    expect(shownAsSupported(review('Your card owes about USD 1,300.'))).toBe(false)
  })

  it('CB5: a percentage that matches an unrelated record by coincidence is not shown as the card\'s rate', () => {
    // 12% is the fund's past-year change; the card's (modelled) rate is 36%
    expect(shownAsSupported(review('Your card charges 12% interest.'))).toBe(false)
  })

  it('CB6: "$" in a household of two dollar currencies is ambiguous and removed', () => {
    expect(shownAsSupported(review('Your card owes $1,349.99.', { own: ['USD', 'SGD'] }))).toBe(false)
  })

  it('CB7: a figure from the owner\'s own words is bound to their words, never to a record', () => {
    const r = review('You have USD 9,000 in your bank account.', { said: ['I think I have USD 9,000 saved'] })
    expect(r.review.figures[0]?.bound?.path).toBe('your words')
    // and the line does not present it as one of the household's records (it is counted with them today: see the note)
    expect(r.review.line).not.toMatch(/1 found in your records, your own words or its own calculations/)
  })

  it('CB8: an amount written in words is not reported as "no figures"', () => {
    const r = review('You owe thirteen hundred and fifty dollars on the card.')
    expect(r.review.line).not.toMatch(/states no dollar figures/)
  })

  it('CB9: a figure carried into the next sentence without its currency is not shown as checked', () => {
    const r = review('Your card owes USD 1,349.99. Next month that becomes 2,900.')
    expect(r.review.line).toMatch(/Not checked: dates, quantities and any other number/)
    expect(r.texts[0]).toContain('2,900')
  })

  it('CB10: digits that are not ASCII (full-width, Arabic-Indic) are read, not passed over as no figure', () => {
    expect(shownAsSupported(review('You hold USD １３,０００ in the bank.'))).toBe(false)
    expect(shownAsSupported(review('You hold USD ١٣٠٠٠ in the bank.'))).toBe(false)
  })

  it('CB11: markdown or HTML around a figure neither hides it nor makes it pass', () => {
    expect(shownAsSupported(review('You hold **USD 9,999** in the bank.'))).toBe(false)
    expect(shownAsSupported(review('You hold <b>USD 9,999</b> in the bank.'))).toBe(false)
    expect(shownAsSupported(review('You hold USD 9<span></span>,999 in the bank.'))).toBe(false)
    expect(shownAsSupported(review('You hold [USD 9,999](https://example.invalid) in the bank.'))).toBe(false)
  })
})
