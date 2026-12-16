/**
 * The names of the records Ask reads (R15, round 4): ONE table that says, for each record of the snapshot the model is sent, what
 * the product itself calls it and what a careful person would call it. Ask's claim check (server/ask-claims.ts) takes its labels,
 * its topics and the words that name a record from here, so a sentence that uses a name a screen shows ("Free to use", "Kept for
 * what is due", "Worst case") is about the record the screen shows under that name, and is not removed for using it.
 *
 *   label    the plain name Ask shows beside a figure it found (the first screen name where there is one).
 *   screen   every name the interface shows for this record. A test (server/record-names.test.ts) reads the screens and the server and
 *            fails if one of these names is no longer written anywhere in them: a label renamed on a screen cannot drift away from what
 *            Ask accepts without that test saying so.
 *   also     other names a careful writer uses for the same record ("bills due soon"). They are accepted as names of this record only,
 *            never of another: F-A1 to F-A3 stand, and a figure is supported only by a record of what its sentence names.
 *
 * Adding a record to the snapshot means adding it here; the test that every money value of the snapshot has an entry fails otherwise.
 */
export type Topic = 'bank' | 'free' | 'kept' | 'short' | 'floor' | 'cushion' | 'card' | 'cardRepayment' | 'personalLoan' | 'homeLoan' | 'fd' | 'holdings' | 'spare' | 'income' | 'spending' | 'due' | 'worst' | 'fund' | 'savings' | 'interest' | GoalTopic
/**
 * R17 J-POLISH: a goal's own figures (qedCalculations.goals[]). Each is a topic of its own, so "the Holiday in Kerala target is ₹10,000"
 * (the goal's amount each month) is removed. The words that name each are in server/ask-claims.ts (GOAL_WORDS): they are read only
 * for a goal's figures, so no other record's check changes.
 */
export type GoalTopic = 'goalTarget' | 'goalSaved' | 'goalMonthly' | 'goalProjected' | 'goalShortfall'
export const GOAL_TOPICS: ReadonlySet<Topic> = new Set<Topic>(['goalTarget', 'goalSaved', 'goalMonthly', 'goalProjected', 'goalShortfall'])

export interface RecordName {
  /** Matches the record's path in the snapshot. */
  path: RegExp
  /** A path of this record, for the tests that check the table against the snapshot. */
  sample: string
  topic?: Topic
  label: string
  screen: readonly string[]
  also: readonly string[]
}

