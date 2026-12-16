/**
 * R15-FA-17: the desk quotes, counts the remittance scheme and books a conversion only from a reference the one rate rule
 * accepts (fx-rates.ts rateProblem, with the desk's labelled synthetic crosses allowed). The reviewer's two tests are in
 * followups.r15-review.test.ts; these are the mirrors and the life of a quote after it is made. The recorded dollar
 * reference was observed at 07:30 UTC on 18 Nov 2026; since R17 G-RATES the set in force is the ECB's of 9 Dec 2026, which lapses a year
 * after its observation, at 14:56:32 UTC on 9 Dec 2027. SYNTHETIC.
 */
import { describe, expect, it } from 'vitest'
import { assertDeskReference, bookConversion, makeQuote, usdCents } from './fx.ts'
import { referenceRates } from './fx-rates.ts'
import { makeKit } from './testkit.ts'
import { money } from '../shared/currency.ts'

const LAPSES = Date.parse('2027-12-09T14:56:32Z') // R17 G-RATES: the ECB's set of 9 Dec 2026 lapses a year after its observation, 14:56:32 UTC on 9 Dec 2027 (FBIL's lapsed on 18 Nov 2027)
const entries = (k: ReturnType<typeof makeKit>) => k.db.all('SELECT 1 FROM entries WHERE user_id = ?', k.userId).length

describe('R15-FA-17: one rate rule for the desk', () => {
  it('a reference filed for another currency is refused, naming the currency and the reason', () => {
    const at = Date.parse('2026-11-18T09:00:00Z')
    const cny = referenceRates(null, at).get('CNY')!
    expect(() => assertDeskReference(cny, 'USD', at)).toThrow('The paper desk gives no quote in USD: the reference filed for USD is for another currency. Nothing was quoted, held or sent.')
    expect(() => usdCents(money('CNH', 10_000n), new Map([['CNH', cny], ['USD', referenceRates(null, at).get('USD')!]]) as never, at)).toThrow(/filed for CNH is for another currency/)
  })
  it('the refusals say not yet observed, and out of date, in one sentence', () => {
    const k = makeKit({ start: Date.parse('2026-11-18T05:00:00Z') })
    const q = (t: number) => () => makeQuote(k.ctx, k.userId, { sell: 'INR', buy: 'USD', foreign: 'USD', fixed: 'buy', amount: money('USD', 10_000n) }, t)
    expect(q(Date.parse('2026-11-18T05:00:00Z'))).toThrow('The paper desk gives no quote in USD: the reference rate for USD has not been observed yet at this time. Nothing was quoted, held or sent.')
    expect(q(Date.parse('2027-12-20T09:00:00Z'))).toThrow('The paper desk gives no quote in USD: the reference rate for USD is out of date. Nothing was quoted, held or sent.')
  })
  it('a synthetic cross still quotes, and the quote says it is synthetic', () => {
    const at = Date.parse('2026-11-18T09:00:00Z')
    const k = makeKit({ start: at })
    const { quote } = makeQuote(k.ctx, k.userId, { sell: 'INR', buy: 'AED', foreign: 'AED', fixed: 'buy', amount: money('AED', 10_000n) }, at)
    expect(quote.reference.label).toBe('synthetic')
  })
  it('a quote made 30 seconds before its reference lapsed, inside its own 60-second life, is not filled 30 seconds after: nothing is booked', () => {
    const k = makeKit({ start: LAPSES - 30_000 })
    const { quote } = makeQuote(k.ctx, k.userId, { sell: 'INR', buy: 'USD', foreign: 'USD', fixed: 'buy', amount: money('USD', 10_000n) }, LAPSES - 30_000)
    expect(quote.expiresAt).toBeGreaterThanOrEqual(LAPSES + 30_000) // still inside the quote's own life (approvedQuote refuses only after it)
    const before = entries(k)
    k.clock.advance(60_000)
    expect(() => bookConversion(k.ctx, k.userId, quote, { approvalId: 'apr_test', now: LAPSES + 30_000, purpose: 'conversion' })).toThrow('The paper desk fills nothing in USD: the reference rate for USD is out of date. Nothing was quoted, held or sent.')
    expect(entries(k)).toBe(before)
  })
  it('the remittance count refuses a lapsed or not-yet-observed dollar reference', () => {
    const refs = referenceRates(null, LAPSES)
    expect(() => usdCents(money('EUR', 10_000n), refs, LAPSES + 1)).toThrow(/out of date/)
    expect(() => usdCents(money('USD', 10_000n), refs, Date.parse('2026-11-18T05:00:00Z'))).toThrow(/not been observed yet/)
    expect(usdCents(money('USD', 10_000n), refs, LAPSES)).toBe(10_000n)
  })
})
