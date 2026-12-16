/**
 * R17 FIX-V1: the visual review's money and figure faults (docs/handoff/r17/briefs/rounds-12dec-a.md), on the households the
 * R17 sweep seeds (scripts/lib/r17-sweep/household.ts) in rupees, Hong Kong dollars and US dollars, at the widths the review
 * measured. A figure is a sum with its currency ("₹50,000.50", "HKD 12,501", "−USD 79.13"): it is drawn on one line and inside
 * its own box, never past it and never cut by it.
 *
 *   C-1  a US-dollar household's US-share estimate on Grow → Trade gives its floor and its dues in dollars, never in rupees
 *   C-7  a goal's card gives its target exactly ("₹50,000.50 by …", "0% of ₹50,000.50"), rupee and HKD homes, every width
 *   C-8  the HKD goal's page: the "On" figure never breaks at its point; the "One run" figure never leaves its tile
 *   C-2  the statement at 320 and 375 px: nothing scrolls sideways and no figure is cut, in every currency
 *   C-3  the week calendar: what a day says stays in its day, the ring never covers the month, and "Today" is never text
 *        clipped in a 1 px box (every instruction and automatic-saving page, every currency)
 *   C-9  the pay-down form: the figures the no-regret check assumed stay in their panel, "a month" on one line
 *
 * C-1 runs last: the stack's clock is then moved to 11:00 in New York on the next trading day, so the US share's line is the
 * floor's, not a shut exchange's (the other screens are read at the real time, so their dates agree with the interface's own
 * "now"). It keeps one capture of each fixed state, as FIX-V2's spec does: under browser/results/shots/design/r17-visual-fixes,
 * which git ignores, or in the tracked evidence/design/r17-visual-fixes when the person running asks with QED_WRITE_EVIDENCE=1.
 * With QED_SHOTS=<folder>, each screen at 1440, 768, 375 and 320 px in both themes, for a person to read.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type Browser, expect, type Page, test } from '../support/test.ts'
import { extraPort, startExtraStack } from '../support/stack.ts'
import { evidenceDir } from '../support/evidence-dir.ts'
import { type Household, makeHousehold } from '../../scripts/lib/r17-sweep/household.ts'
import { NYSE_HOLIDAYS } from '../../server/us-equities.ts'
import { zonedInstant, zonedParts } from '../../shared/zone.ts'

const PORT = extraPort(266)
const EVIDENCE = evidenceDir(['design', 'r17-visual-fixes'])
type Home = 'INR' | 'HKD' | 'USD'
type Theme = 'dark' | 'light'
test.describe.configure({ mode: 'serial' })
let s: Awaited<ReturnType<typeof startExtraStack>>
let dir = '', clockFile = ''
const hh = {} as Record<Home, Household>
/** A goal of 50,000.50 in the home currency, as the review's: its target has minor units. */
const goal = {} as Record<'INR' | 'HKD', string>

const nextTradingDay = (): string => { let t = Date.now() + 86_400_000; for (;;) { const p = zonedParts(t, 'America/New_York'); if (p.weekday !== 0 && p.weekday !== 6 && !NYSE_HOLIDAYS[p.date]) return p.date; t += 86_400_000 } }
const isoIn = (days: number): string => new Date(Date.now() + days * 86_400_000 + 19_800_000).toISOString().slice(0, 10)

test.beforeAll(async () => {
  test.setTimeout(900_000)
  dir = mkdtempSync(join(tmpdir(), 'qed-fixv1-'))
  clockFile = join(dir, 'clock'); writeFileSync(clockFile, '0')
  s = await startExtraStack(PORT, { QED_PRESENTATION: '1', QED_TEST_CLOCK_FILE: clockFile, QED_SESSION_IDLE_MINUTES: '200000', QED_SESSION_MAX_MINUTES: '200000' })
  for (const c of ['INR', 'HKD', 'USD'] as const) {
    hh[c] = await makeHousehold(s.base, PORT, c, 'seeded')
    expect(hh[c].opened, `${c} was not opened: ${JSON.stringify(hh[c].refusal)}`).toBe(true)
  }
  for (const c of ['INR', 'HKD'] as const) goal[c] = await hh[c].actor!.instruction('goal', { name: 'Car fund', target: 5_000_050, date: isoIn(140) }, {})
})
test.afterAll(async () => { await s?.stop(); if (dir) rmSync(dir, { recursive: true, force: true }) })

