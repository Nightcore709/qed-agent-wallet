/**
 * R15 (UX-A): a card of the board is drawn where the plan puts it, and the document is in the order the plan gives (ui/board.ts
 * readingOrder), at 1440 and 1024 px. A card whose planned column and drawn position disagree fails here; so does a card that
 * a late arrival or a change of width leaves in the wrong place, or one taken from under the keyboard's focus.
 * Home is the board; the other eight (an instruction, Readiness, Notifications, Security, the wallet's four) are read with
 * `node scripts/r15-ux-a-boards.ts positions|compare|tab` on a seeded household.
 */
import { expect, type Page, test } from '../support/test.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { readingOrder } from '../../src/ui/board.ts'
import { fillHousehold } from '../support/household.ts' // R17 G-SETUP: every set-up field, typed

const unique = (p: string) => `${p}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
async function newOwner(page: Page): Promise<void> {
  const handle = unique('r15b')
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

interface Drawn { ord: number; plan: string | null; gridColumn: string; x: number; y: number; w: number; id: string }
const read = (page: Page): Promise<{ left: number; width: number; cards: Drawn[] }> => page.locator('.hm-grid').evaluate((b) => {
  const r = b.getBoundingClientRect()
  return { left: Math.round(r.left), width: Math.round(r.width), cards: Array.from(b.children).map((e, i) => { const q = e.getBoundingClientRect(); const h = e as HTMLElement; return { ord: Number(h.dataset.ord ?? i), plan: h.dataset.col ?? null, gridColumn: h.style.gridColumn, x: Math.round(q.left), y: Math.round(q.top + scrollY), w: Math.round(q.width), id: (e.querySelector('h1, h2, h3')?.textContent ?? '').trim().slice(0, 30) } }) }
})

/** The plan against the drawing, and the document against readingOrder. */
async function agrees(page: Page, w: number): Promise<void> {
  const { left, width, cards } = await read(page)
  const two = new Set(cards.map((c) => c.x)).size > 1
  const col = (c: Drawn): 1 | 2 | 'both' => (c.w > width * 0.9 ? 'both' : c.x <= left + 2 ? 1 : 2)
  for (const c of cards) {
    if (!two) { expect(col(c), `"${c.id}" on one column at ${w}`).toBe('both'); continue }
    if (c.plan === '1') expect(col(c), `"${c.id}" is planned in column 1 and drawn in ${col(c)} at ${w}`).toBe(1)
    if (c.plan === '2') expect(col(c), `"${c.id}" is planned in column 2 and drawn in ${col(c)} at ${w}`).toBe(2)
    if (c.plan === 'auto' && c.gridColumn) expect(col(c) === 'both' ? '1 / -1' : String(col(c)), `"${c.id}" took the column the plan gave it at ${w}`).toBe(c.gridColumn)
  }
  // the document is in the order the plan gives: importance order on one column; on two, readingOrder of the drawn columns
  const byOrd = [...cards].sort((a, b) => a.ord - b.ord)
  const want = two ? readingOrder(byOrd.map(col)).map((k) => byOrd[k]!.id) : byOrd.map((c) => c.id)
  expect(cards.map((c) => c.id), `the document order at ${w}`).toEqual(want)
  // nothing is drawn above a card of its own column that comes before it in the document
  const lastY: Record<string, number> = {}
  for (const c of cards) { const k = String(col(c)); if (k !== 'both' && lastY[k] !== undefined) expect(c.y, `"${c.id}" is above the card before it in column ${k} at ${w}`).toBeGreaterThanOrEqual(lastY[k]!); lastY[k] = c.y }
}

test('Home: every card is drawn in its planned column and the document is in planned reading order, at 1440 and 1024 px, once everything has arrived', async ({ page }) => {
  test.setTimeout(150_000)
  await addAuthenticator(page)
  await newOwner(page)
  for (const w of [1440, 1024]) {
    await page.setViewportSize({ width: w, height: 900 })
    await page.goto('/')
    await expect(page.locator('.hm-grid')).toBeVisible()
    await page.waitForLoadState('networkidle').catch(() => undefined)
    await page.waitForTimeout(1500) // the cards that arrive later (holdings by currency) are in
    await agrees(page, w)
  }
})

test('Home: a card that arrives late takes its place and focus stays where it was; a change of width never takes a card from under the focus', async ({ page }) => {
  test.setTimeout(150_000)
  await addAuthenticator(page)
  await newOwner(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  // a control in the card that has to move when the board goes to one column: the right-hand card, else the first control on the board
  await expect(page.locator('.hm-grid :is(a, button)').first()).toBeVisible()
  const first = (await page.locator('.hm-needs :is(a, button)').count()) ? page.locator('.hm-needs :is(a, button)').first() : page.locator('.hm-grid :is(a, button)').first()
  await first.focus()
  const mark = await first.evaluate((e) => { e.setAttribute('data-r15-focus', '1'); return e.textContent })
  await page.waitForLoadState('networkidle').catch(() => undefined)
  await page.waitForTimeout(2500)
  expect(await page.evaluate(() => document.activeElement?.getAttribute('data-r15-focus')), `focus moved off "${mark}" when a card arrived`).toBe('1')
  await agrees(page, 1440)
  // to one column and back with the focus inside a card that has to move: the focus stays; once it is let go the board is in order
  await page.setViewportSize({ width: 1024, height: 900 })
  await page.waitForTimeout(800)
  expect(await page.evaluate(() => document.activeElement?.getAttribute('data-r15-focus'))).toBe('1')
  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  await page.setViewportSize({ width: 1100, height: 900 })
  await page.setViewportSize({ width: 1024, height: 900 })
  await page.waitForTimeout(800)
  await agrees(page, 1024)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.waitForTimeout(800)
  await agrees(page, 1440)
})
