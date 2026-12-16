/**
 * R17 I-ASK (15 Dec 2026): Ask's answers that QED works out itself, from the household's records.
 *
 * Two jobs, one set of figures.
 *  1. The figures a household's common questions need, worked out by QED and put in the snapshot a model receives
 *     (DATA.qedCalculations: what the goals take each month and what is left after them, the emergency cushion, this
 *     month's spending against the same days last month, each goal's progress, what an amount the owner wrote leaves
 *     free). A model then quotes a figure instead of doing arithmetic of its own, which the claim checks
 *     (ask-claims.ts) take out because no record holds it: that was the source of vague replies.
 *  2. When no model can be asked (none is configured, or Ask's spending or question limits are reached), QED answers
 *     the questions it can decide from those figures alone: whether now is a good time to invest, whether an amount is
 *     affordable, why spending changed, prepaying a loan or investing, the emergency cushion, the credit card, what is
 *     due, a goal's progress, what can be invested each month, and paying a bill. Each answer has the owner's standard
 *     shape (R15 section 6): a conclusion, the facts that drive it, realistic alternatives and what would change it.
 *
 * Every sentence is written from the snapshot's own money values (their `text`), so every figure is bound to a record
 * or to a calculation in the snapshot, and the same claim checks run over it before it is shown. It is a deterministic
 * composition, labelled as QED's own; never presented as a model's answer. It gives no personalised investment advice:
 * its conclusions are what the household's own figures and QED's rules establish, and it names what would change them.
 */
import { isMoneyLeaf, type MoneyLeaf, moneyLeaf } from './ask-claims.ts'
import { RISK_LINE, type TimingView } from './ask-timing.ts'
import type { LinkId } from './conversation.ts'
import { homeZone } from './home-currency.ts'
import { type Currency, minorUnit } from '../shared/currency.ts'
import { zonedParts } from '../shared/zone.ts'

const at = (data: unknown, path: string): unknown => path.split('.').reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), data)
const leaf = (data: unknown, path: string): MoneyLeaf | null => { const v = at(data, path); return isMoneyLeaf(v) ? v : null }
const pos = (l: MoneyLeaf | null): l is MoneyLeaf => !!l && l.amount > 0
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/**
 * "2027-10-10" as "10 Oct 2027"; an ISO instant as the household's own day in its own zone (R17 I-WORDS, DELTA-I N-I-02: a
 * bill due at 21:09 UTC on 17 Dec is due on 18 Dec in India, as Spend says).
 */
export const dayWords = (iso: string, zone: string = homeZone()): string => {
  const at = iso.length > 10 ? Date.parse(iso) : NaN
  const [y, m, d] = (Number.isFinite(at) ? zonedParts(at, zone).date : iso.slice(0, 10)).split('-').map(Number)
  return y && m && d ? `${d} ${MONTHS[m - 1]} ${y}` : iso
}

// ------------------------------------------------------------------------------------------------ the figures, for the snapshot

/** A goal as Ask needs it (server/goals.ts GoalView). */
export interface GoalFacts { name: string; status: string; state: string; target: number; date: string; monthly: number; setAside: number; onItsWay: number; projected: number; shortfall: number; rule: string }
/** A spending comparison as Ask needs it (server/spending.ts spendingView): amounts are minor units as text. */
export interface SpendingFacts {
  current: { first: string; last: string; amount: string | null; count: number }
  earlier: { first: string; last: string; amount: string | null; count: number } | null
  direction: string | null; difference: string | null; cause: { key: string; current: string; previous: string } | null; sentence: string
}
export interface CalcInput {
  home: Currency
  /** Minor units of the home currency. */
  bank: number; free: number; card: number; spending: number; personalLoanEmi: number; homeLoanEmi: number; spare: number
  /** What the household holds less what it owes: the figure Home shows (valuation.ts overview netWorth). */
  netWorth: number
  goals: GoalFacts[]; spend: SpendingFacts | null
}

/**
 * QED's own calculations for the questions people ask most, each money value a leaf of the snapshot (ask-claims.ts binds
 * a figure only to a leaf). Nothing here is a forecast: each is arithmetic on the recorded figures, and says so.
 */
