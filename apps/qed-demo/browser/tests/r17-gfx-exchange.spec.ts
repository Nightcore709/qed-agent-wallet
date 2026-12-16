/**
 * R17 G-FX (14 Dec): the exchange's own surfaces, as the signed-in walk found them on 535350ea (g-walk faults W-08, W-09, W-10, W-19
 * and its addition). A rupee household changes rupees into US dollars on My accounts and approves with the virtual passkey (Chrome):
 *   W-09  the sheet's "You pay" is what leaves the bank, the fee included, and its headline names the fee;
 *   W-10  the sheet's scheme line groups the dollar ceiling in thousands (USD 250,000.00), never the Indian way;
 *   W-08  My accounts' bank account and "You have" change at once, without a reload, to the balance the database holds;
 *   W-19  Activity lists the conversion (by you, completed, one figure, the fee named), a search for "USD" finds it, its record is its
 *         receipt (the fingerprint checked in the browser), Records lists the receipt, and Home's recent activity shows one figure for
 *         what left the bank with the fee named.
 * Every figure is read from the database or from the sheet, never assumed: pricing is G-RATES' lane, and its rates may change.
 *
 *   QED_BROWSER_PORT=16800 HEAVY_TAKE=1 zsh ../../tooling/scripts/heavy.sh npx playwright test -c browser/playwright.config.ts --project=chrome --workers=1 browser/tests/r17-gfx-exchange.spec.ts
 */
import { expect, test } from '../support/test.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { openHouseholdIn } from '../support/household.ts'
import { query } from '../support/stack.ts'

test.use({ actionTimeout: 30_000 })

