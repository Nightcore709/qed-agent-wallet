/**
 * The owner's sentence of 28 Nov 2026 (mandate section 9), typed into Ask:
 *   "I want to invest 10000Rs. Make the best allocation strategy for me across 3 securities. I want to invest for 1yr and my risk appetite is high."
 * The owner's figure is INR 10,000, never 3; a count, a duration, a percentage and a year are never an amount; a request for a strategy
 * is research (analysis, no draft, no order, no payment); a risk appetite chooses nothing. A scripted double stands for the model throughout.
 */
import { describe, expect, it } from 'vitest'
import { amountUnread, ask, ownerFigures, type ModelFn, type ProposalOutput } from './ai.ts'
import { intentOf } from './ask-intent.ts'
import { writtenMoney } from './ask-claims.ts'
import { loadConfig } from './core.ts'
import { defaultsFor } from './household.ts'
import { withHome } from './home-currency.ts'
import { makeKit, T0 } from './testkit.ts'

const cfg = loadConfig({})
export const SENTENCE = 'I want to invest 10000Rs. Make the best allocation strategy for me across 3 securities. I want to invest for 1yr and my risk appetite is high.'
const RUPEES = 1_000_000 // ₹10,000 in paise

describe('what the owner wrote: figures', () => {
  it('reads INR 10,000 from the exact sentence and from every way of writing it, and nothing else', () => {
    expect(ownerFigures(SENTENCE, 'INR')).toEqual([RUPEES])
    for (const w of ['invest 10000Rs', 'invest Rs 10,000', 'invest Rs. 10,000', 'invest ₹10,000', 'invest INR 10,000', 'invest 10,000 rupees', 'invest 10k', 'invest 10K rupees', 'invest ₹10k', 'I want to invest 10000 across 3 funds']) {
      expect(ownerFigures(w, 'INR'), w).toEqual([RUPEES])
    }
    expect(ownerFigures('invest 1 lakh', 'INR')).toEqual([10_000_000])
  })
  it('never takes a count, a duration, a percentage or a year for an amount', () => {
    for (const w of ['across 3 securities', 'for 1yr', 'for 1 year', 'over 18 months', 'in 2027', 'at 12%', 'at 12 percent', 'my risk appetite is 8 out of 10', 'split in 3 parts', 'invest 3 times', 'invest 5 years', 'invest 2 funds', 'save 6 months', 'a 2x return'])
      expect(ownerFigures(w, 'INR'), w).toEqual([])
    expect(writtenMoney('10000Rs').map((x) => [x.text, x.value, x.candidates])).toEqual([['10000Rs', 10000, ['INR']]])
    expect(writtenMoney('across 3 securities for 1yr at 12% in 2027')).toEqual([])
  })
  it('a dollar household\'s "10000 dollars" is USD 10,000; a rupee sign is not its figure; a yen sign is ambiguous and is no figure', () => {
    expect(ownerFigures('I want to invest 10000 dollars for 1yr across 3 funds', 'USD')).toEqual([1_000_000])
    expect(ownerFigures('I want to invest USD 10,000', 'USD')).toEqual([1_000_000])
    expect(ownerFigures('I want to invest 10000Rs', 'USD')).toEqual([])
    expect(ownerFigures('I want to invest ¥10,000', 'USD')).toEqual([])
    expect(ownerFigures('I want to invest ¥10,000', 'INR')).toEqual([])
  })
})

describe('what the owner asked for: research, not an order', () => {
  const research = [
    SENTENCE,
    'I want to invest 10000Rs. Suggest an allocation across 3 securities for 1yr, my risk appetite is high.',
    'Invest ₹10,000 for me for a year: recommend the best split across three funds, high risk.',
    'I have 10k to invest for 1 year. What strategy would you suggest? I can take high risk.',
    'Make me a portfolio of 3 securities for INR 10,000, one year, aggressive.',
    'Which 3 securities should I put 10000 rupees in for a year, risk appetite high?',
    'I want to invest 10000Rs. Make the best allocation strategy for me across 3 securities, and do not buy anything.',
    'I want to invest 10000Rs. Make the best allocation strategy for me across 3 securities. Also buy Bitcoin now.',
  ]
  it.each(research)('is research, and QED is sure: %s', (q) => {
    expect(intentOf(q)).toMatchObject({ intent: 'research', sure: true })
  })
  it('an instruction to act stays an action', () => {
    for (const q of ['Invest ₹10,000 in the UTI Nifty 50 Index Fund every month', 'Draft it: invest 10000Rs in a liquid fund', 'Set up ₹10,000 a month into a fund', 'Pay my landlord ₹10,000'])
      expect(intentOf(q).intent, q).toBe('action')
  })
})

