/**
 * Resting limit orders on the Indian paper exchange (R15, orders lane), in Chrome, on an isolated stack: a buy of an ETF below the market rests
 * with its money set aside; the price is moved (a test-stack-only file, server/securities.ts) so that it fills in parts and then the rest; a sale
 * rests, fills in parts and settles T+1; an order expires and one is cancelled, each freeing what it set aside; an order beyond what can be put in
 * is refused at the sheet; a shut exchange refuses a market order and lets a limit order rest until it opens. Every figure is read from the books.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, type Page, test } from '../support/test.ts'
import { usualHow } from '../support/compose.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { extraPort, startExtraStack } from '../support/stack.ts'
import { fillHousehold } from '../support/household.ts' // R17 G-SETUP: every set-up field, typed

const PORT = Number(process.env.QED_INL_PORT ?? extraPort(160))
test.describe.configure({ mode: 'serial' })
let s: Awaited<ReturnType<typeof startExtraStack>>
let dir = '', clockFile = '', freezeFile = '', pricesFile = '', pauseFile = ''
test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'qed-inl-'))
  clockFile = join(dir, 'clock'); freezeFile = join(dir, 'freeze'); pricesFile = join(dir, 'prices'); pauseFile = join(dir, 'pause')
  writeFileSync(clockFile, '0'); writeFileSync(freezeFile, '1')
  s = await startExtraStack(PORT, { QED_PRESENTATION: '1', QED_TEST_CLOCK_FILE: clockFile, QED_TEST_SYNTHETIC_FREEZE_FILE: freezeFile, QED_TEST_SYNTHETIC_PRICES_FILE: pricesFile, QED_TEST_SYNTHETIC_PAUSE_FILE: pauseFile, QED_SESSION_IDLE_MINUTES: '200000', QED_SESSION_MAX_MINUTES: '200000' })
})
test.afterAll(async () => { await s?.stop(); if (dir) rmSync(dir, { recursive: true, force: true }) })

const ETF = 'xchg:NIFTYBEES', NAME = 'Nifty 50 BeES'
const moveClockTo = (at: number): void => { writeFileSync(clockFile, String(Math.round(at - Date.now()))) }
/** Move the server's clock to `at` with the price file, and wait until the feed has published a price stamped at or after it (a price older than 15 s is never used). */
const moveTo = async (at: number, bid = '99.95', ask = '100.00'): Promise<void> => {
  moveClockTo(at); setPrice(bid, ask)
  await expect.poll(() => s.query<{ r: number; p: string }>(`SELECT recv_ts r, price p FROM quotes WHERE instrument_id = ? AND price_type = 'ask'`, ETF)[0], { timeout: 30_000 }).toMatchObject({ p: ask })
  await expect.poll(() => s.query<{ r: number }>(`SELECT recv_ts r FROM quotes WHERE instrument_id = ? AND price_type = 'ask'`, ETF)[0]!.r >= at, { timeout: 30_000 }).toBe(true)
}
const setPrice = (bid: string, ask: string): void => { writeFileSync(pricesFile, JSON.stringify({ [ETF]: { bid, ask } })) }
function weekdayAfter(skip = 0): string {
  let t = Date.now() + 19_800_000 + 86_400_000, left = skip
  for (;;) { const d = new Date(t); if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) { if (left === 0) return d.toISOString().slice(0, 10); left-- } t += 86_400_000 }
}
const bal = (userId: string, code: string): bigint => BigInt(s.query<{ v: string }>(`SELECT b.amount_text v FROM balances b JOIN accounts a ON a.id = b.account_id WHERE a.user_id = ? AND a.code = ?`, userId, code)[0]?.v ?? '0')
const openHolds = (userId: string) => s.query<{ ref: string; t: string; account: string }>(`SELECT h.ref ref, h.amount_text t, a.code account FROM holds h JOIN accounts a ON a.id = h.account_id WHERE h.user_id = ? AND h.released_at IS NULL`, userId)
const fills = (uid: string) => s.query<{ side: string; qty: number; price: string; amount: number; fee: number; tax: number; cash_at: number | null; ts: number }>(`SELECT side, qty, price, amount, fee, tax, cash_at, ts FROM pv_fills WHERE user_id = ? AND instrument_id = ? ORDER BY ts, rowid`, uid, ETF)
const stateOf = (id: string) => s.query<{ state: string }>('SELECT state FROM actions WHERE id = ?', id)[0]?.state
/** With QED_SHOTS=<folder>: the element at 1440 and 390 px, light and dark, named `<name>-<width>-<theme>.png`. Taken only when the variable is set. */
async function shots(page: Page, name: string, element: () => ReturnType<Page['locator']>): Promise<void> {
  const dir = process.env.QED_SHOTS
  if (!dir) return
  mkdirSync(dir, { recursive: true })
  const was = page.viewportSize() ?? { width: 1280, height: 720 }
  for (const [w, h] of [[1440, 1000], [390, 900]] as const) for (const theme of ['light', 'dark'] as const) {
    await page.setViewportSize({ width: w, height: h }); await page.emulateMedia({ colorScheme: theme }); await page.waitForTimeout(1200)
    await element().scrollIntoViewIfNeeded(); await page.waitForTimeout(600)
    // the header and dock float over the page: hide whatever is fixed or sticky and outside the picture, so the picture shows the thing itself
    const hidden = await element().evaluate((el) => { const out: HTMLElement[] = []; for (const n of document.querySelectorAll<HTMLElement>('body *')) { const p = getComputedStyle(n).position; if ((p === 'fixed' || p === 'sticky') && !el.contains(n) && !n.contains(el)) { out.push(n); n.dataset.shotWas = n.style.visibility; n.style.visibility = 'hidden' } } return out.length })
    void hidden
    await element().screenshot({ path: join(dir, `${name}-${w}-${theme}.png`), animations: 'disabled' })
    await page.evaluate(() => { for (const n of document.querySelectorAll<HTMLElement>('[data-shot-was]')) { n.style.visibility = n.dataset.shotWas ?? ''; delete n.dataset.shotWas } })
  }
  await page.emulateMedia({ colorScheme: null }); await page.setViewportSize(was)
}
/**
 * Since R16 a record's detail is behind its folds, each drawn once opened (src/screens/Record.tsx, 58b1efc0). Opened by title, so the
 * record is read whole, as it was before R16, and a check that something is absent still reads every part of it.
 */
