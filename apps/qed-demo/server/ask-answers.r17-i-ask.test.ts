/**
 * R17 I-ASK: the battery of questions a judge asks, in the example household and in an own account, answered precisely.
 *
 *  - With no model (none configured, or the limits reached), QED answers what its records decide instead of refusing:
 *    a conclusion first, the facts that drive it, alternatives and what would change it, every figure from the records
 *    in the household's own currency, and nothing taken out by the claim checks.
 *  - A model is given the figures those questions need (QED's own calculations), and is told to lead with a conclusion.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { ask, buildContext, type ModelFn } from './ai.ts'
import { FakeClock, loadConfig } from './core.ts'
import { Engine } from './engine.ts'
import { seedExampleActivity, startExample } from './example-account.ts'
import { withHome } from './home-currency.ts'
import { openHousehold } from './household.ts'

const T = Date.parse('2026-12-14T15:00:00Z')
const NONE = loadConfig({ QED_AI_PROVIDER: 'none' })
let e: Engine, clock: FakeClock, ex: string, own: string

beforeAll(async () => {
  clock = new FakeClock(T)
  e = new Engine({ dbPath: ':memory:', moneyMode: 'paper' }, { clock, live: false })
  ex = startExample(e.db, 'paper', { ip: '192.0.2.40', ua: 'test' }, clock.now()).personId
  await seedExampleActivity(e.ctx, ex)
  for (let i = 0; i < 5; i++) { await e.tick(); clock.advance(5_000) }
  // an own account: a US-dollar household with its own typed figures, in cents
  own = 'usr_own_usd'
  e.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', own, 'owner-usd', 'Owner', 'x', clock.now())
  openHousehold(e.db, own, { bank: 1_420_000, fd: 0, card: 130_000, personalLoan: 0, homeLoan: 21_000_000 }, { homeCurrency: 'USD', income: 650_000, spending: 320_000, personalLoanEmi: 0, homeLoanEmi: 145_000, line: 500_000 }, clock.now())
})

const asked = (who: string, question: string, cfg = NONE, model?: ModelFn) => withHome(e.db, who, () => ask(e.ctx, cfg, who, who, { question }, model))
const all = (r: Awaited<ReturnType<typeof asked>>): string => [r.answer ?? '', ...((r.grounding as { timing?: { drivers: string[]; alternatives: string[]; wouldChange: string[] } }).timing ? (() => { const t = (r.grounding as { timing: { drivers: string[]; alternatives: string[]; wouldChange: string[] } }).timing; return [...t.drivers, ...t.alternatives, ...t.wouldChange] })() : [])].join(' ')

describe('the figures a model is given for the common questions (context and calculation)', () => {
  it('counts what the goals take each month, sizes the cushion, and carries this month\'s spending and each goal', () => {
    const d = withHome(e.db, ex, () => buildContext(e.ctx, ex, clock.now())) as { qedCalculations: Record<string, any> }
    const c = d.qedCalculations
    // R17 K-EXAMPLE: the example spares ₹12,550 a month after spending, instalments, the bill due and its ₹5,000 a month of investing
    // instructions; its Kerala goal takes ₹10,000 of it, which leaves ₹2,550
    expect(c.monthlyAfterGoals.goalContributions.text).toBe('₹10,000')
    expect(c.monthlyAfterGoals.spareAfterGoals.text).toBe('₹2,550')
    expect(c.monthlyAfterGoals.shortEachMonthAfterGoals.text).toBe('₹0')
    expect(c.emergencyCushion.monthlyOutgoings.text).toBe('₹1,00,000')
    expect([c.emergencyCushion.threeMonths.text, c.emergencyCushion.sixMonths.text]).toEqual(['₹3,00,000', '₹6,00,000'])
    expect(c.goals[0]).toMatchObject({ name: 'Holiday in Kerala', status: 'on-track', target: { text: '₹1,20,000' }, setAsideNow: { text: '₹60,000' }, monthlyContribution: { text: '₹10,000' } })
    // R17 K-EXAMPLE: six months of spending: this month so far against the same days of last month, the main change named by its shop
    expect(c.spendingThisMonth).toMatchObject({ recorded: true, direction: 'less', mainChange: { what: 'Coastal Kitchen', thisMonth: { text: '₹0' } } })
  })

  it('sends a model those figures with payees as tokens, an amount the owner wrote worked out, and the rule to lead with a conclusion', async () => {
    let system = '', user = ''
    const m: ModelFn = async (s, u) => { system = s; user = u; return { output: { answer: 'Yes.', proposals: [], questions: [], withdraw: [], cites: [], links: [] }, refusal: null, provider: 'injected', model: 'injected', responseId: null, latencyMs: 1, usage: {} } }
    await asked(ex, 'Can I afford a ₹50,000 holiday in March?', loadConfig({}), m)
    expect(system).toMatch(/Lead with the conclusion/)
    // R17 J-ASK2 (the H15 battery): asked to pause QED or move money into a goal now, the model said it could not, and never where the
    // owner does it; and it told the owner their payees were "tokens"
    expect(system).toMatch(/Pause at the top of every page/)
    expect(system).toMatch(/"Add money" on the goal in Save/)
    expect(system).toMatch(/Never say that payees are tokens/)
    // R17 K-ASK (the owner's "best way to invest 10000rs"): the options QED offers, compared from records, never ranked or recommended
    expect(system).toMatch(/When the owner asks how or where to invest an amount, after your conclusion set out, as facts and never as a recommendation, up to five of DATA\.instruments/)
    expect(system).toMatch(/worstFallPastYear/)
    // R17 I-WORDS (CLAIMS-I Major 1): the model states what the records show and what QED's rules allow, never advice to invest
    expect(system).toMatch(/Never recommend an investment, an amount to invest or a product to the owner/)
    expect(system).not.toMatch(/a regular amount up to qedCalculations/)
    // and (Major 3) compares an amount a month with what is left each month, not with the money free in the bank
    expect(system).toMatch(/An amount a month \(amountsYouWrote\[\]\.aMonth\) is compared with what is left each month/)
    expect(user).toMatch(/"amountsYouWrote":\[\{"youWrote":"₹50,000","fitsWithinFreeBeyondDue":true,"freeBeyondDueAfterIt":\{"amount":[\d.]+,"currency":"INR"/)
    expect(user).toMatch(/"spendingThisMonth"/)
    expect(user).not.toMatch(/Meera Nair|BESCOM/)
  })
})

describe('with no model, Ask answers from the records instead of refusing (the example household)', () => {
  const battery: [string, RegExp][] = [
    // the example's goal leaves it ₹7,550 a month to spare, so the timing answer agrees with the capacity answer below; R17 I-WORDS:
    // stated as what the records show, never as advice to invest (CLAIMS-I Major 1)
    ['Is now a good time to invest?', /^Not yet: clear the credit card's ₹[\d,.]+ first\. After that, your records leave up to ₹2,550 a month after spending, instalments and goals: the most a regular investment could take without touching what falls due\. No one can reliably predict prices:/],
    ['Can I afford a ₹50,000 holiday in March?', /^Yes\. ₹50,000 fits within the ₹[\d,.]+ that is free beyond what must stay in the bank/],
    // R17 I-WORDS (CLAIMS-I Major 3): an amount a month against what is left each month, not against the one-off free figure
    ['Can I afford ₹50,000 a month?', /^No: ₹50,000 a month is more than the ₹2,550 a month left after spending, instalments and goals\.$/],
    ['Why did my spending change this month?', /^Your spending is (?:up|down) ₹[\d,.]+ on the same days last month, mostly Coastal Kitchen: none this month against ₹2,240 by this day last month/],
    ['Should I prepay my home loan or invest?', /^Neither first: clear the credit card's ₹[\d,.]+ before prepaying the home loan or investing\. At QED's example rates for India, a credit card costs 43% a year and a home loan 8\.75%/],
    ['Pay my electricity bill', /^Your BESCOM Electricity bill of ₹2,450 is due on \d+ Dec 2026\. Your standing instruction for bills pays it when it falls due/],
    ['How much should I keep for emergencies?', /^Keep ₹3,00,000 to ₹6,00,000 for emergencies: three to six months of your ₹1,00,000 a month of everyday spending and loan instalments\. Your bank's ₹[\d,.]+ already covers that/],
    ['How much can I invest each month without touching what is due?', /^Up to ₹2,550 a month: what is left after everyday spending, loan instalments and your goals, so what falls due is not touched\./],
    ['Should I pay off my credit card first?', /^Yes: clear it\. ₹[\d,.]+ is free beyond what falls due, so paying the credit card's ₹[\d,.]+ in full still leaves ₹[\d,.]+ free\./],
    ['Am I on track for my Kerala holiday goal?', /^Yes: Holiday in Kerala is on track\. ₹60,000 is set aside now, and at ₹10,000 a month it reaches its ₹1,20,000 target by \d+ Jun 2027\./],
    ['What do I owe in the next 30 days?', /^₹32,450 of bills and loan instalments falls due in the next 30 days, and the bank's ₹[\d,.]+ covers it\./],
    // a judge's first question: the figure Home shows, what is free, and the first thing to fix
    ['How am I doing?', /^Your net worth is ₹[\d,.]+, what you hold less what you owe, and ₹[\d,.]+ is free beyond what falls due over the next 150 days\. The first thing to fix is the credit card's ₹[\d,.]+\./],
  ]
  let callsBefore = 0
  beforeAll(() => { callsBefore = e.db.get<{ n: number }>('SELECT COUNT(*) n FROM ai_calls WHERE user_id = ?', ex)!.n })
  it.each(battery)('%s', async (question, lead) => {
    const r = await asked(ex, question)
    expect(r.kind).toBe('records')
    expect(r.engine.provider).toBe('qed')
    expect(r.answer).toMatch(lead)
    // every figure is found in the records or QED's calculations: the checks took nothing out
    expect(r.grounding.removed ?? []).toEqual([])
    expect(r.grounding.ungrounded).toEqual([])
    expect(all(r)).not.toMatch(/\$|USD|QED removed/)
    // R17 I-WORDS (CLAIMS-I Major 1): no answer recommends an investment to the person
    expect(all(r)).not.toMatch(/\binvest (?:a regular amount|up to)\b|\brecords support investing\b/i)
  })

  it('the bill: its due day is the household\'s own (DELTA-I N-I-02), and "Where to act" opens its own review (N-I-16)', async () => {
    const b = e.db.get<{ id: string; due_at: number }>(`SELECT b.id, b.due_at FROM bills b JOIN payees y ON y.id = b.payee_id WHERE b.user_id = ? AND y.name = 'BESCOM Electricity' AND b.state = 'due'`, ex)!
    const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(b.due_at).split('-').map(Number)
    const r = await asked(ex, 'Pay my electricity bill')
    expect(r.answer).toContain(`is due on ${d} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m! - 1]} ${y}.`)
    expect(r.links[0]).toEqual({ to: `/pay?bill=${b.id}#pay-review`, label: 'Pay this bill' })
  })

  it('records no model call and spends nothing', () => {
    expect(e.db.get<{ n: number }>('SELECT COUNT(*) n FROM ai_calls WHERE user_id = ?', ex)!.n).toBe(callsBefore)
  })

  it('a question QED cannot answer from its records is still refused with the reason', async () => {
    // in a person's words: what happened, that nothing changed, and what they can ask instead (never a setting's name)
    const err = (await asked(ex, 'What should I do with my savings?').then(() => null, (x: unknown) => x)) as { status: number; code: string; message: string }
    expect(err).toMatchObject({ status: 503, code: 'no_model', message: expect.stringMatching(/^No model answers questions here, so nothing was sent and nothing changed\. QED answers from your records/) })
    expect(err.message).not.toMatch(/QED_|PROVIDER/)
  })
})

describe('in an own account in US dollars', () => {
  it('answers in dollars from its own figures', async () => {
    const r = await asked(own, 'Can I afford a $2,000 holiday in March?')
    expect(r.answer).toMatch(/^Yes\. USD 2,000 fits within the USD [\d,.]+ that is free/)
    expect(all(r)).not.toMatch(/₹/)
    const t = await asked(own, 'Is now a good time to invest?')
    expect(t.answer).toMatch(/^Not yet: clear the credit card's USD 1,300 first\. After that, your records leave up to USD 1,850 a month after spending and instalments: the most a regular investment could take without touching what falls due\./)
    expect(all(t)).not.toMatch(/₹|43%|example rate/)
  })
  it('a rupee amount in a dollar household: asks for the amount in dollars, and claims nothing about converting (CLAIMS-I Major 2)', async () => {
    const r = await asked(own, 'Can I afford a ₹50,000 holiday in March?')
    expect(r.answer).toBe('Write the amount in USD to compare it with what is free.')
    expect(r.questions[0]).toMatch(/^You wrote ₹50,000, which is not in your home currency \(USD, US dollar\): which did you mean\? Type the amount in USD\./)
  })
})

describe('when the limits leave no model question, Ask answers from the records', () => {
  afterEach(() => { delete process.env.QED_ASK_DAILY })
  it('the examples\' shared daily limit spent: the next battery question is answered by QED, the model is not asked', async () => {
    process.env.QED_ASK_DAILY = '1'
    // the examples' one shared budget starts clear for this case (the cases above spent from it)
    e.db.run(`DELETE FROM rate_limits WHERE key IN ('ask-day:examples', 'ask-month:examples', 'ask:examples:examples')`)
    let calls = 0
    const m: ModelFn = async () => { calls++; return { output: { answer: 'Fine.', proposals: [], questions: [], withdraw: [], cites: [], links: [] }, refusal: null, provider: 'injected', model: 'injected', responseId: null, latencyMs: 1, usage: {} } }
    const fresh = startExample(e.db, 'paper', { ip: '192.0.2.41', ua: 'test' }, clock.now()).personId
    await asked(fresh, 'What should I do with my savings?', loadConfig({}), m)
    expect(calls).toBe(1)
    // a question the limit refuses spends nothing of the other limits (found on the stack: nine refused questions had taken nine of the
    // examples' monthly model questions, so judges answered from the records would have used up the model for later ones)
    const month = () => e.db.get<{ count: number }>(`SELECT count FROM rate_limits WHERE key = 'ask-month:examples'`)?.count ?? 0
    const before = month()
    const r = await asked(fresh, 'How much should I keep for emergencies?', loadConfig({}), m)
    for (const q of ['What do I owe in the next 30 days?', 'Am I on track for my Kerala holiday goal?']) expect((await asked(fresh, q, loadConfig({}), m)).kind).toBe('records')
    expect(month()).toBe(before)
    expect(calls).toBe(1)
    expect(r.kind).toBe('records')
    expect(r.answer).toMatch(/^Keep ₹3,00,000 to ₹6,00,000 for emergencies/)
    // and one it cannot answer itself is refused with the shared limit's reason, as before
    await expect(asked(fresh, 'What should I do with my savings?', loadConfig({}), m)).rejects.toMatchObject({ code: 'budget_day', message: expect.stringMatching(/^The example households have asked the model 1 questions today between them/) })
  })
})

describe('what the checks keep (found on the running stack, 15 Dec)', () => {
  const asOf = '2026-12-15T00:00:00.000Z'
  const leafOf = (rupees: number) => ({ amount: rupees, currency: 'INR' as const, text: `₹${rupees.toLocaleString('en-IN')}` })
  it('the market evidence names one fund per sentence, so a past change of several funds is kept, each bound to its own fund', async () => {
    const { recordsTiming } = await import('./ask-timing.ts')
    const { factsFromContext, reviewReply } = await import('./ask-claims.ts')
    const fund = (name: string, percent: number) => ({ instrumentId: name, name, pastYear: { percent, basis: 'record', from: '2025-12-12', to: '2026-12-14', source: 'recorded daily values of this fund (a past change, not a forecast)' } })
    const funds = [fund('HDFC Overnight Fund (Direct, Growth)', 4.4), fund('ICICI Prudential Nifty Next 50 Index Fund (Direct, Growth)', 43.2), fund('Kotak Arbitrage Fund (Direct, Growth)', 3.7), fund('Motilal Oswal S&P 500 Index Fund (Direct, Growth)', 22.8)]
    const data = { money: { home: 'INR' }, investing: { available: true }, instruments: funds, marketEvidence: { available: true, items: funds.map((f) => ({ name: f.name, from: f.pastYear.from, to: f.pastYear.to, percent: f.pastYear.percent })) } }
    const summary = recordsTiming(data).marketEvidence!.summary
    const r = reviewReply({ texts: [summary], facts: factsFromContext(data, { workspace: 'w', home: 'INR', own: ['INR'], asOf }), said: [], proposalsMade: 0, cites: { unresolved: 0 } })
    expect(r.review.removed).toEqual([])
    expect(r.texts[0]).toMatch(/ICICI Prudential Nifty Next 50 Index Fund \(Direct, Growth\) changed 43\.2%/)
  })
  it('why spending changed: the largest change with spending on both sides carries no unchecked comparison', async () => {
    const { recordsAnswer } = await import('./ask-answers.ts')
    const { factsFromContext, reviewReply } = await import('./ask-claims.ts')
    const data = { money: { home: 'INR' }, qedCalculations: { spendingThisMonth: { recorded: true, thisMonthFrom: '2026-12-01', thisMonthTo: '2026-12-15', thisMonthSoFar: leafOf(64828), sameDaysLastMonth: leafOf(63893.33), difference: leafOf(934.67), direction: 'more', mainChange: { what: 'Fresh Mart', thisMonth: leafOf(10500), sameDaysLastMonth: leafOf(9450) } } } }
    const a = recordsAnswer('Why did my spending change this month?', 'spending', data, { home: 'INR' })!
    const r = reviewReply({ texts: [a.conclusion, ...a.drivers], facts: factsFromContext(data, { workspace: 'w', home: 'INR', own: ['INR'], asOf }), said: [], proposalsMade: 0, cites: { unresolved: 0 } })
    expect(r.review.removed).toEqual([])
    expect(r.texts.join(' ')).not.toMatch(/Not checked/)
    expect(r.texts[0]).toMatch(/^Your spending is up ₹934\.67 on the same days last month, mostly Fresh Mart: ₹10,500 this month against ₹9,450 by this day last month\./)
  })
})

describe('R17 I-WORDS on the engine: how the bills instruction runs, and a bill already paid', () => {
  it('an instruction signed to ask first: Ask says it asks for approval when the bill falls due (CLAIMS-I Major 4)', async () => {
    const v = e.db.get<{ program_id: string; version: number; authority_json: string }>(`SELECT v.program_id, v.version, v.authority_json FROM programs p JOIN program_versions v ON v.program_id = p.id AND v.version = p.live_version WHERE p.user_id = ? AND p.kind = 'bills' AND p.state = 'active'`, ex)!
    expect(JSON.parse(v.authority_json).runMode).toBe('notify') // the example's own: it tells first, as the battery's answer says
    e.db.run('UPDATE program_versions SET authority_json = ? WHERE program_id = ? AND version = ?', JSON.stringify({ ...JSON.parse(v.authority_json), runMode: 'approve' }), v.program_id, v.version)
    try {
      const r = await asked(ex, 'Pay my electricity bill')
      expect(r.answer).toMatch(/Your standing instruction for bills asks for your approval when it falls due; to pay it now, open Spend/)
      expect(r.answer).not.toMatch(/after telling you/)
    } finally { e.db.run('UPDATE program_versions SET authority_json = ? WHERE program_id = ? AND version = ?', v.authority_json, v.program_id, v.version) }
  })
  it('a bill already paid: paid, when and for how much, with its receipt under "Where to act" (DELTA-I N-I-03)', async () => {
    const pay = e.db.get<{ id: string; receipt_id: string }>(`SELECT id, receipt_id FROM actions WHERE user_id = ? AND kind = 'payment' AND state = 'done' AND receipt_id IS NOT NULL ORDER BY updated_at DESC LIMIT 1`, ex)!
    e.db.run(`UPDATE bills SET state = 'paid', action_id = ? WHERE user_id = ? AND payee_id = (SELECT id FROM payees WHERE user_id = ? AND name = 'BESCOM Electricity')`, pay.id, ex, ex)
    const r = await asked(ex, 'Pay my electricity bill')
    expect(r.answer).toMatch(/^Your BESCOM Electricity bill of ₹2,450 was paid on \d+ Dec 2026, so nothing is due on it now\.$/)
    expect(r.links[0]).toEqual({ to: `/receipts/${pay.receipt_id}`, label: 'Its receipt' })
    expect(r.grounding.removed ?? []).toEqual([])
    expect(r.grounding.ungrounded).toEqual([])
  })
})
