/**
 * A change that needs the passkey, made after the page's own copy of the session went stale (R17 G-STEPUP; the owner's report of
 * 14 Dec 2026: QED could not be resumed because the page decided from a snapshot whether to ask for the passkey). Safeguards is
 * the most used site. The page read the session when it opened, so it believes the confirmation is fresh; the server's is more than
 * five minutes old. Now the change is sent first, the server asks, the passkey is asked for once and the change is sent again.
 *
 * One write is forced: the age of the confirmation (waiting five minutes here would only slow the suite).
 */
import { expect, type Page, test } from '../support/test.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { force, query } from '../support/stack.ts'
import { fillHousehold } from '../support/household.ts'

const unique = (p: string) => `${p}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
const personOf = (handle: string): string => query<{ id: string }>('SELECT id FROM users WHERE handle = ?', handle)[0]!.id
const hold = (person: string): number => JSON.parse(query<{ p: string }>('SELECT profile_json p FROM users WHERE id = ?', person)[0]!.p).newPayeeHoldHours
const steps = (person: string): number => query<{ n: number }>(`SELECT COUNT(*) n FROM access_log WHERE person_id = ? AND kind = 'step-up'`, person)[0]!.n

async function signUp(page: Page, handle: string): Promise<void> {
  await page.goto('/')
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill(`Test ${handle}`)
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await expect(page.getByRole('list', { name: 'Recovery codes' }).locator('li')).toHaveCount(10)
  await page.getByRole('button', { name: 'Continue' }).click()
  await fillHousehold(page) // every set-up field is required since G-SETUP
  await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'QED active' })).toBeVisible()
}

test('Safeguards: a stricter wait for new payees, saved after the confirmation went stale, asks for the passkey once and then saves', async ({ page }) => {
  await addAuthenticator(page)
  const handle = unique('sus')
  await signUp(page, handle)
  const person = personOf(handle)
  await page.goto('/safeguards')
  await page.getByText('What protects you: protective rules, new payees, household figures').click()
  await page.getByRole('button', { name: 'Change the amount or the wait' }).click()
  await page.getByLabel('For how long').selectOption('72')
  // FORCED: the confirmation the sign-up gave is ten minutes old (server/auth.ts STEPUP_MS is five); the page still believes it is fresh
  expect(force('UPDATE sessions SET stepup_at = stepup_at - 600000 WHERE user_id = ? AND stepup_at IS NOT NULL', person)).toBe(1)
  const before = steps(person)
  await page.getByRole('button', { name: /save$/i }).click()
  await expect.poll(() => hold(person)).toBe(72)
  expect(steps(person)).toBe(before + 1)
  await expect(page.getByRole('alert')).toHaveCount(0)
})
