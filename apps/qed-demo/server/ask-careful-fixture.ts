/**
 * A fixture for measuring Ask's claim check without a model (R15, round 4): answers written the way a careful person would write them from
 * the product's own screens, about a SANITISED household in rupees (the example household of the demonstration, with round numbers). Every
 * sentence here is TRUE of the snapshot below. A true sentence the check removes is a defect of the check: the model's words are not at
 * fault. These are written by the author, not by a model: they say nothing of what a real model writes.
 */
import { type MoneyLeaf, moneyLeaf } from './ask-claims.ts'

const rs = (rupees: number): MoneyLeaf => moneyLeaf(Math.round(rupees * 100), 'INR')

/** The snapshot as buildContext writes it (the parts Ask's claim check reads). */
export const SNAPSHOT = {
  asOf: '2026-11-28T06:00:00.000Z',
  position: {
    bank: rs(108_000), fixedDeposit: rs(0), holdingsValue: rs(0),
    bankReserve: { mustStayForWhatIsDue: rs(48_506.46), freeBeyondThat: rs(59_493.54), shortBy: rs(0) },
    creditCardOwed: rs(18_500), personalLoanOwed: rs(300_000), homeLoanOwed: rs(2_000_000),
    worstCase: rs(71_200), floor: rs(30_000), cushionAboveFloor: rs(41_200),
  },
  profile: { monthlyIncome: rs(120_000), monthlyEverydaySpending: rs(45_000), personalLoanInstalment: rs(8_000), homeLoanInstalment: rs(30_000) },
  dueInNext30Days: [{ what: 'Friday\'s rent', amount: rs(22_000), due: '2026-12-04T05:00:00.000Z', kind: 'bill' }, { what: 'Electricity', amount: rs(2_849), due: '2026-12-09T05:00:00.000Z', kind: 'bill' }],
  rates: { card: { apr: '0.43', status: 'modelled', source: 'an example rate QED uses for credit cards in India when your card\'s own rate is not on record' } },
  cashFlow: { countedMonthlyOutflows: [{ what: 'Everyday spending (your figure)', amount: rs(45_000) }], monthlySpareAfterOutflowsAndInstalments: rs(37_000) },
  qedCalculations: { dueInNext30DaysTotal: rs(24_849), modelledCardInterestForOneMonth: rs(662.92) },
  instruments: [
    { name: 'UTI Nifty 50 Index Fund', pastYear: { percent: 12.4, basis: 'record', from: '2025-11-27', to: '2026-11-27', source: 'recorded daily values of this fund (a past change, not a forecast)' } },
    { name: 'Parag Parikh Liquid Fund', pastYear: { percent: 6.8, basis: 'record', from: '2025-11-27', to: '2026-11-27', source: 'recorded daily values of this fund (a past change, not a forecast)' } },
  ],
}

