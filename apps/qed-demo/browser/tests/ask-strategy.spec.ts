/**
 * The owner's sentence of 28 Nov 2026 typed into Ask, on the built interface (mandate section 9, release-blocking):
 *   "I want to invest 10000Rs. Make the best allocation strategy for me across 3 securities. I want to invest for 1yr and my risk appetite is high."
 * The scripted test double (not a model) answers with a Bitcoin purchase of ₹3, as the screenshot did. What is judged is QED's own code:
 * the reply is analysis; nothing is drafted, ordered or paid; the ₹3 is never shown as an intended investment. A dollar household writes
 * "10000 dollars" and reads no rupee.
 */
import { expect, type Page, test } from '../support/test.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { openHouseholdIn } from '../support/household.ts'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { APP, query } from '../support/stack.ts'
import { evidenceDir } from '../support/evidence-dir.ts'

const SHOTS = evidenceDir(['design', 'r15-ask'])

const unique = (p: string) => `${p}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
async function newOwner(page: Page, currency: 'INR' | 'USD'): Promise<string> {
  const handle = unique('strat')
  await page.goto('/')
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill(`Owner ${handle}`)
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await openHouseholdIn(page, currency, (sql, ...p) => query<{ profile_json: string | null }>(sql, ...p), handle)
  return handle
}
const SENTENCES = {
  INR: 'I want to invest 10000Rs. Make the best allocation strategy for me across 3 securities. I want to invest for 1yr and my risk appetite is high.',
  USD: 'I want to invest 10000 dollars. Make the best allocation strategy for me across 3 securities. I want to invest for 1yr and my risk appetite is high.',
} as const

for (const currency of ['INR', 'USD'] as const) {
  test(`${currency}: the strategy sentence is answered as analysis: nothing drafted, ordered or paid, and no figure of the model's shown as the owner's`, async ({ page }) => {
    await addAuthenticator(page)
    const handle = await newOwner(page, currency)
    const [person] = query<{ id: string }>('SELECT id FROM users WHERE handle = ?', handle)
    for (const [w, h] of [[1440, 900], [390, 844]] as const) {
      await page.setViewportSize({ width: w, height: h })
      await page.goto('/ask')
      await page.getByLabel('Your question').fill(SENTENCES[currency])
      await page.getByRole('button', { name: 'Ask', exact: true }).click()
      await page.waitForURL(/\/ask\?c=cnv_/)
      const reply = page.locator('.ak-reply').first()
      await expect(reply.getByText(/This is analysis, not a trade\./)).toBeVisible({ timeout: 30_000 })
      await expect(reply.getByText('This was a question, so QED drafted nothing. Asking moves no money.').or(reply.getByText(/Not drafted:/))).toBeVisible()
      const text = await page.locator('.ak-thread').innerText()
      expect(text).not.toMatch(/₹\s?3\b[^,\d]|into Bitcoin/)
      if (currency === 'USD') expect(text).not.toMatch(/₹|rupee/i)
      await expect(reply.getByRole('button', { name: /^Draft:/ })).toHaveCount(0)
      await expect(page.getByText(/Not valid/)).toHaveCount(0)
      await page.waitForTimeout(1200)
      mkdirSync(SHOTS, { recursive: true })
      await page.screenshot({ path: join(SHOTS, `strategy-${currency}-${w}.png`) })
    }
    expect(query<{ n: number }>('SELECT COUNT(*) n FROM proposals WHERE user_id = ?', person!.id)[0]).toEqual({ n: 0 })
    expect(query<{ n: number }>('SELECT COUNT(*) n FROM actions WHERE user_id = ?', person!.id)[0]).toEqual({ n: 0 })
  })
}

test('a proposal that is not valid draws its card (it once crashed the page: "Cannot read properties of undefined (reading \'length\')")', async ({ page }) => {
  await addAuthenticator(page)
  const handle = await newOwner(page, 'INR')
  const [person] = query<{ id: string }>('SELECT id FROM users WHERE handle = ?', handle)
  await page.goto('/ask')
  await page.getByLabel('Your question').fill('Invest ₹10,000 in a fund that does not exist, once.')
  await page.getByRole('button', { name: 'Ask', exact: true }).click()
  await page.waitForURL(/\/ask\?c=cnv_/)
  await expect(page.getByText(/Not valid/).first()).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText(/This page could not be drawn/)).toHaveCount(0)
  expect(query<{ n: number }>('SELECT COUNT(*) n FROM proposals WHERE user_id = ? AND state = ?', person!.id, 'invalid')[0]!.n).toBe(1)
})
