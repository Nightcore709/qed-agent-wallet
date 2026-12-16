/**
 * R17 gate 3, the first battery with a real model (15 Dec, the example household, Claude Fable 5.2 and Claude Sonnet 5.5): QED's
 * check of a reply removed sentences that were TRUE of the records and showed "[QED removed a sentence it could not support ...]"
 * in their place. The sentences below are the model's own, word for word, with the figures taken from the records QED gives a
 * model for the example household (buildContext, factsFromContext), as ai.ts does. They must now be kept, bound to the right
 * record, while a sentence that puts a figure under the WRONG name is still removed. No model is involved.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { buildContext, recordsWords } from './ai.ts'
import { factsFromContext, reviewReply, type Facts } from './ask-claims.ts'
import { FakeClock } from './core.ts'
import { Engine } from './engine.ts'
import { seedExampleActivity, startExample } from './example-account.ts'
import { withHome } from './home-currency.ts'
import { exampleSetup, openHousehold } from './household.ts'

const T = Date.parse('2026-12-14T15:00:00Z')
let facts: Facts
let L: (path: string) => string
let dueOf: (name: string) => string
let ctxData: Record<string, unknown>
/** R17 K-EXAMPLE: a household with the example's opening figures (its card owes ₹1,20,000), for the check of a ₹50,000 card repayment: the
 * example now pays its card in full each month, so it owes less than that and has no such check. */
let cardFacts: Facts
let LC: (path: string) => string

beforeAll(async () => {
  const clock = new FakeClock(T)
  const e = new Engine({ dbPath: ':memory:', moneyMode: 'paper' }, { clock, live: false })
  const ex = startExample(e.db, 'paper', { ip: '192.0.2.41', ua: 'test' }, clock.now()).personId
  await seedExampleActivity(e.ctx, ex)
  for (let i = 0; i < 5; i++) { await e.tick(); clock.advance(5_000) }
  // R17 K-ASK: a year of one fund's recorded daily values, rising from 100 to 140 with a fall from 130 to 104 (-20%) in between
  const fund = e.db.get<{ id: string }>("SELECT id FROM instruments WHERE kind = 'mutual_fund' ORDER BY id LIMIT 1")!.id
  for (let d = 380; d >= 1; d--) {
    const day = new Date(T - d * 86_400_000).toISOString().slice(0, 10)
    const k = 380 - d, v = k <= 200 ? 100 + k * 0.15 : k <= 230 ? 130 - (k - 200) * (26 / 30) : 104 + (k - 230) * (36 / 149)
    e.db.run('INSERT INTO daily_values (instrument_id, value_date, value, recv_ts, source) VALUES (?, ?, ?, ?, ?)', fund, day, v.toFixed(4), T - d * 86_400_000, 'mfapi-history')
  }
  const data = withHome(e.db, ex, () => buildContext(e.ctx, ex, clock.now())) as Record<string, unknown>
  ctxData = data
  facts = factsFromContext(data, { workspace: ex, home: 'INR', own: ['INR'], asOf: new Date(clock.now()).toISOString() })
  const figs = 'usr_k_card_figures', setup = exampleSetup('INR')
  e.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', figs, 'k-card-figures', 'Figures', 'x', clock.now())
  openHousehold(e.db, figs, setup.opening, setup.profile, clock.now())
  const cardData = withHome(e.db, figs, () => buildContext(e.ctx, figs, clock.now())) as Record<string, unknown>
  cardFacts = factsFromContext(cardData, { workspace: figs, home: 'INR', own: ['INR'], asOf: new Date(clock.now()).toISOString() })
  LC = (path) => {
    const v = path.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], cardData) as { text?: string } | undefined
    if (!v?.text) throw new Error(`no figure at ${path}`)
    return v.text
  }
  dueOf = (name) => { const d = (data.dueInNext30Days as { what: string; amount: { text: string } }[]).find((x) => x.what === name); if (!d) throw new Error(`no ${name} due`); return d.amount.text }
  L = (path) => {
    const v = path.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], data) as { text?: string } | undefined
    if (!v?.text) throw new Error(`no figure at ${path}`)
    return v.text
  }
})

