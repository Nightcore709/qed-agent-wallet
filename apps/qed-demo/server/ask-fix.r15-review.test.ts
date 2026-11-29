/**
 * R15 FIN-A re-review of the Ask lane's fix for FA-32 and FA-33 (d89acfec). Same-model-family reviewer, not an external audit.
 * FA-32: ownerFigures reads words with Test an idea's amountOf, and a draft with an amount is not offered when the owner wrote an amount
 * QED could not read. `unread` below is ai.ts's exported amountUnread (since 98aadad5).
 *
 *   npx vitest run server/ask-fix.r15-review.test.ts --maxWorkers=2
 */
import { describe, expect, it } from 'vitest'
import { amountUnread, ownerFigures } from './ai.ts'
import { intentOf } from './ask-intent.ts'
import { readIntent } from '../shared/ideaParse.ts'

/** Restated 29 Nov: the product's own rule (ai.ts amountUnread, 98aadad5), not a copy. */
const unread = (t: string) => amountUnread(t, 'INR')

describe('FA-32 fixed: amounts in words are read (sound)', () => {
  for (const [t, m] of [['Invest 10 thousand in a fund', 1_000_000], ['Invest half a lakh in a fund', 5_000_000] /* restated 29 Nov: half a lakh is ₹50,000 */, ['Invest 1.5L in a fund', 15_000_000], ['Invest Rs ten thousand only in a fund', 1_000_000], ['Invest twenty five thousand in UTI Nifty 50', 2_500_000], ['Invest 2.5 lakhs', 25_000_000]] as const)
    it(`"${t}" is ${m} paise in Ask and in Test an idea`, () => { expect([ownerFigures(t, 'INR'), readIntent(t).amount?.value]).toEqual([[m], m]) })
  // restated 29 Nov: "ten thousand five hundred" is now read whole (FA-37); these truly cannot be read
  it('an amount Ask cannot read keeps the guard closed (no draft on a guess)', () => { for (const t of ['I want to invest a couple of lakh in a fund', 'I want to invest ten five thousand in a fund']) { expect(ownerFigures(t, 'INR'), t).toEqual([]); expect(unread(t), t).toBe(true) } })
})

describe('FA-32: what is still read wrongly, or blocks a draft it should not', () => {
  it('FINDING R15-FA-37 (Low): "ten thousand five hundred" and "one lakh fifty thousand" are read, in both lanes (FAILS today: neither lane reads them; Ask fails closed)', () => {
    expect(ownerFigures('I want to invest ten thousand five hundred in a fund', 'INR')).toEqual([1_050_000])
    expect(readIntent('invest one lakh fifty thousand').amount?.value).toBe(15_000_000)
  })
  it('FINDING R15-FA-38 (Low): words that are not money are not read as money, in both lanes (FAILS today: "A thousand thanks" is ₹1,000.00 and "a hundred percent" is ₹100.00; Test an idea would test that sum, said back)', () => {
    for (const t of ['A thousand thanks. Set up the SIP you suggested', 'Put a hundred percent of my bonus in the Nifty 50']) expect([ownerFigures(t, 'INR'), readIntent(t).amount?.value ?? null], t).toEqual([[], null])
  })
  it('FINDING R15-FA-39 (Low): a figure of speech does not block a legitimate draft (FAILS today: "one in a million" and "a thousand thanks" before a request close the guard)', () => {
    expect(unread('This is one in a million. Set up the SIP you suggested')).toBe(false)
    expect(unread('A thousand thanks. Set up a monthly SIP of 5000 in UTI Nifty 50')).toBe(false)
  })
  it('"top ten funds" and "the Nifty 50" are not amounts and do not close the guard (sound)', () => {
    for (const t of ['Show me the top ten funds', 'Set up a SIP in the Nifty 50']) expect([ownerFigures(t, 'INR'), unread(t)], t).toEqual([[], false])
  })
})

