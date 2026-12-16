/**
 * R17 K-UI: "What QED checked, figure by figure" under an answer of Ask (src/screens/Ask.tsx), in plain words. The owner (16 Dec):
 * a person never sees an internal record path ("Record qedCalculations.monthlyAfterGoals.goalContributions"), a unit note ("INR
 * (Indian rupee), whole units") or a bookkeeping word ("the ledger balance of that debt"): each checked figure is one line, such as
 * "₹1,20,000: found, what your card owes". The server's data (server/ask-claims.ts) is drawn as it is stored; only its words change here.
 */

/** A figure the reply wrote, and the record QED found it in (server/ask-claims.ts FigureCheck, as the screen receives it). */
export interface CheckedFigure {
  text: string; status: string; why: string | null
  bound: { path: string; label: string; recordText: string; sign: string; unit: string; asOf: string; source: string } | null
}
/** A percentage the reply wrote (server/ask-claims.ts PercentCheck). */
export interface CheckedPercent { text: string; status: string; basis: string | null; source: string | null; path: string | null; label: string | null }

/** Each record's name (shared/record-names.ts) as the end of "found, …". */
const WHAT: Record<string, string> = {
  'Bank balance': 'your bank balance',
  'Fixed deposits': 'your fixed deposits',
  'Value of holdings': 'what your investments are worth',
  'Must stay in the bank for what is due': 'what must stay in the bank for what is due',
  'Free in the bank beyond that': 'what is free in the bank after what is due',
  'Short of what is due by': 'how much the bank is short of what is due',
  'Credit card owed': 'what your card owes',
  'Personal loan owed': 'what your personal loan owes',
  'Home loan owed': 'what your home loan owes',
  'Worst case': 'your balance at worst, QED\'s own calculation from your balances',
  'Your floor': 'your floor',
  'Cushion above your floor': 'how far your balance at worst stays above your floor',
  'Monthly income, as recorded': 'your monthly income',
  'Everyday spending a month, as recorded': 'your everyday spending a month',
  'Personal loan instalment': 'your personal loan instalment',
  'Home loan instalment': 'your home loan instalment',
  'Card repayment QED checked': 'the card repayment QED checked',
  'Spare each month after outflows and instalments': 'what is spare each month after your spending, bills and instalments',
  'Counted monthly outflow': 'one of the amounts that go out each month',
  'Due in the next 30 days': 'what is due in the next 30 days',
  'Card interest for one month (QED\'s calculation)': 'a month\'s interest on your card, QED\'s own calculation',
  'Holding': 'one of your investments at its latest price',
  'Held in another currency': 'money you hold in another currency',
  'Instrument': 'the latest price of a fund or share',
  'Standing instruction': 'one of your standing instructions',
  'What is recorded of the card': 'what your records hold about your card',
  'A goal\'s target': 'a goal\'s target',
  'Set aside for a goal now': 'what is set aside for a goal now',
  'A goal\'s amount each month': 'what a goal sets aside each month',
  'What a goal reaches by its date': 'what a goal reaches by its date',
  'What a goal is short by on its date': 'what a goal is short by on its date',
  'QED\'s own calculation': 'QED\'s own calculation from your balances',
  'Market evidence': 'dated market evidence',
  'Something you wrote': 'something you wrote in this conversation',
  'A bills instruction\'s own terms': 'the terms of one of your bill instructions',
  'A fund\'s past-year change': 'a fund\'s change over the past year',
}
/** When a record has no name above: what kind of figure it is. */
const KIND: Record<string, string> = {
  owed: 'an amount you owe, in your records',
  held: 'an amount you hold, in your records',
  flow: 'a monthly amount in your records',
  price: 'a price in your records',
  calculation: 'QED\'s own calculation from your balances',
  stated: 'something you wrote in this conversation',
  limit: 'a limit in your records',
}
const what = (label: string | null | undefined, sign?: string): string => (label && WHAT[label]) ?? (sign && KIND[sign]) ?? 'a figure in your records'

/** "₹1,300 is not in your records or …": the figure is said once, at the start of the line, so the reason starts after it. */
function reason(text: string, why: string | null): string {
  if (!why) return 'not in your records or in QED\'s own calculations'
  const own = why.startsWith(`${text} `) ? why.slice(text.length + 1) : why
  return own
    .replace(/^is not in your records as ([A-Z]{3}): the record "([^"]+)" is (.+), a different currency$/, (_, code: string, label: string, v: string) => `not in your records in ${code}; ${what(label)} is ${v}, a different currency`)
    .replace(/^is recorded as (owed|held) \(([^)]+)\), but the sentence says the opposite$/, (_, s: string, label: string) => `your records show it as ${s === 'owed' ? 'money owed' : 'money held'} (${what(label)}), but the sentence says the opposite`)
    .replace(/^is a figure in your records, but it is "([^"]+)", not what this sentence is about$/, (_, label: string) => `it is ${what(label)}, not what this sentence is about`)
    .replace(/^the sign in .+ could mean (.+), so it cannot be matched to a record$/, (_, could: string) => `its sign could mean ${could}, so QED cannot tell which of your figures it is`)
    .replace(/^is not in your records/, 'not in your records')
}

/** One figure, one line: "₹1,20,000: found, what your card owes", or what it was not found as and why. */
export function figureLine(f: CheckedFigure): string {
  if (f.status === 'found' && f.bound) {
    const b = f.bound
    return `${f.text}: found, ${what(b.label, b.sign)}${b.recordText && b.recordText !== f.text ? ` (${b.recordText})` : ''}`
  }
  return `${f.text}: not found, ${reason(f.text, f.why)}`
}

/** One percentage, one line: an example rate is said to be one, never passed off as a record. */
export function percentLine(p: CheckedPercent): string {
  if (p.status !== 'found') return `${p.text}: not found in your records or in QED's own calculations`
  if (p.basis === 'assumption') return `${p.text}: found, but only as ${p.source ?? 'an example rate, not a record'}`
  if (p.basis === 'stated') return `${p.text}: found, ${what('Something you wrote')}`
  return `${p.text}: found, ${what(p.label)}${p.source ? `, from ${p.source}` : ''}`
}

/** A comparison in the reply, and whether QED's own sums bear it out. */
export const COMPARED: Record<string, string> = { verified: 'A comparison that holds', contradicted: 'A comparison that does not hold', unchecked: 'A comparison QED could not check' }

/** A sentence QED took out of the reply, and why, in one line. */
export const removedLine = (why: string): string => `A sentence was taken out: ${why.replace(/the record "([^"]+)"/g, (_, l: string) => what(l))}.`

/** The sources a reply named that are not in the household's records (never shown): said plainly, not as a fault of the screen. */
export function missingSources(n: number): string {
  return n === 1 ? 'One other source it named is not in your records, so it is not shown.' : `${n} other sources it named are not in your records, so they are not shown.`
}

/** The line under a reply (server/ask-claims.ts summarise), with its sentence about cited records that do not exist in plain words. */
export function plainLine(line: string): string {
  return line.replace(/It cited (\d+) records? that (?:does|do) not exist \(not shown\)/, (_, n: string) => (n === '1' ? 'One source it named is not in your records (not shown)' : `${n} sources it named are not in your records (not shown)`))
}
