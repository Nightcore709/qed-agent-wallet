/**
 * R17 FIX-V4b: the walk's and the screenshot reading's interface faults (docs/handoff/r17/briefs/rounds-14dec-d.md), on the
 * households the R17 sweep seeds, at 320 and 375 px.
 *
 *   W2   Home names what held money is held for ("orders and payments on hold"), as Spend does
 *   C-13 HKD, 320 px: Safeguards' "Kept for what is due" figure stays inside its panel
 *   S-1  the China and Hong Kong desk: a Buy the sheet refuses is disabled
 *   W7   Activity: "Show everything" and "What the states mean" do not overlap (WCAG 2.5.8) and each is 24 px or more
 *   W4   the split-income composer's fund field has a usable width at 320 and 375 px
 *   W5   the closed Trade tab's sentence is a sentence with a plain link, not a pill
 *   W6   Your data's access log: the date is not drawn in a pill
 *   W8   no plain space between a currency code and its amount in what the interface draws
 *   S-2  the "Each gap" fold has a disclosure marker
 *
 * One capture of each fixed state at 320 px dark under evidence/design/r17-visual-fixes (QED_WRITE_EVIDENCE=1), else under
 * browser/results/shots/design/r17-visual-fixes.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { type Browser, expect, type Page, test } from '../support/test.ts'
import { extraPort, startExtraStack } from '../support/stack.ts'
import { evidenceDir } from '../support/evidence-dir.ts'
import { type Household, makeHousehold } from '../../scripts/lib/r17-sweep/household.ts'

const PORT = extraPort(290)
const EVIDENCE = evidenceDir(['design', 'r17-visual-fixes'])
type Home = 'INR' | 'HKD'
test.describe.configure({ mode: 'serial' })
let s: Awaited<ReturnType<typeof startExtraStack>>
const hh = {} as Record<Home, Household>

test.beforeAll(async () => {
  test.setTimeout(600_000)
  s = await startExtraStack(PORT, { QED_PRESENTATION: '1', QED_TEST_STACK: '1' })
  for (const c of ['INR', 'HKD'] as const) {
    hh[c] = await makeHousehold(s.base, PORT, c, 'seeded')
    expect(hh[c].opened, `${c} was not opened: ${JSON.stringify(hh[c].refusal)}`).toBe(true)
  }
})
test.afterAll(async () => { await s?.stop() })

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
async function view(page: Page, path: string, width: number, ready = 'h1'): Promise<void> {
  await page.setViewportSize({ width, height: 900 })
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
  await page.goto(`${s.base}${path}`)
  await page.locator(ready).first().waitFor({ timeout: 30_000 })
  await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined)
  await settle(page)
}
/** One capture of the fixed state at 320 px dark: the target's own region. */
async function keep(page: Page, name: string, target: string): Promise<void> {
  mkdirSync(EVIDENCE, { recursive: true })
  await page.setViewportSize({ width: 320, height: 900 })
  await page.locator(target).first().scrollIntoViewIfNeeded()
  await settle(page)
  await page.locator(target).first().screenshot({ path: join(EVIDENCE, `${name}-320-dark.png`) })
}

test('W2: Home says what held money is held for', async ({ browser }) => {
  const page = await as(browser, 'INR')
  await view(page, '/', 375, '.hm-figs')
  const figs = page.locator('.hm-figs')
  await expect(figs).toContainText('Held for orders and payments on hold')
  await expect(figs).not.toContainText(/Held for orders(?! and)/)
  await keep(page, 'V4-W2', '.hm-figs')
})

test('C-13: HKD, 320 px: the Kept for what is due figure stays in its panel', async ({ browser }) => {
  const page = await as(browser, 'HKD')
  await view(page, '/safeguards', 320, '.pr-sg-level-v')
  const past = await page.locator('.pr-sg-level-v').evaluateAll((els) => els.map((e) => {
    const box = e.closest('.pr-sg-level, .pr-sg-spend, .panel')!.getBoundingClientRect(), cs = getComputedStyle(e.closest('.pr-sg-level, .pr-sg-spend, .panel')!)
    const r = document.createRange(); r.selectNodeContents(e)
    const right = Math.max(...Array.from(r.getClientRects()).map((q) => q.right))
    return { text: e.textContent, past: right - (box.right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth)) }
  }))
  for (const p of past) expect(p.past, `${p.text} runs past its panel`).toBeLessThanOrEqual(0.5)
  await keep(page, 'V4-C13', '.pr-sg-level-v')
})

test('S-1: a Buy the sheet refuses is disabled', async ({ browser }) => {
  const page = await as(browser, 'HKD')
  await view(page, '/holdings?market=china-hk', 320, '.cnhk-list')
  const refused = page.locator('.cnhk-row', { has: page.locator('.cnhk-why', { hasText: 'Cannot buy' }) })
  const n = await refused.count()
  for (let i = 0; i < n; i++) await expect(refused.nth(i).getByRole('button', { name: /^Buy / })).toBeDisabled()
  const open = page.locator('.cnhk-row', { hasNot: page.locator('.cnhk-why') })
  if (await open.count()) await expect(open.first().getByRole('button', { name: /^Buy / })).toBeEnabled()
  test.info().annotations.push({ type: 'refused rows', description: String(n) })
  if (n) await keep(page, 'V4-S1', '.cnhk-row:has(.cnhk-why)')
})

