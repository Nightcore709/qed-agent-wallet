/**
 * R17 J-POLISH (rounds-15dec-j, RISK-237): the small items the judge's walk DELTA-I left, each as a person meets it.
 *  - An own household's Home opens at its top after set-up: Home takes the set-up form's place at the same address, and it kept the
 *    form's scroll (2,289 px down at 375 px).
 *  - The account's name and handle are whole in the top bar at 1440 px ("@own.household.6968" was cut to 100 px).
 *  - The hold button's label reads at AA the moment the button becomes active, in both themes: its gradient appeared at once while its
 *    label faded from the inactive grey for 140 ms (1.3:1, "Hold to sign and put in force" at 375 px dark).
 *  - The goal preview says what its worst-case figure is and why a goal leaves it as it is.
 *  - Set-up's "Use the example figures" puts in the example household's own figures, its fixed deposit included: a household opened from
 *    them was worth -₹16,20,000 while the one-tap example, the same household with ₹18,00,000 in a fixed deposit, is worth ₹1,80,000.
 * At 375 and 1440 px, light and dark, with screenshots kept for reading.
 */
import { randomBytes } from 'node:crypto'
import { expect, type Page, test } from '../support/test.ts'
import { allowSignups, force } from '../support/stack.ts'
import { overflowPx } from '../support/overflow.ts'
import { useQedSuggestions } from '../support/compose.ts'

const allowExamples = (): void => { force("DELETE FROM rate_limits WHERE key >= 'example:' AND key < 'example;'") }
const shot = async (page: Page, name: string): Promise<void> => { await page.screenshot({ path: test.info().outputPath(`${name}.png`), animations: 'disabled' }) }

async function ownAccount(page: Page): Promise<void> {
  allowSignups()
  await page.goto('/')
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByLabel('Name to sign with').fill('Own Household')
  await page.getByLabel('Email', { exact: true }).fill(`own${Date.now().toString(36)}${randomBytes(2).toString('hex')}@example.in`)
  await page.getByLabel('Password', { exact: true }).fill(`${randomBytes(9).toString('base64url')} phrase`) // made here, never kept
  await page.getByRole('button', { name: 'Create account', exact: true }).click()
  await page.getByRole('button', { name: 'Not now' }).click()
  await expect(page.getByRole('heading', { name: 'Open your paper household' })).toBeVisible()
}

for (const width of [375, 1440]) {
  test(`an own household's Home opens at its top after set-up, its handle whole, at ${width} px`, async ({ page }) => {
    test.setTimeout(120_000)
    await page.setViewportSize({ width, height: width > 700 ? 900 : 812 })
    await ownAccount(page)
    await page.getByLabel('Home currency').selectOption('INR')
    await page.getByRole('button', { name: 'Use the example figures' }).click()
    const open = page.getByRole('button', { name: 'Open the household' })
    await open.scrollIntoViewIfNeeded()
    if (width === 375) expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(1000) // the form is long on a phone
    await open.click()
    const h1 = page.getByRole('heading', { level: 1, name: /Here is your money/ })
    await expect(h1).toBeVisible()
    await expect(page.getByText('Free to use').first()).toBeVisible()
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
    await expect(h1).toBeInViewport()
    // the example figures are the example household's, its fixed deposit included: worth more than it owes, as the one-tap example is
    await expect(page.getByRole('list', { name: 'Your bank, net worth and investments' }).locator('li', { hasText: 'Net worth' }).locator('b')).toHaveText('₹1,80,000.00')
    expect(await overflowPx(page)).toBe(0)
    if (width === 1440) {
      // the name and the handle are each whole: nothing in the account's button is cut
      const cut = await page.locator('.account-who > *').evaluateAll((els) => els.map((e) => ({ text: e.textContent, cut: e.scrollWidth > e.clientWidth })))
      expect(cut.map((c) => c.text)).toEqual(['Own Household', expect.stringMatching(/^@own\.household/)])
      expect(cut.filter((c) => c.cut)).toEqual([])
      const bell = await page.locator('.topbar .bell').boundingBox()
      expect(bell!.width).toBeGreaterThanOrEqual(44) // the bell keeps its 44 px target beside the longer account
    }
    for (const scheme of ['light', 'dark'] as const) { await page.emulateMedia({ colorScheme: scheme }); await shot(page, `own-home-${width}-${scheme}`) }
  })
}