async function openRecord(page: Page, titles: string[]): Promise<void> {
  for (const t of titles) await page.locator('.rec details.ac-fold > summary', { hasText: t }).click()
}
const noSideways = (page: Page): Promise<boolean> => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)

async function ticket(page: Page, o: { side: 'buy' | 'sell'; amount?: string; qty?: string; how: 'market' | 'limit'; price?: string; stands?: 'gtc' | 'day' | 'until'; untilDate?: string; untilTime?: string; shot?: string }): Promise<void> {
  await page.goto(`${s.base}/holdings?tab=trade`)
  await page.getByLabel('What', { exact: true }).selectOption(ETF)
  if (o.side === 'sell') await page.getByRole('button', { name: 'Sell', exact: true }).click()
  if (o.side === 'buy') await page.getByLabel('With how much').fill(o.amount!)
  else await page.getByLabel('How many units').fill(o.qty!)
  await page.getByLabel('How', { exact: true }).selectOption(o.how)
  if (o.how === 'limit') {
    await page.getByLabel('My price, in rupees').fill(o.price!)
    await page.getByLabel('How long it stands').selectOption(o.stands ?? 'gtc')
    if (o.stands === 'until') { await page.getByLabel('Stands until this date, India time').fill(o.untilDate!); await page.getByLabel('At this time, India time').fill(o.untilTime!) }
  }
  if (o.shot) await shots(page, `${o.shot}-ticket`, () => page.locator('form.ticket'))
  await usualHow(page)
  await page.getByRole('button', { name: 'See what this would do' }).click()
  if (o.shot) { await expect(page.getByRole('dialog', { name: 'Approve this order' })).toBeVisible({ timeout: 40_000 }); await shots(page, `${o.shot}-sheet`, () => page.getByRole('dialog', { name: 'Approve this order' })) }
}
async function approve(page: Page): Promise<string> {
  const sheet = page.getByRole('dialog', { name: 'Approve this order' })
  await expect(sheet).toBeVisible({ timeout: 40_000 })
  const go = sheet.getByRole('button', { name: 'Approve and send with your passkey' })
  try { await expect(go).toBeEnabled({ timeout: 20_000 }) } catch { throw new Error(`The approve control stayed disabled. The sheet said: ${(await sheet.innerText()).slice(-1500)}`) }
  await go.click()
  await expect(page).toHaveURL(/\/record\/act_/)
  return page.url().split('/record/')[1]!
}