export function askCalculations(i: CalcInput): Record<string, unknown> {
  const m = (v: number | bigint): MoneyLeaf => moneyLeaf(v, i.home)
  const live = i.goals.filter((g) => g.state === 'active' && g.status !== 'reached')
  const goalsMonthly = live.reduce((s, g) => s + g.monthly, 0)
  const afterGoals = i.spare - goalsMonthly
  const outgoings = i.spending + i.personalLoanEmi + i.homeLoanEmi
  const months = (v: number): number | null => (outgoings > 0 ? Math.round((v / outgoings) * 10) / 10 : null)
  const s = i.spend
  const spending = !s ? null : s.current.amount === null
    ? { recorded: false, note: s.sentence }
    : {
      recorded: true, thisMonthFrom: s.current.first, thisMonthTo: s.current.last, thisMonthSoFar: m(BigInt(s.current.amount)), payments: s.current.count,
      ...(s.earlier && s.earlier.amount !== null ? { sameDaysLastMonthFrom: s.earlier.first, sameDaysLastMonthTo: s.earlier.last, sameDaysLastMonth: m(BigInt(s.earlier.amount)) } : { sameDaysLastMonth: null, note: s.sentence }),
      ...(s.direction ? { direction: s.direction } : {}),
      ...(s.difference !== null ? { difference: m(BigInt(s.difference) < 0n ? -BigInt(s.difference) : BigInt(s.difference)) } : {}),
      ...(s.cause ? { mainChange: { what: s.cause.key, thisMonth: m(BigInt(s.cause.current)), sameDaysLastMonth: m(BigInt(s.cause.previous)) } } : {}),
      sentence: s.sentence,
    }
  return {
    monthlyAfterGoals: {
      goalContributions: m(goalsMonthly), spareAfterGoals: m(Math.max(0, afterGoals)), shortEachMonthAfterGoals: m(Math.max(0, -afterGoals)),
      note: 'cashFlow.monthlySpareAfterOutflowsAndInstalments less what the goals in force set aside each month: what is left to invest or save each month. A short figure above zero means the goals take more than is spare.',
    },
    emergencyCushion: {
      monthlyOutgoings: m(outgoings), threeMonths: m(3 * outgoings), sixMonths: m(6 * outgoings), bankCoversMonths: months(i.bank), freeCoversMonths: months(Math.max(0, i.free)),
      guideline: 'A common guideline is three to six months of everyday spending and loan instalments, kept where it can be reached at once. monthlyOutgoings is the profile\'s everyday spending plus both loan instalments.',
    },
    netWorth: { worth: m(i.netWorth), note: 'What the household holds less what it owes, the figure Home shows; below zero when it owes more than it holds. No rule compares it (ADR-5 A2).' },
    ...(i.card > 0 && i.free >= i.card ? { afterClearingTheCard: { freeBeyondDueAfterPayingTheCardInFull: m(i.free - i.card) } } : {}),
    goals: i.goals.map((g) => ({ name: g.name, status: g.status, target: m(g.target), byDate: g.date, setAsideNow: m(g.setAside + g.onItsWay), monthlyContribution: m(g.monthly), projectedByDate: m(g.projected), shortfall: m(g.shortfall), rule: g.rule })),
    ...(spending ? { spendingThisMonth: spending } : {}),
  }
}

/**
 * Whether the owner wrote an amount a month ("₹50,000 a month", "per month", "every month", "monthly", "/month"), not a
 * one-off amount ("in a month", "this month", "for a month"). R17 I-WORDS (CLAIMS-I Major 3).
 */
export const perMonthIn = (question: string): boolean =>
  /(?<!\b(?:in|within|for|after|than|of)\s+)\b(?:a|per|each|every)\s+month\b|\bmonthly\b|\/\s*(?:month|mo)\b/i.test(question)

/**
 * What each amount the owner wrote leaves free (an amount in the home currency, in minor units). An amount a month
 * (`perMonth`) is compared with what is left each month after spending, instalments and goals, never with the one-off free
 * figure (R17 I-WORDS, CLAIMS-I Major 3: "afford ₹50,000 a month?" was answered "Yes" from the money free in the bank).
 */
export function amountsWritten(figures: readonly number[], data: unknown, home: Currency, perMonth = false): Record<string, unknown>[] {
  const free = leaf(data, 'position.bankReserve.freeBeyondThat'), spare = leaf(data, 'qedCalculations.monthlyAfterGoals.spareAfterGoals')
  if (!free) return []
  const toMinor = (l: MoneyLeaf): number => Math.round(l.amount * 10 ** minorUnit(home))
  const f = toMinor(free), sp = spare ? toMinor(spare) : 0
  return figures.slice(0, 3).map((x) => perMonth
    ? {
      youWrote: moneyLeaf(x, home).text, aMonth: true,
      fitsWithinSpareAfterGoalsEachMonth: x <= sp,
      ...(x <= sp ? { spareEachMonthAfterIt: moneyLeaf(sp - x, home) } : { moreThanIsSpareEachMonthBy: moneyLeaf(x - sp, home) }),
    }
    : {
      // the owner's own figure as text, not a money value: the checks bind it to the owner's words, where it came from
      youWrote: moneyLeaf(x, home).text,
      fitsWithinFreeBeyondDue: x <= f,
      ...(x <= f ? { freeBeyondDueAfterIt: moneyLeaf(f - x, home) } : { moreThanIsFreeBy: moneyLeaf(x - f, home) }),
      ...(sp > 0 ? { monthsOfSpareToSaveIt: Math.ceil((x / sp) * 10) / 10 } : {}),
    })
}

// ------------------------------------------------------------------------------------------------ the answers, without a model

