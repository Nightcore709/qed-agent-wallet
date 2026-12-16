/**
 * R17 I-WORDS (15 Dec 2026): QED's own Ask answers say what the household's records show and what QED's rules allow, never
 * an investment recommendation to a person (SEBI treats financial planning as investment advice), and every sentence is true
 * of the code: the claims review CLAIMS-I (Majors 1 to 5 and its Minors) and the judge's walk DELTA-I (N-I-02, N-I-03,
 * N-I-11, N-I-16), each with the figures checked.
 */
import { describe, expect, it } from 'vitest'
import { amountsWritten, type BillFacts, dayWords, perMonthIn, recordsAnswer } from './ask-answers.ts'
import { factsFromContext, reviewReply } from './ask-claims.ts'
import { recordsTiming } from './ask-timing.ts'
import { inHomeCurrency } from './home-currency.ts'

const asOf = '2026-12-15T00:00:00.000Z'
const inr = (rupees: number) => ({ amount: rupees, currency: 'INR' as const, text: `₹${rupees.toLocaleString('en-IN')}` })
/** A rupee household's snapshot: the figures recordsAnswer reads, each a money leaf as buildContext writes it. */
function household(o: { card?: number; homeLoan?: number; personalLoan?: number; spare?: number; goals?: number; free?: number; bank?: number; outgoings?: number } = {}) {
  const spare = o.spare ?? 17_550, goals = o.goals ?? 10_000, outgoings = o.outgoings ?? 100_000
  return {
    money: { home: 'INR' },
    position: { bank: inr(o.bank ?? 6_00_000), bankReserve: { freeBeyondThat: inr(o.free ?? 2_50_000) }, creditCardOwed: inr(o.card ?? 0), personalLoanOwed: inr(o.personalLoan ?? 0), homeLoanOwed: inr(o.homeLoan ?? 0), fixedDeposit: inr(0) },
    profile: { homeLoanInstalment: inr(o.homeLoan ? 25_000 : 0) },
    cashFlow: { monthlySpareAfterOutflowsAndInstalments: inr(spare) },
    qedCalculations: {
      monthlyAfterGoals: { goalContributions: inr(goals), spareAfterGoals: inr(Math.max(0, spare - goals)), shortEachMonthAfterGoals: inr(Math.max(0, goals - spare)) },
      emergencyCushion: { monthlyOutgoings: inr(outgoings), threeMonths: inr(3 * outgoings), sixMonths: inr(6 * outgoings), bankCoversMonths: 6 },
    },
  }
}
const said = (q: string, data: unknown, texts: string[]) => reviewReply({ texts, facts: factsFromContext(data, { workspace: 'w', home: 'INR', own: ['INR'], asOf }), said: [q], proposalsMade: 0, cites: { unresolved: 0 } })
const allOf = (a: { conclusion: string; drivers: string[]; alternatives: string[]; wouldChange: string[] }): string[] => [a.conclusion, ...a.drivers, ...a.alternatives, ...a.wouldChange]
/** An investment recommendation to the person: "invest up to X", "your records support investing". */
const ADVICE = /\binvest (?:a regular amount|up to)\b|\brecords support investing\b/i

describe('CLAIMS-I Major 1: the timing answer states the capacity the records show, and recommends no investment', () => {
  it('with a card owed: clear the card first, then what the records leave each month, the most a regular investment could take', () => {
    const q = 'Is now a good time to invest?'
    const d = household({ card: 1_20_000 })
    const a = recordsAnswer(q, 'timing', d, { home: 'INR' })!
    expect(a.conclusion).toBe("Not yet: clear the credit card's ₹1,20,000 first. After that, your records leave up to ₹7,550 a month after spending, instalments and goals: the most a regular investment could take without touching what falls due. No one can reliably predict prices: what decides it for you is your debts, your cushion and how long the money can stay invested.")
    expect(allOf(a).join(' ')).not.toMatch(ADVICE)
    const r = said(q, d, allOf(a))
    expect(r.review.removed).toEqual([])
    expect(r.review.ungrounded).toEqual([])
  })
  it('with no card owed: the same capacity sentence leads, with no "Your records support investing"', () => {
    const q = 'Is now a good time to invest?'
    const d = household()
    const a = recordsAnswer(q, 'timing', d, { home: 'INR' })!
    expect(a.conclusion).toMatch(/^Your records leave up to ₹7,550 a month after spending, instalments and goals: the most a regular investment could take without touching what falls due\. No one can reliably predict prices:/)
    expect(allOf(a).join(' ')).not.toMatch(ADVICE)
    expect(said(q, d, allOf(a)).review.removed).toEqual([])
  })
  it('when the goals take more than can be spared: "more than you can spare", never "all you can spare" (CLAIMS-I minor; DELTA-I N-I-11)', () => {
    const d = household({ card: 1_20_000, spare: 20_000, goals: 22_858 })
    const a = recordsAnswer('Is now a good time to invest?', 'timing', d, { home: 'INR' })!
    expect(a.conclusion).toContain('your goals take ₹22,858 a month, more than you can spare')
    expect(a.conclusion).not.toContain('all you can spare')
  })
})