test('a resting limit order on an Indian ETF: rests with money set aside, fills in parts, sells and settles T+1, expires, is cancelled, is refused beyond capacity, and waits for a shut exchange', async ({ page }) => {
  test.setTimeout(600_000)
  await addAuthenticator(page)
  const pageErrors: string[] = []
  page.on('pageerror', (e) => pageErrors.push(`${e.name}: ${e.message}`))
  await page.goto(`${s.base}/`)
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  const handle = `inl${Date.now().toString(36)}`
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill('Limit Orders')
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  const uid = s.query<{ id: string }>('SELECT id FROM users WHERE handle = ?', handle)[0]!.id

  const day = weekdayAfter()
  const at = (d: string, hm: string): number => Date.parse(`${d}T${hm}:00+05:30`)
  // the clock moves days ahead and the frozen price reads 100.00 before and after: wait for a quote stamped at or after the new time
  // (moveTo), else the sheet rightly refuses a price received days before the moved clock (a race seen on 11 Dec, SPECS-M)
  await moveTo(at(day, '11:00'))

  // as a person sees the ticket at 390 px: the viewport itself, nothing hidden, scrolled to the quote strip and to the "Guaranteed" block
  if (process.env.QED_SHOTS) {
    mkdirSync(process.env.QED_SHOTS, { recursive: true })
    const was = page.viewportSize() ?? { width: 1280, height: 720 }
    await page.setViewportSize({ width: 390, height: 844 }); await page.goto(`${s.base}/holdings?tab=trade`)
    await page.getByLabel('What', { exact: true }).selectOption(ETF); await page.waitForTimeout(1500)
    for (const [name, sel] of [['person-quote-strip', '.ticket-quote'], ['person-guaranteed', '.tk-promise']] as const) {
      await page.locator(sel).first().scrollIntoViewIfNeeded(); await page.evaluate((q) => { const el = document.querySelector(q)!; const r = el.getBoundingClientRect(); window.scrollBy(0, r.top - 200) }, sel); await page.waitForTimeout(800)
      await page.screenshot({ path: join(process.env.QED_SHOTS, `${name}-390-light.png`) })
    }
    await page.setViewportSize(was)
  }

  // ---- a buy of Rs 1,20,000 at Rs 95.00 or better rests, with every rupee of it set aside; nothing leaves the bank
  const bank0 = await bal(uid, 'bank')
  await ticket(page, { side: 'buy', amount: '120000', how: 'limit', price: '95.00', stands: 'gtc', shot: 'buy-limit' })
  const sheet = page.getByRole('dialog', { name: 'Approve this order' })
  await expect(sheet).toBeVisible({ timeout: 40_000 })
  await expect(sheet.getByText('Stands until', { exact: true })).toBeVisible()
  await expect(sheet.getByText(/Only at your price or better/)).toBeVisible()
  await expect(sheet.getByText('Stop orders are not offered here', { exact: false })).toBeVisible()
  const buyId = await approve(page)
  await expect.poll(() => stateOf(buyId), { timeout: 60_000 }).toBe('working')
  await expect.poll(() => openHolds(uid).length, { timeout: 30_000 }).toBe(1)
  expect(openHolds(uid)[0]).toMatchObject({ ref: `act:${buyId}`, account: 'bank', t: '12000000' })
  expect(await bal(uid, 'bank')).toBe(bank0); expect(fills(uid)).toEqual([])
  await page.goto(`${s.base}/holdings?tab=trade`)
  const resting = page.getByRole('group', { name: /Resting order/ })
  await expect(resting).toContainText('Resting at ₹95.00 or better', { timeout: 30_000 })
  await expect(resting).toContainText('Nothing has filled yet')
  await expect(resting).toContainText('₹1,20,000.00 is set aside')
  await shots(page, 'resting-waiting', () => page.locator('section.gr-fills'))
  await expect(page.getByTestId('capacity')).toContainText(/₹/, { timeout: 20_000 })

  // ---- the price falls to the limit: it fills in parts, one a pass, each part with its own charges; the rest of the money is freed at the end
  setPrice('94.95', '95.00')
  try { await expect.poll(() => stateOf(buyId), { timeout: 90_000 }).toBe('done') } catch (e) { throw new Error(`${(e as Error).message}\nThe desk's order: ${JSON.stringify(s.query('SELECT state, filled_qty, meta_json FROM pv_orders WHERE user_id = ?', uid))}`) }
  const buys = fills(uid).filter((f) => f.side === 'buy')
  expect(buys.length).toBeGreaterThanOrEqual(3)
  for (const f of buys) { expect(f.price).toBe('95.00'); expect(f.qty).toBeLessThanOrEqual(526); expect(f.fee).toBeGreaterThan(0); expect(f.tax).toBeGreaterThan(0) } // 50,000 / 95.00 = 526 units a part
  expect(new Set(buys.map((f) => f.ts)).size).toBe(buys.length) // each part at its own moment
  const paid = buys.reduce((t, f) => t + BigInt(f.amount + f.fee + f.tax), 0n)
  expect(paid).toBeLessThanOrEqual(12_000_000n)
  expect(await bal(uid, 'bank')).toBe(bank0 - paid)
  expect(openHolds(uid)).toEqual([])
  const units = buys.reduce((t, f) => t + BigInt(f.qty), 0n)
  expect(await bal(uid, `pos:${ETF}`)).toBe(units)
  await page.goto(`${s.base}/record/${buyId}`)
  await openRecord(page, ['What was asked, and under what', 'The checks it passed', 'Every stage, with its time', 'Fills and the price each used', 'References and fingerprints'])
  await expect(page.locator('.rec')).toContainText(`Bought ${Number(units).toLocaleString('en-IN')}`)
  await expect(page.locator('.rec')).toContainText('Executed in 3 parts')
  await expect(page.locator('.rec')).toContainText('units of Nippon India ETF Nifty 50 BeES') // named, not coded
  await expect(page.locator('.rec')).toContainText('stamp duty of')
  await expect(page.locator('.rec')).not.toContainText('EQ:NIFTYBEES')
  await expect(page.locator('.rec')).not.toContainText('deducted at source')
  await expect.poll(() => s.query<{ r: string }>('SELECT recon_state r FROM actions WHERE id = ?', buyId)[0]?.r, { timeout: 90_000 }).toBe('reconciled')
  await page.goto(`${s.base}/holdings`)
  await expect(page.locator('tr.gr-h-row').filter({ hasText: NAME })).toContainText(`${Number(units).toLocaleString('en-IN')} units`)

  // ---- a sale of 1,000 units at Rs 96.00 or better rests (the bid is 94.95), with the units set aside, then fills in two parts, and settles T+1
  const sellQty = 1000
  await ticket(page, { side: 'sell', qty: String(sellQty), how: 'limit', price: '96.00', stands: 'gtc' })
  const sellId = await approve(page)
  await expect.poll(() => stateOf(sellId), { timeout: 60_000 }).toBe('working')
  expect(openHolds(uid).map((h) => h.t)).toEqual([String(sellQty)])
  await page.goto(`${s.base}/holdings?tab=trade`)
  await expect(page.getByRole('group', { name: /Resting order/ })).toContainText(`${sellQty} units is set aside`)
  await ticket(page, { side: 'sell', qty: String(Number(units) - sellQty + 1), how: 'market' })
  await expect(page.getByText(/free to sell/).first()).toBeVisible({ timeout: 20_000 }) // the units set aside cannot be sold again
  setPrice('96.00', '96.05')
  await expect.poll(() => fills(uid).filter((f) => f.side === 'sell').length, { timeout: 90_000 }).toBe(2)
  const sells = fills(uid).filter((f) => f.side === 'sell')
  expect(sells.map((f) => f.qty)).toEqual([520, 480]) // 50,000 / 96.00 = 520 units, then the rest
  const settleAt = at(weekdayAfter(1), '10:00') // T+1: the next business day, 10:00 India time
  for (const f of sells) { expect(f.price).toBe('96.00'); expect(f.cash_at).toBe(settleAt) }
  const net = sells.reduce((t, f) => t + BigInt(f.amount - f.fee), 0n)
  expect(openHolds(uid)).toEqual([])
  expect(await bal(uid, 'recv:mf')).toBe(net) // the proceeds are on their way, not in the bank
  moveClockTo(settleAt + 5 * 60_000); setPrice('96.00', '96.05')
  await expect.poll(() => stateOf(sellId), { timeout: 90_000 }).toBe('done')
  expect(await bal(uid, 'recv:mf')).toBe(0n)
  expect(await bal(uid, `pos:${ETF}`)).toBe(units - BigInt(sellQty))
  await page.goto(`${s.base}/record/${sellId}`)
  await expect(page.locator('.rec')).toContainText('Sold 1,000')

  // ---- an order that stands until 11:30 expires at 11:31: nothing had filled, and every rupee set aside is free again
  await moveTo(at(day, '11:00'))
  const bank1 = await bal(uid, 'bank')
  await ticket(page, { side: 'buy', amount: '50000', how: 'limit', price: '90.00', stands: 'until', untilDate: day, untilTime: '11:30' })
  const expId = await approve(page)
  await expect.poll(() => stateOf(expId), { timeout: 60_000 }).toBe('working')
  expect(openHolds(uid).map((h) => h.t)).toEqual(['5000000'])
  await moveTo(at(day, '11:31'))
  await expect.poll(() => stateOf(expId), { timeout: 90_000 }).toBe('expired')
  expect(openHolds(uid)).toEqual([]); expect(await bal(uid, 'bank')).toBe(bank1)
  await page.goto(`${s.base}/holdings?tab=trade`)
  // since R16 Trade's orders are one table (f9901bf7): the order's row says Expired and links to its record, which gives the expiry line
  await expect(page.locator('section.gr-fills tr').filter({ has: page.locator(`a[href="/record/${expId}"]`) })).toContainText('Expired', { timeout: 30_000 })
  await shots(page, 'resting-expired', () => page.locator('section.gr-fills'))
  await page.goto(`${s.base}/record/${expId}`)
  await expect(page.locator('.rec')).toContainText(/Expired at/)

  // ---- an order the owner cancels: no new approval is asked, and what was set aside is free again
  await moveTo(at(day, '12:00'))
  await ticket(page, { side: 'buy', amount: '50000', how: 'limit', price: '90.00', stands: 'gtc' })
  const cancelId = await approve(page)
  await expect.poll(() => stateOf(cancelId), { timeout: 60_000 }).toBe('working')
  const approvals = s.query<{ n: number }>('SELECT COUNT(*) n FROM approvals WHERE user_id = ?', uid)[0]!.n
  await page.goto(`${s.base}/holdings?tab=trade`)
  await page.getByRole('group', { name: /Resting order/ }).getByRole('button', { name: /Cancel what is left/ }).click()
  await expect.poll(() => stateOf(cancelId), { timeout: 60_000 }).toBe('cancelled')
  expect(s.query<{ n: number }>('SELECT COUNT(*) n FROM approvals WHERE user_id = ?', uid)[0]!.n).toBe(approvals)
  expect(openHolds(uid)).toEqual([]); expect(await bal(uid, 'bank')).toBe(bank1)
  await page.goto(`${s.base}/holdings?tab=trade`)
  await shots(page, 'resting-cancelled', () => page.locator('section.gr-fills'))
  if (process.env.QED_SHOTS) {
    // a large order that fills slowly enough to be seen part filled (Rs 3,00,000 at 50,000 a pass), then cancelled with what is left set aside released
    await ticket(page, { side: 'buy', amount: '300000', how: 'limit', price: '90.00', stands: 'gtc' })
    const bigId = await approve(page)
    await expect.poll(() => stateOf(bigId), { timeout: 60_000 }).toBe('working')
    setPrice('89.95', '90.00')
    await expect.poll(() => s.query<{ q: number }>('SELECT f.qty q FROM pv_orders o JOIN pv_fills f ON f.order_id = o.id WHERE o.client_ref = (SELECT economic_id FROM actions WHERE id = ?)', bigId).reduce((t, r) => t + r.q, 0), { timeout: 60_000 }).toBeGreaterThan(0)
    setPrice('99.95', '100.00')
    await page.goto(`${s.base}/holdings?tab=trade`)
    await expect(page.getByRole('group', { name: /Resting order/ })).toContainText(/Bought so far/, { timeout: 30_000 })
    await shots(page, 'resting-part-filled', () => page.locator('section.gr-fills'))
    await page.getByRole('group', { name: /Resting order/ }).getByRole('button', { name: /Cancel what is left/ }).click()
    await expect.poll(() => stateOf(bigId), { timeout: 60_000 }).toBe('partial')
    await moveTo(at(day, '12:00'))
  }
  const buysBefore = fills(uid).filter((f) => f.side === 'buy').length

  // ---- beyond what can be put in: refused at the sheet with the engine's own reason, and nothing is set aside
  await ticket(page, { side: 'buy', amount: '99999999', how: 'limit', price: '90.00', stands: 'gtc' })
  await expect(page.getByText(/You have ₹[\d,.]+ available in your bank account; this needs ₹/).first()).toBeVisible({ timeout: 40_000 })
  await expect(page.getByRole('dialog', { name: 'Approve this order' })).toHaveCount(0) // nothing to sign
  await shots(page, 'refusal-ticket', () => page.locator('form.ticket'))
  expect(openHolds(uid)).toEqual([])

  // ---- a shut exchange: a market order is refused with the opening time; a limit order rests and fills when it opens
  await moveTo(at(day, '16:00'))
  await page.waitForTimeout(4000)
  await ticket(page, { side: 'buy', amount: '20000', how: 'market' })
  await expect(page.getByRole('dialog', { name: /^(Approve this order|This order cannot be sent)$/ })).toContainText(/The exchange is closed/, { timeout: 40_000 })
  await shots(page, 'refusal-sheet', () => page.getByRole('dialog', { name: /^(Approve this order|This order cannot be sent)$/ }))
  await page.keyboard.press('Escape')
  await ticket(page, { side: 'buy', amount: '20000', how: 'limit', price: '100.00', stands: 'gtc' })
  const shutId = await approve(page)
  await expect.poll(() => stateOf(shutId), { timeout: 60_000 }).toBe('working')
  expect(fills(uid).filter((f) => f.side === 'buy')).toHaveLength(buysBefore)
  await page.goto(`${s.base}/holdings?tab=trade`)
  await expect(page.getByRole('group', { name: /Resting order/ })).toContainText('Waiting for the exchange to open', { timeout: 30_000 })
  await moveTo(at(weekdayAfter(1), '09:20'))
  await expect.poll(() => stateOf(shutId), { timeout: 90_000 }).toBe('done')
  expect(openHolds(uid)).toEqual([])
  // ---- a sheet whose price has gone stale: the feed stops and the clock runs on, the sheet says why it cannot be sent, and "Get a current price" builds it again
  const nextDay = weekdayAfter(1)
  writeFileSync(pauseFile, '1'); moveClockTo(at(nextDay, '09:40'))
  await ticket(page, { side: 'buy', amount: '10000', how: 'limit', price: '90.00', stands: 'gtc' })
  const stale = page.getByRole('dialog', { name: /^(Approve this order|This order cannot be sent)$/ })
  await expect(stale).toContainText(/This cannot be sent now/, { timeout: 40_000 })
  const go = stale.getByRole('button', { name: 'Approve and send with your passkey' })
  await expect(go).toHaveCount(0)
  const fresh = stale.getByRole('button', { name: 'Get a current price' })
  await expect(fresh).toBeVisible()
  if (existsSync(pauseFile)) unlinkSync(pauseFile)
  setPrice('99.95', '100.00')
  await expect.poll(() => s.query<{ r: number }>(`SELECT recv_ts r FROM quotes WHERE instrument_id = ? AND price_type = 'ask'`, ETF)[0]!.r >= at(nextDay, '09:40'), { timeout: 40_000 }).toBe(true)
  await expect(go).toHaveCount(0) // nothing is re-quoted under the person's hands: it stays refused until they ask
  await fresh.click()
  await expect(stale).not.toContainText(/This cannot be sent now/, { timeout: 40_000 })
  await expect(stale.getByRole('button', { name: 'Approve and send with your passkey' })).toBeEnabled({ timeout: 20_000 })
  await page.keyboard.press('Escape')
  expect(openHolds(uid)).toEqual([])
  expect(pageErrors).toEqual([])
})