const pages = new Map<Home, Page>()
async function as(browser: Browser, c: Home): Promise<Page> {
  const had = pages.get(c)
  if (had && !had.isClosed()) return had
  const ctx = await browser.newContext({ deviceScaleFactor: 1, reducedMotion: 'reduce' })
  const [name, ...v] = hh[c].cookie.split('=')
  await ctx.addCookies([{ name: name!, value: v.join('='), url: s.base }])
  const p = await ctx.newPage()
  pages.set(c, p)
  return p
}
const settle = async (page: Page): Promise<void> => { await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))); await page.waitForTimeout(150) }
/** Open a page at a width and theme (the app follows the system's theme until a person picks one). */
async function view(page: Page, path: string, width: number, theme: Theme = 'dark', ready = 'h1'): Promise<void> {
  await page.setViewportSize({ width, height: 900 })
  await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
  await page.goto(`${s.base}${path}`)
  await page.locator(ready).first().waitFor({ timeout: 30_000 })
  await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined)
  await settle(page)
}
async function resize(page: Page, width: number): Promise<void> { await page.setViewportSize({ width, height: 900 }); await settle(page) }

interface Drawn { text: string; lines: number; past: number; at: string }
/**
 * Every match of `pattern` in the visible text under `root`, with the number of lines it is drawn on and how far (CSS px) it is
 * drawn past the inside of its box (the nearest ancestor matching `box`), to the right or to the left. Every text when `pattern`
 * is empty. A box that scrolls or clips counts as the box: what is drawn past its edge is cut.
 */
async function drawn(page: Page, root: string, box: string, pattern: string): Promise<Drawn[]> {
  return page.evaluate(([root, box, pattern]) => {
    const out: { text: string; lines: number; past: number; at: string }[] = []
    const re = new RegExp(pattern || '\\S[\\s\\S]*\\S|\\S', 'g')
    const shown = (el: Element): boolean => { for (let e: Element | null = el; e; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.display === 'none' || cs.visibility === 'hidden') return false } return true }
    for (const r of Array.from(document.querySelectorAll(root))) {
      const walk = document.createTreeWalker(r, NodeFilter.SHOW_TEXT)
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        const el = n.parentElement
        if (!el || !shown(el)) continue
        const b = el.closest(box)
        if (!b) continue
        const bb = b.getBoundingClientRect(), bs = getComputedStyle(b)
        const inL = bb.left + parseFloat(bs.borderLeftWidth), inR = bb.right - parseFloat(bs.borderRightWidth)
        for (const m of (n.textContent ?? '').matchAll(re)) {
          const at = m.index ?? 0
          const rg = document.createRange(); rg.setStart(n, at); rg.setEnd(n, at + m[0].length)
          const rects = Array.from(rg.getClientRects()).filter((q) => q.width > 0.5 && q.height > 0.5)
          if (!rects.length) continue
          const tops: number[] = []
          for (const q of rects) if (!tops.some((t) => Math.abs(t - q.top) < 4)) tops.push(q.top)
          const right = Math.max(...rects.map((q) => q.right)), left = Math.min(...rects.map((q) => q.left))
          out.push({ text: m[0].replace(/\s+/g, ' ').slice(0, 60), lines: tops.length, past: Math.round(Math.max(right - inR, inL - left, 0) * 10) / 10, at: `${el.tagName.toLowerCase()}.${Array.from(el.classList).join('.')}` })
        }
      }
    }
    return out
  }, [root, box, pattern] as const)
}
/** A sum with its currency: "₹50,000.50", "HKD 12,501", "−USD 79.13" (the interface joins the code and the digits with a no-break space). */
const FIGURE = String.raw`[−+]?(?:₹|(?:USD|HKD|INR)[\u00a0 ])[\d,]+(?:\.\d+)?`
const bad = (d: Drawn[]): Drawn[] => d.filter((x) => x.lines > 1 || x.past > 0.5)

/**
 * One capture of the fixed state: the smallest part of the page that holds every target, at the page's width, as the window shows
 * it. A page-long capture draws the fixed bars where the window stood, across what it captures, so the window is made taller than
 * the targets and scrolled to leave the top bar above them and the bottom bar below them, and only their rectangle is kept.
 */