describe('CLAIMS-I Major 1 and 5: prepaying the home loan or investing', () => {
  it('no home loan and no other loan on record: nothing to prepay', () => {
    const a = recordsAnswer('Should I prepay my home loan or invest?', 'prepay', household(), { home: 'INR' })!
    expect(a.conclusion).toMatch(/^No home loan is on record, so there is nothing to prepay\./)
    expect(allOf(a).join(' ')).not.toMatch(/Prepay part of the home loan/)
  })
  it('a home loan: the five-year rule labelled a common guideline', () => {
    const q = 'Should I prepay my home loan or invest?'
    const d = household({ homeLoan: 21_00_000 })
    const a = recordsAnswer(q, 'prepay', d, { home: 'INR' })!
    expect(a.conclusion).toMatch(/^Prepay part of the home loan if you want a certain saving/)
    expect(a.conclusion).toContain('a common guideline keeps investing for money that can stay invested for five years or more')
    expect(said(q, d, allOf(a)).review.removed).toEqual([])
  })
})

describe('CLAIMS-I Majors 2 and 3: whether an amount is affordable', () => {
  it('no amount written: says what to write, and claims nothing about converting currencies', () => {
    const a = recordsAnswer('Can I afford a holiday in March?', 'afford', household(), { home: 'INR' })!
    expect(a.conclusion).toBe('Write the amount in INR to compare it with what is free.')
    expect(a.conclusion).not.toMatch(/convert/)
  })
  it('an amount a month is compared with what is left each month, never with the one-off free figure', () => {
    const q = 'Can I afford ₹50,000 a month?'
    expect(perMonthIn(q)).toBe(true)
    for (const one of ['Can I afford a ₹50,000 holiday in March?', 'Can I afford ₹50,000 in a month?', 'Can I afford a ₹50,000 holiday this month?']) expect(perMonthIn(one)).toBe(false)
    const d = household()
    const data = { ...d, qedCalculations: { ...d.qedCalculations, amountsYouWrote: amountsWritten([5_000_000], d, 'INR', true) } }
    const a = recordsAnswer(q, 'afford', data, { home: 'INR' })!
    expect(a.conclusion).toBe('No: ₹50,000 a month is more than the ₹7,550 a month left after spending, instalments and goals.')
    const r = said(q, data, allOf(a))
    expect(r.review.removed).toEqual([])
    expect(r.review.comparisons?.every((c: { status: string }) => c.status === 'verified')).toBe(true)
  })
  it('and when less: yes, and what stays spare each month', () => {
    const q = 'Can I afford ₹5,000 a month?'
    const d = household()
    const data = { ...d, qedCalculations: { ...d.qedCalculations, amountsYouWrote: amountsWritten([500_000], d, 'INR', true) } }
    const a = recordsAnswer(q, 'afford', data, { home: 'INR' })!
    expect(a.conclusion).toBe('Yes: ₹5,000 a month fits within the ₹7,550 a month left after spending, instalments and goals, and ₹2,550 a month stays spare after it.')
    expect(said(q, data, allOf(a)).review.removed).toEqual([])
  })
})

