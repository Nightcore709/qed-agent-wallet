/**
 * The spending glance on Spend (R15, lane SPENDING; docs/SPENDING.md), read in Chrome.
 *
 * Three kinds of page. (1) A real household opened on this stack through the opening screen with its example-spending option left on (the default): two bars from the real API, the coverage line naming the example
 * history. (3) The same household after "Remove the example history": one bar, the actual amount and the date the record begins, no
 * second bar and no zero; opened again, Spend draws no comparison for it and Home's "Spent this month" says where the record
 * begins (R16). (2) The same screen over the figures the server's own
 * code (server/spending.ts) computes from a household with four full months of paper history (server/spending-fixture.ts);
 * the stack cannot be given a past, so those two answers are served to the interface in place of the stack's. The figures
 * are the code's, the interface is the real one.
 *
 * At 1440, 390 and 320 px, and at 640 px with a device scale of 2 (200% zoom of a 1280 px window), light and dark: the
 * amount, the period and the direction are read as text (no tooltip), nothing overflows sideways, and the first step of
 * "Pay someone" is still on the first screen of a phone. Run (one worker; photographs only with QED_SHOTS):
 *
 *   npm run build && QED_BROWSER_PORT=9800 QED_SHOTS=evidence/design/r15-spending npx playwright test -c browser/playwright.config.ts r15-spending.spec --workers=1
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { AxeBuilder } from '@axe-core/playwright'
import { type Page, expect, test } from '../support/test.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { signupCodes } from '../support/vault.ts'
import { spendingFixture } from '../../server/spending-fixture.ts'
import { spendingForecast, spendingView } from '../../server/spending.ts'
import { fillHousehold } from '../support/household.ts' // R17 G-SETUP: every set-up field, typed

const SHOTS = process.env.QED_SHOTS ? join(process.cwd(), process.env.QED_SHOTS) : ''
const AXE = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
const uniq = (p: string) => `${p}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`

const EXAMPLE_LABEL = /Start with about three months of example spending/
/** Create an account through the screens and stop on the opening form (the household not yet opened). */
async function toOpeningForm(page: Page): Promise<void> {
  const handle = uniq('r15s')
  await page.goto('/')
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill(`Owner ${handle}`)
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await expect(page.getByRole('list', { name: 'Recovery codes' }).locator('li')).toHaveCount(10)
  signupCodes.set(handle, await page.getByRole('list', { name: 'Recovery codes' }).locator('li').allInnerTexts())
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.getByRole('heading', { name: 'Open your paper household' })).toBeVisible()
}
/** Open the household with the example's figures, typed, and the example spending chosen, or not (R17 G-SETUP: nothing is chosen by itself). */
async function owner(page: Page, exampleSpending = true): Promise<void> {
  await toOpeningForm(page)
  const box = page.getByRole('checkbox', { name: EXAMPLE_LABEL })
  await fillHousehold(page, { exampleSpending })
  await expect(box).toBeChecked({ checked: exampleSpending })
  await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
}
/**
 * axe on the page at rest, scrolled to its top. Since R16 the glance stands below the pay flow, so pressing "See the
 * transactions" scrolls the page, by a different amount from run to run (1561, 1660 and 1717 px on 11 Dec); at 1717 px
 * "Put a bill on record" sat under the sticky top bar and axe reported it as a target partly hidden (target-size), at 1561
 * and 1660 px nothing did. At the top nothing is under the bar. The rules and the part read are the same.
 */
async function axe(page: Page): Promise<void> {
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
  expect((await new AxeBuilder({ page: page as never }).include('main').withTags(AXE).analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
}
async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true, animations: 'disabled' })
}
async function noSidewaysScroll(page: Page): Promise<void> {
  const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }))
  expect(o.sw, `scrollWidth ${o.sw} against ${o.iw}`).toBeLessThanOrEqual(o.iw)
}
/** The Spend page's first step starts on the first screen: its heading is above the fold. */
async function firstStepOnFirstScreen(page: Page): Promise<void> {
  const step = page.locator('.pay-step').first()
  await expect(step).toBeVisible()
  const top = (await step.boundingBox())!.y
  const h = page.viewportSize()!.height
  const block = (await page.locator('section.spg').count()) ? await page.locator('section.spg').boundingBox() : null
  console.log(`first step at ${Math.round(top)} px; ${block ? `the glance is ${Math.round(block.height)} px tall and starts at ${Math.round(block.y)} px` : 'no glance on the page'} (${h} px screen)`)
  expect(top, `the first step starts at ${Math.round(top)} px of a ${h} px screen`).toBeLessThan(h - 60)
}
/**
 * Spend for a household with nothing spent on record: R16 draws no comparison there (src/screens/Pay.tsx, "a household with
 * nothing spent on record has no comparison to draw"); the pay flow is the page. Spend settles that once, on the answer of
 * /api/spending, so the page is read after that answer and two frames.
 */
