/**
 * Opening a household in a home currency from the set-up form, and asserting that the household that results is in it (D-253).
 * The form shows the chosen currency at once and reads its example figures in the background; "Open the household" opens nothing
 * until they are on the screen. So a spec chooses, WAITS for the figures, opens, and then checks the database: a household opened
 * in the wrong currency fails here, where it happens, and not ten steps later.
 */
import { expect, type Page } from '@playwright/test'

const SIGN: Record<string, RegExp> = { INR: /₹/, USD: /USD/, GBP: /£/, EUR: /€/, HKD: /HKD/, CNY: /CNY/, CNH: /CNH/, JPY: /JPY/, AED: /AED/, SGD: /SGD/ }

/** Choose the currency on the set-up form and wait until its example figures are the ones on the screen. */
export async function chooseHomeCurrency(page: Page, code: string): Promise<void> {
  await page.getByLabel('Home currency').selectOption(code)
  await expect(page.getByLabel('Home currency')).toHaveValue(code)
  await expect(page.getByRole('button', { name: 'Open the household' })).toBeEnabled({ timeout: 15_000 })
  await expect(page.locator('.sp-figure')).toContainText(SIGN[code] ?? new RegExp(code))
}

/** The home currency a household's profile records (the rupee writes nothing), read from the stack's database. */
export function homeCurrencyOf(query: (sql: string, ...p: string[]) => { profile_json: string | null }[], handle: string): string {
  const [u] = query('SELECT profile_json FROM users WHERE handle = ?', handle)
  const p = u?.profile_json ? (JSON.parse(u.profile_json) as { setup?: boolean; homeCurrency?: string }) : null
  if (!p?.setup) throw new Error(`${handle} has not opened a household`)
  return p.homeCurrency ?? 'INR'
}

/** Choose, wait for the figures, open, and assert the household is in that currency. */
export async function openHouseholdIn(page: Page, code: string, query: (sql: string, ...p: string[]) => { profile_json: string | null }[], handle: string): Promise<void> {
  await chooseHomeCurrency(page, code)
  await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  expect(homeCurrencyOf(query, handle), `the household ${handle} was opened in the wrong currency`).toBe(code)
}
