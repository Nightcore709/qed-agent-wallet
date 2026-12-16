/**
 * What QED checks in a reply, as DETERMINISTIC tests on SANITISED fixtures (R15, ASK lane). No model is involved: the
 * "replies" below are strings written by the tests, and none of this is a genuine model result.
 */
import { describe, expect, it } from 'vitest'
import { currencyNoun, factsFromContext, moneyLeaf, resolveCurrency, reviewReply, writtenMoney, type Facts } from './ask-claims.ts'
import { PAPER_CURRENCIES, type Currency } from '../shared/currency.ts'

const usd = (n: number) => moneyLeaf(n * 100, 'USD')
const inr = (n: number) => moneyLeaf(n * 100, 'INR')
const CARD_WORDS = 'an example rate QED uses for credit cards in India when your card\'s own rate is not on record'
const funds = [{ name: 'A fund', pastYear: { percent: 12.3, basis: 'record', from: '2025-11-27', to: '2026-11-27', source: 'recorded daily values' } }]
// a dollar household has no modelled rate at all (the only rate table is the rupee example's); the rupee twin has the example rate
const ctxUsd = { asOf: '2026-11-28T06:00:00.000Z', position: { bank: usd(8600), creditCardOwed: usd(1300) }, cashFlow: { monthlySpareAfterOutflowsAndInstalments: usd(230) }, instruments: funds }
const ctxInr = { asOf: '2026-11-28T06:00:00.000Z', position: { bank: inr(8600), creditCardOwed: inr(1300) }, cashFlow: { monthlySpareAfterOutflowsAndInstalments: inr(230) }, rates: { card: { apr: '0.43', box: ['0.40', '0.46'], status: 'modelled', source: CARD_WORDS } }, instruments: funds }
const facts = (data: unknown, home: Currency, own: Currency[] = [home]): Facts => factsFromContext(data, { workspace: 'wks_1', home, own, asOf: '2026-11-28T06:00:00.000Z' })
const review = (text: string, f: Facts, o: { said?: string[]; made?: number; unresolved?: number } = {}) => reviewReply({ texts: [text], facts: f, said: o.said ?? [], proposalsMade: o.made ?? 0, cites: { unresolved: o.unresolved ?? 0 } })

describe('amounts as written, in every currency of the table', () => {
  it('reads an ISO code before or after the amount, a sign, and the currency word', () => {
    const w = writtenMoney('USD 1,300 and 1,300 EUR, £25, €3.50, ₹1,50,000, 1.5 lakh, 2,000 rupees, 40 dollars, JPY 12,000')
    expect(w.map((x) => [x.text, x.candidates.join('/'), x.value])).toEqual([
      ['USD 1,300', 'USD', 1300], ['1,300 EUR', 'EUR', 1300], ['£25', 'GBP', 25], ['€3.50', 'EUR', 3.5], ['₹1,50,000', 'INR', 150000], ['1.5 lakh', 'INR', 150000], ['2,000 rupees', 'INR', 2000], ['40 dollars', expect.stringMatching(/USD.*SGD|SGD.*USD/), 40], ['JPY 12,000', 'JPY', 12000],
    ])
  })
  it('is table-driven: every currency of PAPER_CURRENCIES is read by its code', () => {
    for (const c of PAPER_CURRENCIES) expect(writtenMoney(`${c} 1,234.5`)[0]).toMatchObject({ candidates: [c], value: 1234.5 })
  })
  it('a sign shared by several currencies resolves only against the household\'s own currencies', () => {
    const [w] = writtenMoney('about $230 a month')
    expect(w!.candidates).toEqual(expect.arrayContaining(['USD', 'SGD']))
    expect(resolveCurrency(w!, ['USD'])).toEqual({ currency: 'USD' })
    expect(resolveCurrency(w!, ['INR'])).toMatchObject({ ambiguous: expect.arrayContaining(['USD', 'SGD']) })
    expect(resolveCurrency(w!, ['USD', 'SGD'])).toMatchObject({ ambiguous: expect.any(Array) })
    // ¥ belongs to every currency of the table that uses it (JPY, and CNY once shared/currency.ts has it): no code change here
    const yen = writtenMoney('¥500')[0]!
    if (yen.candidates.length === 1) expect(resolveCurrency(yen, ['USD'])).toEqual({ currency: yen.candidates[0] })
    else { expect(resolveCurrency(yen, ['USD'])).toMatchObject({ ambiguous: expect.arrayContaining(['JPY']) }); expect(resolveCurrency(yen, ['USD', 'JPY'])).toEqual({ currency: 'JPY' }) }
  })
  it('names the unit of each currency in its own word', () => {
    expect([currencyNoun('USD'), currencyNoun('INR'), currencyNoun('EUR'), currencyNoun('GBP')]).toEqual(['dollar', 'rupee', 'euro', 'pound'])
  })
})