async function spendWithoutGlance(page: Page): Promise<void> {
  const answered = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/spending')
  await page.goto('/pay')
  await answered
  await expect(page.getByRole('heading', { level: 2, name: 'Payments so far' })).toBeVisible()
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  await expect(page.locator('section.spg')).toHaveCount(0)
}
/** Home's "Spent this month" for a household with nothing spent on record: one bar and the record-begins sentence, no comparison. */
async function homeRecordBegins(page: Page): Promise<void> {
  await page.goto('/')
  const brief = page.getByRole('region', { name: 'Spent this month' })
  await expect(brief.locator('.spg-row')).toHaveCount(1)
  const sentence = await brief.locator('.spb-line').innerText()
  expect(sentence).toMatch(/^₹0 spent from \d+ \w+ 20\d\d, when your record begins\. The same days last month .* are not on record, so there is nothing to compare\.$/)
  expect(sentence).not.toMatch(/\b(more|less) than\b/)
  expect(await brief.locator('.spg-bars').getAttribute('aria-label')).not.toContain('example')
}

const NOW = Date.now()
const kit = spendingFixture(NOW)
const view = spendingView(kit.db, kit.userId, NOW)
const forecast = spendingForecast(kit.db, kit.userId, NOW)

// one household is made, in the first test; the rest read the same screen from contexts that carry its session
test.describe.configure({ mode: 'serial' })
let session: Awaited<ReturnType<ReturnType<Page['context']>['storageState']>>

test('a household opened with the example figures and the default option of the opening screen: two bars from the real API, and the coverage said', async ({ page }) => {
  test.setTimeout(180_000)
  await addAuthenticator(page)
  await owner(page)
  for (const [w, h, scheme] of [[1440, 900, 'light'], [390, 844, 'light'], [390, 844, 'dark'], [320, 700, 'light']] as const) {
    await page.setViewportSize({ width: w, height: h })
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
    await page.goto('/pay')
    const glance = page.locator('section.spg')
    await expect(glance.getByRole('heading', { name: 'What you have spent' })).toBeVisible()
    await expect(glance.locator('.spg-total')).toHaveText(/^₹[\d,]+/)
    await expect(glance.locator('.spg-row')).toHaveCount(2)
    await expect(glance.locator('.spg-cover')).toContainText('Counts QED payments and paper-bank entries from')
    await expect(glance.locator('.spg-cover')).toContainText('example (practice) history')
    expect(await glance.locator('.spg-sentence').innerText()).toMatch(/(more|less) than by this day last month|the same as by this day last month/)
    expect(await glance.locator('.spg-bars').getAttribute('aria-label')).toContain('example history (practice figures, not real transactions)')
    await noSidewaysScroll(page)
    if (h === 844) await firstStepOnFirstScreen(page)
    await shot(page, `example-history-${w}-${scheme}`)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/pay')
  await page.getByRole('button', { name: 'See the transactions' }).click()
  const tx = page.locator('section.spg .spg-tx[aria-label="Same days last month"]')
  await expect(tx).toContainText('Example history')
  // "Same days last month" is days 1 to today's day of last month (shared/spending.ts comparisonSpans, in the household's
  // zone, India here). The example history files last month's refund on the 14th and its purchase paid in another currency
  // on the 16th (server/spending-history.ts exampleRows): each is listed exactly when its day is inside the span. (Until
  // 11 Dec this spec expected both on every day of the month, so it passed only from the 16th.)
  const today = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric' }).format(new Date()))
  if (today >= 14) await expect(tx).toContainText('Refund'); else await expect(tx).not.toContainText('Refund')
  if (today >= 16) await expect(tx).toContainText('rate of'); else await expect(tx).not.toContainText('rate of')
  // repaying the card is not spending, on any day
  await expect(tx).not.toContainText('Paid the card')
  // R15 final: no forecast is shown anywhere (forecasting is NO-GO): the glance has no "Next month" view
  await expect(page.getByRole('button', { name: 'Next month' })).toHaveCount(0)
  await axe(page)
  await shot(page, 'example-history-open-1440-light')
  session = await page.context().storageState()
  // one step removes the example history: the block returns to the insufficient-history state
  await page.getByRole('button', { name: 'Remove the example history' }).click()
  const glance = page.locator('section.spg')
  await expect(glance.locator('.spg-row')).toHaveCount(1)
  await expect(glance.locator('.spg-cover').first()).not.toContainText('example')
  const sentence = await glance.locator('.spg-sentence').innerText()
  expect(sentence).toMatch(/^₹0 spent from \d+ \w+ 20\d\d, when your record begins/)
  expect(sentence).toMatch(/not (fully )?on record|nothing to compare|begins on/i)
  expect(sentence).not.toMatch(/\b(more|less) than\b/)
  await noSidewaysScroll(page)
  await shot(page, 'insufficient-history-1440-light')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: 'dark' })
  // opened again, Spend has nothing on record to compare and draws no comparison (R16); Home's "Spent this month" says
  // where the record begins
  await spendWithoutGlance(page)
  await firstStepOnFirstScreen(page)
  await axe(page)
  await shot(page, 'insufficient-history-390-dark')
  await homeRecordBegins(page)
  await noSidewaysScroll(page)
})

