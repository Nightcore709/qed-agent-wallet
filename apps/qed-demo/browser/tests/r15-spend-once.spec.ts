/**
 * R15 final (SPEND-FIX): the four defects an independent walk found on Spend, held in Chrome.
 *
 * 1. Currency units. India's rails (UPI, IMPS, NEFT, RTGS) and their limits are facts about rupee payments: a rupee household
 *    reads them with the limits in rupees; a US dollar household reads none of them and no limit, only what the paper rail
 *    does for it (one bank transfer, within seconds, on paper).
 * 2. The kind of payment is chosen once, on the tiles ("What do you want to do?"): the "To" step lists what that kind can
 *    pay and asks nothing again, the shortcuts under the head name no kind of payment, and the stepper says "Send by" as
 *    the step does.
 * 3. The paper rail's test addresses are practice tooling: one closed disclosure at the foot of the page, not in the form.
 * 4. At 390 and 320 px the tiles and the shortcuts wrap: nothing scrolls sideways, in the page or inside it.
 *
 *   npm run build && QED_BROWSER_PORT=9800 npx playwright test -c browser/playwright.config.ts r15-spend-once.spec --project=chrome --workers=1
 */
import { expect, type Page, test } from '../support/test.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { addPayeeOnSpend } from '../support/payee.ts'
import { openHouseholdIn } from '../support/household.ts'
import { query } from '../support/stack.ts'

