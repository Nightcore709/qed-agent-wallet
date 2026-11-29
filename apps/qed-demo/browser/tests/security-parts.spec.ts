/**
 * Security's five parts say what is true for the account (R15 round 3), read in the browser for three accounts: opened with a
 * password and no passkey; opened with a passkey and no password; a password account that then added a device. The state
 * lines are unit-tested over every combination (src/screens/security-parts.test.ts).
 */
import { randomBytes } from 'node:crypto'
import { expect, type Page, test } from '../support/test.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { allowSignups } from '../support/stack.ts'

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
const part = (page: Page, name: string) => page.getByRole('navigation', { name: 'Your security, in five parts' }).locator('.sy-tile', { hasText: name })
async function open(page: Page): Promise<void> { await page.goto('/security'); await expect(page.getByRole('heading', { level: 1, name: 'Security and recovery' })).toBeVisible() }

test('a password account with no passkey: sign-in by password only, no device can approve', async ({ page }) => {
  test.setTimeout(120_000)
  await withPassword(page)
  await page.getByRole('button', { name: 'Not now' }).click()
  await page.getByRole('button', { name: 'Open the household' }).click()
  await open(page)
  await expect(part(page, 'How you sign in')).toContainText('Password only')
  await expect(part(page, 'Your devices')).toContainText('None can approve')
  await expect(part(page, 'Your devices')).not.toContainText('Passkey')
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
  await page.getByRole('button', { name: 'Open the household' }).click()
  await open(page)
  await expect(part(page, 'How you sign in')).toContainText('Passkey only')
  await expect(part(page, 'Your devices')).toContainText('1 passkey can approve')
})

test('a password account that added a device: passkey and password, the device can approve', async ({ page }) => {
  test.setTimeout(120_000)
  await addAuthenticator(page)
  await withPassword(page)
  await page.getByRole('button', { name: 'Set up device sign-in' }).click()
  await expect(page.getByRole('heading', { name: 'Device sign-in is set up' })).toBeVisible()
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByRole('button', { name: 'Open the household' }).click()
  await open(page)
  await expect(part(page, 'How you sign in')).toContainText('Passkey and password')
  await expect(part(page, 'Your devices')).toContainText('can approve')
  await expect(part(page, 'Your devices')).toContainText(/limited for its first 24 hours|passkey can approve/)
})

test('Security: inside a card the Tab order follows what is drawn (the status link after its action, the code field after its Withdraw)', async ({ page }) => {
  test.setTimeout(150_000)
  await withPassword(page)
  await page.getByRole('button', { name: 'Not now' }).click()
  await page.getByRole('button', { name: 'Open the household' }).click()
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
  await page.getByLabel('Add an email address').fill(mail)
  await page.getByRole('button', { name: 'Send a confirmation' }).click()
  const withdraw = page.getByRole('button', { name: new RegExp(`Withdraw ${mail}`) })
  await expect(withdraw).toBeVisible({ timeout: 30_000 })
  const code = page.getByLabel(`Code sent to ${mail}`)
  expect(await y(withdraw)).toBeLessThan(await y(code))
  await withdraw.focus(); await page.keyboard.press('Tab')
  expect(await focusedText()).toMatch(/^input/)
})
