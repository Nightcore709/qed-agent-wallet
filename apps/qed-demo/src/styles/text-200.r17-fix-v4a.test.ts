/**
 * R17 FIX-V4a (W1): text at 200%, read from the stylesheets (browser/tests/r17-text-200.spec.ts measures the screens in a browser
 * with Chrome's default font size at 32 px, at 375 and 1280 px).
 *
 * The shared cause: a row put a label beside a figure that cannot break (a sum is one unit) with no way to stack them. A grid's
 * `minmax(0, 1fr) auto` shrank the label's column to nothing and the figure was drawn over the label; an `auto` column grew to a
 * figure's width and took the panel past the screen; and the steps from tiles to rows were in px, so a larger text size kept the
 * wide layout. The fix, at the cause:
 *  - a label and its figure are a line that wraps: the label takes what the figure leaves and keeps its longest word, so the
 *    figure moves under it (same right edge) only when both do not fit; at the default size nothing moves;
 *  - the steps that hold text are in em (media) or rem (container), the same px at the default size, twice them at 200%;
 *  - a column that holds text is in rem, not px; a grid holding a figure is `minmax(0, 1fr)`, never `auto`;
 *  - a single figure that is wider than its panel at 200% grows only to the panel's width, never below its default size
 *    (`--t-fig-*-grow`, tokens.css);
 *  - "narrower than 20 text-ems" (max-width: 19.99em) is a phone whose text is enlarged: under 320 px at the default size,
 *    640 px at 200%; there, rows whose parts cannot share a line stack.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (f: string): string => readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const screen = (f: string): string => read(`./screens/${f}`)
/** The declarations of the first rule whose selector is exactly `sel`, inside `src` (a file, or one at-rule's block). */
const rule = (src: string, sel: string): string => {
  const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = new RegExp(`(?:^|[}\\s])${esc}\\s*\\{([^}]*)\\}`).exec(src)
  return m ? m[1]! : ''
}
/** The block of the first at-rule whose head matches `head`. */
const block = (src: string, head: RegExp): string => {
  const m = head.exec(src)
  if (!m) return ''
  const i = src.indexOf('{', m.index)
  let d = 0, j = i
  for (; j < src.length; j++) { if (src[j] === '{') d++; else if (src[j] === '}' && --d === 0) break }
  return src.slice(i + 1, j)
}
/** Every width a media or container query of `src` names in px, e.g. "max-width: 759px". */
const pxQueries = (src: string): string[] => [...src.matchAll(/@(?:media|container)[^{]*?\((?:max|min)-width:\s*\d+px\)/g)].map((m) => m[0])
const TEXT_ONLY = /@media \(max-width: 19\.99em\)/

describe('W1: a label and its figure wrap instead of overlapping (Accounts, Save, Spend)', () => {
  it('Accounts: an account row is a wrapping line, the name keeps its longest word, the figure keeps the right edge', () => {
    const css = screen('accounts.css')
    expect(rule(css, '.acc-row')).toMatch(/display:\s*flex;[^}]*flex-wrap:\s*wrap/)
    expect(rule(css, '.acc-row')).not.toMatch(/grid-template-columns/)
    expect(rule(css, '.acc-what')).toMatch(/flex:\s*1 1 0/)
    expect(rule(css, '.acc-what')).toMatch(/min-width:\s*auto/)
    expect(rule(css, '.acc-val')).toMatch(/flex:\s*none;[^}]*margin-inline-start:\s*auto/)
  })
  it('Accounts: on a phone each of the three figures wraps under its name ("−HKD 127,950.00" was drawn over "Net worth")', () => {
    const b = block(screen('accounts.css'), /@media \(max-width: 640px\)/)
    expect(rule(b, '.acc-sum > div')).toMatch(/display:\s*flex;\s*flex-wrap:\s*wrap/)
    expect(rule(b, '.acc-sum > div')).not.toMatch(/grid-template-columns/)
    expect(rule(b, '.acc-sum dt')).toMatch(/flex:\s*1 1 0/)
    expect(rule(b, '.acc-sum dd')).toMatch(/flex:\s*none;\s*margin-inline-start:\s*auto/)
    expect(rule(b, '.acc-sum dd.s')).toMatch(/flex:\s*1 1 100%/)
  })
  it('Save: the held list and the reserve figures wrap the same way', () => {
    const css = screen('save.css')
    expect(rule(css, '.sv-held-list > div')).toMatch(/display:\s*flex;\s*flex-wrap:\s*wrap/)
    // G-SMALL (14 Dec): the name keeps 8em before its figure wraps below it, so at 320 px with 200% text the figure is never
    // pushed past the panel (g-small-text200.test.ts holds that case); the row still wraps, as the reserve figures do
    expect(rule(css, '.sv-held-list dt')).toMatch(/flex:\s*1 1 8em;[^}]*min-width:\s*auto/)
    expect(rule(css, '.sv-held-list dd')).toMatch(/flex:\s*none;\s*margin-inline-start:\s*auto/)
    const b = block(css, /@container \(max-width: 640px\) \{\s*\.sv-stats/)
    expect(rule(b, '.sv-stats > div')).toMatch(/display:\s*flex;\s*flex-wrap:\s*wrap/)
    expect(rule(b, '.sv-stats dd')).toMatch(/flex:\s*none;\s*margin-inline-start:\s*auto/)
  })
  it('Spend: the summary is one column no wider than its panel, a container, its amount held to it (it ran 24 px past the screen)', () => {
    const css = screen('pay.css')
    const sum = rule(css, '.pay-summary')
    expect(sum).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\)/)
    expect(sum).toMatch(/container-type:\s*inline-size/)
    expect(rule(css, '.ps-amount')).toMatch(/font-size:\s*var\(--t-fig-l-grow\)/)
    expect(rule(css, '.ps-lines > :is(.ps-free, .ps-over)')).toMatch(/flex-wrap:\s*wrap/)
    expect(rule(css, '.ps-lines > :is(.ps-free, .ps-over) dd')).toMatch(/flex:\s*none;\s*margin-inline-start:\s*auto/)
  })
  it('Balances by currency: the total is one column held to the panel, the steps are in rem, a balance takes the row on a phone with enlarged text', () => {
    const css = screen('abroad.css')
    expect(rule(css, '.ccy-total')).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\)/)
    expect(rule(css, '.ccy-total-v')).toMatch(/font-size:\s*var\(--t-fig-m-grow\)/)
    expect(rule(css, '.ccy')).toMatch(/container-type:\s*inline-size/)
    expect(css).not.toMatch(/@container \(min-width: 760px\) \{\s*\.ccy-body/)
    expect(css).not.toMatch(/@container \(max-width: 440px\) \{\s*\.ccy-row/)
    expect(css).toMatch(/@container \(min-width: 47\.5rem\) \{\s*\.ccy-body/)
    expect(css).toMatch(/@media \(max-width: 19\.99em\) \{ \.ccy-bal \{ grid-column: 1 \/ -1; \} \}/)
  })
  it('Spend: a bill\'s day column is in rem and, on a phone with enlarged text, its amount has a line of its own', () => {
    const css = screen('pay.css')
    expect(rule(css, '.pay-bill-list > li')).toMatch(/grid-template-columns:\s*5\.25rem minmax\(0, 1fr\) auto/)
    const t = block(css, TEXT_ONLY)
    expect(rule(t, '.pay-bill-list > li')).toMatch(/grid-template-areas:\s*"when" "amt" "what" "who" "acts"/)
    expect(css).toMatch(/@media \(max-width: 19\.99em\) \{ \.pay-kinds \{ grid-template-columns: minmax\(0, 1fr\); \} \}/)
    expect(css).toMatch(/@container \(min-width: 53\.75rem\)/)
  })
})

