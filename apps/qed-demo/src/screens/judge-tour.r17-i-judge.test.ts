/**
 * R17 I-JUDGE: /judge opens with a judge's three-minute tour (JudgeDemo.tsx JudgeTour, judge-view.ts TOUR): the five things worth
 * seeing, in order, each one tap into the example household at the page that shows it, each with one short sentence of what it
 * shows. Strengths only, and every sentence true of the page it opens (read here from that page's own source). Offered only where
 * its taps work: signed out where this installation offers the example (paper money), and inside an example; never to a person in
 * their own account, whom opening an example would sign out. The taps themselves are driven in Chrome:
 * browser/tests/r17-i-judge.spec.ts.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SessionCtx, type SessionInfo } from '../ui/kit.tsx'
import { JudgeTour } from './JudgeDemo.tsx'
import { JudgeScreen } from './Judge.tsx'
import { billStop, TOUR, tourMode } from './judge-view.ts'

const src = (f: string): string => readFileSync(join(import.meta.dirname, f), 'utf8')
const inSession = (session: Record<string, unknown>, el: ReturnType<typeof createElement>): string =>
  renderToStaticMarkup(createElement(SessionCtx.Provider, { value: { session: session as unknown as SessionInfo, reload: async () => {} } }, el))
const draw = (session: Record<string, unknown>, level?: 1 | 2): string => inSession(session, createElement(JudgeTour, level ? { level } : {}))

const SIGNED_OUT = { authenticated: false, moneyMode: 'paper', exampleOffered: true }
const USER = { id: 'usr_x', handle: 'h', displayName: 'Example household', createdAt: 0 }
const IN_EXAMPLE = { authenticated: true, moneyMode: 'paper', setup: true, example: { endsAt: Date.now() + 3_600_000 }, user: USER }
const OWN = { authenticated: true, moneyMode: 'paper', setup: true, user: { ...USER, displayName: 'Asha' } }
const rows = (html: string): string[] => [...html.matchAll(/<a href="([^"]*)" class="more-row"/g)].map((m) => m[1]!)

describe('the judge\'s three-minute tour (R17 I-JUDGE)', () => {
  it('five stops, in order, each at the page of the example that shows it, each said in one short sentence', () => {
    expect(TOUR.map((t) => t.id)).toEqual(['open', 'pay', 'goal', 'follow', 'ask'])
    expect(TOUR.map((t) => t.to)).toEqual(['/', '/pay', '/save/auto/new?kind=goal', '/judge#jgd-h', '/ask'])
    for (const t of TOUR) {
      expect(t.says, t.id).toMatch(/^[A-Z][^.!?]*\.$/) // one sentence
      expect(t.says.split(/\s+/).length, t.id).toBeLessThanOrEqual(14)
      expect(t.title.split(/\s+/).length, t.id).toBeLessThanOrEqual(6)
    }
  })

  it('strengths only: no title or sentence lists a shortcoming, a stamp or a missing feature', () => {
    const words = TOUR.flatMap((t) => [t.title, t.says]).join(' ')
    expect(words).not.toMatch(/NOT VERIFIED|missing|not yet|not offered|unavailable|cannot|can't|isn't|does not|doesn't|blocker|only a demo/i)
  })

  it('every page it opens is the page the code draws there, and every sentence says what that page does', () => {
    // the goal composer is Save's own "Save for a goal"; the bill's own "Pay it now" lands on that payment's review
    expect(src('Save.tsx')).toContain('const NEW_GOAL = \'/save/auto/new?kind=goal\'')
    expect(src('Pay.tsx')).toContain('to={`/pay?bill=${b.id}#pay-review`}')
    // after the approval, Spend offers the payment's record and receipt
    expect(src('Pay.tsx')).toContain('Its record and receipt')
    // the composer shows what signing would allow, as it is typed
    expect(src('Compose.tsx')).toContain('What signing would allow')
    // the decision followed end to end is the demonstration, whose heading the stop names, and Proof's own way to it is /judge
    expect(src('JudgeDemo.tsx')).toContain('<H id="jgd-h">How QED decides</H>')
    expect(src('Evidence.tsx')).toContain('<Link to="/judge" className="btn"><Route aria-hidden="true" />{features.rupeeHome ? \'Follow one decision, end to end\'')
    expect(src('JudgeDemo.tsx')).toContain('Every hash matches, recomputed in this browser')
    // Ask answers from the household's records and moves no money
    expect(src('ask-words.ts')).toContain('QED answers from the figures in your records') // R17 I-ASK moved Ask's lede to ask-words.ts
    expect(src('Ask.tsx')).toContain('Asking moves no money')
  })

  it('the bill stop: the bill waiting, at its payment\'s review; under way or paid, its record and receipt; else Spend', () => {
    expect(billStop([])).toBe('/pay')
    expect(billStop([{ id: 'bil_1', state: 'due', due_at: 5, action_id: null, paying: null }])).toBe('/pay?bill=bil_1#pay-review')
    expect(billStop([{ id: 'bil_1', state: 'due', due_at: 5, action_id: null, paying: { id: 'act_1' } }])).toBe('/record/act_1')
    expect(billStop([{ id: 'bil_1', state: 'paid', due_at: 5, action_id: 'act_9', paying: null }])).toBe('/record/act_9')
    // the soonest bill waiting comes first, a paid one after it
    expect(billStop([{ id: 'b2', state: 'due', due_at: 9 }, { id: 'b1', state: 'failed', due_at: 3 }, { id: 'b0', state: 'paid', due_at: 1, action_id: 'a0' }])).toBe('/pay?bill=b1#pay-review')
    // a cancelled bill leads nowhere of its own
    expect(billStop([{ id: 'b3', state: 'cancelled', due_at: 2 }])).toBe('/pay')
  })

  it('offered where its taps work: signed out where the example is offered, and inside an example; never to an own account', () => {
    expect(tourMode(SIGNED_OUT as never)).toBe('open')
    expect(tourMode({ ...SIGNED_OUT, exampleOffered: false } as never)).toBeNull()
    expect(tourMode({ authenticated: false } as never)).toBeNull()
    expect(tourMode(IN_EXAMPLE as never)).toBe('example')
    expect(tourMode(OWN as never)).toBeNull()
  })

  it('signed out: the page\'s first heading, then the five stops in order, each one tap that opens the example', () => {
    const html = draw(SIGNED_OUT, 1)
    expect(html).toMatch(/^<section class="jg-tour" aria-labelledby="jg-tour-h"><div class="jg-tour-head"><h1 id="jg-tour-h">QED in three minutes<\/h1>/)
    expect(html).toContain('<ol class="more-list jg-tour-list" aria-label="The tour, in order">')
    expect(rows(html)).toEqual(TOUR.map((t) => t.to))
    for (const [i, t] of TOUR.entries()) expect(html).toContain(`<span class="glyph" aria-hidden="true">${i + 1}</span><span class="more-t"><strong>${t.title}</strong><span class="small muted">${t.says.replace(/'/g, '&#x27;')}</span></span>`)
  })

  it('in the example: under the page\'s own heading, the same five stops as links', () => {
    const html = draw(IN_EXAMPLE)
    expect(html).toMatch(/<h2 id="jg-tour-h">QED in three minutes<\/h2>/)
    expect(rows(html)).toEqual(TOUR.map((t) => t.to))
  })

  it('nothing for an own account, or where the example is not offered', () => {
    expect(draw(OWN)).toBe('')
    expect(draw({ ...SIGNED_OUT, exampleOffered: false })).toBe('')
  })

  it('/judge in the example: the tour is its first heading, and none of the wallet\'s steps (an example has no blockchain wallet)', () => {
    const html = inSession(IN_EXAMPLE, createElement(JudgeScreen))
    expect(html, 'the tour leads, as the page\'s one first-level heading').toMatch(/^<div class="jg"><section class="jg-tour" aria-labelledby="jg-tour-h"><div class="jg-tour-head"><h1 id="jg-tour-h">QED in three minutes<\/h1>/)
    expect(html.match(/<h1\b/g)).toHaveLength(1)
    expect(html.indexOf('id="jg-tour-h"'), 'the tour comes before the demonstration').toBeLessThan(html.indexOf('id="jgd-h"'))
    expect(html).not.toMatch(/Set up the blockchain wallet|Sign the example mandate|Who decides on this page|One decision for your blockchain wallet/)
    // an own rupee household still reads its wallet's walk-through, with no tour
    const own = inSession(OWN, createElement(JudgeScreen))
    expect(own).not.toContain('id="jg-tour-h"')
    expect(own).toContain('One decision for your blockchain wallet')
  })

  it('signed out, /judge leads with the tour and keeps the demonstration and the evidence below it, as they were', () => {
    const judge = src('Judge.tsx')
    expect(judge).toMatch(/\{tour \? <JudgeTour level=\{1\} \/> : null\}\s*<DemoSection level=\{tour \? 2 : 1\} \/>/)
    expect(judge).toMatch(/<section className="jg-apart" aria-labelledby="jg-apart-h">\s*<div className="jg-br-head"><h2 id="jg-apart-h">Other evidence, kept apart from the demonstration<\/h2>/)
  })
})