async function keep(page: Page, name: string, ...targets: string[]): Promise<void> {
  mkdirSync(EVIDENCE, { recursive: true })
  await region(page, join(EVIDENCE, `${name}.png`), targets)
}
async function region(page: Page, file: string, targets: string[]): Promise<void> {
  const span = async (): Promise<{ top: number; bottom: number }> => {
    const boxes = await Promise.all(targets.map((t) => page.locator(t).first().evaluate((e) => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom } })))
    return { top: Math.min(...boxes.map((b) => b.top)) - 8, bottom: Math.max(...boxes.map((b) => b.bottom)) + 8 }
  }
  const width = page.viewportSize()?.width ?? 320
  const first = await span()
  await page.setViewportSize({ width, height: Math.ceil(first.bottom - first.top) + 420 })
  await page.evaluate((y) => window.scrollBy(0, y), first.top - 200)
  await settle(page)
  const at = await span()
  await page.screenshot({ path: file, clip: { x: 0, y: Math.max(0, at.top), width, height: at.bottom - Math.max(0, at.top) } })
}
/** The part of the screen a fault was in, at 1440, 768, 375 and 320 px in both themes, for a person to read (QED_SHOTS). */
async function review(page: Page, name: string, path: string, ready: string, targets: string[], after?: (p: Page) => Promise<void>): Promise<void> {
  const out = process.env.QED_SHOTS
  if (!out) return
  mkdirSync(out, { recursive: true })
  for (const theme of ['dark', 'light'] as const) for (const w of [1440, 768, 375, 320]) {
    await view(page, path, w, theme, ready)
    if (after) await after(page)
    await region(page, join(out, `${name}-${w}-${theme}.png`), targets)
  }
}

