/**
 * R15 (UX-A, QA walk D4): the order Tab visits Home follows the order a sighted person reads it (WCAG 2.4.3 Focus Order):
 * on two columns the left column top to bottom, then the right column; on one column top to bottom. The board puts the
 * document in that order itself (ui/kit.tsx useMasonry); no tabindex above zero is used anywhere on the page.
 */
import { expect, type Page, test } from '../support/test.ts'
import { addAuthenticator } from '../support/passkey.ts'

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
  await page.getByRole('button', { name: 'Open the household' }).click()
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

test('Save: the first row is read figure, what it allows for, then what it pays for on two columns, and figure, what it pays for, what it allows for on one', async ({ page }) => {
  test.setTimeout(120_000)
  await addAuthenticator(page)
  await newOwner(page)
  for (const [w, order] of [[1440, ['reserve', 'plan', 'dues']], [1024, ['reserve', 'plan', 'dues']], [390, ['reserve', 'dues', 'plan']]] as const) {
    await page.setViewportSize({ width: w, height: 900 })
    await page.goto('/save')
    await expect(page.locator('.sv-top > [data-ro]')).toHaveCount(3)
    await expect.poll(() => page.locator('.sv-top > [data-ro]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.ro)), { message: `the document order of Save's first row at ${w}` }).toEqual(order)
  }
})
