/**
 * US returns on Grow (R14): change rupees into dollars through the FX desk, buy a US ETF, sell part of it (both with the passkey),
 * then read Grow: the one-line US summary, the value and unrealised gain in dollars on the holding, and the "Returns" disclosure
 * (closed until opened) with the cost basis, realised gain, fees, total return, the rupee view with its rate and source, and the
 * reason the annualised rate is not shown (held less than a year). Figures are checked against the fills in the database.
 * Screenshots (1440 and 390 px, light and dark) go to QED_SHOTS when it is set.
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

const PORT = Number(process.env.QED_US_PORT ?? extraPort(142))
test.describe.configure({ mode: 'serial' })
let s: Awaited<ReturnType<typeof startExtraStack>>
let dir = ''
let clockFile = ''
test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'qed-usr-'))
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

test('buys a US ETF, sells part, and Grow reports the returns in dollars and rupees; the annual rate is withheld with its reason', async ({ page }) => {
  test.setTimeout(240_000)
  await addAuthenticator(page)
  // an uncaught exception on any page of this journey fails it: a page that cannot draw must not pass as "slow" (see the sell page below)
  const pageErrors: string[] = []
  page.on('pageerror', (e) => pageErrors.push(`${e.name}: ${e.message}`))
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

  const buy = async (): Promise<string> => {
    await page.goto(`${s.base}/holdings?tab=trade`)
    await page.getByLabel('What', { exact: true }).selectOption(SPY)
    await page.getByLabel('With how much, in US dollars').fill('1200')
    await usualHow(page)
    await page.getByRole('button', { name: 'See what this would do' }).click()
    await approveSheet(page, 'Approve this order', 'Approve and send')
    await expect(page).toHaveURL(/\/record\/act_/)
    return page.url().split('/record/')[1]!
  }
  const boughtId = await buy()
  await expect.poll(() => s.query<{ state: string }>('SELECT state FROM actions WHERE id = ?', boughtId)[0]?.state, { timeout: 40_000 }).toBe('done')
  const held = bal(u!.id, `pos:${SPY}`)
  expect(held).toBeGreaterThan(1)

  // sell one share
  await page.goto(`${s.base}/holdings?sell=${SPY}#ticket`)
  // the sell page (R15 regression: in R14's one run this page was reported blank). The ticket is drawn with the sell side chosen, the
  // ETF preset and the holding stated; the quantity box is named "shares" for a US ETF as for a US share.
  const ticket = page.locator('#ticket')
  await expect(ticket.getByRole('heading', { name: 'Buy or sell by hand' })).toBeVisible()
  await expect(ticket.getByLabel('What', { exact: true })).toHaveValue(SPY)
  await expect(ticket.getByRole('button', { name: 'Sell', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(ticket.getByText(`You hold ${held}.`)).toBeVisible()
  expect(await page.evaluate(() => document.getElementById('root')!.innerText.length)).toBeGreaterThan(1000)
  await page.getByLabel('How many shares').fill('1')
  await usualHow(page)
  await page.getByRole('button', { name: 'See what this would do' }).click()
  await approveSheet(page, 'Approve this order', 'Approve and send')
  await expect(page).toHaveURL(/\/record\/act_/)
  const soldId = page.url().split('/record/')[1]!
  // a US sale fills at once and stays "working" until its money settles (T+1): its record says Awaiting settlement
  await expect.poll(() => s.query<{ n: number }>(`SELECT COUNT(*) n FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE f.user_id = ? AND o.venue = 'paper-us-exchange'`, u!.id)[0]!.n, { timeout: 40_000 }).toBe(2)
  expect(s.query<{ state: string }>('SELECT state FROM actions WHERE id = ?', soldId)[0]?.state).toBe('working')
  await expect(page.getByText('Awaiting settlement').first()).toBeVisible()
  expect(bal(u!.id, `pos:${SPY}`)).toBe(held - 1)

  // the fills, as the books hold them
  const fills = s.query<{ side: string; qty: number; amount: number; fee: number; tax: number }>(`SELECT f.side, f.qty, f.amount, f.fee, f.tax FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE f.user_id = ? AND o.venue = 'paper-us-exchange' ORDER BY f.ts, f.rowid`, u!.id)
  expect(fills.map((f) => f.side)).toEqual(['buy', 'sell'])
  const [b, sl] = fills as [typeof fills[0], typeof fills[0]]
  const lotCost = b.amount + b.fee + b.tax
  // Rule (server/ledger.ts costSold / openLotCost): the cost of the part sold is the FLOOR of cost x sold / bought;
  // the lot still held keeps the remainder, so its cost basis reads up to one cent higher. Sold here: 1 share.
  const consumed = Math.floor(lotCost * 1 / b.qty)
  const realised = sl.amount - sl.fee - sl.tax - consumed
  const fees = b.fee + sl.fee

  // Grow
  await page.goto(`${s.base}/holdings`)
  const sum = page.locator('.ur-sum')
  await expect(sum).toContainText('US shares')
  await expect(sum).toContainText(/total return/)
  await expect(sum).toContainText('Annualised: not shown, held 0 days (needs a full year)')
  await expect(sum).toContainText('not a taxable transaction')
  await page.locator('details.ur-port > summary').click()
  const port = page.locator('details.ur-port')
  await expect(port).toContainText('Total, in US dollars'); await expect(port).toContainText('Sale money on its way')
  await expect(port).toContainText(/In rupees, translated once: .* at ₹92\.4986 to the dollar \(historical reference rate of 9 Dec 2026: European Central Bank euro foreign exchange reference rates/)
  await expect(port).toContainText('not brokerage holdings, remittances or taxable events')
  // since R16 a holding is a compact row whose detail (its dollar figures, their labels and its returns) is drawn once the row is
  // opened (src/screens/Holdings.tsx)
  await page.locator('tr.gr-h-row').filter({ hasText: 'SPDR S&P 500' }).getByRole('button', { name: /details and actions/ }).click()
  await expect(page.locator('tr.gr-h-act')).toContainText(/\$[\d,]+\.\d\d in US dollars/)
  const ur = page.locator('[data-testid="us-returns"]').first()
  await expect(ur).toContainText(/Unrealised/)
  const det = ur.locator('details.ur-det')
  await expect(det).not.toHaveAttribute('open', '')
  await det.locator(':scope > summary').focus()
  await page.keyboard.press('Enter')
  await expect(det).toHaveAttribute('open', '')
  const text = (await det.innerText()).replace(/\s+/g, ' ')
  const fmt = (c: number): string => (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })
  expect(text).toContain(`Cost basis`)
  expect(text).toContain(`USD ${fmt(lotCost - consumed)}`)
  expect(text).toContain(`Realised gain`)
  expect(text).toContain(`${realised < 0 ? '−' : '+'}USD ${fmt(Math.abs(realised))}`)
  expect(text).toContain(`Fees paid`)
  expect(text).toContain(`USD ${fmt(fees)}`)
  expect(text).toContain('No dividends or splits recorded for your holding period')
  expect(text).toContain('Security effect'); expect(text).toContain('Exchange-rate effect')
  expect(text).toMatch(/at ₹92\.4986 to the dollar, historical reference rate of 9 Dec 2026: European Central Bank/)
  expect(text).toContain('Annualised: not shown, held 0 days (needs a full year).')
  expect(text).toContain('not brokerage holdings, remittances or taxable events')
  // the rupee split is whole paise and adds up: security + exchange-rate = gain
  const rowOf = async (label: string): Promise<number> => {
    const dd = (await det.locator('.ur-lines > div').filter({ has: page.locator('dt', { hasText: label }) }).locator('dd').first().innerText()).replace(/\s+/g, '')
    const m = /^([+−]?)₹([\d,]+\.\d\d)$/.exec(dd)
    if (!m) throw new Error(`no rupee figure in ${label}: ${dd}`)
    return (m[1] === '−' ? -1 : 1) * Math.round(Number(m[2]!.replace(/,/g, '')) * 100)
  }
  expect((await rowOf('Security effect')) + (await rowOf('Exchange-rate effect'))).toBe(await rowOf('Gain in rupees'))

  // no sideways scroll at 320 px, and the figures stay inside the page
  for (const w of [1440, 390, 320]) {
    await page.setViewportSize({ width: w, height: 900 })
    await page.goto(`${s.base}/holdings`)
    await page.locator('details.ur-det > summary').first().click()
    await expect(page.locator('.ur-lines').first()).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true)
  }
  if (process.env.QED_SHOTS) {
    for (const w of [1440, 390]) for (const scheme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width: w, height: 900 })
      await page.emulateMedia({ colorScheme: scheme })
      await page.goto(`${s.base}/holdings`)
      const d = page.locator('details.ur-det').first()
      if (!(await d.evaluate((e) => (e as HTMLDetailsElement).open))) await d.locator(':scope > summary').click()
      await d.scrollIntoViewIfNeeded()
      await page.locator('.ur-sum').screenshot({ path: join(process.env.QED_SHOTS, `summary-${w}-${scheme}.png`) })
      await page.locator('[data-testid="us-returns"]').first().locator('xpath=ancestor::*[self::td or self::li][1]').screenshot({ path: join(process.env.QED_SHOTS, `returns-${w}-${scheme}.png`) })
      await page.screenshot({ path: join(process.env.QED_SHOTS, `grow-${w}-${scheme}.png`), fullPage: true })
    }
  }
  expect(pageErrors).toEqual([])
})
