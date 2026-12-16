/**
 * Security's five parts say what is true for the account (R15 round 3), read in the browser for three accounts: opened with a
 * password and no passkey; opened with a passkey and no password; a password account that then added a device. The state
 * lines are unit-tested over every combination (src/screens/security-parts.test.ts).
 */
import { randomBytes } from 'node:crypto'
import { expect, type Page, test } from '../support/test.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { allowSignups } from '../support/stack.ts'
import { fillHousehold } from '../support/household.ts' // R17 G-SETUP: every set-up field, typed

const unique = (p: string) => `${p}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
const pass = (): string => `${randomBytes(9).toString('base64url')} phrase`
async function withPassword(page: Page): Promise<void> {
  allowSignups()
  await page.goto('/')
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByLabel('Name to sign with').fill('Parts Tester')
  await page.getByLabel('Email', { exact: true }).fill(`${unique('parts')}@example.in`)
  await page.getByLabel('Password', { exact: true }).fill(pass())
  await page.getByRole('button', { name: 'Create account', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Faster, more secure access' })).toBeVisible({ timeout: 30_000 })
}
// R16 (7fe14a5b removed the five state tiles): the account's state is on two cards, "Signing in" (`With your device, your password`)
// and "Passkeys" (`N can sign for you`); the state lines are still unit-tested in src/screens/security-parts.test.ts.
const signIn = (page: Page) => page.locator('#sign-in').first()
const devices = (page: Page) => page.getByText(/^\d+ can sign for you$/)
async function open(page: Page): Promise<void> { await page.goto('/security'); await expect(page.getByRole('heading', { level: 1, name: 'Security and recovery' })).toBeVisible() }

test('a password account with no passkey: sign-in by password only, no device can approve', async ({ page }) => {
  test.setTimeout(120_000)
  await withPassword(page)
  await page.getByRole('button', { name: 'Not now' }).click()
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await open(page)
  await expect(signIn(page)).toContainText('With your password')
  await expect(signIn(page)).not.toContainText('your device')
  // R17 I-UX changed this on purpose (round I, Security.tsx): an own account with no passkey reads "None yet" beside Passkeys,
  // not "0 can sign for you"; a count is said once there is a passkey (the two tests below)
  await expect(page.locator('.pg-sec-t', { has: page.locator('#pk-h') }).locator('.pg-aside')).toHaveText('None yet')
  await expect(devices(page)).toHaveCount(0)
  await expect(page.getByText('This account has no passkey')).toBeVisible()
})

test('a passkey-only account: passkey only, one device can approve', async ({ page }) => {
  test.setTimeout(120_000)
  await addAuthenticator(page)
  const handle = unique('pk')
  await page.goto('/')
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill(`Owner ${handle}`)
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await open(page)
  await expect(signIn(page)).toContainText('With your device')
  await expect(signIn(page)).not.toContainText('your password')
  await expect(devices(page)).toHaveText('1 can sign for you')
})

test('a password account that added a device: passkey and password, the device can approve', async ({ page }) => {
  test.setTimeout(120_000)
  await addAuthenticator(page)
  await withPassword(page)
  await page.getByRole('button', { name: 'Set up device sign-in' }).click()
  await expect(page.getByRole('heading', { name: 'Device sign-in is set up' })).toBeVisible()
  await page.getByRole('button', { name: 'Continue' }).click()
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await open(page)
  await expect(signIn(page)).toContainText('With your device, your password')
  await expect(devices(page)).toHaveText('1 can sign for you')
  })

test('Security: inside a card the Tab order follows what is drawn (the status link after its action, the code field after its Withdraw)', async ({ page }) => {
  test.setTimeout(150_000)
  await withPassword(page)
  await page.getByRole('button', { name: 'Not now' }).click()
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page)
  const focusedText = () => page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return `${e?.tagName.toLowerCase()}:${(e?.innerText || e?.getAttribute('aria-label') || '').trim().slice(0, 40)}` })
  const y = (l: ReturnType<Page['locator']>) => l.evaluate((e) => e.getBoundingClientRect().top + scrollY)

  // 1. "Signing in": "Send it again" is drawn above the link "simulated outbox", and Tab reaches it first
  const send = page.getByRole('button', { name: 'Send it again' })
  const outbox = page.locator('#ordinary').getByRole('link', { name: 'simulated outbox' })
  await expect(send).toBeVisible(); await expect(outbox).toBeVisible()
  expect(await y(send)).toBeLessThan(await y(outbox))
  await send.focus(); await page.keyboard.press('Tab')
  expect(await focusedText()).toBe('a:simulated outbox')

  // 2. "Recovery and signer changes": add an address, then its "Withdraw" is drawn above the code field and Tab reaches it first
  const mail = `${unique('extra')}@example.in`
  await page.getByText('Email and phone for notices', { exact: true }).click() // R16: the addresses sit in a closed fold
  await page.getByLabel('Add an email address').fill(mail)
  await page.getByRole('button', { name: 'Send a confirmation' }).click()
  const withdraw = page.getByRole('button', { name: new RegExp(`Withdraw ${mail}`) })
  await expect(withdraw).toBeVisible({ timeout: 30_000 })
  const code = page.getByLabel(`Code sent to ${mail}`)
  expect(await y(withdraw)).toBeLessThan(await y(code))
  await withdraw.focus(); await page.keyboard.press('Tab')
  expect(await focusedText()).toMatch(/^input/)
})