export type AnswerTopic = 'timing' | 'afford' | 'spending' | 'prepay' | 'emergency' | 'card' | 'due' | 'goal' | 'capacity' | 'pay-bill' | 'overview'
const RULES: [AnswerTopic, RegExp][] = [
  ['pay-bill', /^\s*(?:please\s+)?(?:can\s+you\s+)?pay\s+(?:my|the|this|that)\s+(?:[\p{L}-]+\s+){0,3}bill\b/iu],
  ['prepay', /\b(?:pre-?pay\w*|part-?pay\w*|pay\s+(?:off|down)\s+(?:my|the)\s+(?:home\s+)?loan|home\s+loan\b[^?]*\binvest\w*|mortgage)\b/i],
  ['card', /\b(?:pay|clear)\w*\s+(?:off\s+|down\s+)?(?:my|the)\s+(?:credit\s+)?card\b|\bcredit\s+card\b[^?]*\bfirst\b/i],
  ['emergency', /\bemergenc\w*|\brainy[-\s]day\b|\bsafety\s+net\b|\bcushion\b/i],
  ['afford', /\bafford\w*\b/i],
  ['capacity', /\bhow\s+much\s+(?:can|could|should|may)\s+i\s+(?:invest|put|save|set\s+aside)\b/i],
  ['spending', /\bspen(?:d|ding|t)\b[^?]*\b(?:change\w*|more|less|up|down|increase\w*|higher|lower|rise|rose|fell|jump\w*)\b|\bwhy\b[^?]*\bspen(?:d|ding|t)\b|\bwhere\b[^?]*\bmoney\s+go/i],
  ['goal', /\bgoals?\b|\bon\s+track\b/i],
  ['due', /\b(?:what|how\s+much)\b[^?]*\b(?:owe|due)\b|\bupcoming\b[^?]*\b(?:bills?|payments?)\b|\bbills?\b[^?]*\bdue\b/i],
  ['overview', /\bhow\s+am\s+i\s+doing\b|\bwhere\s+do\s+i\s+stand\b|\bnet\s+worth\b|\b(?:financial|money)\s+(?:situation|position|health)\b|\bhow\s+(?:are|is)\s+my\s+(?:finances|money)\b|\bam\s+i\s+(?:ok|okay|fine|on\s+track\s+overall)\b/i],
]
/** Which of QED's own answers a question asks for, from its words; null when QED has none for it. */
export function answerTopic(question: string, timing: boolean): AnswerTopic | null {
  const q = question.replace(/\s+/g, ' ').trim()
  if (RULES[0]![1].test(q)) return 'pay-bill'
  if (timing) return 'timing'
  return RULES.slice(1).find(([, re]) => re.test(q))?.[0] ?? null
}

/**
 * A bill on record, as the answer to "pay my electricity bill" needs it: still to be paid, with how the bills instruction in
 * force that covers it runs (its signed run mode; null when none covers it), or paid, with when and its receipt.
 */
export interface BillFacts { id: string; payee: string; category: string; amount: MoneyLeaf; dueAt: string; coveredBy: 'auto' | 'notify' | 'approve' | null; state?: 'due' | 'paid'; paidAt?: string | null; receiptId?: string | null }
/** `place`: the one page this answer is about (a bill's own review, a receipt), shown first under "Where to act". */
export interface RecordsAnswer extends Omit<TimingView, 'source' | 'marketEvidence'> { topic: AnswerTopic; marketEvidence?: TimingView['marketEvidence']; source: 'qed'; links: LinkId[]; place?: { to: string; label: string } }

const WORDS_FOR: [RegExp, RegExp][] = [
  [/\belectric\w*|\bpower\b|\benergy\b/i, /\belectric|\bpower|\benergy|\butilit/i],
  [/\brent\b/i, /\brent|\bapartment|\bhousing|\blandlord/i],
  [/\bwater\b/i, /\bwater/i], [/\bgas\b/i, /\bgas\b/i],
  [/\b(?:phone|mobile|internet|broadband|wifi)\b/i, /\bphone|\bmobile|\binternet|\bbroadband|\btelecom|\bfibre|\bfiber/i],
]
/** The bill the owner's words name: by its payee's name or its category. */
export function billNamed(question: string, bills: readonly BillFacts[]): BillFacts | null {
  const words = question.toLowerCase().replace(/\bbill\b|\bpay\b|\bmy\b|\bthe\b/g, ' ').split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3)
  const direct = bills.find((b) => words.some((w) => b.payee.toLowerCase().includes(w)))
  if (direct) return direct
  for (const [asked, names] of WORDS_FOR) if (asked.test(question)) { const b = bills.find((x) => names.test(`${x.payee} ${x.category}`)); if (b) return b }
  return bills.length === 1 && /\bbill\b/i.test(question) && !/\b(?:electric|rent|water|gas|phone|mobile|internet)\w*/i.test(question) ? bills[0]! : null
}

