/**
 * The answer to "is now a good time to invest" (R15, ASK lane). Its shape is fixed: a concise conclusion, the few facts
 * that drive it, realistic alternatives, what would change it, and the market evidence with its date, kept apart from the
 * household's horizon, obligations and capacity to invest.
 *
 * The model is asked for this shape (ProposalSchema `timing`). QED enforces it: a reply without a conclusion and at least
 * one driver is not shown; QED writes the answer itself from the records, and says so. Market evidence is what the snapshot
 * holds (past changes between two dates), whatever the model says it is. Every sentence of either kind then goes through
 * the same claim checks as any other reply (ask-claims.ts).
 *
 * recordsTiming writes only what the records establish: capacity, obligations and the one rate QED models, which is
 * labelled an assumption by the checker. It states no opinion about prices, and it is a deterministic composition, never a
 * genuine model result.
 */
import { isMoneyLeaf, type MoneyLeaf, moneyLeaf } from './ask-claims.ts'
import type { TimingOutput } from './ai.ts'

/** The risk line QED writes itself, last in "what would change the answer": it is never the model's. */
export const RISK_LINE = 'Any investment can lose value, including everything you put in, and QED cannot tell you otherwise.'
export interface TimingView {
  conclusion: string; drivers: string[]; alternatives: string[]; wouldChange: string[]
  /** Present on the investment-timing answer; QED's own answers to other questions (R17 I-ASK, ask-answers.ts) have none. */
  marketEvidence?: { available: boolean; asOf: string | null; summary: string }
  /** model: the model's answer in the fixed shape; records: QED's composition when the model's reply lacked it; qed: QED's own answer, no model asked (ask-answers.ts). */
  source: 'model' | 'records' | 'qed'
  /** For a QED answer: which question it answers (ask-answers.ts AnswerTopic). */
  topic?: string
}

const at = (data: unknown, path: string): unknown => path.split('.').reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), data)
const leaf = (data: unknown, path: string): MoneyLeaf | null => { const v = at(data, path); return isMoneyLeaf(v) ? v : null }
interface Evidence { available: boolean; items: { name: string; from: string; to: string; percent: number }[] }
const evidenceOf = (data: unknown): Evidence => { const e = at(data, 'marketEvidence') as Partial<Evidence> | undefined; return { available: !!e?.available && Array.isArray(e.items) && e.items.length > 0, items: Array.isArray(e?.items) ? e!.items! : [] } }
// R17 I-ASK: one fund to a sentence, so the claim checks bind each past change to its own fund (four in one sentence bound
// all four to the first fund named, and the sentence was taken out on the running stack, 15 Dec)
// R17 I-WORDS (DELTA-I N-I-11): each date in the app's form ("14 Dec 2025"), never "2025-12-14"
const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const dayText = (iso: string): string => { const [y, m, d] = iso.slice(0, 10).split('-').map(Number); return y && m && d ? `${d} ${SHORT_MONTHS[m - 1]} ${y}` : iso }
const evidenceWords = (e: Evidence, open = true): string => (e.available
  ? `${e.items.slice(0, 4).map((i) => `${i.name} changed ${i.percent}% between ${dayText(i.from)} and ${dayText(i.to)}.`).join(' ')} These are past changes, not forecasts.${open ? '' : ' These funds are priced in rupees and are closed to your household, so they are context, not something you could buy.'}`
  : 'QED holds no dated market figures here. Your records establish your capacity to invest and your obligations, and nothing about prices.')
const latest = (e: Evidence): string | null => (e.available ? e.items.map((i) => i.to).sort().at(-1) ?? null : null)

/** The model's timing answer, cleaned and checked for shape; null when it is missing or has no conclusion or no driver. */
export function timingOf(raw: TimingOutput | undefined, data: unknown, restore: (s: string) => string): TimingView | null {
  if (!raw) return null
  const clean = (s: string): string => restore(s).replace(/\s+/g, ' ').trim()
  const list = (xs: string[] | undefined, n: number): string[] => (xs ?? []).map(clean).filter(Boolean).slice(0, n)
  const conclusion = clean(raw.conclusion ?? '')
  const drivers = list(raw.drivers, 4)
  if (conclusion.length < 10 || !drivers.length) return null
  const e = evidenceOf(data)
  // what counts as market evidence is what the snapshot holds, not what the model says it saw
  const open = (at(data, 'investing') as { available?: boolean } | undefined)?.available === true
  const summary = raw.marketEvidence?.available === e.available && clean(raw.marketEvidence.summary ?? '') ? clean(raw.marketEvidence.summary) : evidenceWords(e, open)
  return { conclusion, drivers, alternatives: list(raw.alternatives, 3), wouldChange: [...list(raw.wouldChange, 3), RISK_LINE], marketEvidence: { available: e.available, asOf: latest(e), summary }, source: 'model' }
}