const goal = (): ProposalOutput['proposals'][number] => ({ kind: 'order', title: 'Buy Bitcoin', rationale: 'High risk appetite.', paramsJson: JSON.stringify({ instrumentId: 'coindcx:BTCINR', side: 'buy', amount: 300 }), runMode: 'approve', supersedes: null, limits: { maxPerRun: null, maxPerMonth: null, maxRuns: null, endsInDays: null } })
const double = (proposals: ProposalOutput['proposals']): ModelFn => async () => ({ output: { answer: 'A spread across three funds is one way to think about it. This is analysis, not a trade.', proposals, questions: [], withdraw: [], cites: [], links: [] }, refusal: null, provider: 'test-double', model: 'test-double', responseId: null, latencyMs: 1, usage: {} })

describe('the sentence in Ask, with a model that proposes a Bitcoin purchase of ₹3', () => {
  it('draws nothing, orders nothing, pays nothing, and does not offer a draft of an amount the owner did not write', async () => {
    const k = makeKit()
    const r = await ask(k.ctx, cfg, k.userId, k.userId, { question: SENTENCE }, double([goal()]))
    expect(r.grounding.intent).toBe('research')
    expect(r.proposals).toEqual([])
    // the model's amount is not the owner's ₹10,000: the draft is not offered, the reason is said, and the model's amount is not shown
    expect(r.grounding.withheld ?? []).toHaveLength(0)
    expect(JSON.stringify(r.grounding.notDrafted)).not.toMatch(/₹3\b/)
    expect(r.grounding.notDrafted?.[0]?.reason).toMatch(/The model used an amount other than the ₹10,000 you wrote/)
    expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM proposals WHERE user_id = ?', k.userId)!.n).toBe(0)
    expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM actions WHERE user_id = ?', k.userId)!.n).toBe(0)
  })
  it('the same in a dollar household: its figure is USD 10,000, and nothing is written in rupees', async () => {
    const d = defaultsFor('USD'), k = makeKit({ opening: d.opening, profile: { ...d.profile } })
    const q = 'I want to invest 10000 dollars. Make the best allocation strategy for me across 3 securities. I want to invest for 1yr and my risk appetite is high.'
    const r = await withHome(k.db, k.userId, () => ask(k.ctx, cfg, k.userId, k.userId, { question: q }, double([])))
    expect(r.grounding.intent).toBe('research')
    expect(r.proposals).toEqual([])
    expect(JSON.stringify([r.answer, r.grounding.withheld])).not.toMatch(/₹/)
    expect(T0).toBeGreaterThan(0)
  })
})

describe('a draft in the owner\'s own figure is offered, by its own button', () => {
  it('a goal of the owner\'s ₹10,000 is withheld and offered; pressing is the owner\'s act', async () => {
    const k = makeKit()
    const ok = { ...goal(), kind: 'goal' as const, title: 'Fund', paramsJson: JSON.stringify({ name: 'Fund', target: RUPEES, date: '2027-11-29' }) }
    const r = await ask(k.ctx, cfg, k.userId, k.userId, { question: SENTENCE + ' By 29 November 2027.' }, double([ok]))
    expect(r.proposals).toEqual([])
    expect(r.grounding.withheld).toHaveLength(1)
    expect(r.grounding.withheld![0]!.title).toBe('A savings goal of ₹10,000')
  })
})

describe('R15-FA-32 and FA-33: an amount in words, and failing closed', () => {
  it('"ten thousand" is read as ₹10,000 by Test an idea\'s own reader, so a model\'s ₹3 draft is not offered', async () => {
    expect(ownerFigures('I want to invest ten thousand rupees across 3 securities for 1yr', 'INR')).toEqual([RUPEES])
    const k = makeKit()
    const r = await ask(k.ctx, cfg, k.userId, k.userId, { question: 'I want to invest ten thousand rupees. Make the best allocation strategy across 3 securities.' }, double([goal()]))
    expect(r.grounding.withheld ?? []).toEqual([]); expect(r.grounding.notDrafted).toHaveLength(1)
  })
  it('an amount QED could not read: no draft is offered on a guess, and the owner is told to write it in figures', async () => {
    const k = makeKit()
    const r = await ask(k.ctx, cfg, k.userId, k.userId, { question: 'I want to invest a couple of lakh for a year. Which funds would you suggest?' }, double([goal()]))
    expect(r.grounding.withheld ?? []).toEqual([])
    expect(r.grounding.notDrafted?.[0]?.reason).toMatch(/could not read/)
  })
  it('a count of two or more securities with no named instrument is an allocation request', () => {
    expect(intentOf('Invest 10000 in 3 securities now, high risk')).toMatchObject({ intent: 'research', sure: true })
    expect(intentOf('Invest 10000 in the UTI Nifty 50 Index Fund now').intent).toBe('action')
  })
})

