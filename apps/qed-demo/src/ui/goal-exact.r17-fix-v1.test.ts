/**
 * R17 FIX-V1 (C-7): the goal card writes every amount exactly. The visual review saw a goal headed "Save ₹50,000.50" whose card said
 * "₹50,001 by 30 Apr 2027" and "0% of ₹50,001": the target, the monthly figure and the catch-up figures were rounded to whole units.
 * Every amount on the card is the household's own, in its home currency, to its own minor unit when it has one (rupee and Hong Kong
 * dollar homes here, as the review measured them).
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, describe, expect, it } from 'vitest'
import { setHomeCurrencySource } from '../../shared/home-money.ts'
import type { GoalView } from '../lib/types.ts'
import { GoalCard } from './goal.tsx'

// every amount has minor units, so any figure written without them was rounded
const goal = (o: Partial<GoalView> = {}): GoalView => ({
  id: 'prg_fixv1', title: 'Save 50,000.50', state: 'active', status: 'behind', paused: false, hasDraft: false,
  name: 'Car fund', target: 5_000_050, date: '2027-04-30', day: 5, monthly: 416_671, growthBps: 0, runMode: 'approve', noticeSec: 0,
  setAside: 0, onItsWay: 0, waiting: null, scheduled: { count: 4, amount: 1_666_684, first: '2027-01-05', last: '2027-04-05' },
  next: null, growth: 0, projected: 1_666_684, shortfall: 3_333_366,
  remedies: { more: { extra: 833_341, monthly: 1_250_012 }, later: { date: '2027-08-31' }, now: { amount: 3_333_366 } },
  remedyText: null, resumeEnough: true, rule: 'How it is worked out.', ifNothing: 'If nothing changes.', latest: '2026-12-12', ...o,
})
// the figure read first sets its decimals in a smaller span: joined back, the rest of the markup becomes spaces
const text = (g: GoalView): string => renderToStaticMarkup(createElement(GoalCard, { g, onChanged: () => {} })).replace(/<span class="paise">([^<]*)<\/span>/g, '$1').replace(/<[^>]+>/g, ' ').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ')

afterAll(() => setHomeCurrencySource(() => 'INR'))

describe('the goal card writes every amount exactly (C-7)', () => {
  for (const [home, sign] of [['INR', '₹'], ['HKD', 'HKD ']] as const) {
    it(`${home}: the target, the monthly figure and every catch-up figure keep their minor units`, () => {
      setHomeCurrencySource(() => home)
      const target = `${sign}50,000.50`
      for (const g of [goal(), goal({ paused: true }), goal({ status: 'on-track', remedies: null })]) {
        const t = text(g)
        expect(t).toMatch(new RegExp(`${target.replace(/[.$]/g, '\\$&')} by `))
        expect(t).toContain(`0% of ${target}`)
        // no figure on the card is rounded: each one carries the two decimals its amount has (nothing set aside is a whole zero)
        const figures = [...t.matchAll(new RegExp(`${sign.replace(/\s/, '\\s')}\\d[\\d,]*(?:\\.\\d+)?`, 'g'))].map((m) => m[0])
        expect(figures.length).toBeGreaterThan(2)
        expect(figures.filter((f) => !/\.\d\d$/.test(f) && f !== `${sign}0`), t).toEqual([])
      }
      const behind = text(goal())
      expect(behind).toContain(`${sign}8,333.41 more a month`)
      expect(behind).toContain(`Sign ${sign}12,500.12 a month`)
      expect(behind).toContain(`The same ${sign}4,166.71 a month`)
      expect(behind).toContain(`Set aside ${sign}33,333.66`)
      expect(text(goal({ paused: true }))).toContain(`${sign}4,166.71 a month then reaches ${target} by `)
    })
  }
})