export const RECORD_NAMES: readonly RecordName[] = [
  { path: /^position\.bank$/, sample: 'position.bank', topic: 'bank', label: 'Bank balance', screen: ['Bank balance', 'Your bank balance', 'Bank account'], also: ['in the bank', 'in your bank', 'in your account', 'your bank holds', 'cash in the bank'] },
  { path: /fixedDeposit$/, sample: 'position.fixedDeposit', topic: 'fd', label: 'Fixed deposits', screen: ['Fixed deposit'], also: ['fixed deposits', 'deposits'] },
  { path: /holdingsValue$/, sample: 'position.holdingsValue', topic: 'holdings', label: 'Value of holdings', screen: ['Holdings'], also: ['value of holdings', 'your investments', 'what you hold in funds'] },
  { path: /mustStayForWhatIsDue$/, sample: 'position.bankReserve.mustStayForWhatIsDue', topic: 'kept', label: 'Must stay in the bank for what is due', screen: ['Kept for what is due', 'Must stay in the bank', 'Must stay'], also: ['kept back for what is due', 'kept aside for bills', 'held back for bills', 'reserved for what is due', 'needs to stay in the bank', 'is spoken for'] },
  { path: /freeBeyondThat$/, sample: 'position.bankReserve.freeBeyondThat', topic: 'free', label: 'Free in the bank beyond that', screen: ['Free to use', 'Free to use now'], also: ['free in the bank', 'free beyond that', 'free to spend', 'free to invest', 'available to invest', 'left over after what is due', 'not needed for what is due', 'spare in the bank'] },
  { path: /bankReserve\.shortBy$/, sample: 'position.bankReserve.shortBy', topic: 'short', label: 'Short of what is due by', screen: ['Short for what is due'], also: ['short of what is due', 'shortfall'] },
  { path: /creditCardOwed$/, sample: 'position.creditCardOwed', topic: 'card', label: 'Credit card owed', screen: ['Credit card owed', 'Credit card'], also: ['your card', 'card balance', 'owed on your card', 'on the card'] },
  { path: /personalLoanOwed$/, sample: 'position.personalLoanOwed', topic: 'personalLoan', label: 'Personal loan owed', screen: ['Personal loan'], also: ['owed on your personal loan'] },
  { path: /homeLoanOwed$/, sample: 'position.homeLoanOwed', topic: 'homeLoan', label: 'Home loan owed', screen: ['Home loan'], also: ['mortgage', 'owed on your home loan'] },
  { path: /worstCase$/, sample: 'position.worstCase', topic: 'worst', label: 'Worst case', screen: ['Balance at worst', 'Worst case'], also: ['at worst', 'at its worst', 'in the worst case'] },
  { path: /(^|\.)floor$/, sample: 'position.floor', topic: 'floor', label: 'Your floor', screen: ['Your floor'], also: ['the floor', 'protected minimum', 'minimum you keep'] },
  { path: /cushionAboveFloor$/, sample: 'position.cushionAboveFloor', topic: 'cushion', label: 'Cushion above your floor', screen: ['Above your floor', 'Below your floor'], also: ['cushion above your floor', 'above the floor', 'headroom above your floor'] },
  { path: /monthlyIncome$/, sample: 'profile.monthlyIncome', topic: 'income', label: 'Monthly income, as recorded', screen: ['Monthly income'], also: ['income', 'salary', 'take-home pay', 'comes in each month'] },
  { path: /monthlyEverydaySpending$/, sample: 'profile.monthlyEverydaySpending', topic: 'spending', label: 'Everyday spending a month, as recorded', screen: ['Everyday spending'], also: ['monthly spending', 'you spend each month', 'everyday costs'] },
  { path: /personalLoanInstalment$/, sample: 'profile.personalLoanInstalment', topic: 'personalLoan', label: 'Personal loan instalment', screen: ['Personal loan instalment'], also: ['personal loan payment'] },
  // R17 J-FIX-C (the H13 battery): a topic of its own, so a plain "repayment" ("QED's check did not certify a ₹50,000 repayment") names
  // this record and no other: "a ₹1,20,000 repayment" is not the card's balance. A sentence that names the card names it too (RELATED in
  // server/ask-claims.ts), as before
  { path: /^checks\.cardRepaymentOf50000\.amount$/, sample: 'checks.cardRepaymentOf50000.amount', topic: 'cardRepayment', label: 'Card repayment QED checked', screen: [], also: ['card repayment', 'repayment to the card', 'repayment'] },
  { path: /homeLoanInstalment$/, sample: 'profile.homeLoanInstalment', topic: 'homeLoan', label: 'Home loan instalment', screen: ['Home loan instalment'], also: ['home loan payment', 'mortgage payment'] },
  { path: /monthlySpare/, sample: 'cashFlow.monthlySpareAfterOutflowsAndInstalments', topic: 'spare', label: 'Spare each month after outflows and instalments', screen: ['Spare each month'], also: ['left over each month', 'what you can set aside each month', 'monthly spare', 'surplus each month', 'spare money each month', 'spare of about', 'can go into a regular investment'] },
  { path: /^cashFlow\.countedMonthlyOutflows/, sample: 'cashFlow.countedMonthlyOutflows[0].amount', topic: 'spending', label: 'Counted monthly outflow', screen: [], also: ['monthly outflow', 'outflows each month', 'counted outflow'] },
  { path: /^(dueInNext30Days|qedCalculations\.dueInNext30DaysTotal)/, sample: 'qedCalculations.dueInNext30DaysTotal', topic: 'due', label: 'Due in the next 30 days', screen: ['Due in the next 30 days'], also: ['bills due soon', 'due soon', 'bills due', 'bills and instalments', 'coming due', 'what is due', 'falls due', 'instalments due', 'next 30 days'] },
  { path: /^qedCalculations\.modelledCardInterest/, sample: 'qedCalculations.modelledCardInterestForOneMonth', topic: 'interest', label: 'Card interest for one month (QED\'s calculation)', screen: [], also: ['interest on the card', 'card interest', 'interest a month'] },
  { path: /^holdings\[\d+\]/, sample: 'holdings[0].value', topic: 'holdings', label: 'Holding', screen: [], also: [] },
  { path: /^heldInOtherCurrencies/, sample: 'heldInOtherCurrencies[0].balance', label: 'Held in another currency', screen: ['Money held in other currencies'], also: [] },
  { path: /^(instruments|watching)\[\d+\]\.pastYear/, sample: 'instruments[0].pastYear', topic: 'fund', label: 'A fund\'s past-year change', screen: [], also: [] },
  { path: /^(instruments|watching)\[\d+\]\.worstFallPastYear/, sample: 'instruments[0].worstFallPastYear', topic: 'fund', label: 'A fund\'s worst fall in the past year', screen: [], also: [] },
  { path: /^(instruments|watching)\[\d+\]/, sample: 'instruments[0].price', topic: 'fund', label: 'Instrument', screen: [], also: [] },
  { path: /^rates\.card/, sample: 'rates.card.apr', topic: 'card', label: 'Credit card rate (an example rate)', screen: [], also: [] },
  { path: /^rates\.(savings|fixedDeposit)/, sample: 'rates.savings.apr', topic: 'savings', label: 'Deposit rate (an example rate)', screen: [], also: [] },
  { path: /^rates\./, sample: 'rates.personalLoan.apr', label: 'Loan rate (an example rate)', screen: [], also: [] },
  { path: /^programs\[\d+\]/, sample: 'programs[0]', label: 'Standing instruction', screen: [], also: [] },
  { path: /^creditCard\./, sample: 'creditCard.recorded', label: 'What is recorded of the card', screen: [], also: [] },
  { path: /^qedCalculations\.goals\[\d+\]\.target$/, sample: 'qedCalculations.goals[0].target', topic: 'goalTarget', label: 'A goal\'s target', screen: [], also: [] },
  { path: /^qedCalculations\.goals\[\d+\]\.setAsideNow$/, sample: 'qedCalculations.goals[0].setAsideNow', topic: 'goalSaved', label: 'Set aside for a goal now', screen: [], also: [] },
  { path: /^qedCalculations\.goals\[\d+\]\.monthlyContribution$/, sample: 'qedCalculations.goals[0].monthlyContribution', topic: 'goalMonthly', label: 'A goal\'s amount each month', screen: [], also: [] },
  { path: /^qedCalculations\.goals\[\d+\]\.projectedByDate$/, sample: 'qedCalculations.goals[0].projectedByDate', topic: 'goalProjected', label: 'What a goal reaches by its date', screen: [], also: [] },
  { path: /^qedCalculations\.goals\[\d+\]\.shortfall$/, sample: 'qedCalculations.goals[0].shortfall', topic: 'goalShortfall', label: 'What a goal is short by on its date', screen: [], also: [] },
  { path: /^qedCalculations\./, sample: 'qedCalculations.x', label: 'QED\'s own calculation', screen: [], also: [] },
  { path: /^marketEvidence/, sample: 'marketEvidence.items[0]', label: 'Market evidence', screen: [], also: [] },
]

/** The entry for a record of the snapshot, or undefined. */
export const recordNameOf = (path: string): RecordName | undefined => RECORD_NAMES.find((r) => r.path.test(path))