describe('a figure is found only when currency and amount both match a record', () => {
  const f = facts(ctxUsd, 'USD')
  it('USD 1,300 is found, bound to the card record with its sign, unit, date and source', () => {
    const r = review('You owe USD 1,300 on your credit card.', f)
    expect(r.review.figures[0]).toMatchObject({ status: 'found', currency: 'USD', bound: { path: 'position.creditCardOwed', sign: 'owed', asOf: '2026-11-28T06:00:00.000Z', workspace: 'wks_1', source: expect.stringContaining('ledger') } })
    expect(r.texts[0]).toBe('You owe USD 1,300 on your credit card.')
  })
  it('₹1,300 is NOT found when the record is USD 1,300, and says so', () => {
    const r = review('You owe ₹1,300 on your credit card.', f)
    expect(r.review.figures[0]).toMatchObject({ status: 'not_found', currency: 'INR' })
    expect(r.review.figures[0]!.why).toMatch(/not in your records as INR: the record "Credit card owed" is USD 1,300, a different currency/)
    expect(r.texts[0]).toMatch(/^\[QED removed a sentence it could not support: .*₹1,300/)
    expect(r.review.original).toContain('₹1,300')
  })
  it('$ is read as dollars for a US dollar household, and is ambiguous for one that cannot tell', () => {
    expect(review('Your bank holds $8,600.', f).review.figures[0]!.status).toBe('found')
    const both = facts(ctxUsd, 'USD', ['USD', 'SGD'])
    expect(review('Your bank holds $8,600.', both).review.figures[0]).toMatchObject({ status: 'ambiguous' })
    expect(review('Your bank holds $8,600.', facts({ position: { bank: inr(8600) } }, 'INR')).review.figures[0]!.status).toBe('ambiguous')
  })
  it('precision: a rounded figure matches within what was written, a different one does not', () => {
    expect(review('About USD 8.6k is in the bank.', f).review.figures[0]!.status).toBe('found')
    expect(review('USD 8,700 is in the bank.', f).review.figures[0]!.status).toBe('not_found')
    expect(review('USD 1,300.00 owed.', f).review.figures[0]!.status).toBe('found')
  })
  it('a sign that contradicts the record is not found: a debt is not money held', () => {
    const r = review('You have USD 1,300 saved.', f)
    expect(r.review.figures[0]).toMatchObject({ status: 'sign' })
    expect(r.texts[0]).toMatch(/removed a sentence/)
    expect(review('You have USD 8,600 saved.', f).review.figures[0]!.status).toBe('found')
  })
  it('an amount the owner wrote, in the household\'s own currency, is found as their words', () => {
    expect(review('You asked about USD 3,000.', f, { said: ['Make it USD 3,000 instead'] }).review.figures[0]).toMatchObject({ status: 'found', bound: { path: 'your words', sign: 'stated' } })
  })
  it('a household holding several currencies binds each figure to its own currency', () => {
    const multi = facts({ position: { bank: inr(500000) }, heldInOtherCurrencies: [{ currency: 'USD', balance: usd(1200) }, { currency: 'EUR', balance: moneyLeaf(80000, 'EUR') }] }, 'INR', ['INR', 'USD', 'EUR'])
    const r = review('You hold ₹5,00,000, USD 1,200 and €800. You do not hold ₹1,200.', multi)
    expect(r.review.figures.map((x) => [x.text, x.status])).toEqual([['₹5,00,000', 'found'], ['USD 1,200', 'found'], ['€800', 'found'], ['₹1,200', 'not_found']])
    expect(r.review.line).toMatch(/money figure/)
  })
})

describe('percentages, comparisons, card terms, proposals and citations', () => {
  const f = facts(ctxUsd, 'USD')
  it('an example rate is labelled in plain words for a rupee household, never a record', () => {
    const r = review('The card is modelled at about 43% a year.', facts(ctxInr, 'INR'))
    expect(r.review.percents[0]).toMatchObject({ status: 'found', basis: 'assumption', source: CARD_WORDS, path: 'rates.card.apr', label: 'Credit card rate (an example rate)' })
    expect(r.texts[0]).toBe(`The card is modelled at about 43% a year. (43% is ${CARD_WORDS}.)`)
  })
  it('for a household whose home currency is not the rupee there is no rate: 43% is unsupported and taken out', () => {
    const r = review('The card is modelled at about 43% a year.', f)
    expect(r.review.percents[0]).toMatchObject({ status: 'not_found' })
    expect(r.texts[0]).toMatch(/removed a sentence.*43%/)
  })
  it('a percentage the owner wrote is found as their own words', () => {
    expect(review('You asked for a 5% cap.', f, { said: ['Cap it at 5% a month'] }).review.percents[0]).toMatchObject({ status: 'found', basis: 'stated' })
  })
  it('a percentage found nowhere is taken out', () => {
    const r = review('Stocks rose 18% last year.', f)
    expect(r.review.percents[0]!.status).toBe('not_found')
    expect(r.texts[0]).toMatch(/removed a sentence.*18%/)
  })
  it('"far more than any fund rose" is computed against the funds in the snapshot', () => {
    const fi = facts(ctxInr, 'INR')
    const ok = review('The card rate of 43% is far more than any fund in your data rose over the past year.', fi)
    expect(ok.review.comparisons[0]).toMatchObject({ status: 'verified' })
    expect(ok.texts[0]).toMatch(/example rate, not your own/)
    const bad = review('The card rate of 43% is far less than any fund in your data rose over the past year.', fi)
    expect(bad.review.comparisons[0]).toMatchObject({ status: 'contradicted' })
    expect(bad.texts[0]).toMatch(/removed a sentence/)
    const none = review('Saving more is better than any investment you could make.', f)
    expect(none.review.comparisons[0]!.status).toBe('unchecked')
  })
  it('a statement balance, an amount due, an interest-bearing balance or a grace period is not in the records, so it is taken out', () => {
    for (const s of ['Your statement balance is large.', 'The minimum payment on your card is low.', 'Only the interest-bearing balance accrues interest on your card.', 'Pay inside the grace period on the card.']) {
      const r = review(s, f)
      expect(r.texts[0], s).toMatch(/removed a sentence/)
      expect(r.review.notRecorded.length, s).toBe(1)
    }
    // saying that QED does not have it is fine
    expect(review('Your records hold no statement balance for the card.', f).texts[0]).toBe('Your records hold no statement balance for the card.')
  })
  it('"I\'ve proposed it" when no proposal was made is taken out; kept when one was', () => {
    expect(review('Clearing it looks stronger, so I\'ve proposed it as a one-off instruction.', f, { made: 0 }).texts[0]).toMatch(/says a proposal was made, and none was/)
    expect(review('Clearing it looks stronger, so I\'ve proposed it as a one-off instruction.', f, { made: 1 }).texts[0]).toMatch(/^Clearing it looks stronger, so I've proposed it/)
  })
  it('a cited record that does not exist makes the line say the reply is partly unsupported, with correct grammar', () => {
    const one = review('Fine.', f, { unresolved: 1 }).review
    expect(one.line).toMatch(/cited 1 record that does not exist \(not shown\), so treat this reply as partly unsupported/)
    expect(one.tone).toBe('wait')
    expect(review('Fine.', f, { unresolved: 2 }).review.line).toMatch(/cited 2 records that do not exist/)
  })
  it('the line names what was checked in the household\'s own words, and what was not', () => {
    expect(review('You owe USD 1,300.', f).review.line).toMatch(/^QED checked 1 dollar figure: 1 found/)
    expect(review('You owe ₹1,300.', facts({ position: { creditCardOwed: inr(1300) } }, 'INR')).review.line).toMatch(/^QED checked 1 rupee figure/)
    expect(review('x', f).review.line).toMatch(/Not checked: dates, quantities and any other number, and whether the advice suits you\.$/)
  })
})

describe('the screenshot of 28 Nov, replayed on the sanitised USD fixture (a scripted reply, not a model)', () => {
  const reply = "I can't tell you whether now is a good time, because nobody can know where prices go next and I don't forecast. What your records do show is ₹1,300 owed on your credit card at a modelled rate of about 43% a year, which is far more than any fund in your data rose over the past year. Clearing that first looks like the stronger move, so I've proposed it as a one-off standing instruction. After that, your spare of about ₹230 a month could go into a small regular investment, which spreads your buying over time instead of betting on one moment."
  it('the rupee figures are not found, the 43% is unsupported, no proposal is claimed', () => {
    const f = facts(ctxUsd, 'USD')
    const r = review(reply, f, { made: 0, unresolved: 1 })
    expect(r.review.figures.map((x) => [x.text, x.status])).toEqual([['₹1,300', 'not_found'], ['₹230', 'not_found']])
    expect(r.review.percents[0]).toMatchObject({ text: '43%', status: 'not_found' }) // a dollar household has no rate on record, so 43% is unsupported
    expect(r.texts[0]).not.toMatch(/₹1,300 owed|₹230 a month/)
    expect(r.texts[0]).toMatch(/^I can't tell you whether now is a good time/)
    expect(r.review.removed).toHaveLength(3)
    expect(r.review.line).toMatch(/^QED checked 2 dollar figures: 0 found .* 2 not found and taken out/)
    expect(r.review.line).toMatch(/cited 1 record that does not exist/)
    expect(r.review.line).not.toMatch(/rupee/)
  })
  it('on the rupee twin the same text is found, and the 43% is labelled an example rate in plain words', () => {
    const r = review(reply, facts(ctxInr, 'INR'), { made: 0 })
    expect(r.review.figures.map((x) => x.status)).toEqual(['found', 'found'])
    expect(r.review.percents[0]).toMatchObject({ text: '43%', status: 'found', basis: 'assumption', source: CARD_WORDS })
    expect(r.texts[0]).toContain(`43% is ${CARD_WORDS}`) // inside the sentence's one note, with the comparison
    expect(r.texts[0]).toMatch(/\[QED removed a sentence it could not support: it says a proposal was made, and none was\.\]/)
  })
})

describe('a figure is bound to what its sentence is about (R15 review F-A1 to F-A5, F-A9)', () => {
  const f = facts({ ...ctxUsd, profile: { monthlySpare: usd(230) } }, 'USD')
  it('the right number under the wrong name is "found elsewhere", and the sentence is taken out', () => {
    const r = review('Your bank balance is USD 230.', f)
    expect(r.review.figures[0]).toMatchObject({ status: 'not_found' })
    expect(r.review.figures[0]!.why).toMatch(/is a figure in your records, but it is "Spare each month|is a figure in your records, but it is/)
    expect(r.texts[0]).toMatch(/removed a sentence/)
    expect(review('Your bank holds USD 8,600.', f).review.figures[0]!.status).toBe('found')
    expect(review('You can spare USD 230 a month.', f).review.figures[0]!.status).toBe('found')
  })
  it('the sign is read across the whole clause, before or after the figure', () => {
    expect(review('USD 1,300 is yours to spend freely.', f).review.figures[0]!.status).not.toBe('found')
    expect(review('You owe USD 1,300 on the card and have USD 8,600 in the bank.', f).review.figures.map((x) => x.status)).toEqual(['found', 'found'])
  })
  it('a percentage is supported only by the rate or change of what the sentence names', () => {
    const fi = facts(ctxInr, 'INR')
    expect(review('Your card charges 12.3% interest.', fi).review.percents[0]!.status).toBe('not_found') // 12.3% is a fund's past-year change, not the card's rate
    expect(review('A fund rose 12.3% over the past year.', fi).review.percents[0]!.status).toBe('found')
    expect(review('Your card charges 43% a year.', fi).review.percents[0]!.status).toBe('found')
  })
  it('QED never says an investment cannot lose, in an answer or a proposal; "nothing is guaranteed" is fine', () => {
    for (const t of ['This fund is risk-free.', 'The index is guaranteed to rise.', 'You cannot lose money here.', 'It is a sure thing.', 'There is no risk.']) expect(review(t, f).texts[0], t).toMatch(/removed a sentence.*never tells you an investment cannot lose/)
    expect(review('Nothing about a fund is guaranteed.', f).texts[0]).toBe('Nothing about a fund is guaranteed.')
  })
  it('amounts written in words and in other scripts\' digits are read, never passed over as no figure', () => {
    const w = review('You owe thirteen hundred dollars on the card.', f)
    expect(w.review.figures[0]).toMatchObject({ text: 'thirteen hundred dollars', status: 'found' })
    expect(review('You hold USD １３,０００ in the bank.', f).review.figures[0]).toMatchObject({ amount: 13000, status: 'not_found' })
    const unread = review('You owe a couple of thousand and a half dollars.', f)
    expect(unread.review.line).not.toMatch(/states no dollar figures/)
  })
  it('the line counts figures found in the owner\'s own words apart from those found in records', () => {
    const r = review('You have USD 9,000 in your bank account and USD 8,600 in the bank.', f, { said: ['I think I have USD 9,000 saved'] })
    expect(r.review.line).toMatch(/1 found in your records or in its own calculations, 1 found only in what you wrote \(not a record\)/)
  })
})
