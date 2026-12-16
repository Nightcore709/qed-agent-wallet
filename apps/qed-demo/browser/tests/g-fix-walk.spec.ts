/**
 * The signed-in walk's faults given to lane G-FIX (R17, 14 Dec 2026), in the browser:
 *   W-05  Repay with an amount above what is owed is refused with a plain reason before any summary; the message about an
 *         empty amount clears when an amount is typed; no figure that cannot happen is drawn.
 *   W-13  Readiness opens on plain words: since R17 H-CLEAR, the path to real money (browser/tests/readiness.spec.ts holds the words).
 *   W-15  More offers Cards only where cards are offered.
 * Each screen is also drawn at 320, 375, 768 and 1440 px in both themes, for a person to read.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Page, test } from '../support/test.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { newOwner } from '../support/vault.ts'

async function shots(page: Page, name: string): Promise<void> {
  const dir = process.env.QED_GFIX_SHOTS ?? test.info().outputPath('shots')
  mkdirSync(dir, { recursive: true })
  for (const t of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: t, reducedMotion: 'reduce' })
    await page.evaluate((t) => { document.documentElement.dataset.theme = t }, t)
    for (const w of [1440, 768, 375, 320]) {
      await page.setViewportSize({ width: w, height: 900 })
      await page.screenshot({ path: join(dir, `${name}-${w}-${t}.png`), fullPage: true })
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 })
}

test('W-05: an amount above what is owed is refused with the reason, before any summary', async ({ page }) => {
  await addAuthenticator(page)
  await newOwner(page)
  await page.goto('/pay?purpose=card')
  await expect(page.getByRole('heading', { name: 'Repay a loan or card' })).toBeVisible()
  const go = page.getByRole('button', { name: 'See what this would do' })
  await go.click()
  await expect(page.getByText('Enter an amount in rupees.')).toBeVisible()
  const amount = page.getByLabel('How much')
  await amount.fill('999999999')
  // the old message is about an empty amount: it clears; the reason for this amount stands beside the field and by the button
  await expect(page.getByText('Enter an amount in rupees.')).toHaveCount(0)
  const why = page.getByText(/^You owe ₹[\d,.]+ on the card\. The most you can repay is ₹[\d,.]+\.$/)
  await expect(why).toHaveCount(2)
  await expect(amount).toHaveAttribute('aria-invalid', 'true')
  await expect(go).toBeDisabled()
  // no summary of an amount that cannot leave the bank
  const summary = page.locator('#pay-review')
  await expect(summary).not.toContainText('99,99,99,999')
  await expect(summary).not.toContainText('taken from what is kept')
  await expect(summary).not.toContainText('Stays free after it')
  await expect(page.locator('#pay-free')).not.toContainText('99,99,99,999')
  await shots(page, 'w05-repay-refused')
  // an amount that can be repaid: the reason goes and the terms can be asked for
  await amount.fill('1000')
  await expect(why).toHaveCount(0)
  await expect(go).toBeEnabled()
  await expect(summary).toContainText('Stays free after it')
})

test('W-13 and W-15: Readiness in plain words at every width, and More without Cards for a household they are not offered to', async ({ page }) => {
  await addAuthenticator(page)
  await newOwner(page)
  await page.goto('/readiness')
  // R17 H-CLEAR: the path to real money, in plain words at every width (browser/tests/readiness.spec.ts holds the words)
  await expect(page.getByText('QED runs on paper money today, with every money task working end to end. Real money opens one route at a time, each with a licensed partner.', { exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: 'This build', exact: true })).toBeVisible()
  await shots(page, 'w13-readiness')
  await page.goto('/more')
  await expect(page.getByRole('heading', { level: 1, name: 'More' })).toBeVisible()
  await expect(page.getByRole('link', { name: /My accounts/ })).toBeVisible()
  await expect(page.getByRole('link', { name: /^Cards/ })).toHaveCount(0)
  await shots(page, 'w15-more')
})