test('W7: the two controls under the count do not overlap', async ({ browser }) => {
  const page = await as(browser, 'INR')
  await view(page, '/activity', 320, '.ac-find-foot')
  await page.getByRole('searchbox', { name: 'Search' }).fill('zzzz-no-such-entry')
  await settle(page)
  const boxes = await page.locator('.ac-count-clear, .ac-states-toggle').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom } }))
  expect(boxes.length).toBe(2)
  for (const b of boxes) { expect(b.r - b.l).toBeGreaterThanOrEqual(24); expect(b.b - b.t).toBeGreaterThanOrEqual(24) }
  const [a, b] = boxes as [typeof boxes[0], typeof boxes[0]]
  const overlap = Math.max(0, Math.min(a.r, b.r) - Math.max(a.l, b.l)) * Math.max(0, Math.min(a.b, b.b) - Math.max(a.t, b.t))
  expect(overlap, `the targets overlap ${JSON.stringify(boxes)}`).toBe(0)
  await keep(page, 'V4-W7', '.ac-find-foot')
})

test('W4: the split income fund field is usable at 320 and 375 px', async ({ browser }) => {
  const page = await as(browser, 'INR')
  for (const w of [320, 375]) {
    await view(page, '/instructions/new?kind=split', w, '.pr-cw-leg')
    // R17 G-FORMS2: a split starts empty; the person chooses where a share goes, and a fund field follows "% into"
    await page.getByLabel('Where it goes').first().selectOption('fund')
    const sel = page.locator('.pr-cw-leg-what select').first()
    await expect(sel).toBeVisible()
    const box = (await sel.boundingBox())!
    expect(box.width, `fund field at ${w}px`).toBeGreaterThanOrEqual(150)
    expect(box.x + box.width, `fund field at ${w}px runs off the screen`).toBeLessThanOrEqual(w)
  }
  await view(page, '/instructions/new?kind=split', 320, '.pr-cw-leg')
  await page.getByLabel('Where it goes').first().selectOption('fund')
  await keep(page, 'V4-W4', '.pr-cw-group')
})

test('W5: the closed Trade tab is a sentence with a plain link', async ({ browser }) => {
  const page = await as(browser, 'HKD')
  await view(page, '/holdings?tab=trade', 320, '[data-testid="trade-closed"]')
  const link = page.getByTestId('trade-closed').getByRole('link', { name: /open the China and Hong Kong desk/ })
  await expect(link).toBeVisible()
  expect(await link.evaluate((e) => ({ btn: e.classList.contains('btn'), radius: getComputedStyle(e).borderTopLeftRadius }))).toEqual({ btn: false, radius: '0px' })
  await keep(page, 'V4-W5', '[data-testid="trade-closed"]')
})

test('W6: the access log date is not drawn in a pill', async ({ browser }) => {
  const page = await as(browser, 'INR')
  await view(page, '/your-data', 320, '.yd-table')
  const th = page.locator('.yd-table tbody th[scope="row"]').first()
  await expect(th).toBeVisible()
  expect(await th.evaluate((e) => { const cs = getComputedStyle(e); return { radius: cs.borderTopLeftRadius, bg: cs.backgroundColor } })).toEqual({ radius: '0px', bg: 'rgba(0, 0, 0, 0)' })
  await keep(page, 'V4-W6', '.yd-table')
})

test('W8: no plain space between a currency code and its amount', async ({ browser }) => {
  const page = await as(browser, 'HKD')
  for (const path of ['/', '/passbook', '/activity', '/safeguards', '/pay']) {
    await view(page, path, 320, 'h1')
    const loose = await page.evaluate(() => {
      const out: string[] = []
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        const el = n.parentElement
        if (!el || el.closest('script,style,.sr,[hidden]') || !(el as HTMLElement).offsetParent) continue
        for (const m of (n.textContent ?? '').matchAll(/\b(?:HKD|USD|CNH|EUR) \d[\d,.]*/g)) out.push(`${m[0]} @ ${el.tagName.toLowerCase()}.${el.className} | ${(n.textContent ?? '').slice(0, 70)}`)
      }
      return out
    })
    expect(loose, `${path}: a code and its amount can split across lines`).toEqual([])
  }
})

test('S-2: the Each gap fold has a disclosure marker', async ({ browser }) => {
  const page = await as(browser, 'INR')
  await view(page, '/safeguards', 320, '.pr-sg-level-v')
  const fold = page.locator('.pr-sg-more-d > summary', { hasText: 'Each gap' })
  if (!(await fold.count())) { test.info().annotations.push({ type: 'not drawn', description: 'this household has no downtime gaps' }); return }
  expect(await fold.first().evaluate((e) => getComputedStyle(e).display)).toBe('list-item')
  await keep(page, 'V4-S2', '.pr-sg-more-d')
})
