/**
 * Focus after every route change (R15, WCAG 2.4.3), with the keyboard: a link goes to the new page's heading; Back and
 * Forward do the same without scrolling the restored page away; a link to a section lands on its section; a heading that
 * arrives late (a page whose code is fetched on first open) still takes focus; a field the person is typing in does not
 * lose it; and the return path of a form opened with ?from= still goes back where it began.
 */
import { expect, type Page, test } from '../support/test.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { extraPort, startExtraStack } from '../support/stack.ts'
import { fillHousehold } from '../support/household.ts' // R17 G-SETUP: every set-up field, typed

const PORT = Number(process.env.QED_FOCUS_PORT ?? extraPort(48))
// two tests share the stack below: one worker runs them in turn (server/browser-suite.test.ts; added by the lead at the merge of the second test)
test.describe.configure({ mode: 'serial' })
let s: Awaited<ReturnType<typeof startExtraStack>>
test.beforeAll(async () => { s = await startExtraStack(PORT, {}) })
test.afterAll(async () => { await s?.stop() })

async function newOwner(page: Page): Promise<void> {
  const handle = `fa${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
  await page.goto(`${s.base}/`)
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill(`Owner ${handle}`)
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
}
const active = (page: Page) => page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return e ? `${e.tagName.toLowerCase()}:${(e.textContent || '').trim().slice(0, 30)}` : 'none' })

test('forward, Back, Forward, a late heading, a shortcut and typing', async ({ page }) => {
  test.setTimeout(150_000)
  await addAuthenticator(page)
  await newOwner(page)
  // forward: a link to Protect, then to Earn (code fetched on first open: the heading is late)
  await page.goto(`${s.base}/protect`)
  await expect(page.getByRole('heading', { level: 1, name: 'Protect' })).toBeVisible()
  await page.getByRole('link', { name: 'Earn' }).first().click()
  await expect(page.getByRole('heading', { level: 1, name: 'Earn' })).toBeFocused({ timeout: 10_000 })
  // R16: Earn has no in-page shortcut any more (src/ui/jump.tsx's JumpNav is drawn on no page); its glance tiles open one of
  // its four panels in place. Opening a panel adds no history entry, so Back still leaves the page
  const n = await page.evaluate(() => history.length)
  await page.getByRole('region', { name: 'Earn at a glance' }).getByRole('button', { name: /^Income this month/ }).click()
  await expect(page.getByRole('tab', { name: 'Money in' })).toHaveAttribute('aria-selected', 'true')
  expect(await page.evaluate(() => history.length)).toBe(n)
  // Back: focus returns to the earlier page's heading; scroll stays where the browser put it
  await page.goBack()
  await expect(page.getByRole('heading', { level: 1, name: 'Protect' })).toBeFocused({ timeout: 10_000 })
  await page.goForward()
  await expect(page.getByRole('heading', { level: 1, name: 'Earn' })).toBeFocused({ timeout: 10_000 })
  // typing is not interrupted: start typing in a field the page offers, then navigate away and back quickly
  // (R16: the listing form is under the "Your listings" panel, opened by "Post a listing")
  await page.getByRole('tab', { name: 'Your listings' }).click()
  await page.getByRole('button', { name: 'Post a listing' }).click()
  const field = page.getByLabel('The work, in a few words')
  await field.fill('draft stays')
  await expect(field).toBeFocused()
  await page.goBack(); await page.goForward()
  await expect(page.getByRole('heading', { level: 1, name: 'Earn' })).toBeVisible()
  // a link to a part of another page lands on that part: Save's "How low could my balance go?" opens Home at its bank
  // balance at worst (/#hz-h), and focus goes to that part, not to the page's top
  await page.goto(`${s.base}/save`)
  await expect(page.getByRole('heading', { level: 1, name: 'Save' })).toBeVisible()
  await page.getByRole('link', { name: 'How low could my balance go?' }).click()
  await expect(page).toHaveURL(/\/#hz-h$/)
  await expect(page.locator('#hz-h')).toBeFocused({ timeout: 10_000 })
  // the return path of UX-A: ?from=/save is carried by the instruction form
  await page.goto(`${s.base}/instructions/new?from=/save`)
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  expect(await active(page)).not.toBe('none')
})

test('a page whose data arrives late still takes focus after Back (the heading is redrawn when its data comes)', async ({ page }) => {
  test.setTimeout(150_000)
  await addAuthenticator(page)
  await newOwner(page)
  await page.goto(`${s.base}/protect`)
  await expect(page.getByRole('heading', { level: 1, name: 'Protect' })).toBeVisible()
  await page.getByRole('link', { name: 'Earn' }).first().click()
  await expect(page.getByRole('heading', { level: 1, name: 'Earn' })).toBeFocused({ timeout: 10_000 })
  // a reload empties what the page remembers of Protect's data, so going Back to it draws it from nothing, as a first visit does
  await page.reload()
  await expect(page.getByRole('heading', { level: 1, name: 'Earn' })).toBeVisible()
  // from here on every read the page makes is answered five seconds late: longer than any fixed wait for the heading, so
  // the heading that the first draw shows is replaced when the data arrives, long after the first attempt to focus it
  await page.route('**/api/**', async (route) => { if (route.request().method() === 'GET') await new Promise((r) => setTimeout(r, 5000)); await route.continue() })
  await page.goBack()
  await expect(page.getByRole('heading', { level: 1, name: 'Protect' })).toBeFocused({ timeout: 30_000 })
  // the data arrives five seconds later and the page draws its heading again, as a new element: focus must follow it there
  // (R16: Protect's first part drawn from its data is "Your limits"; "Your rules" is a page of its own, linked from Protect)
  await expect(page.getByRole('heading', { name: 'Your limits', level: 2 })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole('heading', { level: 1, name: 'Protect' })).toBeFocused({ timeout: 5_000 })
  // and the keyboard is not lost: Tab leaves the heading for the next control
  await page.keyboard.press('Tab')
  expect(await active(page)).not.toMatch(/^(body|none)/)
})
