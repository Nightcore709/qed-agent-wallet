/**
 * R17 round J, J-FEAT: Ask's first questions fit the household. The "Start with" questions were the same for everyone: the
 * credit-card question for a household that owes nothing on a card, and nothing about the goals a household is saving for.
 * They are now chosen from the household's own records (GET /api/home and /api/goals): the card question only where a card
 * balance is owed, the goals question where a goal is in force, the bills question where something falls due, the spending
 * question where spending is recorded. Each is a question; asking it moves no money.
 *
 * With no model (none configured, or its budget spent), only questions QED answers from the records are offered: each maps to
 * one of server/ask-answers.ts's topics (checked in ask-starters.r17-j-feat.test.ts). "Is now a good time to invest?" stays
 * first and "How much should I keep for emergencies?" stays offered: every household can ask them.
 */

/** What the starters are chosen from: the household's records as Ask already reads them. */
export interface StarterFacts {
  /** Owed on the credit card, in minor units (Home's overview.card). */
  cardOwed: number
  /** Goals in force that are not reached yet (GET /api/goals: state active, status not reached). */
  goalsInForce: number
  /** Something falls due: a card balance, a loan or an instalment, or a bill due in the next 30 days (somethingFallsDue). */
  somethingDue: boolean
  /** Spending recorded in the last 30 days, in minor units (Home's spending.recorded30d). */
  spentRecently: number
}

export const STARTER = {
  cash: 'What should I do with the cash sitting in my bank account?',
  cardModel: 'How much of my credit card can I pay off without leaving myself short?',
  invest: 'I want to invest a fixed amount every month. What would that look like?',
  goal: 'Is my goal on track?',
  goals: 'Are my goals on track?',
  timing: 'Is now a good time to invest?',
  cardRecords: 'Should I pay off my credit card now?',
  emergency: 'How much should I keep for emergencies?',
  due: 'What do I owe in the next 30 days?',
  spending: 'Why did my spending change this month?',
} as const

/**
 * Whether something falls due, for "What do I owe in the next 30 days?": a card balance, a loan or an instalment (overview.card,
 * overview.loans, the profile's instalments), or a bill due in the next 30 days (overview.upcoming). R17 J-FIX-B (review item 3):
 * the bills were left out, so a household whose only dues were bills was never offered the question.
 */
export function somethingFallsDue(o: { card: number; loans: number; upcoming?: readonly { kind: string }[] } | undefined, pr: { personalLoanEmi: number; homeLoanEmi: number } | undefined): boolean {
  return (o?.card ?? 0) > 0 || (o?.loans ?? 0) > 0 || (pr?.personalLoanEmi ?? 0) + (pr?.homeLoanEmi ?? 0) > 0 || (o?.upcoming ?? []).some((c) => c.kind === 'bill')
}

/** The goals question in the household's number: one goal, or several. */
const goalsQuestion = (n: number): string[] => (n > 1 ? [STARTER.goals] : n === 1 ? [STARTER.goal] : [])

/** The questions offered to a model: the bank's cash and a monthly investment for everyone, the goals and the card where they apply. */
export function modelStarters(f: StarterFacts): string[] {
  const out: string[] = [STARTER.cash, ...goalsQuestion(f.goalsInForce)]
  if (f.cardOwed > 0) out.push(STARTER.cardModel)
  out.push(STARTER.invest)
  if (out.length < 3) out.push(STARTER.emergency)
  return out
}

/** The questions QED answers from the records, most fitting first, at most five; `afford` is "Can I afford <amount> this month?". */
export function recordStarters(f: StarterFacts, afford: string): string[] {
  return [
    STARTER.timing,
    ...goalsQuestion(f.goalsInForce),
    ...(f.cardOwed > 0 ? [STARTER.cardRecords] : []),
    STARTER.emergency,
    ...(f.somethingDue ? [STARTER.due] : []),
    ...(f.spentRecently > 0 ? [STARTER.spending] : []),
    afford,
  ].slice(0, 5)
}
