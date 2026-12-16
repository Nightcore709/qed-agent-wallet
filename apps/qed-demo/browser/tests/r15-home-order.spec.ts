/**
 * R15 (UX-A, QA walk D4): the order Tab visits Home follows the order a sighted person reads it (WCAG 2.4.3 Focus Order):
 * on two columns the left column top to bottom, then the right column; on one column top to bottom. The board puts the
 * document in that order itself (ui/kit.tsx useMasonry); no tabindex above zero is used anywhere on the page.
 */
import { expect, type Page, test } from '../support/test.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { fillHousehold } from '../support/household.ts' // R17 G-SETUP: every set-up field, typed

const unique = (p: string) => `${p}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
async function newOwner(page: Page): Promise<void> {
  const handle = unique('r15o')
  await page.goto('/')
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill(`Owner ${handle}`)
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
}

/** Tab through the page's own controls; for each stop: which column of the board it is in, and where it is on the page. */
async function walk(page: Page): Promise<{ col: 'L' | 'R' | 'W'; y: number; name: string }[]> {
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); window.scrollTo(0, 0) })
  const stops: { col: 'L' | 'R' | 'W'; y: number; name: string }[] = []
  for (let i = 0; i < 200; i++) {
    await page.keyboard.press('Tab')
    const s = await page.evaluate(() => {
      const e = document.activeElement as HTMLElement | null
      if (!e || e === document.body) return null
      if (e.closest('.topbar, .dock')) return 'skip' as const
      const r = e.getBoundingClientRect()
      const card = e.closest('.hm-grid > *') as HTMLElement | null
      const wide = card ? card.getBoundingClientRect().width > innerWidth * 0.6 : true
      // the column is the card's, not the control's: a link at the right edge of a wide left card is still in the left column
      const col = !card || innerWidth < 900 || wide ? 'W' : card.getBoundingClientRect().left - (card.parentElement as HTMLElement).getBoundingClientRect().left < 40 ? 'L' : 'R'
      return { col, y: Math.round(r.top + scrollY), name: `${e.tagName.toLowerCase()} ${(e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 30)}` }
    })
    if (s === null) break
    if (s !== 'skip') stops.push(s as { col: 'L' | 'R' | 'W'; y: number; name: string })
  }
  return stops
}

test('Home: Tab follows the reading order at 1440, 1024 and 390 px, and no tabindex is above zero', async ({ page }) => {
  test.setTimeout(180_000)
  await addAuthenticator(page)
  await newOwner(page)
  for (const w of [1440, 1024, 390]) {
    await page.setViewportSize({ width: w, height: w < 600 ? 844 : 900 })
    await page.goto('/')
    await expect(page.locator('.hm-grid')).toBeVisible()
    await page.waitForLoadState('networkidle').catch(() => undefined)
    await page.waitForTimeout(1200)
    expect(await page.locator('[tabindex]:not([tabindex="0"]):not([tabindex^="-"])').count(), 'a tabindex above zero').toBe(0)
    const stops = await walk(page)
    expect(stops.length, `stops at ${w}`).toBeGreaterThan(8)
    // the board's cards in the document are in reading order: on one column, by position down the page; on two, left column then right
    const cards = await page.locator('.hm-grid > *').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top + scrollY), w: Math.round(r.width) } }))
    const two = new Set(cards.map((c) => c.x)).size > 1
    if (!two) for (let i = 1; i < cards.length; i++) expect(cards[i]!.y, `card ${i} is not above card ${i - 1} at ${w}`).toBeGreaterThanOrEqual(cards[i - 1]!.y)
    let col: 'L' | 'R' | null = null
    const y: Record<string, number> = {}
    for (const s of stops) {
      if (s.col === 'W') continue
      expect(col === 'R' && s.col === 'L', `Tab goes from the right column back to the left at ${w}: ${s.name}`).toBe(false)
      if (y[s.col] !== undefined) expect(s.y, `Tab goes up in the ${s.col} column at ${w}: ${s.name}`).toBeGreaterThanOrEqual(y[s.col]! - 24)
      y[s.col] = s.y
      col = s.col
    }
  }
})

// R16 made Save a savings product: its first row is two panels, "Saved and set aside" then "Deposits and set aside", side by
// side from 960 px and one above the other below (src/styles/screens/save.css .sv-top). The document order is the order drawn,
// so Tab reads them as a sighted person does, with no reordering (the R15 row of three tiles, reordered by data-ro, is gone).
test('Save: the first row is read in the order it is drawn, "Saved and set aside" then "Deposits and set aside", on two columns and on one', async ({ page }) => {
  test.setTimeout(120_000)
  await addAuthenticator(page)
  await newOwner(page)
  for (const [w, columns] of [[1440, 2], [1024, 2], [390, 1]] as const) {
    await page.setViewportSize({ width: w, height: 900 })
    await page.goto('/save')
    const row = page.locator('.sv-top > section')
    await expect(row).toHaveCount(2)
    await expect(row.nth(0).getByRole('heading', { level: 2 })).toHaveText('Saved and set aside')
    await expect(row.nth(1).getByRole('heading', { level: 2 })).toHaveText('Deposits and set aside')
    const [a, b] = await row.evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom } }))
    if (columns === 2) {
      expect(Math.abs(b!.top - a!.top), `the two panels share a line at ${w}`).toBeLessThanOrEqual(2)
      expect(b!.left, `the second panel is to the right of the first at ${w}`).toBeGreaterThanOrEqual(a!.right - 1)
    } else expect(b!.top, `the second panel is under the first at ${w}`).toBeGreaterThanOrEqual(a!.bottom - 1)
    expect(await page.locator('[tabindex]:not([tabindex="0"]):not([tabindex^="-"])').count(), `a tabindex above zero at ${w}`).toBe(0)
  }
})