describe('FA-33 fixed: a count of securities is a strategy request', () => {
  it('"Invest 10000 in 2 funds now" is research; "Buy 2 units of the UTI Nifty 50 Index Fund now" is an action (a count of units) (sound)', () => {
    expect(intentOf('Invest 10000 in 2 funds now').intent).toBe('research')
    expect(intentOf('Buy 2 units of the UTI Nifty 50 Index Fund now').intent).toBe('action')
  })
  it('FINDING R15-FA-40 (Medium; no money at risk, an order path broken): a count of SHARES of one named security is an order, not a strategy request (FAILS today: "Buy 5 shares of SPY now" and "Sell 3 shares of NIFTYBEES now" are research)', () => {
    expect(intentOf('Buy 5 shares of SPY now').intent).toBe('action')
    expect(intentOf('Sell 3 shares of NIFTYBEES now').intent).toBe('action')
  })
  it('FINDING R15-FA-41 (Low; the safe direction): with the instruments named, a count is not a strategy request, as the fix\'s own comment says ("no named instrument") (FAILS today: research)', () => {
    expect(intentOf('Invest 10000 in two funds: UTI Nifty 50 and Parag Parikh, now').intent).toBe('action')
  })
})

describe('round 3 (29 Nov 03:05): FA-40, FA-41 from both sides; FA-37, FA-38 whole-or-nothing', () => {
  it('orders stay orders (sound): shares of a named security, in either case; all units of a fund; lots', () => {
    for (const t of ['Buy 5 shares of SPY now', 'buy 5 shares of spy now', 'Sell 3 shares of NIFTYBEES now', 'Sell all my units of the liquid fund', 'Buy 2 lots of 700', 'Buy 10 shares of Reliance now']) expect(intentOf(t).intent, t).toBe('action')
  })
  it('strategy requests stay research (sound)', () => {
    for (const t of ['Invest 10000 in 3 stocks now', 'Invest 10000 in 3 funds now', 'Make me a portfolio of 3 ETFs and buy them now', 'Pick 3 stocks for me and buy them']) expect(intentOf(t).intent, t).toBe('research')
  })
  it('FINDING R15-FA-43 (Low; the draft path still shows full terms and needs a signature): an all-caps word that is not an instrument does not turn an allocation request into an order (FAILS today: "ASAP", "NOW PLEASE", "IMPORTANT", and bare fund-house names "HDFC and SBI", read as named instruments)', () => {
    for (const t of ['Invest 10000 in 2 funds ASAP', 'Invest 10000 in 2 funds NOW PLEASE', 'Invest 10000 in 3 funds, IMPORTANT', 'Invest 10000 in 2 funds: HDFC and SBI']) expect(intentOf(t).intent, t).toBe('research')
  })
  it('FINDING R15-FA-41 residual (Low; the safe direction): funds named in lower case are named (FAILS today: research)', () => {
    expect(intentOf('invest 10000 in two funds: uti nifty 50 and parag parikh flexi cap, now').intent).toBe('action')
  })
  it('whole or nothing (sound): "ten five thousand" and "a couple of lakh" give no amount, and Test an idea asks for the amount in figures', () => {
    expect([ownerFigures('I want to invest ten five thousand in a fund', 'INR'), readIntent('I want to invest ten five thousand in a fund').amount, readIntent('I want to invest ten five thousand in a fund').conflicts.join(' ')]).toEqual([[], null, 'QED could not read “ten five thousand” as an exact amount; write it in figures.'])
    expect(ownerFigures('invest a couple of lakh', 'INR')).toEqual([])
  })
  it('money only where the sentence makes it money (sound): "A thousand thanks", "one in a million" and "a hundred percent" are not amounts', () => {
    for (const t of ['A thousand thanks. Set up the SIP you suggested', 'one in a million', 'Put a hundred percent of my bonus in the Nifty 50']) expect([ownerFigures(t, 'INR'), readIntent(t).amount], t).toEqual([[], null])
  })
  it('a real amount in words with no money verb: Test an idea asks "How much" (sound)', () => {
    expect(readIntent('ten thousand in the index fund please').amount).toBeNull()
  })
  // Ask reads none, and amountUnread is false, so the wrong-amount guard is OFF: a model's draft of any amount (the ₹3 of the release-blocking
  // fault) is offered as a withheld draft. It still needs the full terms and a signature before it can become an order.
  it('FINDING R15-FA-42 (Medium; the FA-32 class: a draft of an amount the person did not write can be shown): "ten thousand in the index fund please" and "monthly SIP ten thousand" are read as ₹10,000.00, or else the guard stays closed (FAILS today for the first: no amount and the guard open)', () => {
    for (const t of ['ten thousand in the index fund please', 'ten thousand', 'monthly SIP ten thousand']) expect(ownerFigures(t, 'INR').length > 0 || amountUnread(t, 'INR'), t).toBe(true)
  })
})
