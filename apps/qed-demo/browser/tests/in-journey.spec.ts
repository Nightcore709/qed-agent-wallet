/**
 * The Indian equivalent of the US journey (R15), on the existing paper exchange and an ETF (Nifty 50 BeES): find it, read its quote and
 * chart, price the order, approve it with the passkey, see the fill, hold it, sell part, see the money on its way until T+1, settle,
 * read the gain and reconcile; and two refusals (the exchange shut, a sale of more than is held). Exact figures come from the books.
 * Nothing new is built here: it exercises what exists and records what is missing (see the gaps named in the comments marked GAP).
 * Prices are frozen (a test-stack-only switch, server/securities.ts) so the chart, quote, sheet and receipt can be compared exactly.
 */
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, type Locator, type Page, test } from '../support/test.ts'
import { usualHow } from '../support/compose.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { extraPort, startExtraStack } from '../support/stack.ts'
import { fillHousehold } from '../support/household.ts' // R17 G-SETUP: every set-up field, typed

const PORT = Number(process.env.QED_IN_PORT ?? extraPort(146))
test.describe.configure({ mode: 'serial' })
let s: Awaited<ReturnType<typeof startExtraStack>>
let dir = '', clockFile = '', freezeFile = ''
test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'qed-inj-'))
  clockFile = join(dir, 'clock-offset'); freezeFile = join(dir, 'freeze')
  writeFileSync(clockFile, '0'); writeFileSync(freezeFile, '1')
  s = await startExtraStack(PORT, { QED_PRESENTATION: '1', QED_TEST_CLOCK_FILE: clockFile, QED_TEST_SYNTHETIC_FREEZE_FILE: freezeFile, QED_SESSION_IDLE_MINUTES: '200000', QED_SESSION_MAX_MINUTES: '200000' })
})
test.afterAll(async () => { await s?.stop(); if (dir) rmSync(dir, { recursive: true, force: true }) })

const moveClockTo = (at: number): void => { writeFileSync(clockFile, String(Math.max(0, Math.round(at - Date.now())))) }
const dump = (label: string, text: string): void => { if (process.env.QED_DUMP) appendFileSync(process.env.QED_DUMP, `--- ${label}\n${text}\n`) }
function weekdayAfter(skip = 0): string {
  let t = Date.now() + 19_800_000 + 86_400_000, left = skip
  for (;;) { const d = new Date(t); if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) { if (left === 0) return d.toISOString().slice(0, 10); left-- } t += 86_400_000 }
}
const ETF = 'xchg:NIFTYBEES', NAME = 'Nifty 50 BeES'
const bal = (userId: string, code: string): bigint => BigInt(s.query<{ v: string }>(`SELECT b.amount_text v FROM balances b JOIN accounts a ON a.id = b.account_id WHERE a.user_id = ? AND a.code = ?`, userId, code)[0]?.v ?? '0')
const quoteOf = (type: string): { price: string; recv: number } => { const r = s.query<{ price: string; recv_ts: number }>(`SELECT price, recv_ts FROM quotes WHERE instrument_id = ? AND price_type = ?`, ETF, type)[0]!; return { price: r.price, recv: r.recv_ts } }
const paise = (price: string): bigint => { const [d, c = ''] = price.split('.'); return BigInt(d!) * 100n + BigInt(c.padEnd(2, '0').slice(0, 2)) }
async function approveSheet(page: Page, title: string): Promise<Locator> {
  const sheet = page.getByRole('dialog', { name: title })
  await expect(sheet).toBeVisible({ timeout: 40_000 })
  await sheet.getByRole('button', { name: 'Approve and send with your passkey' }).click()
  return sheet
}
const fillsOf = (uid: string) => s.query<{ side: string; qty: number; price: string; amount: number; fee: number; tax: number; ts: number }>(`SELECT side, qty, price, amount, fee, tax, ts FROM pv_fills WHERE user_id = ? AND instrument_id = ? ORDER BY ts, rowid`, uid, ETF)