/** What the records establish, written by QED: no opinion on prices. */
export function recordsTiming(data: unknown): TimingView {
  const spare = leaf(data, 'cashFlow.monthlySpareAfterOutflowsAndInstalments'), bank = leaf(data, 'position.bank'), free = leaf(data, 'position.bankReserve.freeBeyondThat')
  const card = leaf(data, 'position.creditCardOwed'), personal = leaf(data, 'position.personalLoanOwed'), homeLoan = leaf(data, 'position.homeLoanOwed')
  const apr = Number(at(data, 'rates.card.apr'))
  const investing = (at(data, 'investing') as { available?: boolean } | undefined)?.available === true
  const home = String((at(data, 'money') as { home?: string } | undefined)?.home ?? 'INR')
  const e = evidenceOf(data)
  const drivers: string[] = []
  if (spare) drivers.push(spare.amount > 0 ? `You can spare ${spare.text} a month after your recorded outflows and instalments.` : `Your recorded outflows and instalments leave ${spare.text} a month, so there is nothing recorded to spare.`)
  // R17 (the floor lane, W1): this figure is the bank less what must stay in it (liquidity.ts: everything on record that falls due over
  // today and the next 149 days, less the income certain to arrive). The sentence said "in the next 30 days", which is the worst case's term, not this one's.
  if (bank && free) drivers.push(`${bank.text} is in the bank, of which ${free.text} is free beyond what must stay there for what is due, looking 150 days ahead.`)
  if (card && card.amount > 0) drivers.push(`You owe ${card.text} on your credit card. The balance is on record; ${Number.isFinite(apr) ? `QED's example rate for credit cards in India is ${Math.round(apr * 1e6) / 1e4}% a year, which is not your card's own rate` : 'the rate your card charges is not'}.`)
  if (personal && homeLoan && (personal.amount > 0 || homeLoan.amount > 0) && drivers.length < 4) drivers.push(`You also owe ${personal.text} on a personal loan and ${homeLoan.text} on a home loan.`)
  const alternatives = [
    ...(card && card.amount > 0 ? ['Paying down the card first, if it carries interest. Your records do not show the rate it charges.'] : []),
    'Keeping the money in the bank as a cushion until you know how long it could stay invested.',
    investing ? 'A small regular amount instead of one lump sum, which spreads the buying over time.' : `Saving toward a goal: buying funds and coins is closed to a ${home} household for now.`,
  ].slice(0, 3)
  const wouldChange = ['How long the money could stay invested. It is not recorded.', 'A change in what you can spare each month, or in what falls due.', e.available ? 'Market evidence newer than the dates above.' : 'Dated market evidence, which QED does not have here.']
  return {
    conclusion: 'Your records cannot say whether now is a good time to invest, and nobody can forecast prices. What they do establish is how much you could put in and what you owe.',
    drivers: drivers.slice(0, 4), alternatives, wouldChange: [...wouldChange, RISK_LINE], marketEvidence: { available: e.available, asOf: latest(e), summary: evidenceWords(e, investing) }, source: 'records',
  }
}

/** Every sentence of a timing answer other than its conclusion, in a fixed order, for the claim checks. */
export const timingTexts = (t: TimingView): string[] => [...t.drivers, ...t.alternatives, ...t.wouldChange, ...(t.marketEvidence ? [t.marketEvidence.summary] : [])]
/** The same answer with the checked sentences put back in the order timingTexts gave them. */
export function withTimingTexts(t: TimingView, texts: string[]): TimingView {
  let i = 0
  const take = (n: number): string[] => texts.slice(i, (i += n))
  const drivers = take(t.drivers.length), alternatives = take(t.alternatives.length), wouldChange = take(t.wouldChange.length)
  if (!t.marketEvidence) return { ...t, drivers, alternatives, wouldChange }
  const summary = take(1)[0] ?? t.marketEvidence.summary
  return { ...t, drivers, alternatives, wouldChange, marketEvidence: { ...t.marketEvidence, summary } }
}
export { moneyLeaf }