const bill = (o: Partial<BillFacts> = {}): BillFacts => ({ id: 'bil_1', payee: 'BESCOM Electricity', category: 'utilities', amount: inr(2_450), dueAt: '2026-12-17T21:09:00.000Z', coveredBy: null, ...o })
describe('paying a bill: the standing instruction as it is signed, the household\'s own day, and where to act', () => {
  it('CLAIMS-I Major 4: an instruction that asks for approval says so; one that tells first, and one that runs on its own, say theirs', () => {
    const ask = (coveredBy: BillFacts['coveredBy']) => inHomeCurrency('INR', () => recordsAnswer('Pay my electricity bill', 'pay-bill', household(), { home: 'INR', bills: [bill({ coveredBy })] })!.conclusion, 'Asia/Kolkata')
    expect(ask('approve')).toContain('Your standing instruction for bills asks for your approval when it falls due')
    expect(ask('approve')).not.toContain('after telling you')
    expect(ask('notify')).toContain('Your standing instruction for bills pays it when it falls due, after telling you')
    expect(ask('auto')).toContain('Your standing instruction for bills pays it when it falls due;')
  })
  it('DELTA-I N-I-02: the due day is the household\'s own day in its own zone (21:09 UTC on 17 Dec is 18 Dec in India)', () => {
    const a = inHomeCurrency('INR', () => recordsAnswer('Pay my electricity bill', 'pay-bill', household(), { home: 'INR', bills: [bill()] })!, 'Asia/Kolkata')
    expect(a.conclusion).toMatch(/^Your BESCOM Electricity bill of ₹2,450 is due on 18 Dec 2026\./)
    expect(inHomeCurrency('USD', () => dayWords('2026-12-17T21:09:00.000Z'), 'America/New_York')).toBe('17 Dec 2026')
    expect(dayWords('2027-12-14')).toBe('14 Dec 2027')
  })
  it('DELTA-I N-I-16: "Where to act" opens this bill\'s own review in Spend, not a blank payment', () => {
    const a = inHomeCurrency('INR', () => recordsAnswer('Pay my electricity bill', 'pay-bill', household(), { home: 'INR', bills: [bill()] })!, 'Asia/Kolkata')
    expect(a.place).toEqual({ to: '/pay?bill=bil_1#pay-review', label: 'Pay this bill' })
  })
  it('DELTA-I N-I-03: a bill already paid is said to be paid, when and for how much, with its receipt', () => {
    const q = 'Pay my electricity bill'
    const paid = bill({ state: 'paid', paidAt: '2026-12-14T20:00:00.000Z', receiptId: 'rcp_1' })
    const a = inHomeCurrency('INR', () => recordsAnswer(q, 'pay-bill', household(), { home: 'INR', bills: [paid] })!, 'Asia/Kolkata')
    expect(a.conclusion).toBe('Your BESCOM Electricity bill of ₹2,450 was paid on 15 Dec 2026, so nothing is due on it now.')
    expect(a.place).toEqual({ to: '/receipts/rcp_1', label: 'Its receipt' })
  })
})

describe('CLAIMS-I Minors and DELTA-I N-I-11: where to fill in figures, what a set amount is, and dates in the app\'s form', () => {
  it('the cushion with no figures points to My accounts, where everyday spending is filled in', () => {
    const d = household({ outgoings: 0 })
    expect(recordsAnswer('How much should I keep for emergencies?', 'emergency', d, { home: 'INR' })!.conclusion).toContain('Fill in your everyday spending under My accounts and ask again.')
  })
  it('what falls due: amounts set by instructions are "planned by your instructions", not all "set aside for your goals"', () => {
    const d = { ...household(), dueInNext30Days: [{ what: 'BESCOM Electricity', amount: inr(2_450), due: '2026-12-17T21:09:00.000Z', kind: 'bill' }, { what: 'Holiday in Kerala', amount: inr(10_000), due: '2026-12-20T04:30:00.000Z', kind: 'program' }], qedCalculations: { ...household().qedCalculations, dueInNext30DaysTotal: inr(12_450) } }
    const a = inHomeCurrency('INR', () => recordsAnswer('What do I owe in the next 30 days?', 'due', d, { home: 'INR' })!, 'Asia/Kolkata')
    // R17 K-EXAMPLE: each named and dated as a bill is, so its figure is tied to its record (the six-month example's investing runs)
    expect(a.drivers.join(' ')).toContain('Holiday in Kerala: ₹10,000, due 20 Dec 2026, planned by your instruction.')
    expect(a.drivers.join(' ')).not.toContain('set aside for your goals')
  })
  it('market evidence gives its dates in the app\'s form, never 2025-12-14', () => {
    const fund = { instrumentId: 'f', name: 'Kotak Arbitrage Fund (Direct, Growth)', pastYear: { percent: 3.7, basis: 'record', from: '2025-12-14', to: '2026-12-14', source: 'recorded daily values' } }
    const s = recordsTiming({ money: { home: 'INR' }, investing: { available: true }, instruments: [fund], marketEvidence: { available: true, items: [{ name: fund.name, from: '2025-12-14', to: '2026-12-14', percent: 3.7 }] } }).marketEvidence!.summary
    expect(s).toContain('between 14 Dec 2025 and 14 Dec 2026')
    expect(s).not.toMatch(/\d{4}-\d{2}-\d{2}/)
  })
})
