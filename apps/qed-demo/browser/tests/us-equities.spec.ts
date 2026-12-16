/**
 * US shares and ETFs (R14, priority 5): research a US ETF and see where its price comes from, change rupees into dollars through
 * the paper FX desk (the only way a rupee household gets them), buy with the passkey, and see the holding in dollars with its
 * rupee translation labelled as a reference, its receipt and its row in Activity. An order out of hours is refused with its reason.
 *
 * On a presentation-mode stack, so every price is synthetic and the screen says so. The stack's clock is brought forward (never
 * back) to 11:00 New York time on the next US trading day (the exchange's holiday list is read from the server module), and
 * later to that evening, when the exchange is shut.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, type Locator, type Page, test } from '../support/test.ts'
import { usualHow } from '../support/compose.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { extraPort, startExtraStack } from '../support/stack.ts'
import { NYSE_HOLIDAYS } from '../../server/us-equities.ts'
import { zonedInstant, zonedParts } from '../../shared/zone.ts'
import { fillHousehold } from '../support/household.ts' // R17 G-SETUP: every set-up field, typed

const PORT = Number(process.env.QED_US_PORT ?? extraPort(140))
test.describe.configure({ mode: 'serial' })
let s: Awaited<ReturnType<typeof startExtraStack>>
let dir = ''
let clockFile = ''
test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'qed-us-'))
  clockFile = join(dir, 'clock-offset')
  writeFileSync(clockFile, '0')
  s = await startExtraStack(PORT, { QED_PRESENTATION: '1', QED_TEST_CLOCK_FILE: clockFile, QED_SESSION_IDLE_MINUTES: '200000', QED_SESSION_MAX_MINUTES: '200000' })
})
test.afterAll(async () => { await s?.stop(); if (dir) rmSync(dir, { recursive: true, force: true }) })

const moveClockTo = (at: number): void => { writeFileSync(clockFile, String(Math.max(0, Math.round(at - Date.now())))) }
/** The next US trading day after today (New York), as an ISO day. */
function nextTradingDay(): string {
  let t = Date.now() + 86_400_000
  for (;;) {
    const p = zonedParts(t, 'America/New_York')
    if (p.weekday !== 0 && p.weekday !== 6 && !NYSE_HOLIDAYS[p.date]) return p.date
    t += 86_400_000
  }
}
const SPY = 'xus:SPY'

async function approveSheet(page: Page, title: string, action: string): Promise<Locator> {
  const sheet = page.getByRole('dialog', { name: title })
  await expect(sheet).toBeVisible()
  return sheet.getByRole('button', { name: `${action} with your passkey` }).click().then(() => sheet)
}
const bal = (userId: string, code: string): number => Number(s.query<{ v: string }>(`SELECT b.amount_text v FROM balances b JOIN accounts a ON a.id = b.account_id WHERE a.user_id = ? AND a.code = ?`, userId, code)[0]?.v ?? '0')