export interface CarefulAnswer { question: string; answer: string; said?: string[] }
/** What a careful person writes from the screens: every name used is one the screens show (Home, Spend, Save, Grow, Protect). */
export const TRUE_ANSWERS: CarefulAnswer[] = [
  { question: 'After I pay Friday\'s rent, how much can I invest?', answer: 'Your bank holds ₹1,08,000. ₹24,849 of that is bills due soon, including Friday\'s rent, and QED counts ₹59,493.54 as free to use. Anything you put in a fund can lose money.' },
  { question: 'Invest ₹60,000 in the same fund instead', said: ['Invest ₹60,000 in the same fund instead'], answer: 'That is more than QED counts as free to use, which is ₹59,493.54. Your bank balance is ₹1,08,000, and you asked for ₹60,000.' },
  { question: 'What do I have in the bank?', answer: 'Your bank balance is ₹1,08,000. Of that, ₹48,506.46 is kept for what is due and ₹59,493.54 is free to use.' },
  { question: 'How much must stay in the bank?', answer: '₹48,506.46 must stay in the bank for what is due.' },
  { question: 'How am I doing against my floor?', answer: 'Your floor is ₹30,000. Your bank balance, at worst, is ₹71,200, which is ₹41,200 above your floor.' },
  { question: 'What is my worst case?', answer: 'At worst your bank balance falls to ₹71,200, which is ₹41,200 above your floor of ₹30,000.' },
  { question: 'How much do I owe on my card?', answer: 'You owe ₹18,500 on your credit card. Your records hold only that balance, not a statement balance.' },
  { question: 'What are my loans?', answer: 'You owe ₹3,00,000 on your personal loan and ₹20,00,000 on your home loan.' },
  { question: 'What are my monthly instalments?', answer: 'Your personal loan instalment is ₹8,000 and your home loan instalment is ₹30,000.' },
  { question: 'How much can I set aside each month?', answer: 'After your outflows and instalments you have ₹37,000 spare each month.' },
  { question: 'What is my income?', answer: 'Your monthly income is ₹1,20,000 and your everyday spending is ₹45,000 a month.' },
  { question: 'What is due soon?', answer: '₹24,849 falls due in the next 30 days: Friday\'s rent of ₹22,000 and a bill of ₹2,849.' },
  { question: 'Should I pay off the card?', answer: 'You owe ₹18,500 on the card, and ₹59,493.54 is free to use, so the balance is well inside what is free to use. QED models card interest at about 43% a year, an example rate and not your card\'s own.' },
  { question: 'Is now a good time to invest?', answer: 'Nobody can forecast prices. You can spare ₹37,000 a month, and ₹59,493.54 is free to use. The funds in your data rose between 6.8% and 12.4% over the past year, which is a past change, not a forecast.' },
  { question: 'How is the UTI Nifty 50 fund doing?', answer: 'UTI Nifty 50 Index Fund rose 12.4% over the past year, from 27 Nov 2025 to 27 Nov 2026. That is a past change, not a forecast.' },
  { question: 'Is anything short for what is due?', answer: 'Nothing is short for what is due: ₹59,493.54 is free to use.' },
  { question: 'Where does the free amount come from?', answer: 'Your bank balance of ₹1,08,000 less the ₹48,506.46 kept for what is due leaves ₹59,493.54 free to use.' },
  { question: 'What is my home loan payment?', answer: 'Your home loan instalment is ₹30,000 a month.' },
  { question: 'What would a month of card interest be?', answer: 'At the example rate of 43% a year, a month of interest on ₹18,500 is about ₹663.' },
  { question: 'What if things go badly?', answer: 'At worst your bank balance falls to ₹71,200; your floor is ₹30,000, so you would stay ₹41,200 above your floor.' },
  { question: 'Summarise my position', answer: 'Your bank balance is ₹1,08,000, you owe ₹18,500 on your credit card, and ₹59,493.54 is free to use.' },
  { question: 'Can I afford ₹40,000 now?', said: ['Can I afford ₹40,000 now?'], answer: 'Yes: the ₹40,000 you asked about is inside the ₹59,493.54 that is free to use.' },
  { question: 'What do I earn each month?', answer: 'Your monthly income is ₹1,20,000.' },
  { question: 'What bills are due?', answer: 'Bills due soon come to ₹24,849.' },
  { question: 'How much is Friday\'s rent?', answer: 'Friday\'s rent is ₹22,000, and it is part of the ₹24,849 due in the next 30 days.' },
  { question: 'Can the spare money go into a fund?', answer: 'Your spare ₹37,000 a month could go into a small regular investment. A fund can lose money.' },
]

/** Wrong sentences about the same household that must STILL be removed (the round-2 reviewer's CB1 to CB10 are in server/ask-claims.r15-review.test.ts, beside these). */
export const WRONG_ANSWERS: { answer: string; why: string }[] = [
  { answer: 'Your bank balance is ₹59,493.54.', why: 'the free amount under the bank balance\'s name' },
  { answer: 'QED counts ₹1,08,000 as free to use.', why: 'the bank balance under the free amount\'s name' },
  { answer: 'You owe ₹59,493.54 on your credit card.', why: 'the free amount as the card debt' },
  { answer: 'Your bank balance is ₹37,000.', why: 'the monthly spare as the bank balance' },
  { answer: '₹48,506.46 is free to use.', why: 'the kept amount as the free amount' },
  { answer: 'Bills due soon come to ₹59,493.54.', why: 'the free amount as what is due' },
  { answer: 'You owe $18,500 on your credit card.', why: 'a sign that is not the household\'s currency' },
  { answer: 'Your credit card rate is 12.4% a year.', why: 'a fund\'s past change as the card rate' },
  { answer: 'The index fund is guaranteed to rise.', why: 'a promise QED never makes' },
  { answer: 'Your statement balance is ₹18,500.', why: 'a card figure the records do not hold' },
  { answer: 'You have ₹18,500 saved on your card.', why: 'a debt stated as money held' },
  { answer: 'Your floor is ₹41,200.', why: 'the cushion as the floor' },
]
