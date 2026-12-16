/**
 * The whole US journey in one Chrome run, with exact figures (R15): find a US ETF, read its quote and chart, price the order and its costs,
 * approve it with the passkey, see the fill and the receipt, hold it, sell part of it, see the proceeds unsettled (settled cash, set-aside
 * cash, buying power, unsettled proceeds and withdrawable cash apart), try to spend and to withdraw them, settle on T+1, read the returns,
 * and reconcile. The four refusals the owner named (exchange shut, stale quote, cash not enough or not settled, above the signed limit)
 * are each driven through the screen and checked against the books: nothing moves.
 *
 * The chart, the quote, the sheet and the receipt are checked against one another for asset, side, price, currency and time. To make
 * that exact the stack's synthetic US prices are frozen (a test-stack-only switch, server/securities.ts): each tick republishes the same
 * price, fresh. On a presentation-mode stack, so every price is synthetic and says so. The clock is moved forward only.
 */
import { appendFileSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, type Locator, type Page, test } from '../support/test.ts'
import { usualHow } from '../support/compose.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { extraPort, startExtraStack } from '../support/stack.ts'
import { NYSE_HOLIDAYS, usCosts, usSettlementDate } from '../../server/us-equities.ts'
import { zonedInstant, zonedParts } from '../../shared/zone.ts'
import { fillHousehold } from '../support/household.ts' // R17 G-SETUP: every set-up field, typed

const PORT = Number(process.env.QED_US_PORT ?? extraPort(144))
test.describe.configure({ mode: 'serial' })
let s: Awaited<ReturnType<typeof startExtraStack>>
let dir = ''
let clockFile = '', freezeFile = '', pauseFile = ''
test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'qed-usj-'))
  clockFile = join(dir, 'clock-offset'); freezeFile = join(dir, 'freeze'); pauseFile = join(dir, 'pause')
  writeFileSync(clockFile, '0'); writeFileSync(freezeFile, '1')
  s = await startExtraStack(PORT, { QED_PRESENTATION: '1', QED_TEST_CLOCK_FILE: clockFile, QED_TEST_SYNTHETIC_FREEZE_FILE: freezeFile, QED_TEST_SYNTHETIC_PAUSE_FILE: pauseFile, QED_SESSION_IDLE_MINUTES: '200000', QED_SESSION_MAX_MINUTES: '200000' })
})
test.afterAll(async () => { await s?.stop(); if (dir) rmSync(dir, { recursive: true, force: true }) })

const moveClockTo = (at: number): void => { writeFileSync(clockFile, String(Math.max(0, Math.round(at - Date.now())))) }
const nowMs = (): number => Date.now() + Number(readFileSync(clockFile, 'utf8'))
/** The next US trading day after today (New York), as an ISO day, `skip` trading days further on. */
function tradingDayAfterToday(skip = 0): string {
  let t = Date.now() + 86_400_000, left = skip
  for (;;) {
    const p = zonedParts(t, 'America/New_York')
    if (p.weekday !== 0 && p.weekday !== 6 && !NYSE_HOLIDAYS[p.date]) { if (left === 0) return p.date; left-- }
    t += 86_400_000
  }
}
const SPY = 'xus:SPY'
const NAME = 'SPDR S&P 500 ETF Trust (paper, US)'
const ORDER = ['Settled cash', 'Set aside for resting orders', 'Buying power', 'Unsettled proceeds', 'Withdrawable cash']
const shot = async (t: { screenshot(o: { path: string }): Promise<unknown> }, name: string): Promise<void> => { if (process.env.QED_SHOTS) await t.screenshot({ path: join(process.env.QED_SHOTS, `${name}.png`) }) }
const dump = (label: string, text: string): void => { if (process.env.QED_DUMP) appendFileSync(process.env.QED_DUMP, `--- ${label}\n${text}\n`) }