// One test with a step for each fault and soft checks, so that a run on the code before the fixes shows every fault's failure at
// once (in serial mode a failed test skips every test after it).
test('the visual review\'s money and figure faults: C-1, C-7, C-8, C-2, C-3 and C-9', async ({ browser }) => {
  test.setTimeout(1_800_000)

await test.step('C-7: a goal\'s card gives every amount exactly, rupee and HKD homes, every width', async () => {
  for (const [c, sign] of [['INR', '₹'], ['HKD', 'HKD ']] as const) {
    const page = await as(browser, c)
    await view(page, `/save/auto/${goal[c]}`, 1440, 'dark', `#goal-${goal[c]}`)
    const card = page.locator(`#goal-${goal[c]}`)
    for (const w of [1440, 768, 375, 320]) {
      await resize(page, w)
      const by = (await card.locator('.sv-goal-by').innerText()).replace(/\u00a0/g, ' ')
      expect.soft(by, `${c} at ${w}`).toMatch(new RegExp(`^${sign}50,000\\.50 by `))
      expect.soft((await card.locator('.sv-goal-share').innerText()).replace(/\u00a0/g, ' '), `${c} at ${w}`).toBe(`0% of ${sign}50,000.50`)
    }
    if (c === 'INR') { await view(page, `/save/auto/${goal[c]}`, 375, 'light', `#goal-${goal[c]}`); await keep(page, 'C-7-375-light', `#goal-${goal[c]}`); await review(page, 'c7-goal-inr', `/save/auto/${goal[c]}`, `#goal-${goal[c]}`, [`#goal-${goal[c]}`]) }
  }
})

await test.step('C-8: the HKD goal\'s page: the "On" figure never breaks at its point, and "One run" never leaves its tile', async () => {
  const page = await as(browser, 'HKD')
  await view(page, `/save/auto/${goal.HKD}`, 320, 'dark', `#goal-${goal.HKD}`)
  const may = await page.locator('.pr-ix-may').count()
  for (const w of [320, 375, 768, 1440]) {
    await resize(page, w)
    const facts = await drawn(page, `#goal-${goal.HKD} .sv-goal-facts`, '.sv-goal', FIGURE)
    expect.soft(facts.length, `the goal's readings at ${w}`).toBeGreaterThan(1)
    expect.soft(bad(facts), `a figure of the goal's readings broken or past the card at ${w}`).toEqual([])
    if (may) {
      const tiles = await drawn(page, '.pr-ix-figs', '.pr-ix-fig', FIGURE)
      expect.soft(tiles.length, `the instruction's limits at ${w}`).toBeGreaterThan(0)
      expect.soft(bad(tiles), `a limit's figure broken or past its tile at ${w}`).toEqual([])
    }
  }
  if (!may) {
    // the goal's limits are on its instruction's page when the goal's own page does not show them
    await view(page, `/instructions/${goal.HKD}`, 320, 'dark', '.pr-ix-may')
    for (const w of [320, 375, 768, 1440]) { await resize(page, w); expect.soft(bad(await drawn(page, '.pr-ix-figs', '.pr-ix-fig', FIGURE)), `a limit's figure past its tile at ${w}`).toEqual([]) }
  }
  await view(page, `/save/auto/${goal.HKD}`, 320, 'dark', `#goal-${goal.HKD}`)
  await keep(page, 'C-8-320-dark', `#goal-${goal.HKD} .sv-goal-facts`, ...(may ? ['.pr-ix-figs'] : []))
  await review(page, 'c8-goal-hkd', `/save/auto/${goal.HKD}`, `#goal-${goal.HKD}`, [`#goal-${goal.HKD}`, ...(may ? ['.pr-ix-figs'] : [])])
})

await test.step('C-2: the statement at 320 and 375 px: nothing scrolls sideways and no figure is cut, in every currency', async () => {
  for (const c of ['HKD', 'INR', 'USD'] as const) {
    const page = await as(browser, c)
    await view(page, '/passbook', 320, 'dark', '.pb-table')
    for (const w of [320, 375]) {
      await resize(page, w)
      const scroll = await page.locator('.pb-scroll').evaluate((e) => e.scrollWidth - e.clientWidth)
      expect.soft(scroll, `${c} at ${w}: the statement scrolls sideways by ${scroll} px`).toBeLessThanOrEqual(1)
      const figs = await drawn(page, '.pb-table', '.pb-scroll', FIGURE)
      expect.soft(figs.length, `${c} at ${w}`).toBeGreaterThan(2)
      expect.soft(bad(figs), `${c} at ${w}: a figure cut by the statement's edge or broken`).toEqual([])
    }
    if (c === 'HKD') { await view(page, '/passbook', 320, 'dark', '.pb-table'); await keep(page, 'C-2-320-dark', '.pb-scroll') }
  }
  await review(await as(browser, 'HKD'), 'c2-statement-hkd', '/passbook', '.pb-table', ['.pb-scroll'])
})

await test.step('C-3: the week calendar keeps what a day says in its day, the ring off the month, and "Today" whole, every currency', async () => {
  const calendars: { c: Home; path: string }[] = []
  for (const c of ['INR', 'HKD', 'USD'] as const) {
    const page = await as(browser, c)
    for (const from of ['/instructions', '/save']) {
      await view(page, from, 1440)
      const hrefs = await page.locator('a[href]').evaluateAll((links) => links.map((a) => a.getAttribute('href') ?? ''))
      for (const h of hrefs) if (/^\/(instructions|save\/auto)\/prg_[a-z0-9]+$/.test(h) && !calendars.some((x) => x.path === h)) calendars.push({ c, path: h })
    }
  }
  let refused = '', seen = 0
  for (const { c, path } of calendars) {
    const page = await as(browser, c)
    await view(page, path, 320)
    if (!(await page.locator('.pr-wk').count())) continue
    seen++
    for (const w of [320, 375]) {
      await resize(page, w)
      const days = await drawn(page, '.pr-wk', '.pr-wk-day', '')
      expect.soft(days.filter((d) => d.past > 0.5), `${c} ${path} at ${w}: a day's words past its day`).toEqual([])
      const today = await page.locator('.pr-wk-tw').evaluateAll((els) => els.filter((e) => getComputedStyle(e).display !== 'none').map((e) => e.scrollWidth - e.clientWidth))
      expect.soft(today.filter((x) => x > 1), `${c} ${path} at ${w}: "Today" clipped`).toEqual([])
      const covered = await page.locator('.pr-wk-day').evaluateAll((els) => els.flatMap((d) => {
        const n = d.querySelector('.n'), dot = d.querySelector('.pr-wk-dot')
        if (!n || !dot) return []
        const a = dot.getBoundingClientRect(), rg = document.createRange(); rg.selectNodeContents(n)
        return Array.from(rg.getClientRects()).some((q) => q.width > 0 && a.left < q.right && q.left < a.right && a.top < q.bottom && q.top < a.bottom) ? [(n.textContent ?? '').trim()] : []
      }))
      expect.soft(covered, `${c} ${path} at ${w}: the ring covers the day's number or month`).toEqual([])
    }
    if (!refused && c === 'INR' && (await page.locator('.pr-wk-day.limit').count())) refused = path
  }
  expect.soft(seen, 'calendars measured').toBeGreaterThan(1)
  expect.soft(refused, 'the seeded INR automatic saving shows days refused by a limit').not.toBe('')
  if (refused) {
    const page = await as(browser, 'INR')
    await view(page, refused, 320)
    await keep(page, 'C-3-320-dark', '.pr-ix-cal')
    await review(page, 'c3-calendar-inr', refused, '.pr-wk', ['.pr-ix-cal'])
  }
})

await test.step('C-9: the pay-down form keeps the figures the no-regret check assumed in their panel, "a month" on one line', async () => {
  const page = await as(browser, 'INR')
  const assumed = 'text=What the no-regret check assumed about you'
  // R17 G-FORMS2: the pay-down form starts empty: the person types each amount (zero where it is the answer), then QED works it out
  const form = 'text=To your credit card'
  const typed = async (p: Page): Promise<void> => {
    const card = p.getByLabel('To your credit card')
    if ((await card.inputValue()) === '') {
      await card.fill('10000')
      for (const l of ['To your personal loan', 'To your home loan', 'Into a fixed deposit', 'Into a liquid fund']) await p.getByLabel(l).fill('0')
    }
    await p.locator(assumed).first().waitFor({ timeout: 30_000 })
    await settle(p)
  }
  await view(page, '/save/auto/new?kind=paydown', 320, 'dark', form)
  await typed(page)
  for (const w of [320, 375]) {
    await resize(page, w)
    const figs = await drawn(page, '.pr-cq-kv', '.pr-cq', FIGURE)
    expect.soft(figs.length, `at ${w}`).toBeGreaterThan(0)
    expect.soft(bad(figs), `at ${w}: an assumed figure broken or past its panel`).toEqual([])
    const month = await drawn(page, '.pr-cq-kv dd', '.pr-cq', 'a month')
    expect.soft(month.length, `at ${w}`).toBeGreaterThan(0)
    expect.soft(bad(month), `at ${w}: "a month" broken or past its panel`).toEqual([])
  }
  await view(page, '/save/auto/new?kind=paydown', 320, 'dark', form)
  await typed(page)
  await keep(page, 'C-9-320-dark', '.pr-cq-plain:has(.pr-cq-kv)')
  await review(page, 'c9-paydown-inr', '/save/auto/new?kind=paydown', form, ['.pr-cq-plain:has(.pr-cq-kv)'], typed)
})

await test.step('C-1: a US-dollar household\'s US-share estimate gives its floor and dues in dollars, never in rupees', async () => {
  // the US exchange open: 11:00 in New York on the next trading day (the services read the clock file at each reading), and the
  // page's own clock at the same moment, so what the ticket works out for itself agrees with the market's state
  const open = zonedInstant(nextTradingDay(), '11:00', 'America/New_York')
  writeFileSync(clockFile, String(open - Date.now()))
  const page = await as(browser, 'USD')
  await page.clock.setFixedTime(new Date(open))
  // the line's words are judged by the soft checks below: a wait for its words would stop every later step if they were wrong
  const ticket = async (p: Page): Promise<void> => { await p.getByLabel('What', { exact: true }).selectOption('xus:SPY'); await p.getByTestId('capacity').filter({ hasText: 'SPDR S&P 500 ETF Trust' }).or(p.getByTestId('capacity').filter({ hasText: /shut|cannot be relied/ })).first().waitFor({ timeout: 30_000 }).catch(() => undefined) }
  // the last US price is days old once the clock moves: the generated market's next quote is stamped at the new time
  for (let i = 0; i < 24; i++) {
    await view(page, '/holdings?tab=trade', 375, 'light'); await ticket(page)
    const said = await page.getByTestId('capacity').innerText({ timeout: 5_000 }).catch(() => '')
    if (said && !/cannot be relied|shut/.test(said)) break
    await page.waitForTimeout(5_000)
  }
  for (const w of [320, 375]) {
    await view(page, '/holdings?tab=trade', w, 'light')
    await ticket(page)
    const line = (await page.getByTestId('capacity').innerText({ timeout: 5_000 }).catch(() => '(no capacity line)')).replace(/\s+/g, ' ')
    expect.soft(line, line).toMatch(/your floor of USD [\d,]+\.\d\d/)
    expect.soft(line, line).not.toMatch(/₹|rupee/i)
  }
  await keep(page, 'C-1-375-light', '#ticket')
  await review(page, 'c1-trade-usd', '/holdings?tab=trade', 'h1', ['#ticket'], ticket)
})
})