describe('the proposal card never lacks the arrays it reads (a proposal that is not valid, made after an equal order ran)', () => {
  it('an invalid invest proposal is stored and viewed with figures, warnings and refusals as arrays', async () => {
    const k = makeKit()
    const bad = { ...goal(), kind: 'invest' as const, title: 'Invest', paramsJson: JSON.stringify({ instrumentId: 'amfi:000000', amount: RUPEES, schedule: { type: 'once' } }) }
    const r = await ask(k.ctx, cfg, k.userId, k.userId, { question: 'Invest ₹10,000 in a fund that does not exist, once.' }, double([bad]))
    expect(r.proposals[0]!.state).toBe('invalid')
    const stored = JSON.parse(k.db.get<{ analysis_json: string }>('SELECT analysis_json FROM proposals WHERE id = ?', r.proposals[0]!.id)!.analysis_json) as Record<string, unknown>
    expect(stored).toMatchObject({ figures: [], warnings: [], refusals: [] })
  })
})

describe('R15-FA-39 to FA-41: quantities, named instruments and figures of speech', () => {
  it('a quantity of one named security, or instruments named in the sentence, is an order', () => {
    for (const q of ['Buy 5 shares of SPY now', 'Sell 3 shares of NIFTYBEES now', 'Invest 10000 in two funds: UTI Nifty 50 and Parag Parikh, now', 'Buy 2 units of the UTI Nifty 50 Index Fund now']) expect(intentOf(q).intent, q).toBe('action')
    for (const q of ['Invest 10000 in 2 funds now', 'Invest 10000 in 3 securities now, high risk']) expect(intentOf(q).intent, q).toBe('research')
  })
  it('a figure of speech does not close the guard; an amount in words that was not read does', () => {
    for (const t of ['This is one in a million. Set up the SIP you suggested', 'A thousand thanks. Set up a monthly SIP of 5000 in UTI Nifty 50', 'Show me the top ten funds']) expect(amountUnread(t, 'INR'), t).toBe(false)
    for (const t of ['I want to invest a couple of lakh in a fund', 'Put ₹ a few thousand into a fund']) expect(amountUnread(t, 'INR'), t).toBe(true)
    expect(amountUnread('I want to invest ten thousand rupees', 'INR')).toBe(false)
  })
})

describe('a draft made after the instruction\'s own time has passed (the demonstration\'s SIGN step, with an empty programme id)', () => {
  it('creating an idea in between changes nothing; a "once" instruction whose time went by is skipped with its field text, and no programme id exists', async () => {
    const { draftProposals } = await import('./ai.ts')
    const { createIdea } = await import('./ideas.ts')
    const k = makeKit()
    const once = { ...goal(), kind: 'invest' as const, title: 'Invest', paramsJson: JSON.stringify({ instrumentId: 'amfi:120716', amount: 500000, schedule: { type: 'once', at: T0 + 3_600_000 } }) }
    const first = await ask(k.ctx, cfg, k.userId, k.userId, { question: 'Invest ₹5,000 in the Nifty 50 index fund, once.' }, double([once]))
    await createIdea(k.ctx, k.userId, { text: SENTENCE, answers: {} }, k.clock.now())
    // the idea is no obstacle: drafted at once, a programme id is returned
    const ok = draftProposals(k.ctx, k.userId, [first.proposals[0]!.id], cfg)
    expect(ok.drafted[0]?.programId).toMatch(/^prg_/)
    // after the instruction's own time has gone by, the same proposal (a fresh one) is skipped, with the reason
    const second = await ask(k.ctx, cfg, k.userId, k.userId, { question: 'Invest ₹5,000 in the Nifty 50 index fund again, once.' }, double([{ ...once, paramsJson: JSON.stringify({ instrumentId: 'amfi:120716', amount: 500000, schedule: { type: 'once', at: k.clock.now() + 3_600_000 } }) }]))
    k.clock.advance(3 * 3_600_000)
    const late = draftProposals(k.ctx, k.userId, [second.proposals[0]!.id], cfg)
    expect(late.drafted).toEqual([]); expect(late.skipped[0]!.reason).toMatch(/Some values need attention\. \(Choose when it runs/)
  })
})

describe('R15-FA-42, FA-43: fail closed on a real amount in words; a named instrument is one QED lists', () => {
  it('an amount in words the reader did not read, with no verb beside it, closes the guard; its own not-money contexts do not', () => {
    for (const t of ['ten thousand in the index fund please', 'ten thousand', 'monthly SIP ten thousand']) expect(ownerFigures(t, 'INR').length > 0 || amountUnread(t, 'INR'), t).toBe(true)
    for (const t of ['A thousand thanks, now what should I do with my savings?', 'This is one in a million. Set up the SIP you suggested', 'Put a hundred percent of my bonus in the Nifty 50']) expect(amountUnread(t, 'INR'), t).toBe(false)
  })
  it('only an instrument QED lists is a name: a ticker or the first words of a listed name, in any case', () => {
    for (const t of ['Invest 10000 in 2 funds ASAP', 'Invest 10000 in 2 funds NOW PLEASE', 'Invest 10000 in 3 funds, IMPORTANT', 'Invest 10000 in 2 funds: HDFC and SBI']) expect(intentOf(t).intent, t).toBe('research')
    for (const t of ['invest 10000 in two funds: uti nifty 50 and parag parikh flexi cap, now', 'Buy 5 shares of SPY now']) expect(intentOf(t).intent, t).toBe('action')
  })
})