test('an Indian ETF: find, quote, costs, approval, fill, holding, sale, T+1 settlement, gain, receipt and reconciliation; a shut exchange and an oversold sale are refused', async ({ page }) => {
  test.setTimeout(420_000)
  await addAuthenticator(page)
  const pageErrors: string[] = []
  page.on('pageerror', (e) => pageErrors.push(`${e.name}: ${e.message}`))
  const handle = `inj${Date.now().toString(36)}`
  await page.goto(`${s.base}/`)
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill('India Journey')
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  const uid = s.query<{ id: string }>('SELECT id FROM users WHERE handle = ?', handle)[0]!.id

  const day = weekdayAfter()
  const open = Date.parse(`${day}T11:00:00+05:30`)
  moveClockTo(open)
  await expect.poll(() => s.query<{ n: number }>(`SELECT COUNT(*) n FROM quotes WHERE instrument_id = ? AND price_type = 'ask' AND recv_ts >= ?`, ETF, open)[0]!.n, { timeout: 40_000 }).toBe(1)

  // ---- FIND: the price table and the chart agree with the database
  // since R17 Trade keeps every price in its "All prices" fold, which opens on the ticket's market (a fund), and the chart in
  // its "Price history" fold, each drawn once opened (src/screens/Holdings.tsx, TradePart)
  await page.goto(`${s.base}/holdings?tab=trade`)
  const bid = quoteOf('bid'), ask = quoteOf('ask')
  const inr = (p: string): string => `₹${Number(p).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  const openSharePrices = async (): Promise<void> => {
    await page.locator('details.gr-fold > summary', { hasText: 'All prices' }).click()
    await page.getByRole('group', { name: 'Show prices for' }).getByRole('button', { name: 'Shares and ETFs' }).click()
  }
  await openSharePrices()
  const row = page.getByRole('region', { name: /ETF and share prices/ }).locator('tr').filter({ hasText: NAME })
  await expect(row.locator('td.num').first()).toContainText(inr(bid.price))
  await expect(row.locator('td.num.ask')).toContainText(inr(ask.price))
  await expect.poll(() => s.query<{ p: string }>(`SELECT price p FROM quote_history WHERE instrument_id = ? AND price_type = 'bid' AND recv_ts >= ? ORDER BY recv_ts DESC LIMIT 1`, ETF, open)[0]?.p, { timeout: 60_000 }).toBe(bid.price)
  await page.reload()
  await openSharePrices()
  // a name that can be traded goes onto the ticket; its history is the "Price history" fold's
  await row.getByRole('button', { name: new RegExp(NAME) }).click()
  await expect(page.getByLabel('What', { exact: true })).toHaveValue(ETF)
  await page.locator('details.gr-fold > summary', { hasText: 'Price history' }).click()
  const fig = page.locator('figure#chart')
  await expect(fig.locator('.chart-q')).toContainText(/price buyers offer/, { timeout: 30_000 })
  await expect(fig.locator('.chart-a')).toContainText(`to ${inr(bid.price)}`)

  // ---- QUOTE, COSTS, APPROVAL, FILL
  const bank0 = bal(uid, 'bank')
  await page.getByLabel('What', { exact: true }).selectOption(ETF)
  await page.getByLabel('With how much').fill('10000')
  await usualHow(page)
  await page.getByRole('button', { name: 'See what this would do' }).click()
  const sheet0 = page.getByRole('dialog', { name: 'Approve this order' })
  await expect(sheet0).toBeVisible({ timeout: 40_000 })
  dump('in-sheet', await sheet0.innerText())
  await expect(sheet0.getByText('Stamp duty', { exact: true })).toBeVisible()
  await expect(sheet0.getByText('Brokerage', { exact: true })).toBeVisible()
  await expect(sheet0.getByText(/Settlement is T\+1/)).toBeVisible()
  await sheet0.getByRole('button', { name: 'Approve and send with your passkey' }).click()
  await expect(page).toHaveURL(/\/record\/act_/)
  const buyId = page.url().split('/record/')[1]!
  await expect.poll(() => s.query<{ state: string }>('SELECT state FROM actions WHERE id = ?', buyId)[0]?.state, { timeout: 60_000 }).toBe('done')
  const [f1] = fillsOf(uid)
  expect(f1!.side).toBe('buy'); expect(f1!.price).toBe(ask.price)
  expect(BigInt(f1!.amount)).toBe(BigInt(f1!.qty) * paise(ask.price)) // gross = whole units x the ask
  expect(f1!.fee).toBeGreaterThan(0); expect(f1!.tax).toBeGreaterThan(0)
  const cost = BigInt(f1!.amount + f1!.fee + f1!.tax)
  expect(cost).toBeLessThanOrEqual(1_000_000n)
  expect(await bank0 - (await bal(uid, 'bank'))).toBe(cost)
  await expect(page.getByRole('heading', { level: 1 })).toContainText(NAME)
  await expect(page.locator('.rec')).toContainText(inr(ask.price))
  await expect.poll(() => s.query<{ r: string }>('SELECT recon_state r FROM actions WHERE id = ?', buyId)[0]?.r, { timeout: 90_000 }).toBe('reconciled')

  // ---- HOLDING
  await page.goto(`${s.base}/holdings`)
  const hold = page.locator('tr.gr-h-row').filter({ hasText: NAME })
  await expect(hold).toContainText(new RegExp(`${f1!.qty} units`))
  expect(await bal(uid, `pos:${ETF}`)).toBe(BigInt(f1!.qty))

  // ---- REFUSAL: a sale of more than is held
  await page.goto(`${s.base}/holdings?tab=trade`)
  await page.getByLabel('What', { exact: true }).selectOption(ETF)
  await page.getByRole('button', { name: 'Sell', exact: true }).click()
  await page.getByLabel('How many units').fill(String(f1!.qty + 1))
  await usualHow(page)
  await page.getByRole('button', { name: 'See what this would do' }).click()
  await expect(page.getByText(/free to sell/).first()).toBeVisible({ timeout: 20_000 })
  expect(fillsOf(uid)).toHaveLength(1)

  // ---- SALE of half, money on its way until T+1
  const sellQty = Math.floor(f1!.qty / 2)
  await page.getByLabel('How many units').fill(String(sellQty))
  await usualHow(page)
  await page.getByRole('button', { name: 'See what this would do' }).click()
  const sellSheet = await approveSheet(page, 'Approve this order')
  void sellSheet
  await expect(page).toHaveURL(/\/record\/act_/)
  const sellId = page.url().split('/record/')[1]!
  await expect.poll(() => fillsOf(uid).length, { timeout: 60_000 }).toBe(2)
  const f2 = fillsOf(uid)[1]!
  expect(f2.side).toBe('sell'); expect(BigInt(f2.amount)).toBe(BigInt(sellQty) * paise(quoteOf('bid').price))
  const net = BigInt(f2.amount - f2.fee - f2.tax)
  const bankAfterBuy = await bal(uid, 'bank')
  expect(s.query<{ state: string }>('SELECT state FROM actions WHERE id = ?', sellId)[0]!.state).toBe('working')
  expect(await bal(uid, 'bank')).toBe(bankAfterBuy) // GAP: no figure on Grow separates this unsettled rupee money; only the Record says it is on its way
  expect(await bal(uid, 'recv:mf')).toBe(net)
  // the sale record names the instrument in words and gives the day and hour the money arrives (R15; it said "EQ:NIFTYBEES" and "Asked for; not settled yet")
  await expect(page.getByRole('heading', { level: 1 })).toContainText(`Sell ${sellQty} units of Nippon India ETF Nifty 50 BeES`)
  await expect(page.getByRole('heading', { level: 1 })).not.toContainText('EQ:')
  await expect(page.locator('.rec')).toContainText(/Sold; the money arrives on \w{3}, \d{1,2} \w{3} \d{4} at \d\d:\d\d India time/)
  // Grow shows the unsettled rupee proceeds apart from the settled bank balance
  await page.goto(`${s.base}/holdings`)
  const unsettled = page.getByTestId('in-unsettled')
  await expect(unsettled).toContainText('Sale money on its way')
  await expect(unsettled).toContainText(`₹${(Number(net) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`)
  await expect(unsettled).toContainText('settled bank balance')

  // ---- REFUSAL: exchange shut (after 15:30 India time) -- the order is refused with its reason, nothing held
  moveClockTo(Date.parse(`${day}T17:00:00+05:30`))
  await expect.poll(() => s.query<{ n: number }>(`SELECT COUNT(*) n FROM quotes WHERE instrument_id = ? AND price_type = 'ask' AND recv_ts >= ?`, ETF, Date.parse(`${day}T17:00:00+05:30`))[0]!.n, { timeout: 40_000 }).toBe(1)
  await page.goto(`${s.base}/holdings?tab=trade`)
  await page.getByLabel('What', { exact: true }).selectOption(ETF)
  await page.getByLabel('With how much').fill('5000')
  await usualHow(page)
  await page.getByRole('button', { name: 'See what this would do' }).click()
  const shut = page.getByRole('dialog', { name: /^(Approve this order|This order cannot be sent)$/ })
  await expect(shut).toBeVisible({ timeout: 40_000 })
  dump('in-shut', await shut.innerText())
  await expect(shut.getByText(/closed/i).first()).toBeVisible()
  // the sheet blocks on a shut exchange exactly as the US one does (R15): the reason, and no way to approve
  await expect(shut.locator('#blocked-why')).toContainText(/This cannot be sent now\..*closed/i)
  await expect(shut.getByRole('button', { name: 'Approve and send with your passkey' })).toHaveCount(0)
  await page.keyboard.press('Escape')

  // ---- T+1 settlement
  moveClockTo(Date.parse(`${weekdayAfter(1)}T12:00:00+05:30`))
  await expect.poll(() => s.query<{ state: string }>('SELECT state FROM actions WHERE id = ?', sellId)[0]?.state, { timeout: 90_000 }).toBe('done')
  expect(await bal(uid, 'recv:mf')).toBe(0n)
  // the bank also takes the household's own income while the clock runs, so the settlement is read from its own ledger entry
  const credit = s.query<{ t: string }>(`SELECT p.amount_text t FROM entries e JOIN postings p ON p.entry_id = e.id JOIN accounts a ON a.id = p.account_id WHERE e.user_id = ? AND e.kind = 'sale-settled' AND a.code = 'bank'`, uid)
  expect(credit.map((c) => BigInt(c.t))).toEqual([BigInt(f2.amount - f2.fee)])

  // ---- GAIN and RECONCILIATION
  await page.goto(`${s.base}/holdings`)
  const holdRow = page.locator('tr.gr-h-row').filter({ hasText: NAME })
  const rowText = (await holdRow.innerText()).replace(/\s+/g, ' ')
  dump('in-row', rowText)
  // returns: the same module as the US ones. One lot, so the sale consumes sellQty / qty of its cost (half up); realised = net - consumed
  const lot = BigInt(f1!.amount + f1!.fee + f1!.tax), q = BigInt(f1!.qty)
  const consumed = (2n * lot * BigInt(sellQty) + q) / (2n * q)
  const realised = net - consumed
  // since R16 a holding is a compact row whose detail, the returns among it, is drawn once the row is opened (src/screens/Holdings.tsx)
  await holdRow.getByRole('button', { name: /details and actions/ }).click()
  const ur = page.locator('[data-testid="us-returns"]').first()
  await ur.locator(':scope details.ur-det > summary').first().click()
  const detail = (await ur.locator('details.ur-det').first().innerText()).replace(/\s+/g, ' ')
  const rup = (p: bigint): string => `₹${(Number(p < 0n ? -p : p) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`
  expect(detail).toContain(`${realised < 0n ? '−' : '+'}${rup(realised)}`)
  expect(detail).toContain(rup(lot - consumed)) // cost basis of what is still held, every charge included
  expect(detail).toMatch(/Annualised: not shown/)
  await expect.poll(() => s.query<{ r: string }>('SELECT recon_state r FROM actions WHERE id = ?', sellId)[0]?.r, { timeout: 90_000 }).toBe('reconciled')
  expect(s.query<{ n: number }>(`SELECT COUNT(*) n FROM actions WHERE user_id = ? AND kind = 'order' AND recon_state = 'break'`, uid)[0]!.n).toBe(0)
  expect(pageErrors).toEqual([])
})