test('researches a US ETF, funds dollars through the FX desk, buys it with the passkey, and sees the holding in dollars with a labelled rupee translation', async ({ page }) => {
  test.setTimeout(240_000)
  await addAuthenticator(page)
  const handle = `usq${Date.now().toString(36)}`
  await page.goto(`${s.base}/`)
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill('US Owner')
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  const [u] = s.query<{ id: string }>('SELECT id FROM users WHERE handle = ?', handle)

  const day = nextTradingDay()
  const open = zonedInstant(day, '11:00', 'America/New_York')
  moveClockTo(open)
  await expect.poll(() => s.query<{ n: number }>(`SELECT COUNT(*) n FROM quotes WHERE instrument_id = ? AND price_type = 'ask' AND recv_ts >= ?`, SPY, open)[0]!.n, { timeout: 40_000 }).toBe(1)

  // 1. research: the price table says whose prices these are, the hours, and what buying needs
  await page.goto(`${s.base}/holdings?tab=trade`)
  // since R17 Trade keeps every price in its "All prices" fold, drawn once opened, on the ticket's market (src/screens/Holdings.tsx, TradePart)
  await page.locator('details.gr-fold > summary', { hasText: 'All prices' }).click()
  await page.getByRole('group', { name: 'Show prices for' }).getByRole('button', { name: 'US', exact: true }).click()
  const usHead = page.locator('#us-shares')
  await expect(usHead.getByRole('heading', { name: 'US shares and ETFs, in US dollars' })).toBeVisible()
  await expect(usHead.getByText(/Synthetic prices generated on this QED installation, never market data/)).toBeVisible()
  await expect(usHead.getByText(/9:30 am to 4:00 pm New York time/)).toBeVisible()
  await expect(page.getByRole('region', { name: /US share and ETF prices/ }).getByText('SPDR S&P 500 ETF Trust (paper, US)')).toBeVisible()
  await expect(page.getByRole('region', { name: /US share and ETF prices/ }).getByText(/^\$\d/).first()).toBeVisible()

  // 2. without dollars the order is refused plainly, with the way to get them
  await page.getByLabel('What', { exact: true }).selectOption(SPY)
  await page.getByLabel('With how much, in US dollars').fill('1200')
  await usualHow(page)
  await page.getByRole('button', { name: 'See what this would do' }).click()
  await expect(page.getByText(/change some rupees into dollars/)).toBeVisible()

  // 3. dollars come from the paper FX desk's quoted conversion, signed with the passkey
  await page.goto(`${s.base}/accounts`) // R15 final: the balances by currency and the paper FX desk are on My accounts, not Save
  await page.getByRole('button', { name: 'Change money between currencies' }).click() // R16: the desk opens from this button on My accounts
  const desk = page.locator('section.fx-desk')
  await desk.getByLabel('Into').selectOption('USD')
  await desk.getByRole('button', { name: 'Receive' }).click()
  await desk.getByLabel('Amount in USD').fill('3000')
  await desk.getByRole('button', { name: 'Get a quote' }).click()
  const quote = page.getByRole('dialog', { name: 'Approve this conversion' })
  await expect(quote.getByText('Spread', { exact: true })).toBeVisible()
  await expect(quote.getByText('Fee', { exact: true })).toBeVisible()
  await approveSheet(page, 'Approve this conversion', 'Approve and convert')
  await expect(quote).toBeHidden()
  await expect.poll(() => bal(u!.id, 'bank:USD')).toBe(300_000)
  const bankInr = bal(u!.id, 'bank')
  const lrsCountBefore = s.query<{ n: string | null }>(`SELECT amount_sum(lrs_usd_text) n FROM fx_fills WHERE user_id = ?`, u!.id)[0]!.n

  // 4. the sheet: where the price comes from, the hours, the commission, the dollars it takes, the rupee translation as a reference
  await page.goto(`${s.base}/holdings?tab=trade`)
  await page.getByLabel('What', { exact: true }).selectOption(SPY)
  await page.getByLabel('With how much, in US dollars').fill('1200')
  await usualHow(page)
  await page.getByRole('button', { name: 'See what this would do' }).click()
  const sheet = page.getByRole('dialog', { name: 'Approve this order' })
  await expect(sheet).toBeVisible()
  await expect(sheet.getByText('a paper US exchange, on paper')).toBeVisible()
  await expect(sheet.getByText('Synthetic', { exact: true }).first()).toBeVisible()
  await expect(sheet.getByText('9:30 am to 4:00 pm New York time, Monday to Friday, except NYSE holidays')).toBeVisible()
  await expect(sheet.getByText('Commission (modelled)', { exact: true })).toBeVisible()
  await expect(sheet.getByText('Leaves your US-dollar balance')).toBeVisible()
  await expect(sheet.getByText(/reference rate of ₹92\.4986/)).toBeVisible()
  await expect(sheet.getByText(/not a price anyone can trade at/)).toBeVisible()
  // the order's states, in the one US vocabulary (lib/us-order-state.ts), before anything is sent; no Finnhub link on a synthetic price
  await expect(sheet.getByText('Order status')).toBeVisible()
  await expect(sheet.getByText('Pending', { exact: true })).toBeVisible()
  await expect(sheet.getByText(/If it goes through: Filled\. Otherwise: Rejected\./)).toBeVisible()
  await expect(sheet.getByRole('link', { name: 'Market data: Finnhub' })).toHaveCount(0)
  await sheet.getByRole('button', { name: 'Approve and send with your passkey' }).click()
  await expect(page).toHaveURL(/\/record\/act_/)
  const actionId = page.url().split('/record/')[1]!
  await expect.poll(() => s.query<{ state: string }>('SELECT state FROM actions WHERE id = ?', actionId)[0]?.state, { timeout: 40_000 }).toBe('done')

  // 5. the books: dollars left the dollar balance, not a rupee left the bank, nothing more was counted toward the remittance limit
  const [fill] = s.query<{ qty: number; amount: number; fee: number; tax: number; price: string }>(`SELECT f.qty, f.amount, f.fee, f.tax, f.price FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id JOIN actions a ON a.economic_id = o.client_ref WHERE a.id = ?`, actionId)
  expect(fill!.qty).toBeGreaterThan(0)
  expect(bal(u!.id, 'bank')).toBe(bankInr)
  expect(bal(u!.id, 'bank:USD')).toBe(300_000 - fill!.amount - fill!.fee - fill!.tax)
  expect(bal(u!.id, `pos:${SPY}`)).toBe(fill!.qty)
  expect(s.query<{ n: string | null }>(`SELECT amount_sum(lrs_usd_text) n FROM fx_fills WHERE user_id = ?`, u!.id)[0]!.n).toBe(lrsCountBefore)

  // 6. its receipt and its record, in dollars, never as rupees
  await expect(page.getByRole('heading', { name: 'What moved, and how it ended' })).toBeAttached()
  await expect(page.locator('.ac-hero-fig')).toContainText('USD')
  await expect(page.getByText(/left your US-dollar balance/).first()).toBeVisible()
  await expect(page.locator('.ac-hero-fig')).not.toContainText('₹')

  // 7. Grow: the holding in dollars, with its rupee translation labelled as a reference and its source named
  await page.goto(`${s.base}/holdings`)
  // since R16 a holding is a compact row; its dollar figures and their labels are in its detail, drawn once the row is opened
  await page.locator('tr.gr-h-row').filter({ hasText: 'SPDR S&P 500' }).getByRole('button', { name: /details and actions/ }).click()
  const row = page.locator('tr.gr-h-act')
  await expect(row).toContainText(/\$[\d,]+\.\d\d in US dollars/)
  await expect(row).toContainText('Translated at ₹92.4986 to the dollar')
  await expect(row).toContainText(/European Central Bank/); await expect(row).not.toContainText(/FBIL/)
  await expect(row).toContainText(/not a price anyone can trade at/)
  await expect(row).toContainText(/Synthetic/) // the holdings price label: its state, source and exchange
  await expect(row).toContainText(/synthetic-markets; exchange/)

  // 8. Activity: its row says what moved in dollars
  await page.goto(`${s.base}/activity?view=folders`) // R15: Activity opens on its ledger; the receipt is in the Receipts folder, under Records
  await expect(page.getByRole('link', { name: /Buy USD.1,200\.00 of SPDR S&P 500 ETF Trust/ }).first()).toBeVisible() // its receipt, in dollars
  await page.getByRole('button', { name: 'Ledger', exact: true }).click()
  // since R16 each ledger entry is a button that opens its detail in place (src/screens/Activity.tsx Entry, fb42fc23): what the order
  // left, in dollars, is in this entry's detail
  const entry = page.getByRole('region', { name: 'Ledger, newest first' }).getByRole('listitem').filter({ hasText: 'SPDR S&P 500 ETF Trust' })
  // R17 FIX-UI-A (SPECS-M finding 3): closed, the entry shows what the order took from the US-dollar balance, in dollars and signed, as a rupee
  // entry shows its rupees (until this its amount was blank); never a rupee figure
  const paid = `USD ${((fill!.amount + fill!.fee + fill!.tax) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  await expect(entry.locator('.ac-e-amt')).toHaveText(`−${paid}`)
  await expect(entry.locator('.ac-e-amt')).toBeVisible()
  await entry.locator('button[aria-expanded="false"]').click()
  await expect(entry.getByText(`${paid} paid from your US-dollar balance`)).toBeVisible()

  // 9. after the close the sheet says the exchange is shut, and an order sent anyway is refused before anything is held
  const evening = zonedInstant(day, '17:00', 'America/New_York')
  moveClockTo(evening)
  await expect.poll(() => s.query<{ n: number }>(`SELECT COUNT(*) n FROM quotes WHERE instrument_id = ? AND price_type = 'ask' AND recv_ts >= ?`, SPY, evening)[0]!.n, { timeout: 40_000 }).toBe(1)
  await page.goto(`${s.base}/holdings?tab=trade`)
  await page.getByLabel('What', { exact: true }).selectOption(SPY)
  await page.getByLabel('With how much, in US dollars').fill('1000')
  await usualHow(page)
  await page.getByRole('button', { name: 'See what this would do' }).click()
  const late = page.getByRole('dialog', { name: /^(Approve this order|This order cannot be sent)$/ })
  await expect(late.getByText(/The US exchange is closed\./).first()).toBeVisible()
  await expect(late.getByText('It is refused: the exchange is closed')).toBeVisible()
  // the approve controls are disabled, with the reason beside them
  await expect(late.getByRole('button', { name: 'Approve and send with your passkey' })).toHaveCount(0)
  await expect(late.getByRole('button', { name: /^Hold to approve and send/ })).toHaveCount(0)
  await expect(late.locator('#blocked-why')).toContainText(/This cannot be sent now\..*market order is refused while the exchange is shut/)
  // synthetic prices carry no Finnhub attribution (the observed case is unit-tested: src/ui/attribution.test.ts, server/us-provider.test.ts)
  await expect(late.getByRole('link', { name: 'Market data: Finnhub' })).toHaveCount(0)
})
