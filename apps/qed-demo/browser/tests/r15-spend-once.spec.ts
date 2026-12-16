/**
 * R15 final (SPEND-FIX): the four defects an independent walk found on Spend, held in Chrome, on Spend as R16 draws it.
 *
 * 1. Currency units. India's rails (UPI, IMPS, NEFT, RTGS) and their limits are facts about rupee payments: a rupee household
 *    reads them with the limits in rupees; a US dollar household reads none of them and no limit, only what the paper rail
 *    does for it (one bank transfer, within seconds, on paper).
 * 2. The kind of payment is chosen once, on the tiles ("What do you want to do?"): the "To" step lists what that kind can
 *    pay and asks nothing again, the card is named after the chosen kind, and the stepper says "Send by" as the step does.
 *    (R16: four tiles, Pay, Bill, Repay and Move. Paying abroad is the "To" step's own choice for a rupee household, paying
 *    from the blockchain wallet is the "Pay from" step's, and the row of shortcuts under the head is gone.)
 * 3. The paper rail's test addresses are practice tooling: one closed disclosure at the foot of the page, not in the form.
 * 4. At 390 and 320 px nothing scrolls sideways, in the page or inside it: the four tiles stand two by two (R16), each whole
 *    and at least 44 px tall, and Tab visits them in the order they are read.
 *
 *   npm run build && QED_BROWSER_PORT=9800 npx playwright test -c browser/playwright.config.ts r15-spend-once.spec --project=chrome --workers=1
 */
import { expect, type Page, test } from '../support/test.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { addPayeeOnSpend } from '../support/payee.ts'
import { openHouseholdIn, fillHousehold } from '../support/household.ts'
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
/** What the Review step says of every payment on the paper rail, in either currency. */
const ON_PAPER = 'On paper: no real payment is made.'
/** The four kinds, by their accessible names: the tile's word and its one line. */
const PAY = 'Pay In India or abroad', BILL = 'Bill On record', REPAY = 'Repay A loan or card', MOVE = 'Move My own accounts'