const unique = (p: string): string => `${p}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
const bankOf = (userId: string): bigint => BigInt(query<{ t: string }>(`SELECT b.amount_text t FROM balances b JOIN accounts a ON a.id = b.account_id WHERE a.user_id = ? AND a.code = 'bank'`, userId)[0]!.t)
/** Rupees as the screens write them, worked out here: the lakh and crore grouping, two decimals, a true minus. */
function rupees(minor: bigint): string {
  const neg = minor < 0n, a = neg ? -minor : minor
  const whole = (a / 100n).toString(), paise = (a % 100n).toString().padStart(2, '0')
  return `${neg ? '−' : ''}₹${whole.replace(/(\d)(?=(\d\d)+\d$)/g, '$1,')}.${paise}`
}
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

test('a rupee household changes rupees into dollars: the sheet states the total and the fee, My accounts follows at once, Activity, Records and Home list it with its receipt', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'the conversion is approved with the virtual passkey, which only Chrome has')
  test.setTimeout(180_000)
  await addAuthenticator(page)
  const handle = unique('gfx')
  await page.goto('/')
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill(`Owner ${handle}`)
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await openHouseholdIn(page, 'INR', (sql, ...p) => query<{ profile_json: string | null }>(sql, ...p), handle)
  const userId = query<{ id: string }>('SELECT id FROM users WHERE handle = ?', handle)[0]!.id
  const opening = bankOf(userId)

  await page.goto('/accounts')
  const bankRow = page.getByRole('list', { name: 'What you have' }).getByRole('listitem').filter({ has: page.getByRole('link', { name: 'Bank account' }) })
  await expect(bankRow).toContainText(rupees(opening))
  await page.getByRole('button', { name: 'Change money between currencies' }).click()
  const desk = page.getByRole('region', { name: 'Change money between currencies' })
  await desk.getByLabel('Amount in USD').fill('100')
  await desk.getByRole('button', { name: 'Get a quote' }).click()
  const sheet = page.getByRole('dialog', { name: 'Approve this conversion' })
  await expect(sheet.locator('article dt').first()).toBeVisible()
  const lines = await sheet.locator('article dt').evaluateAll((dts) => dts.map((dt) => ({ label: (dt.textContent ?? '').trim(), value: (dt.nextElementSibling?.querySelector('strong')?.textContent ?? '').replace(/\s+/g, ' ').trim(), note: (dt.nextElementSibling?.querySelector('.doc-note')?.textContent ?? '').replace(/\s+/g, ' ').trim() })))
  const line = (label: string) => lines.find((l) => l.label === label)
  const fee = line('Fee')!.value, pays = line('You pay')!
  expect(fee).toMatch(/^₹[\d,]+\.\d\d$/)

  // W-09: the headline names the fee, and "You pay" states what leaves the bank with the fee in it, split in its note
  await expect(sheet.getByRole('article', { name: new RegExp(`^Change ₹[\\d,]+\\.\\d\\d into USD 100\\.00, plus the ${esc(fee)} fee$`) })).toBeVisible()
  expect(pays.note).toContain(`and the ${fee} fee: what leaves your bank account`)
  // W-10: the scheme's ceiling in dollars, grouped in thousands
  expect(line('Liberalised Remittance Scheme')?.value).toMatch(/^USD 100\.00 of USD 250,000\.00 this financial year$/)

  await sheet.getByRole('button', { name: 'Approve and convert with your passkey' }).click()
  await expect(sheet).toBeHidden()
  await expect.poll(() => bankOf(userId)).toBeLessThan(opening)
  const after = bankOf(userId)
  // W-09: what was signed as "You pay" is exactly what left the bank
  expect(pays.value).toBe(rupees(opening - after))
  // the fill on the desk states the same figure
  await expect(desk.getByRole('article', { name: 'The conversion' })).toContainText(pays.value)

  // W-08: the figures above the desk follow at once, without a reload
  await expect(bankRow).toContainText(rupees(after), { timeout: 10_000 })
  await expect(page.locator('.acc-sum')).not.toContainText(rupees(opening))

  // W-19: Activity lists it, by you and completed, with one figure for what left the bank and the fee named; "USD" finds it
  const what = `Changed rupees into USD 100.00 with a ${fee} fee`
  await page.goto('/activity')
  const row = page.getByRole('button', { name: new RegExp(`${esc(what)}.*${esc(rupees(after - opening))}.*Completed`) })
  await expect(row).toBeVisible()
  await page.getByRole('search', { name: 'Find in the ledger' }).getByLabel('Search').fill('USD')
  await expect(row).toBeVisible()
  await expect(page.getByText(/Showing 1 of \d+ entr/)).toBeVisible()
  await row.click()
  await page.getByRole('link', { name: 'Open the record' }).click()
  await expect(page).toHaveURL(/\/receipts\/rcp_/)
  const receiptAt = new URL(page.url()).pathname
  await expect(page.getByRole('heading', { level: 1, name: /^Receipt no\. \d+$/ })).toBeVisible()
  await expect(page.getByRole('main')).toContainText(`${what}.`)
  await expect(page.getByRole('main')).toContainText(rupees(opening - after))
  await expect(page.getByRole('main')).toContainText('Fingerprint matches')

  // W-19: Records lists the receipt
  await page.goto('/activity')
  await page.getByRole('group', { name: 'What to show' }).getByRole('button', { name: 'Records', exact: true }).click()
  await page.getByRole('group', { name: 'Show the records as' }).getByRole('button', { name: 'List' }).click()
  await expect(page.getByRole('region', { name: 'Receipts' }).getByRole('link', { name: new RegExp(`^No\\. \\d+: ${esc(what)}$`) })).toBeVisible()

  // W-19, its addition: Home's recent activity shows one figure for what left the bank, the fee named, by you
  await page.goto('/')
  const recent = page.getByRole('region', { name: 'Recent activity' }).getByRole('listitem').filter({ hasText: what })
  await expect(recent).toContainText(rupees(after - opening))
  await expect(recent).toContainText('By you')
  // the rupees changed at the rate are not a second figure beside it (a two-decimal figure's digits are its paise, exactly)
  await expect(recent).not.toContainText(rupees(opening - after - BigInt(fee.replace(/\D/g, ''))))

  // Only when GFX_SHOTS names a folder: the screens this lane touched, at 1440, 768, 375 and 320 px in both themes, for the lane to read
  // at full size before it reports (R17 lane rules). Each pass changes USD 10.00 more, so the fill card is drawn too.
  const shots = process.env.GFX_SHOTS
  if (!shots) return
  for (const theme of ['light', 'dark'] as const) {
    for (const width of [1440, 768, 375, 320]) {
      const tag = `${width}-${theme}`
      await page.setViewportSize({ width, height: 900 })
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
      await page.evaluate((t) => { localStorage.setItem('qed-theme', t) }, theme)
      await page.goto('/accounts')
      await page.getByRole('button', { name: 'Change money between currencies' }).click()
      await desk.getByLabel('Amount in USD').fill('10')
      await desk.getByRole('button', { name: 'Get a quote' }).click()
      await expect(sheet.locator('article dt').first()).toBeVisible()
      await sheet.getByText('You pay', { exact: true }).scrollIntoViewIfNeeded()
      await sheet.screenshot({ path: `${shots}/sheet-${tag}.png` })
      await sheet.getByRole('button', { name: 'Approve and convert with your passkey' }).click()
      await expect(sheet).toBeHidden()
      const fill = desk.getByRole('article', { name: 'The conversion' })
      await fill.scrollIntoViewIfNeeded()
      await page.locator('.acc-sum').screenshot({ path: `${shots}/accounts-sum-${tag}.png` })
      await fill.screenshot({ path: `${shots}/fill-${tag}.png` })
      await page.goto('/activity')
      await page.getByRole('search', { name: 'Find in the ledger' }).getByLabel('Search').fill('USD')
      await page.getByRole('button', { name: new RegExp(esc(what)) }).first().click()
      await page.screenshot({ path: `${shots}/activity-${tag}.png`, fullPage: true })
      await page.goto(receiptAt)
      await expect(page.getByRole('main')).toContainText('Fingerprint matches')
      await page.screenshot({ path: `${shots}/receipt-${tag}.png`, fullPage: true })
      await page.goto('/')
      const region = page.getByRole('region', { name: 'Recent activity' })
      await region.scrollIntoViewIfNeeded()
      await region.screenshot({ path: `${shots}/home-recent-${tag}.png` })
    }
  }
})
