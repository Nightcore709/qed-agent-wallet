/**
 * The household stress test (R15, /holdings/lab/stress) end to end on its own presentation-mode stack (synthetic prices, no provider
 * contacted). An owner buys two digital assets by hand, opens the lab, follows the link to the stress test, and reads: every scenario a
 * choice in one picker, and the one picked answered in one panel with its effect and the floor verdict (R16: one picker and one result,
 * src/screens/Stress.tsx); its details opened to the breakdown, whose figures equal what the API computed (and the database holds nothing
 * new); an assumption labelled as one; their own scenario. Then at 1440, 1024, 768, 390 and 320 px in both themes: axe WCAG 2.2 AA,
 * nothing sideways, and the page by keyboard alone.
 *
 *   npm run build && QED_BROWSER_PORT=9950 npx playwright test -c browser/playwright.config.ts stress.spec --workers=1
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { AxeBuilder } from '@axe-core/playwright'
import { expect, type Page, test } from '../support/test.ts'
import { usualHow } from '../support/compose.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { extraPort, startExtraStack } from '../support/stack.ts'
import { fillHousehold } from '../support/household.ts' // R17 G-SETUP: every set-up field, typed

const PORT = Number(process.env.QED_STRESS_PORT ?? extraPort(152))
const AXE = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
const SHOTS = process.env.QED_SHOTS ?? ''
let s: Awaited<ReturnType<typeof startExtraStack>>
test.beforeAll(async () => { s = await startExtraStack(PORT, { QED_PRESENTATION: '1' }) })
test.afterAll(async () => { await s?.stop() })

/** R15 layout: in every opened table row the numbers are right-aligned under their headings with a clear gutter (measured on the text itself, not the cell), and nothing outside a scrolling table region sticks out past the right edge of the screen. */
async function numbersAndEdges(page: Page): Promise<{ minGap: number; misaligned: string[]; outside: string[]; rows: number }> {
  return page.evaluate(() => {
    let minGap = Infinity, rows = 0
    const misaligned: string[] = [], outside: string[] = []
    document.querySelectorAll('.st-body table tr').forEach((tr) => {
      const cells = [...tr.querySelectorAll('td.num, th.num')]
      const boxes = cells.map((c) => { const rg = document.createRange(); rg.selectNodeContents(c); const b = rg.getBoundingClientRect(); return { l: b.left, r: b.right, edge: c.getBoundingClientRect().right - parseFloat(getComputedStyle(c).paddingRight), t: c.textContent ?? '' } })
      if (boxes.length > 1) rows++
      boxes.forEach((b, i) => { if (Math.abs(b.r - b.edge) > 2) misaligned.push(`${b.t} (${Math.round(b.r)} vs ${Math.round(b.edge)})`); if (i) minGap = Math.min(minGap, b.l - boxes[i - 1]!.r) })
    })
    const iw = window.innerWidth
    document.querySelectorAll('main *').forEach((el) => {
      if (el.closest('.lb-scroll') && !el.classList.contains('lb-scroll')) return
      const r = el.getBoundingClientRect()
      if (r.width > 0 && r.right > iw + 1) outside.push(`${el.tagName}.${(el as HTMLElement).className} right ${Math.round(r.right)} > ${iw}`)
    })
    return { minGap, misaligned, outside: outside.slice(0, 5), rows }
  })
}

/**
 * Every animation and transition of what is drawn has finished, so that axe reads the colours at rest: a part's current pill
 * fades to its colour on arrival (the light 1024 px pass once read Grow's "Research" pill mid-fade as low contrast, 11 Dec).
 * Only what is drawn: the content of a closed details is not rendered, and its animations' finished promise may never settle.
 */
const settled = (page: Page): Promise<unknown> => page.evaluate(() => Promise.all(document.getAnimations()
  .filter((x) => x.effect?.getComputedTiming().iterations !== Infinity && !((x.effect as KeyframeEffect | null)?.target as Element | null)?.closest('details:not([open])'))
  .map((x) => x.finished.catch(() => undefined))))