test('a rupee household: the kind is chosen once on the tiles, India\'s rails carry rupee limits, practice payees are at the foot, and a phone has no sideways scroll', async ({ page }) => {
  test.setTimeout(180_000)
  await addAuthenticator(page)
  await signUp(page, unique('spo'))
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  await page.goto('/pay')

  // 2. one chooser: the tiles; the "To" step has no second choice of kind, the card is named after the kind, the stepper says "Send by"
  const kinds = page.getByRole('group', { name: 'What do you want to do?' })
  await expect(kinds.getByRole('button')).toHaveCount(4)
  for (const name of [PAY, BILL, REPAY, MOVE]) await expect(kinds.getByRole('button', { name, exact: true })).toBeVisible()
  await expect(kinds.getByRole('button', { name: PAY })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('#pay-h')).toHaveText('Pay someone')
  await expect(page.getByRole('group', { name: 'Paying' })).toHaveCount(0)
  await expect(page.locator('#pay-to').getByRole('button', { name: /^(A payee|A bill on record|Your own account)/ })).toHaveCount(0)
  const stepper = page.getByRole('list', { name: 'Where you are' })
  await expect(stepper.getByRole('listitem')).toHaveText([/From$/, /To$/, /How much$/, /Send by$/, /Review$/])
  await expect(page.locator('#pay-route').getByRole('heading', { name: 'Send by' })).toBeVisible()
  // abroad and the blockchain wallet are each one step's own choice, not a second kind
  await expect(page.locator('#pay-to').getByRole('group', { name: 'Where the payee is' }).getByRole('button')).toHaveText(['In India', 'Abroad'])
  await expect(page.locator('#pay-from').getByRole('button', { name: /^Bank account/ })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('#pay-from').getByRole('button', { name: /^Blockchain wallet/ })).toBeVisible()

  // the "To" step follows the tile: debts under Repay, the deposit under Move, bills under Bill
  const to = page.getByRole('radiogroup', { name: 'To' })
  await kinds.getByRole('button', { name: REPAY }).click()
  await expect(page.locator('#pay-h')).toHaveText('Repay a loan or card')
  await expect(to.getByRole('radio')).toHaveCount(3)
  for (const name of ['My credit card', 'My personal loan', 'My home loan']) await expect(to.getByRole('radio', { name })).toBeVisible()
  // R17 G-FORMS2: Repay chooses nothing for the person (it chose the card on S): the card or a loan is chosen by them
  await expect(to.getByRole('radio', { checked: true })).toHaveCount(0)
  await kinds.getByRole('button', { name: MOVE }).click()
  await expect(page.locator('#pay-h')).toHaveText('Move between my accounts')
  await expect(to.getByRole('radio')).toHaveCount(1)
  await expect(to.getByRole('radio', { name: 'A fixed deposit' })).toBeChecked()
  await expect(kinds.getByRole('button', { name: MOVE })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('#pay-route')).toContainText('Inside your bank')
  await kinds.getByRole('button', { name: BILL }).click()
  await expect(page.locator('#pay-h')).toHaveText('Pay a bill')
  await expect(page.locator('#pay-to').getByLabel('Search bills')).toBeVisible()
  await kinds.getByRole('button', { name: PAY }).click()
  await expect(page.locator('#pay-to').getByLabel('Search payees')).toBeVisible()

  // 1. a rupee household reads India's rails, with their limits in rupees: on each rail's choice, and QED's own choice first
  const route = page.locator('#pay-route')
  const rail = route.getByLabel('Send by')
  await expect(rail).toHaveValue('')
  await expect(rail.locator('option')).toHaveText(['Let QED choose', 'UPI (up to ₹1,00,000)', 'IMPS (up to ₹5,00,000)', 'NEFT (half-hourly batches)', 'RTGS (₹2,00,000 or more)'])
  await expect(page.locator('#pay-free')).toContainText(ON_PAPER)
  await rail.selectOption('rtgs')
  await page.getByLabel('How much').fill('500')
  await expect(route).toContainText('Below the RTGS minimum. It takes ₹2,00,000 or more. Choose another rail, or let QED choose.')
  await rail.selectOption('')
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

  // 4. a phone: the page never scrolls sideways; the four tiles stand two by two (src/styles/screens/pay.css, 640 px and
  //    under), each whole inside the row and a target of 44 px or more, and Tab visits them in reading order
  for (const [w, h] of [[390, 844], [320, 700]] as const) {
    await page.setViewportSize({ width: w, height: h })
    await page.goto('/pay')
    await expect(kinds.getByRole('button', { name: PAY })).toBeVisible()
    const o = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(o, `the page scrolls sideways by ${o} px at ${w}`).toBeLessThanOrEqual(0)
    expect(await scrollsBy(page, '.pay-kinds'), `the tiles scroll sideways at ${w}`).toBeLessThanOrEqual(0)
    const strip = page.locator('.pay-kinds')
    const row = await strip.evaluate((e) => { const r = e.getBoundingClientRect(); return { left: r.left, right: r.right } })
    const tiles = await strip.locator('> *').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { left: r.left, right: r.right, top: Math.round(r.top), height: r.height } }))
    expect(tiles).toHaveLength(4)
    for (const [i, t] of tiles.entries()) {
      expect(t.left, `tile ${i + 1} starts inside the row at ${w}`).toBeGreaterThanOrEqual(row.left - 1)
      expect(t.right, `tile ${i + 1} ends inside the row at ${w}`).toBeLessThanOrEqual(row.right + 1)
      expect(t.height, `tile ${i + 1} is a target of 44 px or more at ${w}`).toBeGreaterThanOrEqual(44)
    }
    expect(new Set(tiles.map((t) => t.top)).size, `the four tiles stand on two lines at ${w}`).toBe(2)
    await kinds.getByRole('button', { name: PAY }).focus()
    for (const name of [BILL, REPAY, MOVE]) {
      await page.keyboard.press('Tab')
      await expect(kinds.getByRole('button', { name }), `Tab reaches "${name}" next at ${w}`).toBeFocused()
    }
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
  // the Pay tile says who it pays, with no word of India or abroad
  await expect(kinds.getByRole('button', { name: 'Pay Anyone you add', exact: true })).toHaveAttribute('aria-pressed', 'true')
  // paying abroad is a rupee household's choice on this page: there is no such choice, and no part it would lead to
  await expect(page.getByRole('group', { name: 'Where the payee is' })).toHaveCount(0)
  await expect(page.locator('#abroad')).toHaveCount(0)

  const route = page.locator('#pay-route')
  await expect(route.getByRole('combobox')).toHaveCount(0)
  await expect(route).toContainText('Bank transfer: within seconds.')
  await expect(page.locator('#pay-free')).toContainText(ON_PAPER)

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
