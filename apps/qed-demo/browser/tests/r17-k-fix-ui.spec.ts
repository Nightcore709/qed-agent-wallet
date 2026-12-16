/**
 * R17 K-FIX-UI: the final walk of H18 (QA-H18, 16 Dec 02:17 IST), its Minors drawn in the browser, inside the example household.
 *
 *   F2  at 375 px the pinned "This payment … Review" bar of a refused amount says it cannot be paid, never ₹0.00
 *   F3  the note on a bill no longer due stands inside the panel, its words on the heading's edge (it sat on the panel's top border)
 *   F5  a tab whose example ended in another tab goes to the page that says so when it is looked at again, with nothing pressed
 *   F7  at 375 px each holding card says its gain or loss without being opened, and a rupee share never speaks of dollars
 */
import { expect, type Page, test } from '../support/test.ts'
import { force } from '../support/stack.ts'

const allowExamples = (): void => { force("DELETE FROM rate_limits WHERE key >= 'example:' AND key < 'example;'") }
/** End this context's example as a visitor would ("End it" is refused while its first payments are on their way: asked again for up to 30 s). */
const endExample = (page: Page) => page.evaluate(async () => {
  for (let i = 0; i < 30; i++) {
    const s = await (await fetch('/api/session', { headers: { 'x-qed-client': 'web' } })).json() as { example?: unknown; csrf?: string }
    if (!s.example || !s.csrf) return true
    const r = await fetch('/api/auth/example/end', { method: 'POST', headers: { 'content-type': 'application/json', 'x-qed-client': 'web', 'x-qed-csrf': s.csrf }, body: '{}' })
    if (r.ok) return true
    await new Promise((done) => setTimeout(done, 1000))
  }
  return false
})
test.afterEach(async ({ page }) => { await endExample(page).catch(() => undefined) })
async function openExample(page: Page): Promise<void> {
  allowExamples()
  await page.goto('/')
  await page.getByRole('button', { name: 'Try QED with an example household' }).first().click()
  await expect(page.locator('[data-example="banner"]')).toBeVisible({ timeout: 30_000 })
  await page.locator('main h1').first().waitFor({ timeout: 15_000 })
}

test('F2 and F3: Spend: the note on a bill no longer due sits inside the panel; a refused amount\'s bar says it cannot be paid', async ({ page }) => {
  await openExample(page)
  for (const width of [375, 1440]) {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 900 })
    await page.goto('/pay?bill=no-such-bill')
    const note = page.locator('.pay-journey > .pay-asked-bill')
    await expect(note).toHaveText('That bill is no longer on record.')
    const m = await note.evaluate((n) => {
      // the words' own box (a Range over them), not the note's, whose padding is what puts them inside the panel
      const words = (el: Element) => { const g = document.createRange(); g.selectNodeContents(el); return g.getBoundingClientRect() }
      const panel = n.parentElement!.getBoundingClientRect(), r = words(n), h = words(document.getElementById('pay-h')!)
      return { top: r.top - panel.top, left: r.left - panel.left, edge: r.left - h.left }
    })
    expect(m.top, `${width}: the note's top is inside the panel`).toBeGreaterThanOrEqual(12)
    expect(m.left, `${width}: the note's left is inside the panel`).toBeGreaterThanOrEqual(12)
    expect(Math.abs(m.edge), `${width}: the note's words start on the heading's edge`).toBeLessThanOrEqual(1)
  }
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/pay')
  await page.locator('label.pay-rcpt').first().click()
  await page.getByLabel('How much').fill('5000000')
  await expect(page.locator('#pay-amount .pay-err')).toBeVisible()
  await expect(page.locator('.pay-strip')).toHaveAttribute('data-away', 'true')
  await expect(page.locator('.pay-strip-fig')).toHaveText('Cannot be paid')
  await expect(page.locator('.pay-strip')).not.toContainText('₹0.00')
  await page.getByLabel('How much').fill('500')
  await expect(page.locator('.pay-strip-fig')).toHaveText('₹500.00')
})

test('F5: a tab whose example ended in another tab goes to the page that says so when it is looked at again', async ({ page, context }) => {
  await openExample(page)
  await page.goto('/save')
  await page.locator('main h1').first().waitFor()
  const other = await context.newPage()
  await other.goto('/')
  expect(await endExample(other)).toBe(true)
  await other.close()
  // nothing is pressed: the first tab is only looked at again
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(page).toHaveURL(/\/\?ended=example$/, { timeout: 10_000 })
})

test('F7: at 375 px each holding card says its gain or loss unopened; a rupee share never speaks of dollars', async ({ page }) => {
  await openExample(page)
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/holdings')
  const cards = page.locator('.gr-cards > .gr-card')
  await cards.first().waitFor({ timeout: 30_000 })
  const n = await cards.count()
  expect(n).toBeGreaterThan(0)
  for (let i = 0; i < n; i++) {
    const card = cards.nth(i)
    expect(await card.locator('details.gr-card-more').evaluate((d) => (d as HTMLDetailsElement).open)).toBe(false)
    const since = (await card.locator('.gr-card-facts > div').filter({ hasText: 'Since bought' }).locator('dd').textContent())?.trim() ?? ''
    if (/^[+−]?₹/.test(since) || since.startsWith('₹')) {
      await expect(card.locator('.gr-card-gain')).toBeVisible()
      await expect(card.locator('.gr-card-gain')).toHaveText(/ since bought$/)
      expect(since.startsWith((await card.locator('.gr-card-gain').innerText()).replace(/ since bought$/, ''))).toBe(true)
    }
  }
  expect(await page.locator('main').evaluate((m) => m.textContent ?? '')).not.toMatch(/on the dollars still invested/)
})