/**
 * QED's own answer to a question, from the snapshot (buildContext, with names, never sent anywhere) and the bills on
 * record. Null when QED has no answer of its own for the question.
 */
export function recordsAnswer(question: string, topic: AnswerTopic | null, data: unknown, o: { home: Currency; bills?: readonly BillFacts[]; foreignNote?: string | null }): RecordsAnswer | null {
  if (!topic) return null
  const L = (p: string): MoneyLeaf | null => leaf(data, p)
  const bank = L('position.bank'), free = L('position.bankReserve.freeBeyondThat'), card = L('position.creditCardOwed'), fd = L('position.fixedDeposit')
  const pl = L('position.personalLoanOwed'), hl = L('position.homeLoanOwed'), hlEmi = L('profile.homeLoanInstalment')
  const spare = L('cashFlow.monthlySpareAfterOutflowsAndInstalments'), goalsTake = L('qedCalculations.monthlyAfterGoals.goalContributions')
  const afterGoals = L('qedCalculations.monthlyAfterGoals.spareAfterGoals'), shortAfterGoals = L('qedCalculations.monthlyAfterGoals.shortEachMonthAfterGoals')
  const cardInterest = L('qedCalculations.modelledCardInterestForOneMonth'), dueTotal = L('qedCalculations.dueInNext30DaysTotal')
  const three = L('qedCalculations.emergencyCushion.threeMonths'), six = L('qedCalculations.emergencyCushion.sixMonths'), outgoings = L('qedCalculations.emergencyCushion.monthlyOutgoings')
  const bankMonths = at(data, 'qedCalculations.emergencyCushion.bankCoversMonths') as number | null | undefined
  const cardRate = Number(at(data, 'rates.card.apr')), homeRate = Number(at(data, 'rates.homeLoan.apr'))
  const pct = (r: number): string => `${Math.round(r * 1e6) / 1e4}%`
  const late = at(data, 'position.bankReserve.allowsFor') as { incomeLateDays?: number; salariesLost?: number } | undefined
  const goals = (at(data, 'qedCalculations.goals') as { name: string; status: string; target: MoneyLeaf; byDate: string; setAsideNow: MoneyLeaf; monthlyContribution: MoneyLeaf; projectedByDate: MoneyLeaf; shortfall: MoneyLeaf }[] | undefined) ?? []
  const freeLine = bank && free ? `${free.text} of the bank's ${bank.text} is free beyond what must stay there for what falls due over the next 150 days.` : null
  const spareLine = spare && pos(goalsTake)
    ? `You can spare ${spare.text} a month after everyday spending and loan instalments, and your goals set aside ${goalsTake.text} a month${pos(shortAfterGoals) ? `, which leaves you ${shortAfterGoals.text} short each month` : afterGoals ? `, which leaves ${afterGoals.text}` : ''}.`
    : spare ? (spare.amount > 0 ? `You can spare ${spare.text} a month after everyday spending and loan instalments.` : 'Your recorded spending and instalments use all of your recorded income each month.') : null
  const cardLine = pos(card) ? `You owe ${card.text} on your credit card${cardInterest && Number.isFinite(cardRate) ? `; at QED's example rate for credit cards in India, ${pct(cardRate)} a year, that is about ${cardInterest.text} of interest a month` : '; the rate your card charges is not on record'}.` : null
  const lateLine = late && (late.incomeLateDays || late.salariesLost) ? `What must stay in the bank already allows for income up to ${late.incomeLateDays ?? 0} days late and ${late.salariesLost === 1 ? 'one salary' : `${late.salariesLost ?? 0} salaries`} not arriving.` : null
  const make = (conclusion: string, drivers: (string | null)[], alternatives: (string | null)[], wouldChange: (string | null)[], links: LinkId[], extra: Partial<RecordsAnswer> = {}): RecordsAnswer => ({
    topic, conclusion, drivers: drivers.filter((x): x is string => !!x).slice(0, 4), alternatives: alternatives.filter((x): x is string => !!x).slice(0, 3), wouldChange: wouldChange.filter((x): x is string => !!x).slice(0, 4), source: 'qed', links, ...extra,
  })
  const capacityNow = pos(shortAfterGoals) || !spare || spare.amount <= 0
  const afterWhat = pos(goalsTake) ? 'spending, instalments and goals' : 'spending and instalments'

  switch (topic) {
    case 'timing': {
      // the same capacity the "how much can I invest each month" answer gives: what is left after spending, instalments and goals.
      // R17 I-WORDS (CLAIMS-I Major 1): stated as what the records show and what QED's rules allow, never as advice to invest
      // (SEBI treats financial planning as investment advice; Ask.tsx says QED does not give investment advice)
      const noMonthly = pos(shortAfterGoals) && pos(goalsTake) ? `your goals take ${goalsTake.text} a month, more than you can spare` : 'your spending and instalments use all of your income'
      const leave = capacityNow ? '' : `your records leave up to ${(afterGoals ?? spare)!.text} a month after ${afterWhat}: the most a regular investment could take without touching what falls due.`
      const lead = pos(card)
        ? `Not yet: clear the credit card's ${card.text} first. ${capacityNow ? `After that, any investing would be a one-off sum from the money that is free in the bank: ${noMonthly}.` : `After that, ${leave}`}`
        : capacityNow
          ? `Not from your monthly income for now: ${pos(shortAfterGoals) && goalsTake ? `your goals take ${goalsTake.text} a month, more than you can spare` : 'nothing is left over each month'}; a one-off sum could come from the money that is free in the bank.`
          : `${leave.charAt(0).toUpperCase()}${leave.slice(1)}`
      return make(`${lead} No one can reliably predict prices: what decides it for you is your debts, your cushion and how long the money can stay invested.`,
        [cardLine, freeLine, spareLine, 'How long the money could stay invested is not recorded.'],
        [pos(card) && free && free.amount >= card.amount ? `Clearing the card in full from the ${free.text} that is free beyond what falls due, then investing part of what stays free.` : null, 'A fixed amount each month instead of a lump sum, which spreads the buying over time.', 'Keeping the money in the bank or a deposit until you know how long it can stay invested.'],
        ['How long the money could stay invested: under three years favours the bank or a deposit; five years or more favours a regular investment (a common guideline).', pos(card) ? 'Clearing the credit card.' : 'A change in what you can spare each month, or in what falls due.', RISK_LINE],
        ['new-instruction', 'safeguards'])
    }
    case 'afford': {
      const w = (at(data, 'qedCalculations.amountsYouWrote') as { youWrote: string; aMonth?: boolean; fitsWithinFreeBeyondDue: boolean; freeBeyondDueAfterIt?: MoneyLeaf; moreThanIsFreeBy?: MoneyLeaf; fitsWithinSpareAfterGoalsEachMonth?: boolean; spareEachMonthAfterIt?: MoneyLeaf; moreThanIsSpareEachMonthBy?: MoneyLeaf }[] | undefined)?.[0]
      // R17 I-WORDS (CLAIMS-I Major 2): no amount in the home currency was written, none at all or one in another currency (the
      // question's note asks which was meant); QED converts currencies under Pay abroad, so it never says it does not
      if (!w || !free) return make(`Write the amount in ${o.home} to compare it with what is free.`, [freeLine, spareLine], [], [], ['safeguards'])
      // R17 I-WORDS (CLAIMS-I Major 3): an amount a month is compared with what is left each month, never with the one-off free figure
      if (w.aMonth) {
        const room = afterGoals ?? spare
        const fits = !!w.fitsWithinSpareAfterGoalsEachMonth
        const lead = !room || room.amount <= 0 ? `No: nothing is left each month after ${afterWhat}, so ${w.youWrote} a month does not fit.`
          : fits ? `Yes: ${w.youWrote} a month fits within the ${room.text} a month left after ${afterWhat}, and ${w.spareEachMonthAfterIt!.text} a month stays spare after it.`
          : `No: ${w.youWrote} a month is more than the ${room.text} a month left after ${afterWhat}.`
        return make(lead,
          [spareLine, freeLine, cardLine],
          [!fits && room && room.amount > 0 ? `A smaller amount: up to ${room.text} a month fits.` : null, `A one-off sum instead, from the ${free.text} that is free beyond what falls due.`],
          ['A pay rise, or a lower everyday spending figure.', pos(goalsTake) ? `A goal reached or paused, which frees its share of the ${goalsTake.text} a month.` : null],
          ['new-instruction', 'safeguards'])
      }
      const lead = w.fitsWithinFreeBeyondDue
        ? `Yes. ${w.youWrote} fits within the ${free.text} that is free beyond what must stay in the bank for what falls due over the next 150 days, and ${w.freeBeyondDueAfterIt!.text} stays free after it.`
        : `Not without touching money that is needed for what falls due: ${free.text} is free beyond it, which leaves you ${w.moreThanIsFreeBy!.text} short of ${w.youWrote}.`
      return make(lead,
        [freeLine, spareLine, cardLine, dueTotal ? `${dueTotal.text} of bills and loan instalments falls due in the next 30 days, and it is already counted.` : null],
        [w.fitsWithinFreeBeyondDue && pos(card) ? `Paying for it from the bank rather than the credit card, which already carries ${card.text}.` : null, 'Saving toward it as a goal, so the money is set aside by the date and counted as committed.', !w.fitsWithinFreeBeyondDue ? `A smaller amount: up to ${free.text} fits.` : null],
        [lateLine, 'A large bill or instalment before then, which would lower what is free.', 'Spending more each month than your recorded figure.'],
        ['pay', 'safeguards'])
    }
    case 'capacity': {
      const lead = pos(shortAfterGoals) && goalsTake && spare
        ? `Nothing a month for now: after everyday spending and loan instalments you can spare ${spare.text} a month, and your goals already take ${goalsTake.text} a month, which leaves you ${shortAfterGoals.text} short each month.`
        : !spare || spare.amount <= 0 ? 'Nothing a month for now: your recorded spending and instalments use all of your recorded income.'
          : `Up to ${(afterGoals ?? spare).text} a month: what is left after everyday spending, loan instalments${pos(goalsTake) ? ' and your goals' : ''}, so what falls due is not touched.`
      return make(lead,
        [spareLine, freeLine, cardLine],
        [free ? `A one-off sum from the ${free.text} that is free beyond what falls due.` : null, pos(card) ? `Clearing the credit card's ${card.text} before investing.` : null, 'A smaller regular amount, raised when a goal is reached.'],
        ['A pay rise, or a lower everyday spending figure.', pos(goalsTake) ? `A goal reached or paused, which frees its share of the ${goalsTake.text} a month.` : null, RISK_LINE],
        ['new-instruction', 'safeguards'])
    }
    case 'emergency': {
      if (!three || !six || !outgoings || outgoings.amount <= 0) return make('Your records hold no monthly spending or instalments, so QED cannot size a cushion yet. Fill in your everyday spending under My accounts and ask again.', [freeLine], [], [], ['safeguards'])
      const covered = bank && bank.amount >= six.amount ? ` Your bank's ${bank.text} already covers that${typeof bankMonths === 'number' ? ` (about ${bankMonths} months)` : ''}, so nothing more needs setting aside for it.`
        : bank && bank.amount >= three.amount ? ` Your bank's ${bank.text} covers the lower end${typeof bankMonths === 'number' ? ` (about ${bankMonths} months)` : ''}.`
        : bank ? ` Your bank holds ${bank.text}, below that: build it up before you invest.` : ''
      return make(`Keep ${three.text} to ${six.text} for emergencies: three to six months of your ${outgoings.text} a month of everyday spending and loan instalments.${covered}`,
        [`Everyday spending and loan instalments come to ${outgoings.text} a month.`, freeLine, pos(fd) ? `Your fixed deposit holds ${fd.text}, a second line you can break if you must.` : null],
        [`The lower end, ${three.text}, if your income is steady; the higher end, ${six.text}, if it is not.`, pos(fd) ? 'Counting the fixed deposit as part of the cushion, which frees more of the bank for other uses.' : null],
        ['A change in your everyday spending or instalments: the cushion is three to six times them.', 'Income that is irregular or comes from one employer, which argues for the higher end.'],
        ['safeguards'])
    }
    case 'card': {
      if (!pos(card)) return make('You owe nothing on the credit card, so there is nothing to clear first.', [freeLine, spareLine], [], [], ['pay'])
      const after = L('qedCalculations.afterClearingTheCard.freeBeyondDueAfterPayingTheCardInFull')
      const lead = after && free ? `Yes: clear it. ${free.text} is free beyond what falls due, so paying the credit card's ${card.text} in full still leaves ${after.text} free.`
        : free ? `Pay down as much as is free: ${free.text} of the credit card's ${card.text} can be paid without touching what falls due.` : `Pay it down from what you can spare each month.`
      return make(lead,
        [cardLine, freeLine, spareLine],
        [spare && spare.amount > 0 ? `Paying it in parts from the ${spare.text} you can spare each month, if you need the bank's money for something else.` : null],
        ['The card\'s own interest rate, which QED does not hold: it holds only the balance owed.', 'A large payment due soon that needs the free money.'],
        ['pay'])
    }
    case 'prepay': {
      // DATA holds example rates only for a household they apply to (ai.ts buildContext), so their presence decides, not the currency
      const rates = Number.isFinite(cardRate) && Number.isFinite(homeRate)
      // R17 I-WORDS (CLAIMS-I Major 5): with no home loan on record there is no home loan to prepay
      if (!pos(card) && !pos(hl)) {
        return make(pos(pl) ? `No home loan is on record. The loan on record is the personal loan's ${pl.text}: each amount prepaid on it saves interest at its own rate.` : 'No home loan is on record, so there is nothing to prepay.',
          [freeLine, spareLine], [], pos(pl) ? ['The personal loan\'s own rate and any charge for prepaying it, which QED does not hold.', RISK_LINE] : [], ['safeguards'])
      }
      const lead = pos(card)
        ? `Neither first: clear the credit card's ${card.text} before prepaying the home loan or investing.${rates ? ` At QED's example rates for India, a credit card costs ${pct(cardRate)} a year and a home loan ${pct(homeRate)}, so the card is by far the dearer debt.` : ' Card interest is usually the dearest money a household owes.'}`
        // R17 I-WORDS (CLAIMS-I Major 1): the five-year rule is a common guideline, said as one
        : `Prepay part of the home loan if you want a certain saving: each amount prepaid saves interest at the loan's own rate${rates ? ` (QED's example home-loan rate for India is ${pct(homeRate)} a year)` : ''}. Investing may earn more or less, and a common guideline keeps investing for money that can stay invested for five years or more.`
      return make(lead,
        [cardLine, pos(hl) ? `You owe ${hl.text} on the home loan${pos(hlEmi) ? `, at ${hlEmi.text} a month` : ''}.` : null, freeLine, three && bank ? (bank.amount >= three.amount ? `The bank already holds three months of outgoings (${three.text}) for emergencies.` : `The bank holds less than three months of outgoings (${three.text}): keep that before prepaying.`) : null],
        [pos(card) && free && free.amount >= card.amount ? `Clearing the card from the ${free.text} that is free beyond what falls due, then splitting what stays free between prepaying and investing.` : null, three ? `Keep three months of outgoings (${three.text}) in the bank and use only the rest.` : null, 'A regular monthly investment while the loan runs its course.'],
        [pos(hl) ? 'Your home loan\'s own rate and any charge for prepaying it, which QED does not hold.' : null, 'How long the money could stay invested.', pos(pl) ? `Clearing the personal loan's ${pl!.text} before prepaying the home loan, if its rate is the higher of the two.` : null, RISK_LINE],
        ['pay', 'safeguards'])
    }
    case 'due': {
      const items = (at(data, 'dueInNext30Days') as { what: string; amount: MoneyLeaf; due: string; kind: string }[] | undefined) ?? []
      const certain = items.filter((x) => x.kind !== 'program'), set = items.filter((x) => x.kind === 'program')
      const lead = dueTotal && dueTotal.amount > 0
        ? `${dueTotal.text} of bills and loan instalments falls due in the next 30 days${bank && bank.amount >= dueTotal.amount ? `, and the bank's ${bank.text} covers it` : ''}.`
        : 'No bill or loan instalment falls due in the next 30 days.'
      return make(lead,
        [...certain.slice(0, 3).map((x) => `${x.what}: ${x.amount.text}, due ${dayWords(x.due)}.`), ...set.slice(0, 2).map((x) => `${x.what}: ${x.amount.text}, due ${dayWords(x.due)}, planned by your instruction.`)], // R17 K-EXAMPLE: each named and dated as the bills are (an unnamed figure is not tied to its record)
        [certain.some((x) => x.kind === 'bill') ? 'Letting a bills instruction pay registered bills when they fall due.' : null],
        [pos(card) || pos(pl) || pos(hl) ? `Beyond these, what you owe in all: ${[pos(card) ? `${card!.text} on the credit card` : null, pos(pl) ? `${pl!.text} on the personal loan` : null, pos(hl) ? `${hl!.text} on the home loan` : null].filter(Boolean).join(', ')}.` : null, 'A new bill registered, or an instalment that changes.'],
        ['pay', 'instructions'])
    }
    case 'goal': {
      if (!goals.length) return make('You have no goal on record yet. Set one under Save: a name, an amount and a date, and QED tells you what it takes each month.', [spareLine], [], [], ['new-instruction'])
      const words = question.toLowerCase()
      const g = goals.find((x) => x.name.toLowerCase().split(/\s+/).some((w) => w.length >= 4 && words.includes(w))) ?? goals[0]!
      const by = dayWords(g.byDate)
      const lead = g.status === 'reached' ? `Yes: ${g.name} has reached its ${g.target.text} target.`
        : g.status === 'on-track' ? `Yes: ${g.name} is on track. ${g.setAsideNow.text} is set aside now, and at ${g.monthlyContribution.text} a month it reaches its ${g.target.text} target by ${by}.`
        : g.status === 'behind' ? `Not yet: ${g.name} is ${g.shortfall.text} short of its ${g.target.text} target by ${by}. Save shows what would bring it back on track.`
        : `${g.name} is not running now: ${g.setAsideNow.text} is set aside toward its ${g.target.text} target.`
      return make(lead,
        [`${g.name} has ${g.setAsideNow.text} set aside now.`, `${g.monthlyContribution.text} a month goes to ${g.name} until ${by}.`, spareLine],
        ['Raising the monthly amount, to reach it sooner.', 'Moving the date, to lower the monthly amount.'],
        ['A missed contribution, or one you pause.', 'Spending the set-aside money before the date.'],
        ['instructions'])
    }
    case 'spending': {
      const s = at(data, 'qedCalculations.spendingThisMonth') as { recorded?: boolean; thisMonthFrom?: string; thisMonthTo?: string; thisMonthSoFar?: MoneyLeaf; sameDaysLastMonth?: MoneyLeaf | null; difference?: MoneyLeaf; direction?: string; mainChange?: { what: string; thisMonth: MoneyLeaf; sameDaysLastMonth: MoneyLeaf }; payments?: number; note?: string } | undefined
      if (!s?.recorded || !s.thisMonthSoFar || s.thisMonthSoFar.amount <= 0) return make('Nothing has been spent from your account this month yet, so there is no change to explain.', [], [], [], ['activity'])
      if (!s.sameDaysLastMonth || !s.difference) return make(`You have spent ${s.thisMonthSoFar.text} so far this month. The same days last month are not fully on record, so QED cannot say what changed.`, [], [], [], ['activity'])
      const span = s.thisMonthFrom && s.thisMonthTo ? ` (${dayWords(s.thisMonthFrom)} to ${dayWords(s.thisMonthTo)})` : ''
      const c = s.mainChange
      const lead = s.direction === 'same' ? `Your spending has not changed: ${s.thisMonthSoFar.text} so far this month, the same as by this day last month.`
        // "up" and "down", not "more than": the checks compute a comparison of two figures only, and this sentence holds three
        : `Your spending is ${s.direction === 'more' ? 'up' : 'down'} ${s.difference.text} on the same days last month${c ? `, mostly ${c.what}: ${c.thisMonth.amount > 0 ? c.thisMonth.text : 'none'} this month against ${c.sameDaysLastMonth.amount > 0 ? c.sameDaysLastMonth.text : 'none'} by this day last month` : ''}.`
      return make(lead,
        [`This month so far${span}: ${s.thisMonthSoFar.text}.`, `The same days last month: ${s.sameDaysLastMonth.text}.`, c ? `The largest change is ${c.what}.` : null],
        ['Opening the payments behind both totals under Spend, to see each one.'],
        ['The rest of the month: this compares only the days so far.', dueTotal && dueTotal.amount > 0 ? `${dueTotal.text} of bills and instalments still falls due in the next 30 days.` : null],
        ['activity'])
    }
    case 'overview': {
      const worth = L('qedCalculations.netWorth.worth')
      const first = pos(card) ? ` The first thing to fix is the credit card's ${card.text}.`
        : pos(shortAfterGoals) && goalsTake ? ` The first thing to fix: your goals take ${goalsTake.text} a month, which leaves you ${shortAfterGoals.text} short each month.`
        : ' Nothing on record needs fixing first.'
      const lead = `${worth ? `Your net worth is ${worth.text}, what you hold less what you owe` : 'Your net worth is not on record'}${free ? `, and ${free.text} is free beyond what falls due over the next 150 days` : ''}.${first}`
      return make(lead,
        [freeLine, spareLine, cardLine, goals[0] ? `${goals[0].name} is ${goals[0].status === 'on-track' ? 'on track' : goals[0].status === 'behind' ? 'behind' : goals[0].status.replace(/-/g, ' ')}.` : null],
        [pos(card) && free && free.amount >= card.amount ? `Clearing the card from the ${free.text} that is free beyond what falls due.` : null, three ? `Keeping three months of outgoings (${three.text}) in the bank for emergencies.` : null],
        ['A large bill, a change in income, or a goal reached.'],
        ['safeguards', 'passbook'])
    }
    case 'pay-bill': {
      const bills = o.bills ?? []
      const b = billNamed(question, bills.filter((x) => x.state !== 'paid'))
      if (!b) {
        // R17 I-WORDS (DELTA-I N-I-03): a bill already paid is said to be paid, when and for how much, with its receipt
        const p = billNamed(question, bills.filter((x) => x.state === 'paid'))
        if (p) return make(`Your ${p.payee} bill of ${p.amount.text} was paid${p.paidAt ? ` on ${dayWords(p.paidAt)}` : ''}, so nothing is due on it now.`, [], [], [], ['activity'], p.receiptId ? { place: { to: `/receipts/${encodeURIComponent(p.receiptId)}`, label: 'Its receipt' } } : {})
        return make('No bill like that is on record as due. Your registered bills are under Spend, where you can pay one or add a new one.', [freeLine], [], [], ['pay'])
      }
      // the instruction is named by kind, not by its title: a title carries the limit's figure as text, which no record of the snapshot holds.
      // R17 I-WORDS (CLAIMS-I Major 4): how it runs is its signed run mode
      const runs = b.coveredBy === 'approve' ? 'asks for your approval when it falls due' : b.coveredBy === 'notify' ? 'pays it when it falls due, after telling you' : 'pays it when it falls due'
      const lead = `Your ${b.payee} bill of ${b.amount.text} is due on ${dayWords(b.dueAt)}. ${b.coveredBy ? `Your standing instruction for bills ${runs}; to pay it now, open Spend and approve the payment there.` : 'To pay it now, open Spend: the payment opens with this amount, and you approve it there.'}`
      // R17 I-WORDS (DELTA-I N-I-16): "Where to act" opens this bill's own review, as Home's "Pay this bill" does
      return make(lead, [bank && bank.amount >= b.amount.amount ? `The bank holds ${bank.text}, so the payment is covered.` : null], [], [], ['pay'], { place: { to: `/pay?bill=${encodeURIComponent(b.id)}#pay-review`, label: 'Pay this bill' } })
    }
  }
}