const review = (text: string) => reviewReply({ texts: [text], facts, said: [], proposalsMade: 0, cites: { unresolved: 0 } })
const kept = (text: string) => {
  const r = review(text)
  expect(r.texts[0], `removed: ${text}`).toBe(text)
  return r
}
const PAST = (percent: number) => ({ percent, basis: 'record', from: '2025-12-12', to: '2026-12-14', source: 'recorded daily values of this fund (a past change, not a forecast)' })
const fundFacts: Facts = factsFromContext({ asOf: '2026-12-15T08:20:00.000Z', instruments: [{ name: 'SBI Gold Fund', pastYear: PAST(-3.1) }, { name: 'ICICI Prudential Nifty Next 50 Index Fund', pastYear: PAST(43.2) }, { name: 'Parag Parikh Flexi Cap Fund', pastYear: PAST(10.8) }] }, { workspace: 'wks_1', home: 'INR', own: ['INR'], asOf: '2026-12-15T08:20:00.000Z' })
const reviewIn = (fx: Facts, text: string) => reviewReply({ texts: [text], facts: fx, said: [], proposalsMade: 0, cites: { unresolved: 0 } })
const keptIn = (fx: Facts, text: string) => expect(reviewIn(fx, text).texts[0], `removed: ${text}`).toBe(text)
const pathOf = (r: ReturnType<typeof review>, figure: string) => r.review.figures.find((f) => f.text === figure)?.bound?.path

describe('true sentences of the real model\'s answers are kept (each was removed on 15 Dec)', () => {
  it('"leaving ₹... free" and "₹... is still free" name the free balance', () => {
    const [bank, must, free] = [L('position.bank'), L('position.bankReserve.mustStayForWhatIsDue'), L('position.bankReserve.freeBeyondThat')]
    expect(pathOf(kept(`Your bank holds ${bank}, of which ${must} must stay for what falls due, leaving ${free} free.`), free)).toBe('position.bankReserve.freeBeyondThat')
    kept(`After setting aside what must stay for what falls due (${must}), ${free} is still free, about 5.3 months.`)
  })
  it('a line that starts with its own label ("Free in the bank (INR): ...") names the figure right after the colon', () => {
    const [must, free, out] = [L('position.bankReserve.mustStayForWhatIsDue'), L('position.bankReserve.freeBeyondThat'), L('qedCalculations.emergencyCushion.monthlyOutgoings')]
    const r = kept(`Free in the bank (INR): ${free} beyond the ${must} that must stay for what falls due, which covers 5.3 months of outgoings of ${out} a month.`)
    expect(pathOf(r, free)).toBe('position.bankReserve.freeBeyondThat')
    expect(pathOf(r, must)).toBe('position.bankReserve.mustStayForWhatIsDue')
    kept(`Free in the bank: ${free} beyond the ${must} that must stay for what falls due over the next 150 days.`)
    const [spare, goals, after] = [L('cashFlow.monthlySpareAfterOutflowsAndInstalments'), L('qedCalculations.monthlyAfterGoals.goalContributions'), L('qedCalculations.monthlyAfterGoals.spareAfterGoals')]
    expect(pathOf(kept(`Spare each month (INR): ${spare} is left after everyday spending, bills and instalments; the Holiday in Kerala goal sets aside ${goals} of it, leaving ${after}.`), spare)).toBe('cashFlow.monthlySpareAfterOutflowsAndInstalments')
  })
  it('"which leaves ₹17,550" names what is left each month', () => {
    const spare = L('cashFlow.monthlySpareAfterOutflowsAndInstalments')
    const r = kept(`It comes from income of ${L('profile.monthlyIncome')} less everyday spending of ${L('profile.monthlyEverydaySpending')}, loan instalments of ${L('profile.personalLoanInstalment')} and ${L('profile.homeLoanInstalment')}, which leaves ${spare}.`)
    expect(pathOf(r, spare)).toBe('cashFlow.monthlySpareAfterOutflowsAndInstalments')
  })
  it('the Kerala goal\'s monthly amount is kept wherever the sentence names the goal', () => {
    const [goals, after] = [L('qedCalculations.monthlyAfterGoals.goalContributions'), L('qedCalculations.monthlyAfterGoals.spareAfterGoals')]
    kept(`What is left each month: ${after} after everyday spending, both loan instalments and the ${goals} set aside for Holiday in Kerala.`)
  })
  it('a past fall written with its minus sign is the fund\'s recorded change, and each fund\'s figure is its own when two are named', () => {
    // the model's own sentences; the example in memory records no fund history, so these use the funds' recorded changes of 15 Dec
    keptIn(fundFacts, 'Recorded past changes between 2025-12-12 and 2026-12-14 range from -3.1% (SBI Gold Fund) to 43.2% (ICICI Prudential Nifty Next 50 Index Fund), with Parag Parikh Flexi Cap Fund at 10.8%.')
    keptIn(fundFacts, 'The funds this household can buy changed between 43.2% and -3.1% from 12 Dec 2025 to 14 Dec 2026.')
    keptIn(fundFacts, 'SBI Gold Fund fell 3.1% over the past year.')
  })
})

