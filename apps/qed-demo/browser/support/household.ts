/**
 * Opening a household in a home currency from the set-up form, and asserting that the household that results is in it (D-253).
 * The form shows the chosen currency at once and reads its example figures in the background; "Open the household" opens nothing
 * until they are on the screen. So a spec chooses, WAITS for the figures, opens, and then checks the database: a household opened
 * in the wrong currency fails here, where it happens, and not ten steps later.
 */
import { expect, type Page } from '@playwright/test'
import { OPENING_FIELDS, SETUP_LABEL, type SetupField } from '../../shared/setup-fields.ts'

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

const PLACES: Record<string, number> = { JPY: 0, BHD: 3 } // ISO 4217's decimal places where they are not two (shared/currency.ts)
const FIGURES: SetupField[] = ['bank', 'fd', 'card', 'personalLoan', 'homeLoan', 'income', 'spending', 'personalLoanEmi', 'homeLoanEmi', 'line']

/**
 * R17 G-SETUP: set-up starts with every field empty, and every field is required. A spec fills every field explicitly, as a person
 * does: the home currency (the rupee unless the spec chose one already), then each figure still empty, typed as the example
 * household's figure in that currency (read from the server's example, GET /api/household/defaults: the figures the form once put
 * there by itself), and then, unless told not to, the example spending a household opened with the example's figures may choose
 * (the form ticked it by itself before R17 G-SETUP). A figure the spec typed itself is kept, and then the box stays locked.
 */
export async function fillHousehold(page: Page, opts: { currency?: string; exampleSpending?: boolean } = {}): Promise<void> {
  const select = page.getByLabel('Home currency')
  const chosen = await select.inputValue()
  if (!chosen || (opts.currency && chosen !== opts.currency)) await chooseHomeCurrency(page, opts.currency ?? 'INR')
  const code = await select.inputValue()
  const ex = await page.evaluate(async (c) => (await fetch(`/api/household/defaults?currency=${encodeURIComponent(c)}`, { headers: { 'x-qed-client': 'web' } })).json(), code) as { opening: Record<string, number>; profile: Record<string, number> }
  const places = PLACES[code] ?? 2
  for (const k of FIGURES) {
    const box = page.getByLabel(SETUP_LABEL[k], { exact: true })
    if (await box.count() === 0) continue // not asked where the household opens empty (test money)
    if ((await box.inputValue()).trim() !== '') continue
    const minor = (OPENING_FIELDS as readonly string[]).includes(k) ? ex.opening[k] : ex.profile[k]
    await box.fill((Number(minor ?? 0) / 10 ** places).toFixed(places))
  }
  if (opts.exampleSpending !== false) {
    const box = page.getByLabel(/Start with about three months of example spending/)
    if (await box.count() && await box.isEnabled()) await box.check()
  }
}

/** Choose, wait for the figures, open, and assert the household is in that currency. */
export async function openHouseholdIn(page: Page, code: string, query: (sql: string, ...p: string[]) => { profile_json: string | null }[], handle: string): Promise<void> {
  await chooseHomeCurrency(page, code)
  await fillHousehold(page)
  await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  expect(homeCurrencyOf(query, handle), `the household ${handle} was opened in the wrong currency`).toBe(code)
}