const unique = (p: string) => `${p}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
async function signUp(page: Page, handle: string): Promise<void> {
  await page.goto('/')
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill(`Owner ${handle}`)
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
}
/** How far a box's content runs past its own width: 0 when nothing scrolls sideways inside it. */
const scrollsBy = (page: Page, selector: string): Promise<number> => page.locator(selector).evaluate((e) => e.scrollWidth - e.clientWidth)
const INDIA_RAILS = /\b(UPI|IMPS|NEFT|RTGS)\b/

test('a rupee household: the kind is chosen once on the tiles, India\'s rails carry rupee limits, practice payees are at the foot, and a phone has no sideways scroll', async ({ page }) => {
  test.setTimeout(180_000)
  await addAuthenticator(page)
  await signUp(page, unique('spo'))
  await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  await page.goto('/pay')

  // 2. one chooser: the tiles; the "To" step has no second choice of kind, the shortcuts name no kind, the stepper says "Send by"
  const kinds = page.getByRole('group', { name: 'What do you want to do?' })
  for (const name of ['Pay someone', 'Pay a bill', 'Repay a debt', 'Move to my account', 'Pay on the chain']) await expect(kinds.getByRole('button', { name })).toBeVisible()
  await expect(kinds.getByRole('link', { name: 'Pay abroad' })).toBeVisible()
  await expect(kinds.getByRole('button', { name: 'Pay someone' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('group', { name: 'Paying' })).toHaveCount(0)
  await expect(page.locator('#pay-to').getByRole('button', { name: /^(A payee|A bill on record|Your own account)/ })).toHaveCount(0)
  const shortcuts = page.getByRole('navigation', { name: 'Parts of this page' })
  await expect(shortcuts.getByRole('link')).toHaveText(['Bills', 'Subscriptions'])
  await expect(page.locator('.pay-jump')).toContainText('Also on this page')
  const stepper = page.getByRole('list', { name: 'Where you are' })
  await expect(stepper.getByRole('listitem')).toHaveText([/From$/, /To$/, /How much$/, /Send by$/, /Review$/])
  await expect(page.locator('#pay-route').getByRole('heading', { name: 'Send by' })).toBeVisible()

  // the "To" step follows the tile: debts under "Repay a debt", the deposit under "Move to my account", bills under "Pay a bill"
  const to = page.getByRole('radiogroup', { name: 'To' })
  await kinds.getByRole('button', { name: 'Repay a debt' }).click()
  await expect(to.getByRole('radio')).toHaveCount(3)
  for (const name of ['My credit card', 'My personal loan', 'My home loan']) await expect(to.getByRole('radio', { name })).toBeVisible()
  await expect(to.getByRole('radio', { name: 'My credit card' })).toBeChecked()
  await kinds.getByRole('button', { name: 'Move to my account' }).click()
  await expect(to.getByRole('radio')).toHaveCount(1)
  await expect(to.getByRole('radio', { name: 'A fixed deposit' })).toBeChecked()
  await expect(kinds.getByRole('button', { name: 'Move to my account' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('#pay-route')).toContainText('Inside your bank')
  await kinds.getByRole('button', { name: 'Pay a bill' }).click()
  await expect(page.locator('#pay-to').getByLabel('Search bills')).toBeVisible()
  await kinds.getByRole('button', { name: 'Pay someone' }).click()
  await expect(page.locator('#pay-to').getByLabel('Search payees')).toBeVisible()

  // 1. a rupee household reads India's rails, with their limits in rupees
  const route = page.locator('#pay-route')
  await expect(route.getByLabel('Send by')).toHaveValue('')
  await expect(route).toContainText('QED\'s choice: UPI up to ₹1,00,000, IMPS up to ₹5,00,000, RTGS above that. NEFT goes in half-hourly batches. On paper: no real payment is made.')
  await route.getByLabel('Send by').selectOption('rtgs')
  await page.getByLabel('How much').fill('500')
  await expect(route).toContainText('Below the RTGS minimum. It takes ₹2,00,000 or more. Choose another rail, or let QED choose.')
  await route.getByLabel('Send by').selectOption('')
  await expect(page.locator('#pay-review')).toContainText('Send by')
  await expect(page.locator('#pay-review')).toContainText('UPI, within seconds')

  // 3. the test addresses are practice tooling at the foot of the page, closed, and not in the payment form
  await expect(page.locator('#spend-pay')).not.toContainText('@paper')
  const practice = page.locator('.pay-page > details').last()
  await expect(practice.locator('summary')).toHaveText('Practice: payees that fail on purpose')
  expect(await practice.evaluate((d) => (d as HTMLDetailsElement).open)).toBe(false)
  expect(await practice.evaluate((d) => d === d.parentElement!.lastElementChild), 'the practice disclosure is the last thing on the page').toBe(true)
  await practice.locator('summary').click()
  for (const address of ['decline@paper', 'slow@paper', 'timeout@paper', 'reverse@paper', 'nocheck@paper']) await expect(practice.getByText(address, { exact: true })).toBeVisible()
  await practice.locator('summary').click()

  // 4. a phone: the page never scrolls sideways and the shortcuts wrap. The six kinds stay one row (three wrapped rows push
  //    step 1 off the first screen, r15-spending.spec.ts), and the row says that it goes on: its end fades where a tile is
  //    cut, the fade is lifted while the keyboard is in the row, and at the end of the row the last tile is clear of it
  for (const [w, h] of [[390, 844], [320, 700]] as const) {
    await page.setViewportSize({ width: w, height: h })
    await page.goto('/pay')
    await expect(kinds.getByRole('button', { name: 'Pay someone' })).toBeVisible()
    const o = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(o, `the page scrolls sideways by ${o} px at ${w}`).toBeLessThanOrEqual(0)
    expect(await scrollsBy(page, '.pay-jump .jump ul'), `the shortcuts scroll sideways at ${w}`).toBeLessThanOrEqual(0)
    const strip = page.locator('.pay-kinds')
    expect(await scrollsBy(page, '.pay-kinds'), `six kinds do not fit one row at ${w}`).toBeGreaterThan(0)
    const cue = await strip.evaluate((e) => { const cs = getComputedStyle(e); return { mask: cs.maskImage || cs.webkitMaskImage, fade: parseFloat(cs.getPropertyValue('--fade')) } })
    expect(cue.mask, 'the row fades at its end where a tile is cut').toContain('linear-gradient')
    expect(cue.fade).toBeGreaterThanOrEqual(32)
    /** How far a tile's right edge stands inside the row's right edge (the fade is the last `cue.fade` px). */
    const clear = (name: string) => strip.evaluate((e, n) => { const t = Array.from(e.children).find((c) => c.textContent?.startsWith(n))!; return e.getBoundingClientRect().right - t.getBoundingClientRect().right }, name)
    // by the keyboard: each tile is brought whole into the row, and while the keyboard is in the row nothing in it is faded
    await kinds.getByRole('button', { name: 'Pay someone' }).focus()
    for (const name of ['Pay a bill', 'Repay a debt', 'Move to my account', 'Pay abroad', 'Pay on the chain']) {
      await page.keyboard.press('Tab')
      await expect(kinds.getByRole(name === 'Pay abroad' ? 'link' : 'button', { name })).toBeFocused()
      // the row may scroll smoothly: the tile is whole once that scroll has ended
      await expect.poll(() => clear(name), { message: `"${name}", reached by the keyboard at ${w}, is whole inside the row`, timeout: 5000 }).toBeGreaterThanOrEqual(0)
      expect(await strip.evaluate((e) => getComputedStyle(e).maskImage || getComputedStyle(e).webkitMaskImage), 'no fade while the keyboard is in the row').toBe('none')
    }
    await page.locator('#pay-h').click()
    await strip.evaluate((e) => { e.scrollLeft = e.scrollWidth })
    expect(await clear('Pay on the chain'), `at the end of the row the last tile is clear of the fade at ${w}`).toBeGreaterThanOrEqual(cue.fade - 1)
    for (const t of await strip.locator('> *').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height))) expect(t).toBeGreaterThanOrEqual(44)
  }
})

test('a US dollar household reads no Indian rail, no rupee limit and no rupee sign on Spend: one bank transfer on paper', async ({ page }) => {
  test.setTimeout(180_000)
  await addAuthenticator(page)
  const handle = unique('spu')
  await signUp(page, handle)
  await openHouseholdIn(page, 'USD', (sql, ...p) => query<{ profile_json: string | null }>(sql, ...p), handle)
  await page.goto('/pay')
  const kinds = page.getByRole('group', { name: 'What do you want to do?' })
  await expect(kinds.getByRole('button', { name: 'Pay someone' })).toContainText('A payee, by bank transfer')
  // paying abroad is a rupee household's part of this page: no tile leads to a part that is not here
  await expect(kinds.getByRole('link', { name: 'Pay abroad' })).toHaveCount(0)
  await expect(page.locator('#abroad')).toHaveCount(0)

  const route = page.locator('#pay-route')
  await expect(route.getByRole('combobox')).toHaveCount(0)
  await expect(route).toContainText('Bank transfer: within seconds.')
  await expect(route).toContainText('On paper: no real payment is made.')

  await addPayeeOnSpend(page, 'Dana Lee', 'dana.lee@bank')
  await page.getByLabel('How much').fill('250')
  const review = page.locator('#pay-review')
  await expect(review).toContainText('USD 250.00')
  await expect(review).toContainText('Bank transfer, within seconds')

  // the whole page, closed disclosures included: no Indian rail, no rupee, and none of the rupee limits read as dollars
  const practice = page.locator('.pay-page > details').last()
  await practice.locator('summary').click()
  const text = await page.locator('.pay-page').evaluate((e) => e.textContent ?? '')
  expect(text).not.toMatch(INDIA_RAILS)
  expect(text).not.toMatch(/upi/i)
  expect(text).not.toMatch(/₹|rupee|paise|paisa/i)
  expect(text).not.toMatch(/100,000|500,000|200,000|1,00,000|5,00,000/)
})