describe('W1: the steps from tiles to rows follow the text size (Statement, Protect, Instructions, Safeguards, Readiness, Earn)', () => {
  it('the terms that add up (Statement, Save, Safeguards) step at 40, 56.25 and 18.75 rem, never at px widths', () => {
    const css = screen('save.css')
    expect(css).toMatch(/@container \(max-width: 40rem\) \{\s*\.rv-term \.v \.paise/)
    expect(css).toMatch(/@container \(max-width: 56\.25rem\) \{\s*\.rv-terms:has/)
    expect(css).toMatch(/@container \(max-width: 18\.75rem\) \{\s*\.rv-term,/)
    expect(css).not.toMatch(/@container \(max-width: (?:640|900|300)px\) \{\s*\.rv-term/)
  })
  it('Protect: the status tiles step in em, each tile a container whose figure grows only to its width, and on a phone a wrapping line', () => {
    const css = screen('protect.css')
    expect(block(css, /@media \(max-width: 74\.9375em\)/)).toMatch(/\.pr-status \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); \}/)
    expect(rule(css, '.pr-st')).toMatch(/container-type:\s*inline-size/)
    expect(rule(css, '.pr-st-v')).toMatch(/font-size:\s*var\(--t-fig-m-grow\)/)
    expect(css).not.toMatch(/@media \(max-width: 1199px\) \{\s*\.pr-status/)
    expect(css).not.toMatch(/@media \(max-width: 559px\)/)
    const phone = css.slice(css.indexOf('@media (max-width: 34.9375em)'))
    expect(rule(phone, '.pr-st')).toMatch(/flex-direction:\s*row;\s*flex-wrap:\s*wrap/)
    const placed = css.slice(css.lastIndexOf('@media (max-width: 34.9375em)'))
    // base.css gives headings min-width 0: the name must keep its longest word or the action is drawn over it
    // R17 I-UX: the name keeps its line (no shrink, at most the tile's width) and the action goes under it when both do not fit
    expect(rule(placed, '.pr-st-h')).toMatch(/order:\s*1;\s*flex:\s*1 0 auto;\s*max-width:\s*100%;\s*min-width:\s*auto/)
    expect(rule(placed, '.pr-st-act')).toMatch(/flex:\s*none;\s*margin-inline-start:\s*auto/)
  })
  it('Instructions: the hero is one column no wider than itself, a container, and stands over the three figures by the text size', () => {
    const css = screen('protect.css')
    expect(rule(css, '.pr-il-hero')).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\);\s*container-type:\s*inline-size/)
    expect(rule(css, '.pr-il-hero .v')).toMatch(/font-size:\s*var\(--t-fig-l-grow\)/)
    expect(block(css, /@media \(max-width: 68\.6875em\) \{\s*\.pr-il-figs/)).toMatch(/\.pr-il-hero \{ grid-column: 1 \/ -1;/)
    expect(css).toMatch(/\.pr-il-hero \.v \{ font-size: var\(--t-fig-m-grow\); \}/)
  })
  it('Safeguards and Readiness: their figures go one or two to a row by the text size', () => {
    const css = screen('protect.css')
    expect(block(css, /@media \(max-width: 47\.4375em\) \{\s*\.pr-sg-levels/)).toMatch(/\.pr-sg-levels \{ grid-template-columns: minmax\(0, 1fr\); \}/)
    expect(block(css, /@media \(max-width: 68\.6875em\) \{\s*\.pr-rd-figs/)).toMatch(/\.pr-rd-figs \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); \}/)
  })
  it('Earn: every width step of the page is in em, its label column in rem, and a glance tile stacks on a phone with enlarged text', () => {
    const css = screen('earn.css')
    expect(pxQueries(css)).toEqual([])
    expect(rule(css, '.er-pn > div')).toMatch(/grid-template-columns:\s*3\.75rem minmax\(0, 1fr\)/)
    expect(rule(block(css, TEXT_ONLY), '.er-glance-t')).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\)/)
  })
})

describe('W1: Home, Activity and Grow', () => {
  it('Home: the figures take two columns at 32.5 rem, a row each at 22.4375 em (whole, never broken inside), the days column in rem', () => {
    const css = screen('home.css')
    expect(css).toMatch(/@container \(max-width: 32\.5rem\) \{\s*\.hm-figs/)
    const rows = block(css, /@media \(max-width: 22\.4375em\)/)
    expect(rule(rows, '.hm-figs > li, .hm-figs > li:nth-child(n + 3)')).toMatch(/flex-wrap:\s*wrap/)
    expect(rule(rows, '.hm-figs > li > b')).toMatch(/flex:\s*none;[^}]*white-space:\s*nowrap;\s*overflow-wrap:\s*normal/)
    expect(rule(css, '.hm-days li')).toMatch(/display:\s*flex;\s*flex-wrap:\s*wrap/)
    expect(rule(css, '.hm-days .when')).toMatch(/flex:\s*none;\s*width:\s*5\.25rem/)
    expect(rule(css, '.hm-days .what')).toMatch(/flex:\s*1 1 0;\s*min-width:\s*auto/)
    expect(rule(css, '.hm-days .amt')).toMatch(/flex:\s*none;\s*margin-inline-start:\s*auto/)
    const t = block(css, TEXT_ONLY)
    expect(rule(t, '.hm-head .hm-acts')).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\)/)
    expect(rule(t, '.hm-start h2')).toMatch(/white-space:\s*normal/)
    expect(rule(t, '.hm-row')).toMatch(/flex-wrap:\s*wrap/)
    expect(rule(t, '.hm-row > *')).toMatch(/overflow-wrap:\s*break-word/)
  })
  it('Activity: the time and state columns are in rem; the narrowest layouts are in em; the two views take a line of their own', () => {
    const css = screen('activity.css')
    expect(rule(css, '.ac-entry-btn')).toMatch(/grid-template-columns:\s*3rem minmax\(0, 1fr\) auto 11\.875rem 18px/)
    expect(css).not.toMatch(/@media \(max-width: 359px\)/)
    expect(block(css, /@media \(max-width: 22\.4375em\) \{\s*\.ac-entry-btn/)).toMatch(/"amt amt amt"/)
    expect(css).toMatch(/@media \(max-width: 19\.99em\) \{ \.ac-bar \.ac-view \{ grid-column: 1 \/ -1; \} \}/)
  })
  it('Grow: the room\'s figure grows only to its card, and its paise never grow past a figure held to the width', () => {
    expect(rule(screen('grow.css'), '.gr-worth, .gr-floor')).toMatch(/container-type:\s*inline-size/)
    expect(rule(screen('grow.css'), '.gr-lead')).toMatch(/font-size:\s*var\(--t-fig-l-grow\)/)
    expect(block(screen('grow.css'), /@media \(min-width: 1100px\) \{\s*\.gr-top\.three :is/)).toMatch(/\.gr-top\.three \.gr-lead \.paise \{ font-size: min\(var\(--t-fig-s\), max\(22px, \.56em\)\); \}/)
  })
})

describe('W1: the figure sizes that grow with the text', () => {
  it('never fall below their step at the default text size (16 px root) and never pass the panel', () => {
    const t = read('./tokens.css')
    expect(t).toMatch(/--t-fig-l-grow: min\(var\(--t-fig-l\), max\(44px, 15\.5cqi\)\);/)
    expect(t).toMatch(/--t-fig-m-grow: min\(var\(--t-fig-m\), max\(30px, 11cqi\)\);/)
    // the floors are the steps at 16 px: 2.75rem and 1.875rem
    expect(/--t-fig-l: 2\.75rem/.test(t) && 2.75 * 16).toBe(44)
    expect(/--t-fig-m: 1\.875rem/.test(t) && 1.875 * 16).toBe(30)
  })
})