/** The contrast of a button's label against the lighter and the darker end of its fill, the moment it is made active again. */
async function labelContrastAsItBecomesActive(page: Page): Promise<{ color: string; ratio: number }> {
  return page.locator('button.hold').evaluate((el: HTMLButtonElement) => {
    const cv = document.createElement('canvas'); cv.width = cv.height = 1
    const x = cv.getContext('2d')!
    const rgb = (c: string): number[] => { x.clearRect(0, 0, 1, 1); x.fillStyle = '#f0f'; x.fillStyle = c; x.fillRect(0, 0, 1, 1); return [...x.getImageData(0, 0, 1, 1).data].slice(0, 3) }
    const lum = (v: number[]): number => { const f = (u: number): number => { const s = u / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }; return 0.2126 * f(v[0]!) + 0.7152 * f(v[1]!) + 0.0722 * f(v[2]!) }
    const ratio = (a: number[], b: number[]): number => { const [hi, lo] = [lum(a), lum(b)].sort((p, q) => q - p); return (hi! + 0.05) / (lo! + 0.05) }
    el.disabled = true; void getComputedStyle(el).color
    el.disabled = false
    const cs = getComputedStyle(el)
    const stops = cs.backgroundImage.match(/(?:oklab|oklch|lab|lch|rgba?|color)\([^)]*\)/g) ?? [cs.backgroundColor]
    const label = rgb(cs.color)
    return { color: cs.color, ratio: Math.min(...stops.map((s) => ratio(label, rgb(s)))) }
  })
}

/** Ends the example, as every journey that opens one does: three may be open from one address at once (server/example-account.ts). */
async function endExample(page: Page): Promise<void> {
  await page.goto('/')
  await page.getByRole('button', { name: 'End the example' }).click()
  await page.getByRole('button', { name: 'End it', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Try QED with an example household' })).toBeVisible()
}

/** The example's own new goal, previewed with QED's suggestions, at 375 px. */
async function exampleGoal(page: Page): Promise<void> {
  allowExamples()
  await page.setViewportSize({ width: 375, height: 780 })
  await page.goto('/')
  await page.getByRole('button', { name: 'Try QED with an example household' }).click()
  await expect(page.getByRole('heading', { level: 1, name: /Here is your money/ })).toBeVisible()
  await page.goto('/save/auto/new?kind=goal')
  const today = new Date(Date.now() + 19_800_000)
  const by = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 8, 0)).toISOString().slice(0, 10)
  await page.getByLabel('What it is for').fill('New laptop')
  await page.getByLabel('How much').fill('90000')
  await page.getByLabel('By', { exact: true }).fill(by)
  await useQedSuggestions(page)
}

test('the example\'s new goal: the preview says what its worst-case figure is and why a goal leaves it as it is', async ({ page }) => {
  test.setTimeout(120_000)
  await exampleGoal(page)
  const worst = page.locator('aside.pr-cw-live .pr-cw-worst-line')
  // R17 J-WORDS: a goal never changes the worst case, so the line says so in words, with no figure (amending a signed goal was 327 words
  // in view, past the R16 word goal of 300); the definition, with what it subtracts (J-FIX-D: the card, what falls due in 30 days and the
  // orders waiting, not the loans), stays under "All figures"
  await expect(worst).toHaveText('A goal does not change your worst case: its money stays yours.')
  await page.getByText('All figures, the document and what happens next').click()
  await expect(page.locator('.cw-all-fold .cw-follows')).toContainText('The worst case is all you have if prices fall to your limits, less what you owe on your card, what falls due in the next 30 days and any order waiting to fill.')
  await worst.scrollIntoViewIfNeeded()
  for (const scheme of ['light', 'dark'] as const) { await page.emulateMedia({ colorScheme: scheme }); await shot(page, `goal-preview-375-${scheme}`) }
  await endExample(page)
})

test('the hold button\'s label reads at AA the moment it becomes active, light and dark, at 375 and 1440 px', async ({ page }) => {
  test.setTimeout(120_000)
  await exampleGoal(page)
  await page.getByRole('button', { name: 'Review and sign' }).click()
  const sign = page.getByRole('dialog', { name: 'Sign this instruction' })
  await expect(sign.getByRole('button', { name: 'Hold to sign and put in force' })).toBeEnabled()
  for (const width of [375, 1440]) {
    await page.setViewportSize({ width, height: width > 700 ? 900 : 780 })
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme })
      const c = await labelContrastAsItBecomesActive(page)
      expect(c.ratio, `${width} ${scheme}: ${c.color}`).toBeGreaterThanOrEqual(4.5)
      await shot(page, `sign-${width}-${scheme}`)
    }
  }
  await sign.getByRole('button', { name: 'Not now' }).click()
  await endExample(page)
})
