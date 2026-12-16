/**
 * R17 review, the composer (src/screens/Compose.tsx):
 *   item 3  a new bills instruction offered a pound or dollar household a cap of 5,000 of its own money: the rupee default's number
 *           (₹5,000), 80 to 100 times the money. Another home now starts every money figure empty and types its own.
 *   item 4  the plain-words consequences (a withdrawal plan's tax; "the money that arrives can differ") were folded shut. The signed
 *           document carries the figures, not these sentences (server/programs.ts buildDraft: doc.consequences is the figures),
 *           so they stand in view beside the button (PlainWords), never behind a disclosure.
 *   minor   "Your draft is back as you left it" was said when nothing had been typed: a kept draft that is only the starting
 *           figures is not a draft (typedSince).
 * R17 G-FORMS (rounds-14dec-o, W-07): the walk found every composer pre-filled (a fund, ₹5,000 each time, the 5th at 10:00, a
 *           sweep keeping ₹2,00,000 daily at 12:45, a ₹5,000 bills cap paid at the due time, a goal's day). A new instruction now
 *           starts with nothing chosen but the protective defaults (a sweep's top-up; "Ask me each time", from the server), and
 *           what is still to fill in is listed in the words said beside each field (paramGaps, statedGaps). Fails on 535350ea.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PAPER_CURRENCIES } from '../../shared/currency.ts'
import { paramGaps, PlainWords, schedGap, startingParams, statedGaps, typedSince } from './Compose.tsx'
import { STATED_WORDS } from '../../server/stated.ts'

const OTHERS = PAPER_CURRENCIES.filter((c) => c !== 'INR')
const MONEY = ['amount', 'keep', 'minMove', 'capPerBill', 'minIncome']

describe('a new instruction starts from figures in the household\'s own money (startingParams)', () => {
  it('W-07: nothing is chosen for the person: no fund, figure, schedule, cap or time; only the protective top-up stays', () => {
    expect(startingParams('bills', 'INR')).toEqual({ payeeHandles: [] })
    expect(startingParams('invest', 'INR')).toEqual({})
    expect(startingParams('swp', 'INR')).toEqual({})
    expect(startingParams('sweep', 'INR')).toEqual({ topUp: true })
    expect(startingParams('exit', 'INR')).toEqual({})
    expect(startingParams('floor', 'INR')).toEqual({})
    expect(startingParams('goal', 'INR')).toEqual({ name: '', date: '', growthBps: 0 })
  })

  it('every other home starts the bills cap empty: no rupee figure is offered as its own money', () => {
    for (const home of OTHERS) {
      const p = startingParams('bills', home)
      expect(`${home}: ${'capPerBill' in p}`).toBe(`${home}: false`)
      expect(p).toEqual({ payeeHandles: [] })
    }
  })

  it('no money figure carries over to another home for any kind; a goal starts empty everywhere', () => {
    for (const home of OTHERS) for (const kind of ['invest', 'sweep', 'swp', 'bills', 'split', 'goal']) {
      const p = startingParams(kind, home)
      for (const k of MONEY) expect(`${home} ${kind} ${k}: ${k in p}`).toBe(`${home} ${kind} ${k}: false`)
    }
    for (const home of PAPER_CURRENCIES) expect(startingParams('goal', home)).toEqual({ name: '', date: '', growthBps: 0 })
  })

  it('each start is a fresh copy, so one form cannot change another\'s figures', () => {
    const a = startingParams('bills', 'INR');
    (a.payeeHandles as string[]).push('x')
    expect(startingParams('bills', 'INR').payeeHandles).toEqual([])
  })
})

describe('"Your draft is back as you left it" is said only of a draft with something typed in it (typedSince)', () => {
  const start = startingParams('bills', 'INR')

  it('the starting figures alone are not a draft, in any key order', () => {
    expect(typedSince({ params: structuredClone(start), auth: {}, accepted: [], savedId: null }, start)).toBe(false)
    expect(typedSince({ params: { payeeHandles: [] }, auth: {}, accepted: [], savedId: null }, start)).toBe(false)
    expect(typedSince({ params: startingParams('bills', 'GBP') }, startingParams('bills', 'GBP'))).toBe(false)
  })

  it('a ticked payee, a changed figure, a limit, an accepted point or a saved draft is', () => {
    expect(typedSince({ params: { ...start, payeeHandles: ['thames.water@upi'] } }, start)).toBe(true)
    expect(typedSince({ params: { ...start, capPerBill: 250_000 } }, start)).toBe(true)
    expect(typedSince({ params: start, auth: { maxPerRun: 100 } }, start)).toBe(true)
    expect(typedSince({ params: start, accepted: ['c1'] }, start)).toBe(true)
    expect(typedSince({ params: start, savedId: 'p1' }, start)).toBe(true)
  })
})

describe('every plain-words consequence is in view before signing (PlainWords)', () => {
  const consequences = ['Each withdrawal sells fund units, and any gain on them is taxed in the year it is sold.', 'The money that arrives can differ from the amount, by the exit load and the price on the day.']

  it('says each one, in an open list, never inside a disclosure', () => {
    const html = renderToStaticMarkup(createElement(PlainWords, { analysis: { consequences } }))
    for (const c of consequences) expect(html).toContain(`<li>${c}</li>`)
    expect(html).not.toMatch(/<details|<summary/)
  })

  it('draws nothing when the server gave none', () => {
    expect(renderToStaticMarkup(createElement(PlainWords, { analysis: { consequences: [] } }))).toBe('')
  })
})

describe('W-07: what is still to fill in, in the words said beside each field (paramGaps, statedGaps)', () => {
  const keys = (g: { key: string }[]) => g.map((x) => x.key)

  it('a new invest, sweep and withdrawal plan list every figure of step 1, and QED works nothing out until they are filled in', () => {
    expect(keys(paramGaps('invest', startingParams('invest', 'INR')))).toEqual(['instrumentId', 'amount', 'schedule'])
    expect(keys(paramGaps('sweep', startingParams('sweep', 'INR')))).toEqual(['instrumentId', 'keep', 'minMove', 'schedule'])
    expect(keys(paramGaps('swp', startingParams('swp', 'INR')))).toEqual(['instrumentId', 'amount', 'schedule'])
    expect(paramGaps('invest', { instrumentId: 'amfi:120716', amount: 500_000, schedule: { type: 'monthly', day: 5, at: '10:00' } })).toEqual([])
  })

  it('zero is a real answer where it is one, and counts once typed', () => {
    expect(keys(paramGaps('sweep', { instrumentId: 'amfi:118701', keep: 0, minMove: 1_000_000, schedule: { type: 'daily', at: '12:45' } }))).toEqual([])
    expect(keys(paramGaps('floor', {}))).toEqual(['buffer'])
    expect(paramGaps('floor', { buffer: 0 })).toEqual([])
  })

  it('a schedule is whole only with how often, its day and its time', () => {
    expect(schedGap(undefined)).toBe('type')
    expect(schedGap({ type: 'monthly', at: '10:00' })).toBe('day')
    expect(schedGap({ type: 'monthly', day: 5 })).toBe('at')
    expect(schedGap({ type: 'weekly', at: '10:00' })).toBe('weekday')
    expect(schedGap({ type: 'every' })).toBe('minutes')
    expect(schedGap({ type: 'daily', at: '12:45' })).toBe(null)
  })

  it('a bills instruction and a goal list their own; a sell-only instruction states only its end', () => {
    expect(keys(paramGaps('bills', startingParams('bills', 'INR')))).toEqual(['payeeHandles', 'capPerBill'])
    expect(keys(paramGaps('goal', startingParams('goal', 'INR')))).toEqual(['name', 'target', 'date'])
    expect(keys(paramGaps('exit', {}))).toEqual(['instrumentId', 'mode', 'sellBps'])
    expect(keys(paramGaps('exit', { instrumentId: 'coindcx:BTCINR', mode: 'trail' }))).toEqual(['trailPct', 'sellBps'])
    expect(keys(statedGaps('exit', {}, {}))).toEqual(['expiresAt'])
    expect(keys(statedGaps('goal', {}, {}))).toEqual(['schedule'])
    expect(keys(statedGaps('bills', {}, {}))).toEqual(['leadMinutes', 'maxPerRun', 'maxPerMonth', 'expiresAt'])
    expect(statedGaps('bills', { leadMinutes: 0 }, { maxPerRun: 1, maxPerMonth: 1, expiresAt: 1 })).toEqual([])
  })

  it('the limits are the person\'s: QED suggests them beside the field, and the words match the server\'s refusal', () => {
    const g = Object.fromEntries(statedGaps('invest', {}, {}).map((x) => [x.key, x.err]))
    expect(g).toEqual({ maxPerRun: STATED_WORDS.maxPerRun, maxPerMonth: STATED_WORDS.maxPerMonth, expiresAt: STATED_WORDS.expiresAt })
    expect(Object.fromEntries(statedGaps('goal', {}, {}).map((x) => [x.key, x.err]))).toEqual({ schedule: STATED_WORDS.goalDay })
    expect(Object.fromEntries(statedGaps('bills', {}, { maxPerRun: 1, maxPerMonth: 1, expiresAt: 1 }).map((x) => [x.key, x.err]))).toEqual({ leadMinutes: STATED_WORDS.leadMinutes })
  })
})

describe('G-FORMS2 (rounds-14dec-s item 5): the paydown, rebalance and split composers start empty too', () => {
  const keys = (g: { key: string }[]) => g.map((x) => x.key)

  it('nothing is chosen for the person: no card figure, no funds, no shares, no schedule, no income floor (fails on S: card 10,000; 70/30 weekly 11:00; 10% and 5,000)', () => {
    expect(startingParams('paydown', 'INR')).toEqual({})
    // the band stays: it limits how often QED trades, so a household is not charged a spread on every small drift
    expect(startingParams('rebalance', 'INR')).toEqual({ legs: [{ instrumentId: '' }, { instrumentId: '' }], bandBps: 500 })
    expect(startingParams('split', 'INR')).toEqual({ rules: [{ to: '' }] })
  })

  it('each lists what is still to fill in, and lists nothing once the person has filled it in', () => {
    expect(keys(paramGaps('paydown', startingParams('paydown', 'INR')))).toEqual(['plan.card', 'plan.personal_loan', 'plan.home_loan', 'plan.fd', 'plan.liquid_fund'])
    expect(paramGaps('paydown', { plan: { card: 10_000, personal_loan: 0, home_loan: 0, fd: 0, liquid_fund: 0 } })).toEqual([])
    expect(keys(paramGaps('rebalance', startingParams('rebalance', 'INR')))).toEqual(['legs', 'schedule'])
    expect(keys(paramGaps('rebalance', { legs: [{ instrumentId: 'amfi:120716', weightBps: 7000 }, { instrumentId: 'amfi:119788' }], schedule: { type: 'weekly', weekday: 1, at: '11:00' } }))).toEqual(['legs'])
    expect(paramGaps('rebalance', { legs: [{ instrumentId: 'amfi:120716', weightBps: 7000 }, { instrumentId: 'amfi:119788', weightBps: 3000 }], bandBps: 500, schedule: { type: 'weekly', weekday: 1, at: '11:00' } })).toEqual([])
    expect(keys(paramGaps('split', startingParams('split', 'INR')))).toEqual(['rules', 'minIncome'])
    expect(keys(paramGaps('split', { rules: [{ to: 'fund', shareBps: 1000 }], minIncome: 500_000 }))).toEqual(['rules'])
    expect(paramGaps('split', { rules: [{ to: 'fund', instrumentId: 'amfi:120716', shareBps: 1000 }, { to: 'card', shareBps: 500 }], minIncome: 500_000 })).toEqual([])
  })
})
