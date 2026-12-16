/**
 * R14 (UX final) held the ledger's column labels under the top bar while the rows scrolled. R16 (fb42fc23) replaced the
 * ledger's table with one compact row per entry under a small day heading: there are no column labels to pin, and each row
 * says itself what it is (the time, what happened, who decided, the amount and the outcome). What this file holds now:
 * the rows scroll under a solid top bar, never read through it, and a row reads whole without a column label, at 1440
 * and 390 px in a short window. Presentation only; nothing here authorises anything.
 */
import { expect, type Page, test } from '../support/test.ts'
import { addPayeeOnSpend, choosePayeeOnSpend } from '../support/payee.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { extraPort, startExtraStack } from '../support/stack.ts'
import { fillHousehold } from '../support/household.ts' // R17 G-SETUP: every set-up field, typed

const PORT = Number(process.env.QED_R14_STICKY_PORT ?? extraPort(118))
test.describe.configure({ mode: 'serial' })
let s: Awaited<ReturnType<typeof startExtraStack>>
test.beforeAll(async () => { s = await startExtraStack(PORT, {}) })
test.afterAll(async () => { await s?.stop() })

async function newOwner(page: Page): Promise<void> {
  await page.goto(`${s.base}/`)
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(`st${Date.now().toString(36)}`)
  await page.getByLabel('Name to sign with').fill('Meera Iyer')
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
}

test('the ledger\'s rows scroll under a solid top bar and each row reads whole without a column label', async ({ page }) => {
  test.setTimeout(180_000)
  await addAuthenticator(page)
  await newOwner(page)
  // records for the ledger: three small payments, each approved with the passkey, each filed on the day
  await page.goto(`${s.base}/pay`)
  await addPayeeOnSpend(page, 'Ravi Kumar', 'ravi.kumar@upi')
  for (const amount of ['110', '230', '350']) {
    await page.goto(`${s.base}/pay`)
    await choosePayeeOnSpend(page, 'ravi.kumar@upi')
    await page.getByLabel('How much').fill(amount)
    await page.getByRole('button', { name: 'See what this would do' }).click()
    const sheet = page.getByRole('dialog')
    await sheet.getByRole('button', { name: 'Approve and send with your passkey' }).click()
    await expect(sheet).toBeHidden()
  }
  for (const [w, h] of [[1440, 520], [390, 520]] as const) {
    await page.setViewportSize({ width: w, height: h })
    await page.goto(`${s.base}/activity?view=list`)
    const book = page.getByRole('region', { name: 'Ledger, newest first' })
    // the rows sit under their day's heading; the three payments to one payee on one day are one row that says so, with
    // its time, who decided, the sum and the outcome: no column label is needed to read it
    await expect(book.getByRole('heading', { level: 3, name: /^Today/ })).toBeVisible()
    const row = book.getByRole('button', { name: /Paid Ravi Kumar/ })
    await expect(row).toHaveCount(1)
    await expect(row).toContainText('3 times')
    await expect(row).toContainText('By you')
    await expect(row).toContainText('−₹690.00')
    await expect(row).toContainText('Completed')
    await expect(row.locator('time')).toHaveText(/^\d\d:\d\d$/)
    // scrolled as far as the page goes, toward the rows: what passes under the top bar is never read through it, as the bar
    // is solid (its ground's alpha, drawn on a canvas so any colour syntax reads the same)
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }))
    const alpha = await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = c.height = 1
      const g = c.getContext('2d')!; g.fillStyle = getComputedStyle(document.querySelector('.topbar')!).backgroundColor; g.fillRect(0, 0, 1, 1)
      return g.getImageData(0, 0, 1, 1).data[3]! / 255
    })
    expect(alpha, `${w}px: the top bar is solid`).toBeGreaterThanOrEqual(0.95)
  }
})