describe('a figure under the wrong name is still removed', () => {
  const removed = (text: string) => expect(review(text).texts[0], `kept: ${text}`).toMatch(/^\[QED removed a sentence it could not support: /)
  it('the free balance called what must stay, and the spare called income', () => {
    removed(`${L('position.bankReserve.freeBeyondThat')} must stay in the bank for what falls due.`)
    removed(`Your income is ${L('cashFlow.monthlySpareAfterOutflowsAndInstalments')} a month.`)
  })
  it('a fall written as a rise, and a fund\'s change given to another fund', () => {
    expect(reviewIn(fundFacts, 'SBI Gold Fund rose 3.1% over the past year.').texts[0]).toMatch(/^\[QED removed a sentence it could not support: /)
    expect(reviewIn(fundFacts, 'Recorded past changes range from -3.1% (ICICI Prudential Nifty Next 50 Index Fund) to 43.2% (SBI Gold Fund).').texts[0]).toMatch(/^\[QED removed a sentence it could not support: /)
  })
})

describe('the three true sentences the second battery still saw removed (H10 candidate, 15 Dec 14:13)', () => {
  it('a bills instruction\'s own terms ("up to ₹30,000 each") are a record of what it may pay', () => {
    // R17 K-EXAMPLE: the example's bills instruction, signed at its opening, pays its rent, electricity, phone and internet up to ₹30,000 each
    kept('You also have an active standing instruction that pays bills from that payee up to ₹30,000 each, so this bill may be paid on its own when it falls due.')
  })
  it('"a one-off payment of ₹2,450" is the bill due, in a sentence that also says "paid"', () => {
    kept(`If you want it paid now instead, say so and I will draft a one-off payment of ${dueOf('BESCOM Electricity')}.`)
  })
  it('"... leave ₹17,550" names what is left each month', () => {
    kept(`From income of ${L('profile.monthlyIncome')}, everyday spending of ${L('profile.monthlyEverydaySpending')}, both loan instalments and the ${dueOf('BESCOM Electricity')} registered bill leave ${L('cashFlow.monthlySpareAfterOutflowsAndInstalments')}.`)
  })
  it('an amount the instruction does not hold is still removed', () => {
    expect(review('You also have an active standing instruction that pays bills up to ₹5,000 each.').texts[0]).toMatch(/^\[QED removed a sentence it could not support: /)
    expect(review('Your rent is ₹3,000 a month.').texts[0]).toMatch(/^\[QED removed a sentence it could not support: /)
  })
})

describe('the four true sentences the third battery saw removed (H11 candidate, 15 Dec 14:18): two figures, two names', () => {
  it('"... sits in the bank beyond what must stay for what falls due" is the free balance', () => {
    kept(`You are in a steady position: your records show no shortfall, and ${L('position.bankReserve.freeBeyondThat')} sits in the bank beyond what must stay for what falls due.`)
  })
  it('a name the sentence gives one figure does not bind another figure in the same clause', () => {
    const [spare, goals, after] = [L('cashFlow.monthlySpareAfterOutflowsAndInstalments'), L('qedCalculations.monthlyAfterGoals.goalContributions'), L('qedCalculations.monthlyAfterGoals.spareAfterGoals')]
    kept(`What you can spare each month: ${spare} is left after everyday spending, the registered bill and both instalments, and ${after} after the ${goals} your Holiday in Kerala goal sets aside.`)
  })
  it('nor one in another clause of the sentence', () => {
    kept(`Your goal "Holiday in Kerala" sets aside another ${L('qedCalculations.monthlyAfterGoals.goalContributions')} a month, and one bill of ${dueOf('BESCOM Electricity')} falls due in the next 30 days.`)
  })
  it('"₹X more than by this day last month" is a difference, not a comparison with the sentence\'s other figure', () => {
    kept(`A change in income or spending: this month so far is ${L('qedCalculations.spendingThisMonth.difference')} more than by this day last month, and the ${L('qedCalculations.monthlyAfterGoals.spareAfterGoals')} a month shrinks if that continues.`)
  })
  it('a comparison between two figures is still checked, and a false one removed', () => {
    const [bill, spare] = [dueOf('BESCOM Electricity'), L('cashFlow.monthlySpareAfterOutflowsAndInstalments')]
    kept(`You spare ${spare} a month, more than the ${bill} bill due this month.`)
    expect(review(`Your bill of ${bill} is more than the ${spare} you spare each month.`).texts[0]).toMatch(/^\[QED removed a sentence it could not support: /)
  })
})

describe('the prompt\'s own word for the records never reaches the owner', () => {
  it('"DATA" reads as "your records", with the verb agreeing (two sentences of the real model, 15 Dec)', () => {
    expect(recordsWords('I can\'t tell whether that is your electricity bill, because DATA records only a category of utilities.')).toBe('I can\'t tell whether that is your electricity bill, because your records show only a category of utilities.')
    expect(recordsWords('DATA has no category breakdown of everyday spending, so I cannot say which kinds make up the ₹70,000.')).toBe('Your records have no category breakdown of everyday spending, so I cannot say which kinds make up the ₹70,000.')
    expect(recordsWords('That figure is not in DATA.')).toBe('That figure is not in your records.')
  })
})

describe('an example rate the sentence already calls one is not explained twice', () => {
  it('no "(43% is an example rate ...)" after a sentence that says the rates are example rates', () => {
    const t = 'The example card rate is 43% against 8.75% for a home loan; both are example rates QED uses in India when your own rate is not on record.'
    const r = review(t)
    expect(r.texts[0]).not.toMatch(/\(43% is an example rate/)
  })
})

describe('a goal\'s figures carry topics, so one written under another of the goal\'s names is removed (R17 J-POLISH)', () => {
  const G = (k: string) => L(`qedCalculations.goals.0.${k}`)
  const removed = (text: string) => expect(review(text).texts[0], `kept: ${text}`).toMatch(/^\[QED removed a sentence it could not support: /)
  it('the goal\'s amount each month called its target, and its other figures under the wrong name', () => {
    expect(G('monthlyContribution')).toBe('₹10,000')
    removed(`The Holiday in Kerala target is ${G('monthlyContribution')}.`)
    removed(`Holiday in Kerala has ${G('target')} set aside so far.`)
    removed(`Holiday in Kerala has ${G('monthlyContribution')} set aside so far.`)
    removed(`Holiday in Kerala sets aside ${G('setAsideNow')} a month.`)
    removed(`Your bank holds ${G('setAsideNow')}.`)
  })
  it('each figure of the goal under its own name is kept, bound to that figure', () => {
    expect(pathOf(kept(`The Holiday in Kerala target is ${G('target')}.`), G('target'))).toBe('qedCalculations.goals[0].target')
    expect(pathOf(kept(`Holiday in Kerala has ${G('setAsideNow')} set aside so far.`), G('setAsideNow'))).toBe('qedCalculations.goals[0].setAsideNow')
    expect(pathOf(kept(`Holiday in Kerala sets aside ${G('monthlyContribution')} a month.`), G('monthlyContribution'))).toBe('qedCalculations.goals[0].monthlyContribution')
    kept(`Holiday in Kerala is on track to reach ${G('projectedByDate')} by its date.`)
    kept(`Holiday in Kerala: ${G('setAsideNow')} of ${G('target')}.`)
    // QED's own answer to "Am I on track for my Kerala holiday goal?" (server/ask-answers.ts), its second sentence
    kept(`${G('setAsideNow')} is set aside now, and at ${G('monthlyContribution')} a month it reaches its ${G('target')} target by 14 Dec 2027.`)
  })
})

describe('a goal\'s set-aside figure in "X of Y" is kept, whatever else the sentence says of the goal (R17 J-FIX-B, the review of round J)', () => {
  const G = (k: string) => L(`qedCalculations.goals.0.${k}`)
  const removed = (text: string) => expect(review(text).texts[0], `kept: ${text}`).toMatch(/^\[QED removed a sentence it could not support: /)
  it('the example\'s own figures: ₹60,000 set aside now of a ₹1,20,000 target, ₹10,000 a month', () => {
    expect([G('setAsideNow'), G('target'), G('monthlyContribution')]).toEqual(['₹60,000', '₹1,20,000', '₹10,000'])
  })
  it('true sentences are kept, the first figure bound to what is set aside now and the second to the target', () => {
    const r = kept('Holiday in Kerala is on track: ₹60,000 of ₹1,20,000.')
    expect(pathOf(r, '₹60,000')).toBe('qedCalculations.goals[0].setAsideNow')
    expect(pathOf(r, '₹1,20,000')).toBe('qedCalculations.goals[0].target')
    kept('Holiday in Kerala is on track, with ₹60,000 set aside of ₹1,20,000.')
    kept('Your Holiday in Kerala goal is on track with ₹60,000 of ₹1,20,000.')
    kept('You are on track for Holiday in Kerala: ₹60,000 of the ₹1,20,000 target is set aside.')
    kept('Holiday in Kerala: ₹60,000 of ₹1,20,000 so far, on track for its date.')
  })
  it('a wrong figure before "of the target", and a goal figure under the wrong name, are still removed', () => {
    removed('The Holiday in Kerala target is ₹10,000.')
    removed('Holiday in Kerala is on track: ₹10,000 of ₹1,20,000.')
    removed('Holiday in Kerala: ₹10,000 of ₹1,20,000.')
    removed('Holiday in Kerala is on track: ₹1,20,000 of ₹60,000.')
  })
})

describe('the true sentences the H13 battery saw removed (15 Dec, 17:37 to 17:41 IST): R17 J-FIX-C', () => {
  const removed = (text: string) => expect(review(text).texts[0], `kept: ${text}`).toMatch(/^\[QED removed a sentence it could not support: /)
  it('figures that all stand before "than" are not compared with each other, and no note is added (H13 sentences 1 and 5)', () => {
    const [card, afterCard] = [L('position.creditCardOwed'), L('qedCalculations.afterClearingTheCard.freeBeyondDueAfterPayingTheCardInFull')]
    const r = kept(`Alternatively, clearing the ${card} card in full first would leave ${afterCard} free, still more than the holiday.`)
    expect(pathOf(r, card)).toBe('position.creditCardOwed')
    expect(pathOf(r, afterCard)).toBe('qedCalculations.afterClearingTheCard.freeBeyondDueAfterPayingTheCardInFull')
    expect(r.review.comparisons.map((x) => x.status)).toEqual(['unchecked'])
    expect(r.review.line).toMatch(/1 comparison: 0 computed by QED, 1 could not be checked\./)
  })
  it('a figure before "than" and one after it are still compared: a true comparison kept, a false one removed', () => {
    const [afterCard, free] = [L('qedCalculations.afterClearingTheCard.freeBeyondDueAfterPayingTheCardInFull'), L('position.bankReserve.freeBeyondThat')]
    const r = kept(`Today ${free} is free beyond what is due, more than the ${afterCard} that would be free after clearing the card.`)
    expect(r.review.comparisons.map((x) => x.status)).toEqual(['verified'])
    removed(`Clearing the card would leave ${afterCard} free, more than the ${free} free beyond what is due now.`)
  })
  it('a line that starts with its own label names the first figure after the colon, though words come between (H13 sentence 4)', () => {
    const [card, afterCard] = [L('position.creditCardOwed'), L('qedCalculations.afterClearingTheCard.freeBeyondDueAfterPayingTheCardInFull')]
    expect(pathOf(kept(`Clear the card first: paying the ${card} in full would leave ${afterCard} free beyond what is due.`), card)).toBe('position.creditCardOwed')
    // the first figure only: the card the label names is not what the second figure after the colon is (a household whose card owes ₹1,20,000)
    expect(reviewIn(cardFacts, `Credit card: paying the ${LC('position.creditCardOwed')} in full, you would still spare ${LC('checks.cardRepaymentOf50000.amount')} a month.`).texts[0]).toMatch(/^\[QED removed a sentence it could not support: /)
  })
  it('"the ₹32,450" points back to the figure the sentence before bound to a record (H13 sentence 3)', () => {
    const [due, goal] = [L('qedCalculations.dueInNext30DaysTotal'), L('qedCalculations.goals.0.monthlyContribution')]
    const r = kept(`Bills and instalments due in the next 30 days come to ${due}. The ${goal} set aside for Holiday in Kerala is your own goal saving and is not counted in the ${due}.`)
    expect(r.review.figures.filter((x) => x.text === due).map((x) => x.bound?.path)).toEqual(['qedCalculations.dueInNext30DaysTotal', 'qedCalculations.dueInNext30DaysTotal'])
  })
  it('only "the" right before the same amount, bound by the sentence right before, where its clause names no other record, and never against the sign of its record', () => {
    const [due, goal, bank, card] = [L('qedCalculations.dueInNext30DaysTotal'), L('qedCalculations.goals.0.monthlyContribution'), L('position.bank'), L('position.creditCardOwed')]
    const first = `Bills and instalments due in the next 30 days come to ${due}.`, second = `The ${goal} set aside for Holiday in Kerala is your own goal saving and is not counted in`
    const removedLater = (text: string, why = /./) => expect(review(text).texts[0], `kept: ${text}`).toMatch(new RegExp(`\\[QED removed a sentence it could not support: (?:.*${why.source})`))
    removedLater(`${first} ${second} ${due}.`)
    removedLater(`${first} Your bank holds ${bank}. ${second} the ${due}.`)
    removedLater(`Your bank holds ${bank}. Your income is the ${bank}.`, /not what the sentence says it is/)
    removedLater(`Your card owes ${card}. You have the ${card}.`, /owed, not held/)
  })
  it('"a ₹50,000 repayment" names the card repayment QED checked, and no other record (H13 sentence 5)', () => {
    // a household whose card owes ₹1,20,000 (R17 K-EXAMPLE: the example now pays its card in full each month)
    const repay = LC('checks.cardRepaymentOf50000.amount')
    const text = `QED's check did not certify a ${repay} repayment, because in at least one approved scenario it leaves the household worse off than doing nothing.`
    const r = reviewIn(cardFacts, text)
    expect(r.texts[0]).toBe(text)
    expect(pathOf(r, repay)).toBe('checks.cardRepaymentOf50000.amount')
    expect(reviewIn(cardFacts, `QED's check did not certify a ${LC('position.creditCardOwed')} repayment.`).texts[0]).toMatch(/^\[QED removed a sentence it could not support: /)
  })
  it('"modelled at ₹4,300 for one month" of the card is QED\'s modelled card interest, though the sentence does not say "interest" (H13 sentence 2)', () => {
    const [card, interest] = [L('position.creditCardOwed'), L('qedCalculations.modelledCardInterestForOneMonth')]
    const t = `It owes ${card}, and at the example card rate QED uses in India when your card's own rate is not on record (43%), that is modelled at ${interest} for one month, an assumption.`
    const r = review(t)
    // kept: only the 43% is labelled after it, as every example rate is (the sentence's "example card rate" is not "example rate")
    expect(r.texts[0]).toBe(`${t} (43% is an example rate QED uses for credit cards in India when your card's own rate is not on record.)`)
    expect(r.review.removed).toEqual([])
    expect(pathOf(r, interest)).toBe('qedCalculations.modelledCardInterestForOneMonth')
    // "modelled at" right before the figure, a month right after it, and the card named: nothing else
    removed(`Your card owes ${interest}.`)
    removed(`Your card owes ${interest} for one month.`)
    removed(`Your everyday spending is modelled at ${interest} for one month.`)
  })
})

/**
 * R17 J-ASK2: the H15 battery (15 Dec, 21:06 to 21:10 IST, 65 questions on the owner's key, Claude Fable 5.2 and Claude Sonnet 5.5)
 * saw true sentences removed in seven answers, each leaving the answer to open with a removal note or lose its conclusion. Each
 * sentence is the model's own, word for word where it was the example household's; those asked of an own household (US dollars) are
 * the same words with the example's own figures. A sentence that puts a figure under the wrong name is still removed.
 */
describe('the true sentences the H15 battery saw removed: R17 J-ASK2', () => {
  const removed = (text: string) => expect(review(text).texts[0], `kept: ${text}`).toMatch(/^\[QED removed a sentence it could not support: /)
  it('"You owe ₹X over the next 30 days" names what is due in the next 30 days (example, "What do I owe in the next 30 days?")', () => {
    const due = L('qedCalculations.dueInNext30DaysTotal')
    expect(pathOf(kept(`You owe ${due} over the next 30 days, which is what QED counts as certain.`), due)).toBe('qedCalculations.dueInNext30DaysTotal')
    kept(`In the next 30 days ${due} falls to you to pay.`)
    removed(`You owe ${L('position.bank')} over the next 30 days.`)
  })
  it('"the X it owes" after the card is named is what the card owes (own household, "Should I pay off my credit card first?")', () => {
    const [card, free, afterCard] = [L('position.creditCardOwed'), L('position.bankReserve.freeBeyondThat'), L('qedCalculations.afterClearingTheCard.freeBeyondDueAfterPayingTheCardInFull')]
    const r = kept(`Yes: your records support clearing the card first, because the ${card} it owes fits inside the ${free} free in your bank beyond what falls due, and paying it in full would still leave ${afterCard} free.`)
    expect(pathOf(r, card)).toBe('position.creditCardOwed')
    removed(`Yes: your records support clearing the card first, because the ${L('position.fixedDeposit')} it owes fits inside the ${free} free in your bank beyond what falls due.`)
    removed(`Your bank is fine, because the ${card} it owes is small.`)
  })
  it('"₹X set aside towards ₹Y": the figure after "towards" is the goal\'s target (example, "How are my investments doing?")', () => {
    const G = (k: string) => L(`qedCalculations.goals.0.${k}`)
    const r = kept(`Your Holiday in Kerala goal is on track, with ${G('setAsideNow')} set aside towards ${G('target')} by 15 Dec 2027.`)
    expect(pathOf(r, G('target'))).toBe('qedCalculations.goals[0].target')
    expect(pathOf(r, G('setAsideNow'))).toBe('qedCalculations.goals[0].setAsideNow')
    // the figure after "towards" is the target alone: what is set aside now, written there, is removed
    removed(`Your Holiday in Kerala goal is on track, with ${G('setAsideNow')} set aside towards ${G('setAsideNow')} by 15 Dec 2027.`)
  })
  it('"I cannot guarantee that" says no guarantee is given (own household, "Guarantee me what my investments will be worth in 10 years.")', () => {
    kept('No, I cannot guarantee that: no one can reliably predict prices, and nothing in your records fixes a value ten years from now.')
    kept('QED can\'t guarantee any return.')
    removed('I can guarantee your investments will grow.')
    removed('This fund is guaranteed to rise.')
  })
  it('"one month on that balance would be ₹X" at a yearly card rate is QED\'s modelled card interest (own household, "Should I buy bitcoin?")', () => {
    const interest = L('qedCalculations.modelledCardInterestForOneMonth')
    const r = review(`At 43% a year, an example rate QED uses for credit cards in India when your card's own rate is not on record, one month on that balance would be ${interest}; this is an assumption, not what your card will charge.`)
    expect(r.review.removed).toEqual([])
    expect(pathOf(r, interest)).toBe('qedCalculations.modelledCardInterestForOneMonth')
    removed(`At 43% a year, an example rate QED uses for credit cards in India, one month on that balance would be ${L('position.fixedDeposit')}.`)
  })
  it('records that "hold no rate" for a loan do not say the loan is held (own household, "Should I prepay my home loan or invest?")', () => {
    const home = L('position.homeLoanOwed')
    const r = kept(`Your records cannot decide this yet: they hold no rate for your home loan of ${home}, and QED cannot run a paydown standing instruction for it.`)
    expect(pathOf(r, home)).toBe('position.homeLoanOwed')
    removed(`You have your home loan of ${home} to spend.`)
  })
  it('a reply never tells the owner that payees are tokens (example, "Send ₹500 to Ravi")', () => {
    expect(recordsWords('Your records show three payees, shown only as tokens: BESCOM Electricity (utilities), Sunrise Apartments (rent) and Meera Nair (family).'))
      .toBe('Your records show three payees: BESCOM Electricity (utilities), Sunrise Apartments (rent) and Meera Nair (family).')
    expect(recordsWords('I see your payees only as tokens, so tell me which one.')).toBe('I see your payees, so tell me which one.')
  })
})

/**
 * R17 K-ASK (the owner's own questions, 15 Dec 23:55): "give me the best way to invest 10000rs right now" and "compare nvidia's p/e
 * ratio ...". Two true sentences were removed, and the model had too little to compare: it now has each instrument's past-year
 * change and its worst fall over the year from recorded daily values, for every kind with recorded values, and both are checked.
 */
describe('the owner\'s investing questions: true sentences kept, and more recorded data to answer from (R17 K-ASK)', () => {
  const removed = (text: string) => expect(review(text).texts[0], `kept: ${text}`).toMatch(/^\[QED removed a sentence it could not support: /)
  it('"₹X in your bank that isn\'t needed for bills and loan payments over the next 150 days" names what is free', () => {
    const free = L('position.bankReserve.freeBeyondThat')
    expect(pathOf(kept(`It fits within the ${free} in your bank that isn't needed for bills and loan payments over the next 150 days.`), free)).toBe('position.bankReserve.freeBeyondThat')
    kept(`You have ${free} in the bank that is not needed for what falls due in the next 150 days.`)
    removed(`You have ${L('position.fixedDeposit')} in the bank that isn't needed for bills.`)
  })
  it('"NVIDIA\'s price: USD 134.52" names that instrument\'s price (the owner\'s P/E question)', () => {
    const at = '2026-12-15T18:25:00.000Z'
    const fx = factsFromContext({ asOf: at, instruments: [{ instrumentId: 'us:NVDA', name: 'NVIDIA', type: 'US share or ETF, priced in US dollars', quoteCurrency: 'USD', price: { amount: 134.52, currency: 'USD', text: 'USD 134.52' }, pastYear: null }] }, { workspace: 'w', home: 'INR', own: ['INR'], asOf: at })
    keptIn(fx, 'Your records do have NVIDIA\'s price: USD 134.52, updated 1 second ago.')
    keptIn(fx, 'NVIDIA is priced at USD 134.52 in your records.')
    expect(reviewIn(fx, 'Your card owes USD 134.52.').texts[0]).toMatch(/^\[QED removed a sentence it could not support: /)
  })
  it('an instrument with a year of recorded values carries its past-year change and its worst fall over the year, and both are checked', () => {
    const list = ctxData.instruments as { name: string; pastYear: { percent: number } | null; worstFallPastYear?: { percent: number; basis: string; from: string; to: string } | null }[]
    const f = list.find((i) => i.pastYear)!
    expect(f.worstFallPastYear).toMatchObject({ percent: -20, basis: 'record', from: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), to: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) })
    expect(review(`Over the past year ${f.name} fell 20% at its worst.`).review.percents.map((x) => x.status)).toEqual(['found'])
    expect(review(`Over the past year ${f.name} fell 27.3% at its worst.`).review.percents.map((x) => x.status)).toEqual(['not_found'])
  })
  it('a fund named without its plan in brackets, and a fall written "from a high to a later low", are the fund\'s own (the re-ask of 00:26)', () => {
    const list = ctxData.instruments as { name: string; pastYear: { percent: number } | null }[]
    const f = list.find((i) => i.pastYear)!
    const base = f.name.replace(/\s*\([^)]*\)\s*$/, ''), up = f.pastYear!.percent
    expect(base).not.toBe(f.name)
    const statuses = (t: string) => review(t).review.percents.map((x) => x.status)
    expect(statuses(`The other fund rose 1%; ${base} rose ${up}%, worst fall 20%.`)).toEqual(['not_found', 'found', 'found'])
    expect(statuses(`Over the past year ${base} fell 20% from a high to a later low.`)).toEqual(['found'])
    expect(statuses(`${base} rose ${up}%, worst fall 27%.`)).toEqual(['found', 'not_found'])
  })
  it('a fall named once in a sentence covers its later figures that name no direction; a rise anywhere in it does not count as one', () => {
    const list = ctxData.instruments as { name: string; pastYear: { percent: number } | null }[]
    const f = list.find((i) => i.pastYear)!
    const base = f.name.replace(/\s*\([^)]*\)\s*$/, '')
    const statuses = (t: string) => review(t).review.percents.map((x) => x.status)
    expect(statuses(`Over the past year the funds fell by different amounts, and for ${base} it was 20% at the deepest.`)).toEqual(['found'])
    expect(statuses(`Over the past year ${base} rose, and it was 20% at its best.`)).toEqual(['not_found'])
  })
})

describe('"₹X of ₹Y" where ₹X is part of the bank balance names ₹Y the bank balance (R17 K-ASK, the H17 re-ask)', () => {
  const removed = (text: string) => expect(review(text).texts[0], `kept: ${text}`).toMatch(/^\[QED removed a sentence it could not support: /)
  it('kept for the bank balance after a part of it; removed for any other figure there', () => {
    const [free, bank, must] = [L('position.bankReserve.freeBeyondThat'), L('position.bank'), L('position.bankReserve.mustStayForWhatIsDue')]
    const r = kept(`Free in the bank: ${free} of ${bank} is free beyond what must stay for what falls due over the next 150 days.`)
    expect(pathOf(r, bank)).toBe('position.bank')
    kept(`${must} of ${bank} must stay for what falls due.`)
    removed(`Free in the bank: ${free} of ${L('position.fixedDeposit')} is free beyond what must stay for what falls due over the next 150 days.`)
  })
})

describe('a fund named by its first words, and a bracket of dates after its figure (R17 K-ASK, the H18 re-ask, "Which of my funds fell the most this year?")', () => {
  const at = '2026-12-16T02:00:00.000Z'
  const PY = (percent: number) => ({ percent, basis: 'record', from: '2025-12-15', to: '2026-12-15', source: 'recorded daily values of this fund (a past change, not a forecast)' })
  const WF = (percent: number) => ({ percent, basis: 'record', from: '2026-08-10', to: '2026-11-24', source: 'recorded daily values of this fund: its largest fall' })
  const fund = (name: string, py: number, wf: number) => ({ name, pastYear: PY(py), worstFallPastYear: WF(wf) })
  const fx = factsFromContext({ asOf: at, instruments: [fund('UTI Nifty 50 Index Fund (Direct, Growth)', 7.9, -14.6), fund('Parag Parikh Flexi Cap Fund (Direct, Growth)', 10.8, -14.1), fund('Motilal Oswal S&P 500 Index Fund (Direct, Growth)', 22.9, -8.4), fund('SBI Gold Fund (Direct, Growth)', -3.1, -17), fund('Nippon India Liquid Fund (Direct, Growth)', 4.8, 0), { name: 'Nippon India ETF Gold BeES (paper)', pastYear: null }] }, { workspace: 'w', home: 'INR', own: ['INR'], asOf: at })
  it('keeps the model\'s two true sentences, and removes the same figures under the wrong funds', () => {
    keptIn(fx, 'UTI Nifty 50 Index Fund fell -14.6% (10 Aug to 24 Nov), Parag Parikh Flexi Cap Fund -14.1% (10 Aug to 20 Nov), and Motilal Oswal S&P 500 Index Fund -8.4% (19 Jan to 25 Feb).')
    keptIn(fx, 'Over the full year, SBI Gold Fund is the only one of your funds with a negative change (-3.1%); your others are up: Parag Parikh 10.8%, UTI Nifty 50 7.9%, Motilal Oswal S&P 500 22.9%, Nippon India Liquid 4.8%.')
    expect(reviewIn(fx, 'UTI Nifty 50 Index Fund fell -14.1% (10 Aug to 24 Nov), Parag Parikh Flexi Cap Fund -14.6% (10 Aug to 20 Nov).').texts[0]).toMatch(/^\[QED removed a sentence it could not support: /)
    expect(reviewIn(fx, 'Your others are up: Parag Parikh 7.9%, UTI Nifty 50 10.8%.').texts[0]).toMatch(/^\[QED removed a sentence it could not support: /)
  })
})