async function serve(page: Page): Promise<void> {
  await page.route('**/api/spending', (r) => r.fulfill({ json: view }))
  await page.route('**/api/spending/forecast', (r) => r.fulfill({ json: forecast }))
}

for (const [name, w, h, scale] of [['1440', 1440, 900, 1], ['390', 390, 844, 1], ['320', 320, 700, 1], ['zoom200', 640, 900, 2]] as const) {
  for (const scheme of ['light', 'dark'] as const) {
    test(`two bars, ${name}, ${scheme}: amount, period and direction as text; the transactions behind the total; the text alternative`, async ({ browser }) => {
      test.setTimeout(120_000)
      // 200% zoom of a 1280 px window is a 640 px viewport at a device scale of 2
      const ctx = await browser.newContext({ storageState: session, viewport: { width: w, height: h }, deviceScaleFactor: scale, locale: 'en-IN', timezoneId: 'Asia/Kolkata' })
      const p = await ctx.newPage()
      await p.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
      await serve(p)
      await p.goto('/pay')
      const glance = p.locator('section.spg')
      await expect(glance.getByRole('heading', { name: 'What you have spent' })).toBeVisible()

      // the amount, the period and the direction, as text
      const now = view.current.amount!, then = view.earlier!.amount!
      await expect(glance.locator('.spg-sentence')).toHaveText(view.sentence)
      await expect(glance.locator('.spg-cover').first()).toHaveText(view.coverage.short)
      expect(view.direction).toBe('more')
      await expect(glance.locator('.spg-sentence')).toContainText('more than by this day last month')
      const total = (await glance.locator('.spg-total').innerText()).replace(/\s*so far this month$/, '')
      await expect(glance.locator('.spg-row.now .spg-val')).toHaveText(total)
      await expect(glance.locator('.spg-row.now')).toContainText('This month so far')
      await expect(glance.locator('.spg-row.then')).toContainText('Same days last month')
      await expect(glance.locator('.spg-row.then .spg-val')).toHaveText(/^₹[\d,]+/)

      // two bars on one scale that starts at zero: the larger fills the track, the other is in proportion
      const wNow = parseFloat((await glance.locator('.spg-row.now .spg-track i').getAttribute('style'))!.match(/width:\s*([\d.]+)%/)![1]!)
      const wThen = parseFloat((await glance.locator('.spg-row.then .spg-track i').getAttribute('style'))!.match(/width:\s*([\d.]+)%/)![1]!)
      expect(Math.max(wNow, wThen)).toBe(100)
      expect(wThen / wNow).toBeCloseTo(Number(BigInt(then)) / Number(BigInt(now)), 2)

      // the text alternative: the bars are one image whose label reads amount, period and direction
      const label = await glance.locator('.spg-bars').getAttribute('aria-label')
      expect(label).toBe(view.text)
      expect(label).toMatch(/This month so far \(1–\d+ \w+\): ₹/)
      expect(label).toMatch(/more than/)
      await expect(glance.getByRole('button', { name: 'Next month' })).toHaveCount(0) // no forecast view (NO-GO)

      await noSidewaysScroll(p)
      if (h === 844) await firstStepOnFirstScreen(p)
      await shot(p, `two-bars-${name}-${scheme}`)

      // the transactions behind the total: every line, the refund as its own line, the instalment without a split listed apart
      await glance.getByRole('button', { name: 'See the transactions' }).click()
      const table = glance.locator('.spg-tx[aria-label="This month so far"] table')
      await expect(table.locator('tbody tr')).toHaveCount(view.lines.current.length)
      await expect(table).toContainText('Refund')
      await expect(table).toContainText('Repair Shop')
      await expect(glance.locator('.spg-tx[aria-label="This month so far"] .spg-apart')).toContainText('does not say how much of this instalment is interest')
      await expect(glance.locator('table.spg-table')).toContainText('More this month')
      await expect(glance.locator('.spg-tx[aria-label="This month so far"] table')).not.toContainText('Paid the card')
      await noSidewaysScroll(p)
      await shot(p, `transactions-${name}-${scheme}`)
      await axe(p)

      await axe(p)
    })
  }
}

