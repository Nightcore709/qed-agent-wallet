/**
 * R17 G-SETUP (the owner, 14 Dec 2026): household set-up starts with every field empty and every field required. Nothing is
 * filled in for the person; the example's figures are offered beside the form, with a button to use them, never put in a field.
 * Zero is a real answer for every figure here, and it is typed like any other.
 *
 * The form names a missing field beside it and in the message by its button (WCAG 2.2 3.3.1 and 3.3.2), and the server
 * (POST /api/household) refuses a request without one in the same words: both read them from here.
 */
export type SetupField = 'homeCurrency' | 'bank' | 'fd' | 'card' | 'personalLoan' | 'homeLoan' | 'income' | 'spending' | 'personalLoanEmi' | 'homeLoanEmi' | 'line'

/** The balances typed at set-up (the request's `opening`); every other field is in its `profile`. */
export const OPENING_FIELDS = ['bank', 'fd', 'card', 'personalLoan', 'homeLoan'] as const

/**
 * The fields set-up asks for. Where balances are typed (paper money), all of them. Where the household opens empty (test money,
 * server/mode.ts), no balance, income or instalment is typed, so only the currency, the everyday spending and the floor.
 */
export function setupFields(opensEmpty: boolean): SetupField[] {
  return opensEmpty
    ? ['homeCurrency', 'spending', 'line']
    : ['homeCurrency', 'bank', 'fd', 'card', 'personalLoan', 'homeLoan', 'income', 'spending', 'personalLoanEmi', 'homeLoanEmi', 'line']
}

/** Each field's label on the form. */
export const SETUP_LABEL: Record<SetupField, string> = {
  homeCurrency: 'Home currency', bank: 'In your bank account', fd: 'In a fixed deposit', card: 'On your credit card', personalLoan: 'On a personal loan',
  homeLoan: 'On a home loan', income: 'Salary, each month', spending: 'Everyday spending, each month', personalLoanEmi: 'Personal loan instalment',
  homeLoanEmi: 'Home loan instalment', line: 'Worst case must stay above',
}

/** Each field as the message by the button names it, in a list. */
const SETUP_NAME: Record<SetupField, string> = {
  homeCurrency: 'home currency', bank: 'bank account', fd: 'fixed deposit', card: 'credit card', personalLoan: 'personal loan', homeLoan: 'home loan',
  income: 'salary', spending: 'everyday spending', personalLoanEmi: 'personal loan instalment', homeLoanEmi: 'home loan instalment', line: 'floor',
}

/** What is said beside a field left empty. */
export const SETUP_MISSING: Record<SetupField, string> = {
  homeCurrency: 'Choose your home currency.',
  bank: 'Enter what is in your bank account. Type 0 if there is nothing.',
  fd: 'Enter what is in a fixed deposit. Type 0 if you have none.',
  card: 'Enter what you owe on your credit card. Type 0 if you owe nothing.',
  personalLoan: 'Enter what you owe on a personal loan. Type 0 if you have none.',
  homeLoan: 'Enter what you owe on a home loan. Type 0 if you have none.',
  income: 'Enter your salary each month. Type 0 if you have none.',
  spending: 'Enter your everyday spending each month. Type 0 if there is none.',
  personalLoanEmi: 'Enter your personal loan instalment. Type 0 if you have none.',
  homeLoanEmi: 'Enter your home loan instalment. Type 0 if you have none.',
  line: 'Enter your floor, the least your worst case must stay above. Type 0 for no floor.',
}

/** The message by the button (and the server's refusal): how many fields are empty, and which. */
export function setupMissingMessage(missing: readonly SetupField[]): string {
  const names = missing.map((k) => SETUP_NAME[k])
  return missing.length === 1
    ? `Fill in one more field to open the household: ${names[0]}.`
    : `Fill in ${missing.length} more fields to open the household: ${names.join(', ')}.`
}

/** R17 K-FIX (QA-MONEY F5): the message by the button for figures typed but not readable, by name, apart from empty ones. */
export function setupUnreadMessage(unread: readonly SetupField[]): string {
  const names = unread.map((k) => SETUP_NAME[k])
  if (!names.length) return ''
  return names.length === 1 ? `Fix the ${names[0]} figure: it is marked above.` : `Fix ${names.length} figures, ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}: each is marked above.`
}

/** The fields among `fields` that `given` leaves empty: absent, null, or blank text. Zero is an answer, never empty. */
export function missingSetupFields(given: Partial<Record<SetupField, unknown>>, fields: readonly SetupField[]): SetupField[] {
  return fields.filter((k) => { const v = given[k]; return v === undefined || v === null || (typeof v === 'string' && v.trim() === '') })
}

/** The refusal's field errors, each in the words said beside it. */
export const setupMissingErrors = (missing: readonly SetupField[]): Record<string, string> => Object.fromEntries(missing.map((k) => [k, SETUP_MISSING[k]]))
