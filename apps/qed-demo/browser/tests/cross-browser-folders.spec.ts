/**
 * Activity's folders, by keyboard, in Chrome, Firefox and WebKit (R15 UX-B; QA walk D11 and the step-back finding): each folder
 * button takes focus with Tab, shows a focus indicator (WCAG 2.4.7), opens with Enter, and a focused folder is never wholly under
 * the dock; and a person tabbing through the whole page meets the folders one at a time in the order they are drawn (the shared
 * keyboard walk: a step from the foot of one folder to the head of the next is not "another column"). A new household's folders
 * are empty ("none yet"), the case the walk named beside the populated one. A password account, so no passkey is needed.
 */
import { randomBytes } from 'node:crypto'
import { expect, type Page, test } from '../support/test.ts'
import { allowSignups } from '../support/stack.ts'
import { walkPage } from '../support/keys.ts'
import { fillHousehold } from '../support/household.ts' // R17 G-SETUP: every set-up field, typed

// the two widths below share one stack: one worker runs them in turn (server/browser-suite.test.ts; checkpoint 13: the second worker met a stopped stack)
test.describe.configure({ mode: 'serial' })

const unique = (p: string) => `${p}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
async function account(page: Page): Promise<void> {
  allowSignups()
  const handle = unique('af'), password = `${randomBytes(9).toString('base64url')} phrase`
  await page.goto('/')
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByText('Choose your handle (optional)').click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill('Folder Tester')
  await page.getByLabel('Email', { exact: true }).fill(`${handle}@example.in`)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Create account', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Faster, more secure access' })).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Not now' }).click()
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
}

for (const width of [1440, 390]) {
  test(`every folder shows a focus ring, opens with Enter, and is met in drawn order at ${width} px`, async ({ page }) => {
    test.setTimeout(150_000)
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    await account(page)
    await page.goto('/activity?view=folders') // R15: Activity opens on its ledger; the folders are under Records, or this address
    const folders = page.locator('.fold-hit')
    await expect(folders.first()).toBeVisible({ timeout: 30_000 })
    const n = await folders.count()
    expect(n).toBeGreaterThanOrEqual(3)
    await page.keyboard.press('Tab') // the last input was the keyboard, so a control focused next shows :focus-visible
    for (let i = 0; i < n; i++) {
      await folders.nth(i).focus()
      await expect(folders.nth(i)).toBeFocused()
      expect(await folders.nth(i).evaluate((e) => e.matches(':focus-visible')), `folder ${i} matches :focus-visible`).toBe(true)
      const ring = await folders.nth(i).evaluate((e) => { const c = getComputedStyle(e); return { style: c.outlineStyle, width: parseFloat(c.outlineWidth) } })
      expect(ring.style, `folder ${i} has an outline when focused by keyboard`).not.toBe('none')
      expect(ring.width).toBeGreaterThanOrEqual(2)
      const hidden = await folders.nth(i).evaluate((e) => { const r = e.getBoundingClientRect(); const d = document.querySelector('.dock')?.getBoundingClientRect(); return !!d && r.top >= d.top && r.bottom <= d.bottom })
      expect(hidden, `folder ${i} is not wholly under the dock`).toBe(false)
      await page.keyboard.press('Enter')
      await expect(folders.nth(i)).toHaveAttribute('aria-expanded', 'true')
      await page.keyboard.press('Escape')
    }
    // the whole page by Tab: folders in drawn order, each folder's own controls together
    await page.goto('/activity?view=folders')
    await expect(folders.first()).toBeVisible()
    const stops = await walkPage(page)
    const names = stops.map((s) => s.name)
    // a folder's stop reads its name and its state together ("ReceiptsNone yet"): the character after the name tells it from a tab of the same name
    const idx = (re: RegExp) => names.findIndex((x) => re.test(x))
    expect(idx(/^Receipts./), 'Receipts comes before Proof').toBeLessThan(idx(/^Proof./))
    expect(idx(/^Proof./), 'Proof comes before Instructions').toBeLessThan(idx(/^Instructions./))
  })
}
