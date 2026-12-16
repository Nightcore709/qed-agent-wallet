/**
 * R17 round J, J-FEAT: Ask's first questions fit the household (src/screens/ask-starters.ts). The card question only where a
 * card balance is owed, the goals question where a goal is in force, the bills and spending questions where there is something
 * due or spent; with no model, only questions QED's own records answer (server/ask-answers.ts), each to the topic it asks.
 */
import { describe, expect, it } from 'vitest'
import { answerTopic } from '../../server/ask-answers.ts'
import { intentOf, maskQuoted } from '../../server/ask-intent.ts'
import { modelStarters, recordStarters, somethingFallsDue, STARTER, type StarterFacts } from './ask-starters.ts'

const AFFORD = 'Can I afford ₹5,000.00 this month?'
/** The example household: a goal (Holiday in Kerala), a card balance, loans with instalments, three months of spending. */
const EXAMPLE: StarterFacts = { cardOwed: 4_500_000, goalsInForce: 1, somethingDue: true, spentRecently: 6_400_000 }
/** A household with loans and spending, no card balance and no goal. */
const PLAIN: StarterFacts = { cardOwed: 0, goalsInForce: 0, somethingDue: true, spentRecently: 6_000_000 }
/** A household that opened empty (test money): nothing owed, nothing spent, no goal. */
const EMPTY: StarterFacts = { cardOwed: 0, goalsInForce: 0, somethingDue: false, spentRecently: 0 }

describe('the questions offered to a model', () => {
  it('ask about the goals and the card in a household that has them', () => {
    expect(modelStarters(EXAMPLE)).toEqual([STARTER.cash, STARTER.goal, STARTER.cardModel, STARTER.invest])
    expect(modelStarters({ ...EXAMPLE, goalsInForce: 3 })).toEqual([STARTER.cash, STARTER.goals, STARTER.cardModel, STARTER.invest])
  })

  it('never ask about a credit card where nothing is owed on one, and still offer three', () => {
    expect(modelStarters(PLAIN)).toEqual([STARTER.cash, STARTER.invest, STARTER.emergency])
    expect(modelStarters(EMPTY)).toEqual([STARTER.cash, STARTER.invest, STARTER.emergency])
    expect(modelStarters({ ...PLAIN, goalsInForce: 2 })).toEqual([STARTER.cash, STARTER.goals, STARTER.invest])
  })
})

describe('the questions QED answers from the records', () => {
  it('put the household\'s own goals and card first after the timing question, at most five', () => {
    expect(recordStarters(EXAMPLE, AFFORD)).toEqual([STARTER.timing, STARTER.goal, STARTER.cardRecords, STARTER.emergency, STARTER.due])
    expect(recordStarters({ ...EXAMPLE, goalsInForce: 2 }, AFFORD)).toEqual([STARTER.timing, STARTER.goals, STARTER.cardRecords, STARTER.emergency, STARTER.due])
  })

  it('offer what is due and the change in spending where there are no goals and no card balance', () => {
    expect(recordStarters(PLAIN, AFFORD)).toEqual([STARTER.timing, STARTER.emergency, STARTER.due, STARTER.spending, AFFORD])
  })

  it('offer only what any household can ask where nothing is owed, spent or saved for', () => {
    expect(recordStarters(EMPTY, AFFORD)).toEqual([STARTER.timing, STARTER.emergency, AFFORD])
  })

  it('are each answered from the records, to the topic each asks (server/ask-answers.ts)', () => {
    const topic = (q: string): string | null => answerTopic(maskQuoted(q), intentOf(q).timing)
    expect(Object.fromEntries([STARTER.timing, STARTER.goal, STARTER.goals, STARTER.cardRecords, STARTER.emergency, STARTER.due, STARTER.spending, AFFORD].map((q) => [q, topic(q)]))).toEqual({
      [STARTER.timing]: 'timing', [STARTER.goal]: 'goal', [STARTER.goals]: 'goal', [STARTER.cardRecords]: 'card', [STARTER.emergency]: 'emergency',
      [STARTER.due]: 'due', [STARTER.spending]: 'spending', [AFFORD]: 'afford',
    })
  })
})

// R17 J-FIX-B (review of round J, item 3): "What do I owe in the next 30 days?" is offered where something falls due, as
// ask-starters.ts promises; Ask looked only at the card, the loans and the instalments, so a household whose only dues were bills
// (overview.upcoming, the next 30 days) was never offered it.
describe('the bills question where a bill falls due in the next 30 days', () => {
  const nothingOwed = { card: 0, loans: 0, upcoming: [] as { kind: string }[] }
  const noInstalments = { personalLoanEmi: 0, homeLoanEmi: 0 }
  const bill = { kind: 'bill', label: 'Electricity', amount: 240_000, dueAt: 0, certain: true }
  it('a household with only a bill due is offered the question', () => {
    const o = { ...nothingOwed, upcoming: [bill] }
    expect(somethingFallsDue(o, noInstalments)).toBe(true)
    expect(recordStarters({ ...EMPTY, somethingDue: somethingFallsDue(o, noInstalments) }, AFFORD)).toContain(STARTER.due)
  })
  it('a card balance, a loan or an instalment still counts; nothing due offers no such question', () => {
    expect(somethingFallsDue({ ...nothingOwed, card: 4_500_000 }, noInstalments)).toBe(true)
    expect(somethingFallsDue({ ...nothingOwed, loans: 1 }, noInstalments)).toBe(true)
    expect(somethingFallsDue(nothingOwed, { personalLoanEmi: 0, homeLoanEmi: 2_500_000 })).toBe(true)
    expect(somethingFallsDue(nothingOwed, noInstalments)).toBe(false)
    expect(somethingFallsDue(undefined, undefined)).toBe(false)
    expect(recordStarters({ ...EMPTY, somethingDue: somethingFallsDue(nothingOwed, noInstalments) }, AFFORD)).not.toContain(STARTER.due)
  })
})