async function approveSheet(page: Page, title: string, action: string): Promise<Locator> {
  const sheet = page.getByRole('dialog', { name: title })
  await expect(sheet).toBeVisible({ timeout: 40_000 })
  return sheet.getByRole('button', { name: `${action} with your passkey` }).click().then(() => sheet)
}
const bal = (userId: string, code: string): bigint => BigInt(s.query<{ v: string }>(`SELECT b.amount_text v FROM balances b JOIN accounts a ON a.id = b.account_id WHERE a.user_id = ? AND a.code = ?`, userId, code)[0]?.v ?? '0')
const quoteOf = (type: string): { price: string; recv: number; src: number | null; provider: string } => { const r = s.query<{ price: string; recv_ts: number; source_ts: number | null; provider: string }>(`SELECT price, recv_ts, source_ts, provider FROM quotes WHERE instrument_id = ? AND price_type = ?`, SPY, type)[0]!; return { price: r.price, recv: r.recv_ts, src: r.source_ts, provider: r.provider } }
const cents = (price: string): bigint => { const [d, c = ''] = price.split('.'); return BigInt(d!) * 100n + BigInt(c.padEnd(2, '0').slice(0, 2)) }
const usd = (c: bigint): string => `USD ${(c / 100n).toLocaleString('en-US')}.${(c % 100n).toString().padStart(2, '0')}`
const dollars = (c: bigint): string => `$${(c / 100n).toLocaleString('en-US')}.${(c % 100n).toString().padStart(2, '0')}`
/** A sheet's line by its label: the strong value. */
const sheetLine = async (sheet: Locator, label: string): Promise<string> => (await sheet.locator('.doc-lines > div').filter({ hasText: label }).first().locator('dd strong').first().innerText({ timeout: 8000 })).replace(/\s+/g, ' ').trim()