async function buy(page: Page, userId: string, instrumentId: string, rupees: string): Promise<void> {
  const n = () => s.query<{ n: number }>(`SELECT COUNT(*) n FROM actions WHERE user_id = ? AND kind = 'order' AND state = 'done'`, userId)[0]!.n
  const before = n()
  await page.goto(`${s.base}/holdings?tab=trade`)
  await page.getByLabel('What', { exact: true }).selectOption(instrumentId)
  await page.getByLabel('With how much').fill(rupees)
  await usualHow(page)
  await page.getByRole('button', { name: 'See what this would do' }).click()
  await page.getByRole('dialog', { name: 'Approve this order' }).getByRole('button', { name: 'Approve and send with your passkey' }).click()
  await expect.poll(n, { timeout: 30_000 }).toBe(before + 1)
}
const rowCount = (): number => s.query<{ n: number }>(`SELECT (SELECT COUNT(*) FROM entries) + (SELECT COUNT(*) FROM actions) + (SELECT COUNT(*) FROM proposals) n`)[0]!.n

test('the household stress test: scenarios, a breakdown that equals the API, the owner\'s own, five widths, two themes, keyboard only', async ({ page }) => {
  test.setTimeout(300_000)
  await addAuthenticator(page)
  const errors: string[] = []
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${m.text()} ${m.location().url}`) })
  await page.goto(`${s.base}/`)
  const handle = `st${Date.now().toString(36)}`
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill('Stress Owner')
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  const [u] = s.query<{ id: string }>('SELECT id FROM users WHERE handle = ?', handle)
  await expect.poll(() => s.query<{ n: number }>(`SELECT COUNT(*) n FROM quotes WHERE instrument_id IN ('coindcx:BTCINR', 'coindcx:ETHINR')`)[0]!.n, { timeout: 20_000 }).toBeGreaterThan(1)
  await buy(page, u!.id, 'coindcx:BTCINR', '2000')
  await buy(page, u!.id, 'coindcx:ETHINR', '4000')

  // the entry from Grow's comparison tab and from the lab
  await page.goto(`${s.base}/holdings/lab`)
  await page.getByRole('link', { name: 'What if this happened?' }).click()
  await page.waitForURL(/\/holdings\/lab\/stress$/)
  await expect(page.getByRole('heading', { level: 1, name: /What if this happened\?/ })).toBeVisible()
  await expect(page.getByText('What-if sums from stated falls, not a forecast. Nothing here buys or sells.')).toBeVisible()
  const rowsBefore = rowCount()

  // every scenario is a choice in the picker; the one picked is answered in one panel, named by it
  const api = await page.evaluate(async () => (await fetch('/api/lab/stress')).json())
  // synthetic prices tick every few seconds: the screen is shown this very payload so its figures can be compared to the paisa
  await page.route('**/api/lab/stress', (route) => route.fulfill({ json: api }))
  await page.reload()
  expect(api.scenarios.map((x: { id: string }) => x.id)).toContain('all-at-once')
  const picker = page.getByRole('region', { name: 'Pick a scenario' })
  // the one select of the picker, labelled by its label (whose name also carries the option chosen)
  const scenario = picker.getByRole('combobox')
  await expect(scenario).toHaveAccessibleName(/^Scenario\b/)
  await expect(scenario.locator('option')).toHaveText(api.scenarios.map((x: { name: string }) => x.name))
  const result = (name: string) => page.getByRole('region', { name, exact: true })
  const crypto = api.scenarios.find((x: { id: string }) => x.id === 'crypto-50')
  expect(crypto.loss).toBeGreaterThan(0)
  expect(crypto.lines.reduce((a: number, l: { loss: number | null }) => a + (l.loss ?? 0), 0)).toBe(crypto.loss)
  expect(crypto.byClass.reduce((a: number, c: { loss: number }) => a + c.loss, 0)).toBe(crypto.loss)
  expect(crypto.before).toBe(api.before)
  // a scenario that touches nothing held says so; one that does gives the worst case against the floor
  const idle = api.scenarios.find((x: { id: string }) => x.id === 'gold-15')
  await scenario.selectOption(idle.id)
  await expect(result(idle.name).getByText('Nothing you hold is touched.')).toBeVisible()
  await scenario.selectOption(crypto.id)
  await expect(result(crypto.name).locator('.st-figs')).toContainText(/Worst case after.*(above|below) your floor of ₹/)
  await expect(page.getByRole('status').filter({ hasText: `${crypto.name}: net worth after` })).toHaveText(/Worst case .*, (above|below) your floor of ₹/)

  // its details, opened by keyboard: its sentence is the API's, the shock says it is an assumption, the tables carry the same figures
  const item = result(crypto.name)
  const sum = item.locator('details.st-more > summary', { hasText: 'The details: what is assumed, and every holding' })
  await sum.focus()
  await page.keyboard.press('Enter')
  await expect(item.locator('details.st-more')).toHaveAttribute('open', '')
  await expect(item.getByText(crypto.plain)).toBeVisible()
  await expect(item.getByText('An assumption, not a history', { exact: true })).toBeVisible()
  // the "for scale" sentence reads as language; the files it comes from are behind a disclosure
  await expect(item.getByText(/For scale: Bitcoin's worst 24-hour fall in the Covid crash was 46\.7% on CoinDCX and 50\.6% on Binance/)).toBeVisible()
  await expect(item.getByText(/stress_episodes\.csv/)).toBeHidden()
  await item.getByText('Where this figure comes from').first().click()
  await expect(item.getByText(/Built from figures derived from .*CoinDCX/)).toBeVisible()
  await expect(item.getByText(/stress_episodes\.csv/)).toBeVisible()
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    for (const [w, h] of [[1440, 900], [390, 844]] as const) {
      await page.setViewportSize({ width: w, height: h })
      if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await item.getByRole('heading', { name: 'What is assumed' }).locator('xpath=following-sibling::ul[1]').screenshot({ path: join(SHOTS, `stress-where-${scheme}-${w}.png`), animations: 'disabled' }) }
    }
  }
  await page.emulateMedia({ colorScheme: 'light' }); await page.setViewportSize({ width: 1440, height: 900 })
  await expect(item.getByRole('region', { name: 'Crypto falls 50%: by kind of holding' }).getByRole('row', { name: /^Everything/ })).toContainText(/₹/)
  await expect(item.getByRole('row', { name: /Bitcoin in rupees/ })).toBeVisible()
  await expect(item.getByText(/Free to use, before and after/)).toBeVisible()
  // what the sums leave out is one press away, under the result
  await page.locator('details.st-more > summary', { hasText: 'What the sums leave out, and how they are done' }).click()
  await expect(page.getByText(/test tokens are left out/)).toBeVisible()

  // R15-FA-20: the rate shock says which way its estimate errs
  await scenario.selectOption('rates-2')
  const rates = result('Interest rates rise 2 points')
  await rates.locator('details.st-more > summary').click()
  await expect(rates.getByText(/errs on the cautious side: it overstates the loss/)).toBeVisible()
  for (const [w, h] of [[1440, 900], [390, 844]] as const) {
    await page.setViewportSize({ width: w, height: h })
    if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await rates.screenshot({ path: join(SHOTS, `stress-rates-${w}.png`), animations: 'disabled' }) }
  }
  await page.setViewportSize({ width: 1440, height: 900 })

  // the owner's own scenario: a refused entry says why, an accepted one is worked out, picked and answered
  await picker.getByRole('button', { name: 'Your own…' }).click()
  await page.getByLabel('Paper crypto (%)').fill('abc')
  await expect(page.getByText('Use a number such as -25 or 10.5')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Work it out' })).toBeDisabled()
  await page.getByLabel('Paper crypto (%)').fill('-80')
  await page.getByRole('button', { name: 'Work it out' }).click()
  await expect(scenario.locator('option', { hasText: 'Your own scenario' })).toHaveCount(1)
  await expect(scenario).toHaveValue('custom')
  await expect(result('Your own scenario')).toBeVisible()
  const own = await page.evaluate(async () => (await fetch('/api/lab/stress?custom=crypto:-80')).json())
  const crypto80 = own.scenarios.find((x: { id: string }) => x.id === 'custom')
  expect(crypto80.loss).toBeGreaterThan(crypto.loss)
  expect((await page.evaluate(async () => (await fetch('/api/lab/stress?custom=crypto:-180')).status))).toBe(400)

  // five widths, both themes: axe, nothing sideways, the combined scenario picked and its details open
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    for (const [w, h] of [[1440, 900], [1024, 800], [768, 900], [390, 844], [320, 700]] as const) {
      await page.setViewportSize({ width: w, height: h })
      await page.goto(`${s.base}/holdings/lab/stress`)
      await expect(page.getByRole('heading', { level: 1, name: /What if this happened\?/ })).toBeVisible()
      await scenario.selectOption('all-at-once')
      const all = result('Everything at once')
      await expect(all).toBeVisible()
      await all.locator('details.st-more > summary').click()
      await expect(all.locator('.st-body')).toBeVisible()
      const sw = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }))
      expect(sw.sw, `${scheme} ${w}px: scrollWidth ${sw.sw} against ${sw.iw}`).toBeLessThanOrEqual(sw.iw)
      if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: join(SHOTS, `stress-${scheme}-${w}.png`), fullPage: true, animations: 'disabled' }) }
      const lay = await numbersAndEdges(page)
      expect(lay.rows, `${scheme} ${w}px: rows with several numbers`).toBeGreaterThan(2)
      expect(lay.misaligned, `${scheme} ${w}px: numbers right-aligned under their headings`).toEqual([])
      expect(lay.outside, `${scheme} ${w}px: nothing outside a scrolling table sticks out`).toEqual([])
      if (w >= 1024) expect(lay.minGap, `${scheme} ${w}px: gap between adjacent numbers`).toBeGreaterThanOrEqual(16)
      // from the top of the page, at rest: axe counts a target under the sticky app bar as obscured, which is where opening the
      // details scrolled the page to, not how it is laid out (escrow-paper.spec.ts accessible(); "Your own…" at 768 px, 11 Dec)
      await page.evaluate(() => window.scrollTo(0, 0))
      await settled(page)
      const r = await new AxeBuilder({ page: page as never }).include('main').withTags(AXE).analyze()
      expect(r.violations.map((v) => `${scheme} ${w}px ${v.id}: ${v.nodes.map((n) => `${n.target.join(' ')} ${n.html.slice(0, 160)}`).join(', ')}`)).toEqual([])
    }
  }

  // keyboard alone: Tab reaches the picker, then the result's details, which Enter opens and Enter closes
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`${s.base}/holdings/lab/stress`)
  await expect(scenario).toBeVisible()
  const focused = (l: ReturnType<Page['locator']>) => l.evaluate((el) => el === document.activeElement)
  for (let i = 0; i < 40 && !(await focused(scenario)); i++) await page.keyboard.press('Tab')
  expect(await focused(scenario)).toBe(true)
  const first = page.locator('section.st-res details.st-more > summary').first()
  for (let i = 0; i < 40 && !(await focused(first)); i++) await page.keyboard.press('Tab')
  expect(await focused(first)).toBe(true)
  await page.keyboard.press('Enter')
  expect(await first.evaluate((el) => (el.parentElement as HTMLDetailsElement).open)).toBe(true)
  await page.keyboard.press('Enter')
  expect(await first.evaluate((el) => (el.parentElement as HTMLDetailsElement).open)).toBe(false)

  // read-only: nothing was written by looking, and the page logged no error
  expect(rowCount()).toBe(rowsBefore)
  expect(errors.filter((e) => !/favicon|custom=crypto:-180/.test(e))).toEqual([])
})
