/**
 * R17 G-SETUP (the owner, 14 Dec 2026): household set-up with nothing filled in, every field required, and the home time zone taken
 * from the device. On 535350ea the form opened with the example's figures in every field and a time-zone question, and "Open the
 * household" opened it at once.
 *  1. Every field starts empty (no value, and no placeholder that looks like one); nothing is chosen; there is no time-zone field;
 *     the summary names the zone the household will run on.
 *  2. "Open the household" with fields empty opens nothing: each empty field is named beside it, the message by the button names
 *     them all, and the keyboard is taken to the first.
 *  3. Zero, typed, is an answer: a household opened with every figure typed as 0 is opened with zeros.
 *  4. A device in another zone (London, for a household on India time) is told once a visit, with two choices; keeping changes
 *     nothing; switching opens Safeguards with that zone chosen, where the passkey confirms the change and it waits out the
 *     protection delay; until then the household stays on India time.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Page } from '../support/test.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { query } from '../support/stack.ts'
import { SETUP_LABEL, SETUP_MISSING, setupFields, setupMissingMessage } from '../../shared/setup-fields.ts'

const FIGURES = ['bank', 'fd', 'card', 'personalLoan', 'homeLoan', 'income', 'spending', 'personalLoanEmi', 'homeLoanEmi', 'line'] as const
const unique = (p: string): string => `${p}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
const profileOf = (handle: string): Record<string, unknown> | null => { const [u] = query<{ profile_json: string | null }>('SELECT profile_json FROM users WHERE handle = ?', handle); return u?.profile_json ? JSON.parse(u.profile_json) as Record<string, unknown> : null }

async function toSetup(page: Page): Promise<string> {
  const handle = unique('gset')
  await page.goto('/')
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill(`Owner ${handle}`)
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.getByRole('heading', { name: 'Open your paper household' })).toBeVisible()
  return handle
}

test('set-up starts empty with no time-zone field; empty fields are named beside them and by the button; zeros typed open the household', async ({ page }) => {
  test.setTimeout(120_000)
  await addAuthenticator(page)
  const handle = await toSetup(page)

  // 1. nothing filled in, nothing chosen, no placeholder that looks like a value, no time-zone question
  await expect(page.getByLabel('Home currency')).toHaveValue('')
  for (const k of FIGURES) {
    const box = page.getByLabel(SETUP_LABEL[k], { exact: true })
    await expect(box, k).toHaveValue('')
    expect(await box.getAttribute('placeholder') ?? '', `${k}: no placeholder that looks like a value`).not.toMatch(/\d/)
    await expect(box, k).toHaveAttribute('aria-required', 'true')
  }
  await expect(page.getByLabel('Time zone')).toHaveCount(0)
  await expect(page.getByText('Every field is required: type 0 where you have none.')).toBeVisible()
  await expect(page.getByTestId('setup-zone')).toHaveText("QED runs your household on India time, this device's time zone. You can change it under Safeguards.")
  await expect(page.getByLabel(/Start with about three months of example spending/)).not.toBeChecked()

  // 2. nothing opens; each empty field named beside it, all of them by the button; the keyboard goes to the first
  await page.getByRole('button', { name: 'Open the household' }).click()
  const all = setupFields(false)
  await expect(page.getByTestId('setup-missing')).toHaveText(setupMissingMessage(all))
  for (const k of FIGURES) await expect(page.getByLabel(SETUP_LABEL[k], { exact: true }), k).toHaveAccessibleDescription(SETUP_MISSING[k])
  await expect(page.getByLabel('Home currency')).toBeFocused()
  expect(profileOf(handle)?.setup ?? false).toBe(false)

  // only what is still empty is named
  await page.getByLabel('Home currency').selectOption('INR')
  for (const k of FIGURES) if (k !== 'line') await page.getByLabel(SETUP_LABEL[k], { exact: true }).fill('0')
  await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByTestId('setup-missing')).toHaveText('Fill in one more field to open the household: floor.')
  await expect(page.getByLabel(SETUP_LABEL.line, { exact: true })).toBeFocused()
  expect(profileOf(handle)?.setup ?? false).toBe(false)

  // 3. zero is an answer, and must be typed
  await page.getByLabel(SETUP_LABEL.line, { exact: true }).fill('0')
  await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  expect(profileOf(handle)).toMatchObject({ setup: true, income: 0, spending: 0, line: 0, personalLoanEmi: 0, homeLoanEmi: 0, timeZone: 'Asia/Kolkata' })
})

test('DELTA-G D-01, D-02: a refused field, once filled, loses its message and red border and the count by the button follows, with no second press; no figure before a currency is chosen', async ({ page }) => {
  test.setTimeout(120_000)
  await addAuthenticator(page)
  await toSetup(page)
  // D-02: the summary shows no figure ("₹0") before a home currency is chosen
  const side = page.getByRole('complementary', { name: 'Where these figures leave you' })
  await expect(side.getByText('Room above your floor')).toBeVisible()
  await expect(side).not.toContainText('₹')
  await page.getByRole('button', { name: 'Open the household' }).click()
  const all = setupFields(false)
  await expect(page.getByTestId('setup-missing')).toHaveText(setupMissingMessage(all))
  // D-01: what is filled is no longer named, beside it or by the button, and the keyboard stays where the person types
  await page.getByLabel('Home currency').selectOption('INR')
  await expect(page.getByLabel('Home currency')).not.toHaveAttribute('aria-invalid', 'true')
  const income = page.getByLabel(SETUP_LABEL.income, { exact: true })
  await income.fill('120000')
  await expect(income).not.toHaveAttribute('aria-invalid', 'true')
  await expect(income).not.toHaveAccessibleDescription(SETUP_MISSING.income)
  await expect(income).toBeFocused()
  const left = all.filter((k) => k !== 'homeCurrency' && k !== 'income')
  await expect(page.getByTestId('setup-missing')).toHaveText(setupMissingMessage(left))
  for (const k of left) await page.getByLabel(SETUP_LABEL[k], { exact: true }).fill('0')
  await expect(page.getByTestId('setup-missing')).toHaveCount(0)
  await expect(page.locator('form.setup [aria-invalid="true"]')).toHaveCount(0)
  await expect(side).toContainText('₹')
})

test('a device in another zone is told once a visit; Safeguards shows the home zone and changes it with the passkey, after the protection delay', async ({ browser }) => {
  test.setTimeout(150_000)
  // the household is opened on a device in India
  const india = await browser.newContext({ timezoneId: 'Asia/Kolkata' })
  const page = await india.newPage()
  const key = await addAuthenticator(page)
  const handle = await toSetup(page)
  await page.getByLabel('Home currency').selectOption('INR')
  await page.getByRole('button', { name: 'Use the example figures' }).click()
  await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  expect(profileOf(handle)).toMatchObject({ setup: true, timeZone: 'Asia/Kolkata' })
  await expect(page.getByTestId('zone-notice')).toHaveCount(0) // the device and the household agree
  const state = await india.storageState(), creds = await key.credentials()

  // the same person in London: the notice, with its two choices; keeping changes nothing, and it is not said again this visit
  const london = await browser.newContext({ timezoneId: 'Europe/London', storageState: state })
  const away = await london.newPage()
  await away.goto('/')
  const notice = away.getByTestId('zone-notice')
  await expect(notice).toContainText('This device is on London time. QED runs your household on India time')
  await expect(notice.getByRole('button', { name: 'Switch to London time' })).toBeVisible()
  await notice.getByRole('button', { name: 'Keep India time' }).click()
  await expect(notice).toHaveCount(0)
  await away.reload()
  await expect(away.locator('h1')).toBeVisible()
  await expect(away.getByTestId('zone-notice'), 'once a visit').toHaveCount(0)
  expect(profileOf(handle)).toMatchObject({ timeZone: 'Asia/Kolkata' })
  await london.close()

  // a new visit from London: switch, which opens Safeguards with London chosen; the passkey confirms; the change waits
  const again = await browser.newContext({ timezoneId: 'Europe/London', storageState: state })
  const p2 = await again.newPage()
  const key2 = await addAuthenticator(p2)
  await key2.load(creds)
  await p2.goto('/')
  await p2.getByTestId('zone-notice').getByRole('button', { name: 'Switch to London time' }).click()
  await expect(p2).toHaveURL(/\/safeguards\?zone=Europe%2FLondon#time-zone/)
  await expect(p2.getByTestId('home-zone')).toHaveText('India time')
  await expect(p2.getByLabel('Change it to')).toHaveValue('Europe/London')
  await p2.getByRole('button', { name: 'Change the home time zone' }).click()
  // a session whose passkey check is not fresh is asked for it, with the reason (a sign-up's own session counts as fresh for its
  // first minutes, as for every safeguard: then the change is scheduled at once); the server test proves the refusal without it
  const ask = p2.getByText('Changing your home time zone moves the days and months your limits are counted in. Confirm with your passkey to make the change.')
  const waiting = p2.locator('#waiting')
  await expect(ask.or(waiting.getByRole('heading'))).toBeVisible()
  if (await ask.isVisible()) await p2.getByRole('button', { name: 'Confirm with your passkey' }).click()
  await expect(waiting.getByRole('heading')).toContainText('a change of your home time zone')
  await expect(waiting).toContainText('Home time zone: India time becomes London time')
  // a time shown while the device and the household differ names its zone
  await expect(waiting).toContainText(/You asked for it \d{1,2} [A-Z][a-z]{2}, \d\d:\d\d IST\./)
  expect(profileOf(handle)).toMatchObject({ timeZone: 'Asia/Kolkata' }) // nothing changes until the delay has passed
  const [row] = query<{ detail_json: string; effective_at: number; requested_at: number }>(`SELECT detail_json, effective_at, requested_at FROM scheduled_changes WHERE kind = 'loosen-profile' AND workspace_id = (SELECT id FROM users WHERE handle = ?) AND cancelled_at IS NULL AND applied_at IS NULL`, handle)
  expect(JSON.parse(row!.detail_json)).toMatchObject({ after: { timeZone: 'Europe/London' }, before: { timeZone: 'Asia/Kolkata' } })
  // it starts at a midnight of the zone in force (India's: 18:30 UTC), after the protection delay (this stack's is seconds long)
  expect(new Date(row!.effective_at).toISOString()).toMatch(/T18:30:00\.000Z$/)
  expect(row!.effective_at).toBeGreaterThan(row!.requested_at)
  await again.close()
  await india.close()
})

// R17 G-SETUP, walk fault W-22: on My accounts, a household figure left empty was saved as 0 ("Saved."), changing what must stay in the bank
test('My accounts: an emptied household figure is refused beside it and by the button, and nothing is saved', async ({ page }) => {
  test.setTimeout(120_000)
  await addAuthenticator(page)
  const handle = await toSetup(page)
  await page.getByLabel('Home currency').selectOption('INR')
  await page.getByRole('button', { name: 'Use the example figures' }).click()
  await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  const before = profileOf(handle)!
  await page.goto('/accounts')
  const salary = page.getByLabel('Salary, each month')
  await salary.fill('')
  await page.getByRole('button', { name: 'Save these figures' }).click()
  await expect(salary).toHaveAccessibleDescription(SETUP_MISSING.income)
  await expect(salary).toBeFocused()
  await expect(page.getByText('Fill in the empty field to save these figures.')).toBeVisible()
  await expect(page.getByText(/^Saved\./)).toHaveCount(0)
  expect(profileOf(handle)!.income).toBe(before.income)
})

// R17 G-SETUP, walk fault W-14: every page's foot said "India's clock ... whatever your home currency"; it names the household's own zone
test('the page foot names the household\'s home time zone: the device\'s, recorded at set-up', async ({ browser }) => {
  test.setTimeout(120_000)
  const ctx = await browser.newContext({ timezoneId: 'America/New_York' })
  const page = await ctx.newPage()
  await addAuthenticator(page)
  const handle = await toSetup(page)
  await expect(page.getByTestId('setup-zone')).toHaveText("QED runs your household on New York time, this device's time zone. You can change it under Safeguards.")
  await page.getByLabel('Home currency').selectOption('USD')
  await page.getByRole('button', { name: 'Use the example figures' }).click()
  await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  expect(profileOf(handle)).toMatchObject({ homeCurrency: 'USD', timeZone: 'America/New_York' })
  await page.goto('/accounts')
  await expect(page.getByTestId('zone-line')).toContainText('Times and days in QED are on New York time, your household\u2019s home time zone.')
  await expect(page.getByTestId('india-rules')).toHaveCount(0)
  await expect(page.getByTestId('zone-notice')).toHaveCount(0) // the device and the household agree
  // R17 DELTA-G D-03: the notification settings say on which clock their times run: the household's own, the zone the foot
  // names (server/notify.ts runs the quiet hours and the digest on it; G-LAST)
  await page.goto('/notifications')
  await expect(page.getByTestId('notify-clock')).toHaveText("On New York time, your household's home time zone")
  await ctx.close()
})

// The screens this lane changed, read at the four widths in both themes (pictures kept when QED_SHOTS names a folder): nothing wider than the screen
test('set-up, the device-zone notice and Safeguards\' home zone at 1440, 768, 375 and 320 px, light and dark', async ({ browser }) => {
  test.setTimeout(300_000)
  const shots = process.env.QED_SHOTS
  if (shots) mkdirSync(shots, { recursive: true })
  const india = await browser.newContext({ timezoneId: 'Asia/Kolkata' })
  const page = await india.newPage()
  const key = await addAuthenticator(page)
  const sizes = [[1440, 900], [768, 1024], [375, 812], [320, 640]] as const
  const read = async (p: Page, name: string): Promise<void> => {
    for (const [w, h] of sizes) for (const scheme of ['light', 'dark'] as const) {
      await p.setViewportSize({ width: w, height: h }); await p.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
      expect(await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${name} at ${w} px, ${scheme}: nothing wider than the screen`).toBeLessThanOrEqual(0)
      if (shots) await p.screenshot({ path: join(shots, `${name}-${w}-${scheme}.png`), fullPage: true, animations: 'disabled' })
    }
  }
  await toSetup(page)
  await read(page, 'setup-empty')
  await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByTestId('setup-missing')).toBeVisible()
  await read(page, 'setup-missing')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.getByLabel('Home currency').selectOption('INR')
  await page.getByRole('button', { name: 'Use the example figures' }).click()
  await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  const state = await india.storageState(), creds = await key.credentials()
  const london = await browser.newContext({ timezoneId: 'Europe/London', storageState: state })
  const away = await london.newPage()
  await (await addAuthenticator(away)).load(creds)
  await away.goto('/')
  await expect(away.getByTestId('zone-notice')).toBeVisible()
  await read(away, 'zone-notice')
  await away.goto('/safeguards?zone=Europe%2FLondon#time-zone')
  await expect(away.getByLabel('Change it to')).toHaveValue('Europe/London')
  await away.getByLabel('Change it to').scrollIntoViewIfNeeded()
  await read(away, 'safeguards-zone')
  await london.close(); await india.close()
})