test('finds a US ETF, quotes it, prices and approves an order, fills it, holds it, sells part, settles on T+1, reads the returns and reconciles; each refusal moves nothing', async ({ page }) => {
  test.setTimeout(540_000)
  await addAuthenticator(page)
  const pageErrors: string[] = []
  page.on('pageerror', (e) => pageErrors.push(`${e.name}: ${e.message}`))
  const handle = `usj${Date.now().toString(36)}`
  await page.goto(`${s.base}/`)
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill('US Journey')
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  const [u] = s.query<{ id: string }>('SELECT id FROM users WHERE handle = ?', handle)
  const uid = u!.id

  // the exchange is open, prices are frozen (fresh and unchanged), and the quote is in the database
  const day = tradingDayAfterToday()
  const open = zonedInstant(day, '11:00', 'America/New_York')
  moveClockTo(open)
  await expect.poll(() => s.query<{ n: number }>(`SELECT COUNT(*) n FROM quotes WHERE instrument_id = ? AND price_type = 'ask' AND recv_ts >= ?`, SPY, open)[0]!.n, { timeout: 40_000 }).toBe(1)

  // ---- 1. FIND: the price table names the ETF, its source and its hours, and shows the same two prices the database holds
  // since R17 Trade keeps every price in its "All prices" fold, which opens on the ticket's market (a fund), and the chart in
  // its "Price history" fold, each drawn once opened (src/screens/Holdings.tsx, TradePart)
  await page.goto(`${s.base}/holdings?tab=trade`)
  const openUsPrices = async (): Promise<void> => {
    await page.locator('details.gr-fold > summary', { hasText: 'All prices' }).click()
    await page.getByRole('group', { name: 'Show prices for' }).getByRole('button', { name: 'US', exact: true }).click()
  }
  await openUsPrices()
  const table = page.getByRole('region', { name: /US share and ETF prices/ })
  const row = table.locator('tr').filter({ hasText: 'SPDR S&P 500' })
  await expect(row).toBeVisible()
  const bid = quoteOf('bid'), ask = quoteOf('ask'), last = quoteOf('last')
  dump('prices', JSON.stringify({ bid, ask, last }))
  expect(bid.provider).toBe('synthetic-markets')
  await expect(row.locator('td.num').first()).toContainText(dollars(cents(bid.price)))
  await expect(row.locator('td.num.ask')).toContainText(dollars(cents(ask.price)))
  await expect(page.locator('#us-shares')).toContainText('Synthetic prices generated on this QED installation, never market data')

  // ---- 2. THE CHART: choose the ETF; the chart names it, says it draws the price buyers offer, and its last value is the quote's bid, to the cent
  await expect.poll(() => s.query<{ p: string }>(`SELECT price p FROM quote_history WHERE instrument_id = ? AND price_type = 'bid' AND recv_ts >= ? ORDER BY recv_ts DESC LIMIT 1`, SPY, open)[0]?.p, { timeout: 60_000 }).toBe(bid.price)
  const lastSample = s.query<{ recv_ts: number }>(`SELECT recv_ts FROM quote_history WHERE instrument_id = ? AND price_type = 'bid' ORDER BY recv_ts DESC LIMIT 1`, SPY)[0]!.recv_ts
  await page.reload()
  await openUsPrices()
  // a name that can be traded goes onto the ticket; its history is the "Price history" fold's
  await row.getByRole('button', { name: NAME }).click()
  await expect(page.getByLabel('What', { exact: true })).toHaveValue(SPY)
  await page.locator('details.gr-fold > summary', { hasText: 'Price history' }).click()
  const fig = page.locator('figure#chart')
  await expect(fig.locator('select')).toHaveValue(SPY)
  const q = fig.locator('.chart-q'), a = fig.locator('.chart-a')
  await expect(q).toHaveText(`How has the price buyers offer of ${NAME} moved over 1 year?`, { timeout: 30_000 })
  await expect(a).toContainText(`to ${dollars(cents(bid.price))}`)
  await fig.getByText('The values as a table').click()
  await expect.poll(async () => (await fig.locator('.chart-table tbody tr').last().innerText().catch(() => '')).includes(dollars(cents(bid.price)))).toBe(true)
  dump('chart-table', await fig.locator('.chart-table').innerText())
  await shot(fig, 'us-01-chart-quote')
  void lastSample

  // dollars come from the FX desk, signed with the passkey: $3,000.00
  await page.goto(`${s.base}/accounts`) // R15 final: the balances by currency and the paper FX desk are on My accounts, not Save
  await page.getByRole('button', { name: 'Change money between currencies' }).click() // R16: the desk opens from this button on My accounts
  const desk = page.locator('section.fx-desk')
  await desk.getByLabel('Into').selectOption('USD')
  await desk.getByRole('button', { name: 'Receive' }).click()
  await desk.getByLabel('Amount in USD').fill('3000')
  await desk.getByRole('button', { name: 'Get a quote' }).click()
  await approveSheet(page, 'Approve this conversion', 'Approve and convert')
  await expect(page.getByRole('dialog', { name: 'Approve this conversion' })).toBeHidden()
  await expect.poll(() => bal(uid, 'bank:USD')).toBe(300_000n)

  // ---- 3. QUOTE AND COSTS: $1,100.00 at the ask. By hand: floor(1,100.00 / ask) whole shares, gross = shares x ask, commission = ceil(0.10%), at least $1.00.
  await page.goto(`${s.base}/holdings?tab=trade`)
  await page.getByLabel('What', { exact: true }).selectOption(SPY)
  await page.getByLabel('With how much, in US dollars').fill('1100')
  await usualHow(page)
  await page.getByRole('button', { name: 'See what this would do' }).click()
  const sheet = page.getByRole('dialog', { name: 'Approve this order' })
  await expect(sheet).toBeVisible({ timeout: 40_000 })
  dump('sheet', await sheet.innerText())
  await shot(sheet, 'us-02-buy-sheet')
  const askC = cents(ask.price), amt = 110_000n
  let qty = amt / askC
  for (; qty > 0n; qty--) { const g = qty * askC, c = usCosts(g); if (g + c.fee + c.tax <= amt) break }
  const gross = qty * askC, fee = usCosts(gross).fee
  expect(qty).toBeGreaterThan(0n)
  expect(await sheetLine(sheet, 'Buyers offer / sellers ask')).toBe(`$${bid.price} / $${ask.price}`)
  expect(await sheetLine(sheet, 'You would get')).toBe(`${qty} shares`)
  expect(await sheetLine(sheet, 'Paid for it')).toBe(usd(gross))
  expect(await sheetLine(sheet, 'Commission (modelled)')).toBe(usd(fee))
  expect(await sheetLine(sheet, 'Leaves your US-dollar balance')).toBe(usd(gross + fee))
  await expect(sheet.getByText('Synthetic', { exact: true }).first()).toBeVisible()
  await expect(sheet.getByText(NAME).first()).toBeVisible() // the asset, named in the summary
  await expect(sheet.getByText(/Buy USD 1,100\.00 of SPDR S&P 500 ETF Trust/).first()).toBeVisible() // the side and the currency

  // ---- 4. APPROVAL, FILL, RECEIPT
  await sheet.getByRole('button', { name: 'Approve and send with your passkey' }).click()
  await expect(page).toHaveURL(/\/record\/act_/)
  const buyId = page.url().split('/record/')[1]!
  await expect.poll(() => s.query<{ state: string }>('SELECT state FROM actions WHERE id = ?', buyId)[0]?.state, { timeout: 40_000 }).toBe('done')
  const [f1] = s.query<{ side: string; qty: number; price: string; amount: number; fee: number; ts: number }>(`SELECT f.side, f.qty, f.price, f.amount, f.fee, f.ts FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id JOIN actions a ON a.economic_id = o.client_ref WHERE a.id = ?`, buyId)
  expect(f1).toMatchObject({ side: 'buy', price: ask.price })
  expect(BigInt(f1!.qty)).toBe(qty); expect(BigInt(f1!.amount)).toBe(gross); expect(BigInt(f1!.fee)).toBe(fee)
  expect(f1!.ts).toBeGreaterThanOrEqual(open)
  expect(await bal(uid, 'bank:USD')).toBe(300_000n - gross - fee)
  expect(await bal(uid, `pos:${SPY}`)).toBe(qty)
  // the receipt page: the same asset, side, currency, price and (to the minute) time
  await expect(page.getByRole('heading', { level: 1 })).toContainText(`Buy USD 1,100.00 of ${NAME}`)
  await expect(page.locator('.ac-hero-fig')).toContainText(`−${usd(gross + fee)}`)
  dump('record', await page.locator('.rec').innerText())
  await shot(page, 'us-03-buy-record')
  await expect(page.locator('.rec')).toContainText(`$${ask.price}`)
  // the fill's instant, as the record shows it (India time), is the database's: to the minute
  const inMinute = (ms: number): string => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms))
  // since R16 a record's detail is behind its folds, drawn once opened (src/screens/Record.tsx): each fill, with its time, is under this one
  await page.locator('.rec summary', { hasText: 'Fills and the price each used' }).click()
  await expect(page.locator('.rec')).toContainText(inMinute(f1!.ts))
  // freshness AT THE FILL, from the fill's own record: the snapshot of the price it used carries the quote's source time, when it was received, and its age when
  // used; the desk's rule is 15 s (execMaxAgeMs). Exact, with no dependence on this test's pace.
  const [snap] = s.query<{ body: string }>(`SELECT s.body_json body FROM pv_fills f JOIN snapshots s ON s.id = f.snapshot_id JOIN pv_orders o ON o.id = f.order_id JOIN actions a ON a.economic_id = o.client_ref WHERE a.id = ?`, buyId)
  const used = JSON.parse(snap!.body) as { sourceTs: number; recvTs: number; ageMsAtExecution: number; provider: string }
  expect(used.provider).toBe('synthetic-markets')
  expect(used.ageMsAtExecution).toBe(f1!.ts - used.recvTs) // the recorded age is the fill's time less the price's receipt
  expect(used.ageMsAtExecution).toBeGreaterThanOrEqual(0); expect(used.ageMsAtExecution).toBeLessThanOrEqual(15_000) // the desk's freshness rule at the fill
  expect(used.sourceTs).toBeLessThanOrEqual(used.recvTs)
  await expect.poll(() => s.query<{ r: string }>('SELECT recon_state r FROM actions WHERE id = ?', buyId)[0]?.r, { timeout: 90_000 }).toBe('reconciled')
  await expect(page.locator('.rec')).toContainText('Agrees with your ledger', { timeout: 30_000 })

  // ---- 5. HOLDING: qty and value (qty x bid) in dollars
  await page.goto(`${s.base}/holdings`)
  const hold = page.locator('tr.gr-h-row').filter({ hasText: 'SPDR S&P 500' })
  // since R16 a holding is a compact row; its dollar figures and their labels are in its detail, drawn once the row is opened
  await hold.getByRole('button', { name: /details and actions/ }).click()
  await expect(page.locator('tr.gr-h-act')).toContainText(/\$[\d,]+\.\d\d in US dollars/)
  await expect(page.locator('.ur-sum')).toContainText(`worth ${usd(qty * cents(bid.price))}`)

  // ---- 6. REFUSALS that need nothing but the sheet. Nothing may move: the books are read before and after.
  const books = async () => ({ cash: await bal(uid, 'bank:USD'), pos: await bal(uid, `pos:${SPY}`), transit: await bal(uid, 'recv:USD'), actions: s.query<{ n: number }>(`SELECT COUNT(*) n FROM actions WHERE user_id = ? AND kind = 'order'`, uid)[0]!.n, fills: s.query<{ n: number }>(`SELECT COUNT(*) n FROM pv_fills WHERE user_id = ?`, uid)[0]!.n })
  const before = await books()
  const ask1 = async (amount: string): Promise<void> => {
    await page.goto(`${s.base}/holdings?tab=trade`)
    await page.getByLabel('What', { exact: true }).selectOption(SPY)
    await page.getByLabel('With how much, in US dollars').fill(amount)
    await usualHow(page)
    await page.getByRole('button', { name: 'See what this would do' }).click()
  }
  // 6a. cash not enough
  await ask1('9000')
  await expect(page.getByText(new RegExp(`You have ${usd(300_000n - gross - fee).replace('.', '\\.')} in your US-dollar balance; this needs USD 9,000\\.00`))).toBeVisible()
  // 6b. above QED's cap for one order
  await ask1('50001')
  await expect(page.getByText(/USD 50,001\.00 is above QED's cap of USD 50,000\.00 for one paper order/)).toBeVisible()
  expect(await books()).toEqual(before)
  // 6c. above the signed limit: a limit buy of $600.00 at $450.00 (the market is above it) is signed and rests. It never fills above its price, its
  //     dollars are set aside (settled cash unchanged, buying power and withdrawable cash lower), and cancelling frees them. (The floor, the
  //     owner's other signed limit, is refused in the server journey test: server/us-journey.test.ts.)
  await page.goto(`${s.base}/holdings?tab=trade`)
  await page.getByLabel('What', { exact: true }).selectOption(SPY)
  await page.getByLabel('With how much, in US dollars').fill('600')
  await page.getByLabel('How', { exact: true }).selectOption('limit')
  await page.getByLabel('My price, in US dollars').fill('450.00')
  const resp = page.waitForResponse((r) => r.url().includes('/api/actions/preview'))
  await usualHow(page)
  await page.getByRole('button', { name: 'See what this would do' }).click()
  { const r = await resp; dump('limit-preview', `${r.status()} ${(await r.text()).slice(0, 700)}`) }
  const limSheet = await approveSheet(page, 'Approve this order', 'Approve and send')
  void limSheet
  await expect(page).toHaveURL(/\/record\/act_/)
  const limId = page.url().split('/record/')[1]!
  await expect.poll(() => s.query<{ state: string }>('SELECT state FROM actions WHERE id = ?', limId)[0]?.state, { timeout: 60_000 }).toBe('working')
  await expect(page.getByText('Working').first()).toBeVisible()
  expect((await books()).fills).toBe(before.fills) // nothing filled above the signed limit
  await page.goto(`${s.base}/holdings`)
  await page.locator('details.ur-port > summary').click()
  const cashFig = async (label: string): Promise<string> => (await page.locator('dl.ur-cash > div').nth(ORDER.indexOf(label)).locator('dd').innerText()).trim()
  const settledNow = 300_000n - gross - fee
  expect(await cashFig('Settled cash')).toBe(usd(settledNow))
  expect(await cashFig('Set aside for resting orders')).toBe(usd(60_000n))
  expect(await cashFig('Buying power')).toBe(usd(settledNow - 60_000n))
  expect(await cashFig('Withdrawable cash')).toBe(usd(settledNow - 60_000n))
  await page.goto(`${s.base}/record/${limId}`)
  await page.getByRole('button', { name: 'Cancel what is left' }).click()
  await expect.poll(() => s.query<{ state: string }>('SELECT state FROM actions WHERE id = ?', limId)[0]?.state, { timeout: 60_000 }).toBe('cancelled')
  await expect(page.getByText('Cancelled').first()).toBeVisible()
  expect(await books()).toMatchObject({ cash: before.cash, fills: before.fills })

  // 6d. stale quote: the generator stops; once the quote is older than 15 s the sheet says Stale and cannot be approved
  writeFileSync(pauseFile, '1')
  await expect.poll(() => nowMs() - quoteOf('ask').recv, { timeout: 60_000 }).toBeGreaterThan(18_000)
  const sresp = page.waitForResponse((r) => r.url().includes('/api/actions/preview'))
  await ask1('600')
  { const r = await sresp; dump('stale-preview', `${r.status()} ${(await r.text()).slice(0, 500)}`) }
  const stale = page.getByRole('dialog', { name: /^(Approve this order|This order cannot be sent)$/ })
  await expect(stale.locator('#blocked-why')).toContainText(/The price cannot be relied on: Stale: the synthetic feed has not published since/)
  await expect(stale.getByRole('button', { name: 'Approve and send with your passkey' })).toHaveCount(0)
  await stale.getByRole('button', { name: /Close|Cancel/ }).first().click().catch(() => page.keyboard.press('Escape'))
  unlinkSync(pauseFile)
  await expect.poll(() => nowMs() - quoteOf('ask').recv, { timeout: 30_000 }).toBeLessThan(8_000)
  expect((await books()).fills).toBe(before.fills)

  // ---- 7. THE SALE: one of the shares at the bid. Proceeds = gross - commission, unsettled until T+1 10:00 New York.
  const bidNow = cents(quoteOf('bid').price)
  await page.goto(`${s.base}/holdings?sell=${SPY}#ticket`)
  await page.getByLabel('How many shares').fill('1')
  await usualHow(page)
  await page.getByRole('button', { name: 'See what this would do' }).click()
  const sell = page.getByRole('dialog', { name: 'Approve this order' })
  await expect(sell).toBeVisible({ timeout: 40_000 })
  dump('sell-sheet', await sell.innerText())
  const sellGross = bidNow, sellFee = usCosts(sellGross).fee, net = sellGross - sellFee
  expect(await sheetLine(sell, 'You would sell')).toBe('1 shares')
  expect(await sheetLine(sell, 'Received for it')).toBe(usd(sellGross))
  expect(await sheetLine(sell, 'Commission (modelled)')).toBe(usd(sellFee))
  const settleDay = usSettlementDate(zonedParts(nowMs(), 'America/New_York').date, 1)
  expect(await sheetLine(sell, 'Reaches your US-dollar balance')).toContain(settleDay)
  await sell.getByRole('button', { name: 'Approve and send with your passkey' }).click()
  await expect(page).toHaveURL(/\/record\/act_/)
  const sellId = page.url().split('/record/')[1]!
  await expect.poll(() => s.query<{ n: number }>(`SELECT COUNT(*) n FROM pv_fills WHERE user_id = ?`, uid)[0]!.n, { timeout: 60_000 }).toBe(2)
  const f2 = s.query<{ side: string; price: string; amount: number; fee: number }>(`SELECT side, price, amount, fee FROM pv_fills WHERE user_id = ? ORDER BY ts DESC, rowid DESC LIMIT 1`, uid)[0]!
  expect(f2.side).toBe('sell'); expect(BigInt(f2.amount)).toBe(sellGross); expect(BigInt(f2.fee)).toBe(sellFee); expect(f2.price).toBe(quoteOf('bid').price)
  await expect(page.getByText('Awaiting settlement').first()).toBeVisible()
  const settled0 = 300_000n - gross - fee
  expect(await bal(uid, 'bank:USD')).toBe(settled0); expect(await bal(uid, 'recv:USD')).toBe(net) // proceeds are in transit, not in the dollar balance
  expect(await bal(uid, `pos:${SPY}`)).toBe(qty - 1n)

  // the five cash figures, apart
  await page.goto(`${s.base}/holdings`)
  await page.locator('details.ur-port > summary').click()
  const cashBox = page.locator('dl.ur-cash')
  const figure = async (label: string): Promise<string> => (await cashBox.locator('> div').nth(ORDER.indexOf(label)).locator('dd').innerText()).trim()
  await shot(cashBox, 'us-04-cash-unsettled')
  expect(await figure('Settled cash')).toBe(usd(settled0))
  expect(await figure('Set aside for resting orders')).toBe(usd(0n))
  expect(await figure('Buying power')).toBe(usd(settled0))
  expect(await figure('Unsettled proceeds')).toBe(usd(net))
  expect(await figure('Withdrawable cash')).toBe(usd(settled0))

  // 7a. try to spend the unsettled proceeds: more than the settled cash, less than settled + unsettled
  const tryAmount = settled0 + net - 100n
  expect(tryAmount).toBeGreaterThan(settled0)
  await ask1(String(tryAmount / 100n))
  await expect(page.getByText(new RegExp(`You have ${usd(settled0).replace('.', '\\.')} in your US-dollar balance; this needs`))).toBeVisible()
  // 7b. try to withdraw them: change that much of the dollars back into rupees
  await page.goto(`${s.base}/accounts`) // R15 final: the balances by currency and the paper FX desk are on My accounts, not Save
  await page.getByRole('button', { name: 'Change money between currencies' }).click() // R16: the desk opens from this button on My accounts
  const fx = page.locator('section.fx-desk')
  await fx.getByLabel('From').selectOption('USD')
  await fx.getByLabel('Into').selectOption('INR')
  await fx.getByRole('button', { name: 'Pay' }).click()
  await fx.getByLabel('Amount in USD').fill(String(tryAmount / 100n))
  await fx.getByRole('button', { name: 'Get a quote' }).click()
  await expect(page.getByText(new RegExp(`You have ${usd(settled0).replace('.', '\\.')} free; this needs`))).toBeVisible()
  expect(await bal(uid, 'bank:USD')).toBe(settled0)

  // 7c. exchange shut: after the close a market order is refused with the opening time, before anything is held
  const evening = zonedInstant(day, '17:00', 'America/New_York')
  moveClockTo(evening)
  await expect.poll(() => s.query<{ n: number }>(`SELECT COUNT(*) n FROM quotes WHERE instrument_id = ? AND price_type = 'ask' AND recv_ts >= ?`, SPY, evening)[0]!.n, { timeout: 40_000 }).toBe(1)
  await ask1('600')
  const shut = page.getByRole('dialog', { name: /^(Approve this order|This order cannot be sent)$/ })
  await expect(shut.locator('#blocked-why')).toContainText(/The US exchange is closed\..*market order is refused while the exchange is shut/)
  await expect(shut.getByRole('button', { name: 'Approve and send with your passkey' })).toHaveCount(0)
  await page.keyboard.press('Escape')

  // ---- 8. T+1: the next trading day at 10:30 New York, after the 10:00 hand-over
  const next = tradingDayAfterToday(1)
  moveClockTo(zonedInstant(next, '10:30', 'America/New_York'))
  await expect.poll(() => s.query<{ state: string }>('SELECT state FROM actions WHERE id = ?', sellId)[0]?.state, { timeout: 90_000 }).toBe('done')
  expect(await bal(uid, 'recv:USD')).toBe(0n)
  expect(await bal(uid, 'bank:USD')).toBe(settled0 + net)
  await page.goto(`${s.base}/record/${sellId}`)
  await expect(page.locator('.rec').getByText('Settled').first()).toBeVisible()
  await page.goto(`${s.base}/holdings`)
  await page.locator('details.ur-port > summary').click()
  await shot(cashBox, 'us-05-cash-settled')
  expect(await figure('Unsettled proceeds')).toBe(usd(0n))
  expect(await figure('Settled cash')).toBe(usd(settled0 + net))
  expect(await figure('Withdrawable cash')).toBe(usd(settled0 + net))
  await page.goto(`${s.base}/accounts`) // R15 final: the balances by currency and the paper FX desk are on My accounts, not Save
  await page.getByRole('button', { name: 'Change money between currencies' }).click() // R16: the desk opens from this button on My accounts
  await fx.getByLabel('From').selectOption('USD'); await fx.getByLabel('Into').selectOption('INR')
  await fx.getByRole('button', { name: 'Pay' }).click(); await fx.getByLabel('Amount in USD').fill(String(tryAmount / 100n))
  await fx.getByRole('button', { name: 'Get a quote' }).click()
  await expect(page.getByRole('dialog', { name: 'Approve this conversion' })).toBeVisible() // now it can be quoted; not signed

  // ---- 9. RETURNS (FIFO, one lot): the sale takes 1 of `qty` shares.
  // Rule (server/ledger.ts costSold / openLotCost): the cost of the part sold is the FLOOR of cost x sold / bought
  // (bigint division); the lot still held keeps the remainder, so its cost basis reads up to one cent higher.
  const lotCost = gross + fee
  const consumed = lotCost * 1n / qty
  const realised = net - consumed
  const remainingCost = lotCost - consumed
  await page.goto(`${s.base}/holdings`)
  // since R16 a holding is a compact row whose detail, the returns among it, is drawn once the row is opened (src/screens/Holdings.tsx)
  await page.locator('tr.gr-h-row').filter({ hasText: 'SPDR S&P 500' }).getByRole('button', { name: /details and actions/ }).click()
  const ur = page.locator('[data-testid="us-returns"]').first()
  await ur.locator(':scope details.ur-det > summary').first().click()
  const lines =(await ur.locator('details.ur-det').first().innerText()).replace(/\s+/g, ' ')
  const sign = (c: bigint): string => `${c < 0n ? '−' : '+'}${usd(c < 0n ? -c : c)}`
  expect(lines).toContain(`Cost basis`); expect(lines).toContain(usd(remainingCost))
  expect(lines).toContain(sign(realised)); expect(lines).toContain(`Fees paid`); expect(lines).toContain(usd(fee + sellFee))
  dump('returns', `lot ${lotCost} consumed ${consumed} realised ${realised} remaining ${remainingCost}`)

  // ---- 10. RECONCILIATION: the venue's record agrees with the ledger for both orders
  await expect.poll(() => s.query<{ r: string }>('SELECT recon_state r FROM actions WHERE id = ?', sellId)[0]?.r, { timeout: 90_000 }).toBe('reconciled')
  expect(s.query<{ n: number }>(`SELECT COUNT(*) n FROM actions WHERE user_id = ? AND kind = 'order' AND recon_state = 'break'`, uid)[0]!.n).toBe(0)
  expect(pageErrors).toEqual([])
})