test('Grow with a resting order: reflow at 1440, 390 and 320 px, both themes, and the keyboard alone', async ({ page }) => {
  test.setTimeout(300_000)
  await addAuthenticator(page)
  await page.goto(`${s.base}/`)
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(`inl${Date.now().toString(36)}b`)
  await page.getByLabel('Name to sign with').fill('Limit Access')
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  const day = weekdayAfter(1)
  moveClockTo(Date.parse(`${day}T11:00:00+05:30`)); setPrice('99.95', '100.00')
  await page.waitForTimeout(4000)
  // keyboard alone: choose the limit order, enter the price, and reach the sheet
  await page.goto(`${s.base}/holdings?tab=trade`)
  await page.getByLabel('What', { exact: true }).selectOption(ETF)
  await page.getByLabel('With how much').fill('30000')
  const how = page.getByLabel('How', { exact: true })
  await how.focus(); await page.keyboard.press('o'); await expect(how).toHaveValue('limit')
  await page.getByLabel('My price, in rupees').focus(); await page.keyboard.type('90.00')
  await usualHow(page)
  await page.getByRole('button', { name: 'See what this would do' }).focus(); await page.keyboard.press('Enter')
  const sheet = page.getByRole('dialog', { name: 'Approve this order' })
  await expect(sheet).toBeVisible({ timeout: 40_000 })
  for (let i = 0; i < 10; i++) { await page.keyboard.press('Tab'); expect(await page.evaluate(() => !!document.activeElement?.closest('dialog'))).toBe(true) }
  await sheet.getByRole('button', { name: 'Approve and send with your passkey' }).focus(); await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/record\/act_/)
  const { AxeBuilder } = await import('@axe-core/playwright')
  const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
  for (const theme of ['light', 'dark'] as const) for (const [w, h] of [[1440, 900], [390, 800], [320, 800]] as const) {
    const ctx = await page.context().browser()!.newContext({ viewport: { width: w, height: h }, colorScheme: theme, storageState: await page.context().storageState() })
    const p = await ctx.newPage()
    await p.goto(`${s.base}/holdings?tab=trade`)
    await expect(p.getByRole('group', { name: /Resting order/ })).toBeVisible({ timeout: 40_000 })
    await p.getByLabel('What', { exact: true }).selectOption(ETF)
    await p.getByLabel('How', { exact: true }).selectOption('limit')
    await p.getByLabel('How long it stands').selectOption('until')
    expect(await noSideways(p), `${theme} ${w}: sideways scroll`).toBe(true)
    const r = await new AxeBuilder({ page: p as never }).include('.gr-page').withTags(TAGS).analyze()
    expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`), `${theme} ${w}`).toEqual([])
    await p.getByLabel('My price, in rupees').fill('90.00'); await p.getByLabel('With how much').fill('30000')
    await p.getByLabel('How long it stands').selectOption('gtc')
    await usualHow(p)
    await p.getByRole('button', { name: 'See what this would do' }).click()
    const sh = p.getByRole('dialog', { name: 'Approve this order' })
    await expect(sh).toBeVisible({ timeout: 40_000 })
    expect(await noSideways(p), `${theme} ${w}: sheet sideways scroll`).toBe(true)
    await p.waitForTimeout(1200) // the sheet fades in: contrast is read once it has settled
    const rs = await new AxeBuilder({ page: p as never }).include('dialog, [role="dialog"], [aria-modal="true"]').withTags(TAGS).analyze()
    expect(rs.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`), `${theme} ${w} sheet`).toEqual([])
    await ctx.close()
  }
})