// "so far this month" is one unit: beside the figure when it fits, otherwise the whole caption goes under it (never split across two lines)
for (const [w, h, scale] of [[320, 700, 1], [360, 740, 1], [390, 844, 1], [640, 900, 2]] as const) {
  for (const scheme of ['light', 'dark'] as const) {
    test(`the caption under the total stays whole at ${w} px${scale === 2 ? ' (200% zoom)' : ''}, ${scheme}`, async ({ browser }) => {
      test.setTimeout(120_000)
      const ctx = await browser.newContext({ storageState: session, viewport: { width: w, height: h }, deviceScaleFactor: scale, locale: 'en-IN', timezoneId: 'Asia/Kolkata' })
      const p = await ctx.newPage()
      await p.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
      await serve(p)
      await p.goto('/pay')
      const total = p.locator('section.spg .spg-total')
      await expect(total).toBeVisible()
      const cap = total.locator('small')
      await expect(cap).toHaveText('so far this month')
      const [t, c] = [await total.boundingBox(), await cap.boundingBox()]
      const line = await cap.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight) || el.getBoundingClientRect().height)
      expect(c!.height, 'the caption is one line').toBeLessThanOrEqual(line * 1.3)
      expect(c!.x + c!.width, 'it stays inside the block').toBeLessThanOrEqual(t!.x + t!.width + 1)
      await noSidewaysScroll(p)
      if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await p.locator('section.spg').scrollIntoViewIfNeeded(); await p.screenshot({ path: join(SHOTS, `caption-${w}${scale === 2 ? '-zoom200' : ''}-${scheme}.png`), animations: 'disabled' }) }
    })
  }
}

// the opening screen's option. R17 G-SETUP: nothing is filled in or chosen by itself; the option is offered, unticked, while every
// figure is the example's, which the person puts there with "Use the example figures"; locked off by an edit and restored
test('the opening screen: example spending starts off and locked with every field empty; the example figures, used on request, offer it unticked; an edit locks it and putting the figures back restores it; the form passes axe', async ({ page }) => {
  test.setTimeout(180_000)
  await addAuthenticator(page)
  await toOpeningForm(page)
  const box = page.getByRole('checkbox', { name: EXAMPLE_LABEL })
  await expect(box).not.toBeChecked()
  await expect(box).toBeDisabled()
  await expect(page.getByLabel('In your bank account')).toHaveValue('')
  await page.getByLabel('Home currency').selectOption('INR')
  await page.getByRole('button', { name: 'Use the example figures' }).click()
  await expect(box).toBeEnabled()
  await expect(box).not.toBeChecked()
  await box.check()
  for (const [w, h, scheme] of [[1440, 900, 'light'], [1440, 900, 'dark'], [390, 844, 'light'], [390, 844, 'dark']] as const) {
    await page.setViewportSize({ width: w, height: h })
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
    await expect(box).toBeChecked()
    await expect(box).toBeEnabled()
    await box.scrollIntoViewIfNeeded()
    if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: join(SHOTS, `opening-option-on-${w}-${scheme}.png`), animations: 'disabled' }) }
  }
  await axe(page)
  const bank = page.getByLabel('In your bank account')
  const was = await bank.inputValue()
  await bank.fill('9,99,999')
  await expect(box).not.toBeChecked()
  await expect(box).toBeDisabled()
  await expect(page.getByText('Example spending is made for the example figures only, so it is off while any figure is changed.')).toBeVisible()
  await axe(page)
  await box.scrollIntoViewIfNeeded()
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'opening-option-locked-390-dark.png'), animations: 'disabled' })
  await bank.fill(was)
  await expect(box).toBeChecked()
  await expect(box).toBeEnabled()
})

// R16: Spend draws no comparison for a household with nothing spent on record (the pay flow is the page); the record-begins
// state, one bar and no example history, is Home's "Spent this month"
test('opened with the option off: Spend draws no comparison, and Home shows exactly the record-begins state, one bar and no example history', async ({ page }) => {
  test.setTimeout(180_000)
  await addAuthenticator(page)
  await owner(page, false)
  for (const [w, h, scheme] of [[1440, 900, 'light'], [1440, 900, 'dark'], [390, 844, 'light'], [390, 844, 'dark']] as const) {
    await page.setViewportSize({ width: w, height: h })
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
    await spendWithoutGlance(page)
    await expect(page.getByRole('button', { name: 'Remove the example history' })).toHaveCount(0)
    await noSidewaysScroll(page)
    if (h === 844) await firstStepOnFirstScreen(page)
    if (w === 390) await axe(page)
    await homeRecordBegins(page)
    await noSidewaysScroll(page)
    if (w === 390) await axe(page)
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `opened-without-example-${w}-${scheme}.png`), animations: 'disabled' })
  }
})
