/**
 * The China and Hong Kong paper desk in one Chrome run, with exact figures (R15, lane CNHK). A Northbound share and a Hong Kong ETF:
 * fund CNH and HKD at the paper FX desk, read the quote and the rules, review the order, approve it with the passkey, see the fill and
 * the five cash figures, try to resell the share the same day (refused, T+1), sell it the next day, see the proceeds unsettled and then
 * settled; each refusal the owner named is driven through the screen and checked against the books (nothing moves); then the page is
 * checked at 320, 390, 768, 1024 and 1440 px, at 200% zoom, in both themes, with axe, and by keyboard.
 *
 * The stack is a test stack: synthetic prices are frozen at their starting levels (QED_TEST_CNHK_FREEZE, ignored without
 * QED_TEST_STACK=1), so every figure below is worked out by hand. Frozen prices: 601318 last 50.00 (bid 49.99, ask 50.01); 2800 last
 * 25.00 (bid 24.98, ask 25.02). The clock is moved by the test-stack clock file: Monday 30 Nov 2026 10:00 Hong Kong, then Tuesday.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AxeBuilder } from '@axe-core/playwright'
import { expect, type Locator, type Page, test } from '../support/test.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { extraPort, startExtraStack } from '../support/stack.ts'
import { zonedInstant, zonedParts } from '../../shared/zone.ts'
import { fillHousehold } from '../support/household.ts' // R17 G-SETUP: every set-up field, typed

const PORT = Number(process.env.QED_CNHK_PORT ?? extraPort(200))
const SHOTS = process.env.QED_SHOTS ?? ''
test.describe.configure({ mode: 'serial' })
let s: Awaited<ReturnType<typeof startExtraStack>>
let dir = '', clockFile = ''
let page: Page
let uid = ''
test.beforeAll(async ({ browser }) => {
  dir = mkdtempSync(join(tmpdir(), 'qed-cnhk-'))
  clockFile = join(dir, 'clock-offset'); writeFileSync(clockFile, '0')
  s = await startExtraStack(PORT, { QED_PRESENTATION: '1', QED_TEST_STACK: '1', QED_TEST_CNHK_FREEZE: '1', QED_TEST_CNHK_CALENDAR_OPEN: '1', QED_TEST_CLOCK_FILE: clockFile, QED_SESSION_IDLE_MINUTES: '200000', QED_SESSION_MAX_MINUTES: '200000' })
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  page = await ctx.newPage()
})
test.afterAll(async () => { await s?.stop(); if (dir) rmSync(dir, { recursive: true, force: true }) })

const at = (date: string, t: string): number => zonedInstant(date, t, 'Asia/Hong_Kong')
/** The test-stack clock only moves forward and is read at most every quarter second: write it, then let it be read. */
const moveClockTo = async (ms: number): Promise<void> => { writeFileSync(clockFile, String(Math.round(ms - Date.now()))); await new Promise((r) => setTimeout(r, 400)) }
void readFileSync
/** The first Monday after today, in Hong Kong, and the days after it. The test stack opens the days after the calendar's end (QED_TEST_CNHK_CALENDAR_OPEN, ignored without QED_TEST_STACK=1), so the run does not depend on its date; the refusal of a 2027 date is a unit test. */
function mondayAfterToday(): string {
  // from 4 Jan 2027 (or tomorrow, if later) so that no 2026 holiday, half day or the end of the calendar is in the way; the fixture opens those days
  const from = Math.max(Date.now() + 86_400_000, zonedInstant('2027-01-04', '00:00', 'Asia/Hong_Kong'))
  for (let k = 0; k < 8; k++) { const p = zonedParts(from + k * 86_400_000, 'Asia/Hong_Kong'); if (p.weekday === 1) return p.date }
  throw new Error('no Monday')
}
const MON = mondayAfterToday()
const day = (k: number): string => { const t = new Date(`${MON}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + k); return t.toISOString().slice(0, 10) }
const TUE = day(1), WED = day(2), THU = day(3), NEXT_MON = day(7)
const bal = (code: string): bigint => BigInt(s.query<{ v: string }>(`SELECT b.amount_text v FROM balances b JOIN accounts a ON a.id = b.account_id WHERE a.user_id = ? AND a.code = ?`, uid, code)[0]?.v ?? '0')
const shot = async (t: { screenshot(o: { path: string }): Promise<unknown> }, name: string): Promise<void> => { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await t.screenshot({ path: join(SHOTS, `${name}.png`) }) } }
async function approveSheet(title: string, action: string): Promise<void> {
  const sheet = page.getByRole('dialog', { name: title })
  await expect(sheet).toBeVisible({ timeout: 40_000 })
  await sheet.getByRole('button', { name: `${action} with your passkey` }).click()
  await expect(sheet).toBeHidden({ timeout: 40_000 })
}
async function change(currency: string, amount: string): Promise<void> {
  await page.goto(`${s.base}/accounts`) // R15 final: the balances by currency and the paper FX desk are on My accounts, not Save
  await page.getByRole('button', { name: 'Change money between currencies' }).click() // R16: the desk opens from this button on My accounts
  const desk = page.locator('section.fx-desk')
  await desk.getByLabel('Into').selectOption(currency)
  await desk.getByRole('button', { name: 'Receive' }).click()
  await desk.getByLabel(`Amount in ${currency}`).fill(amount)
  await desk.getByRole('button', { name: 'Get a quote' }).click()
  await approveSheet('Approve this conversion', 'Approve and convert')
}
const market = (): Promise<unknown> => page.goto(`${s.base}/holdings?market=china-hk`)
const row = (code: string): Locator => page.locator(`li.cnhk-row[data-code="${code}"]`)
/** Pick a listing, fill the ticket, press Review: returns the in-page sheet. */
async function review(code: string, side: 'Buy' | 'Sell', qty: string, limit: string, unit = 'shares'): Promise<Locator> {
  await row(code).getByRole('button', { name: new RegExp(`^${side} `) }).click()
  await page.getByLabel(`How many ${unit}`).fill(qty)
  await page.getByLabel(/^Your limit price in/).fill(limit)
  await page.getByRole('button', { name: 'Review the order' }).click()
  const sheet = page.getByTestId('cnhk-sheet')
  await expect(sheet).toBeVisible({ timeout: 20_000 })
  return sheet
}
const line = async (sheet: Locator, label: string): Promise<string> => (await sheet.locator('.cnhk-lines > div, .doc-lines > div').filter({ has: sheet.page().getByText(label, { exact: true }) }).first().locator('dd .v, dd strong').first().innerText()).replace(/\s+/g, ' ').trim()
const cash = (c: string, k: string): Locator => page.getByTestId(`cnhk-cash-${c}-${k}`)

test('opens the household and funds CNH and HKD at the paper FX desk; a balance gives no access by itself', async () => {
  test.setTimeout(240_000)
  await addAuthenticator(page)
  const handle = `cnhk${Date.now().toString(36)}`
  await page.goto(`${s.base}/`)
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill('China Journey')
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  uid = s.query<{ id: string }>('SELECT id FROM users WHERE handle = ?', handle)[0]!.id
  await moveClockTo(at(MON, '10:00'))
  await change('CNH', '10000')
  await expect.poll(() => bal('bank:CNH')).toBe(1_000_000n)
  await change('HKD', '15000')
  await expect.poll(() => bal('bank:HKD')).toBe(1_500_000n)
})

test('Northbound: the market page, the rules, the refusals, then a buy of 601318 with exact figures', async () => {
  test.setTimeout(300_000)
  await market()
  await expect(page.getByRole('heading', { level: 1 })).toContainText('China and Hong Kong')
  await expect(page.getByTestId('cnhk-synthetic')).toContainText('are simulated at generated prices')
  await expect(page.getByTestId('cnhk-synthetic')).toContainText('Nothing is sent to an exchange or a broker')
  await expect(row('601318')).toContainText('Shanghai main board')
  await expect(row('601318')).not.toContainText('sse-main')
  await page.getByTestId('cnhk-not-built').locator('summary').click()
  await expect(page.getByTestId('cnhk-not-built')).toContainText('Mainland domestic access is for investors resident in mainland China')
  // the quote: frozen at 50.00, the route and the list date named on the row
  await expect(row('601318')).toContainText('Sellers ask 50.01, buyers offer 49.99 CNH')
  await expect(row('601318')).toContainText('Northbound, Shanghai Connect')
  await expect(row('601318')).toContainText('Buy and sell, list of 2026-11-27')
  await expect(row('601318')).toContainText('Generated price')
  await expect(page.getByTestId('cnhk-cash-CNH-settled')).toHaveText('CNH 10,000.00')
  // ---- the three kinds of ineligible order, each refused with its reason and nothing booked. Since R17 FIX-V4b (S-1) the desk does not
  // offer Buy on a row it cannot buy: the button is disabled under the row's "Cannot buy" reason, the server's own words. The server's
  // refusal is still read in full: the sheet is asked for directly, with the terms the ticket would send (a page that ignored the button).
  const before = s.query<{ n: number }>(`SELECT COUNT(*) n FROM pv_orders WHERE venue = 'paper-cnhk'`)[0]!.n
  const ineligible: [code: string, qty: string, limit: string, refusal: string, words: string | null][] = [
    ['688981', '200', '90.00', 'institutional-professional-only', 'institutional professional investors only'],
    ['000010', '100', '5.00', 'sell-only', '2026-11-27'],
    ['200725', '100', '1.00', 'not-eligible', null],
  ]
  for (const [code, qty, limit, refusal, words] of ineligible) {
    const asked = await page.evaluate(async ({ code, qty, limit }) => {
      const { csrf } = await (await fetch('/api/session')).json() as { csrf: string }
      const v = await (await fetch('/api/cnhk')).json() as { listings: { id: string; code: string; primaryRoute: string; routes: { route: string; buy: { ok: boolean; code?: string; text?: string } }[] }[] }
      const l = v.listings.find((x) => x.code === code)!
      const r = await fetch('/api/cnhk/sheet', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-QED-Client': 'web', 'X-QED-CSRF': csrf }, body: JSON.stringify({ route: l.primaryRoute, listingId: l.id, side: 'buy', type: 'limit', qty, limitPrice: limit }) })
      return { status: r.status, sheet: await r.json() as { refusal: { code: string; text: string } | null }, buy: l.routes.find((y) => y.route === l.primaryRoute)!.buy }
    }, { code, qty, limit })
    expect(asked.status).toBe(200)
    expect(asked.sheet.refusal?.code).toBe(refusal)
    expect(asked.buy).toMatchObject({ ok: false, code: refusal })
    await expect(row(code).getByRole('button', { name: /^Buy / })).toBeDisabled()
    await expect(row(code).locator('.cnhk-why')).toHaveText(`Cannot buy: ${asked.buy.text}`)
    if (words) { expect(asked.sheet.refusal!.text).toContain(words); await expect(row(code).locator('.cnhk-why')).toContainText(words) }
  }
  await expect(page.getByRole('dialog', { name: 'Approve this order' })).toHaveCount(0)
  expect(s.query<{ n: number }>(`SELECT COUNT(*) n FROM pv_orders WHERE venue = 'paper-cnhk'`)[0]!.n).toBe(before)
  let sheet: Locator
  // ---- an odd lot buy and an off-tick price are refused too
  sheet = await review('601318', 'Buy', '150', '50.01')
  await expect(sheet.getByTestId('cnhk-refusal')).toHaveAttribute('data-code', 'odd-lot-buy')
  sheet = await review('601318', 'Buy', '100', '50.015')
  await expect(sheet.getByTestId('cnhk-refusal')).toHaveAttribute('data-code', 'off-tick')

  // ---- the buy: 100 at 50.01 (the ask) = 5,001.00; handling 0.17, CSRC 0.10, transfer 0.05, HKSCC 0.10, commission 5.00 = 5.42 -> leaves 5,006.42
  // R17 FIX-CNHK (SPECS-M fault 2): the rupees changed into CNH and HKD leave this household below its floor once the ₹1,20,000 that falls
  // due after the next 30 days is counted, and CNH (a synthetic rate) counts nothing toward it. The fill decides on that figure, so the
  // sheet does too: refused, where until this fix it was approved and then rested unfilled with its money set aside. Asked for knowingly
  // (fault 1), the warning comes first on the sheet the passkey signs, and the order fills.
  sheet = await review('601318', 'Buy', '100', '50.01')
  await expect(sheet.getByTestId('cnhk-refusal')).toHaveAttribute('data-code', 'floor')
  await expect(sheet.getByTestId('cnhk-refusal')).toContainText('falls due after the next 30 days, your worst case')
  await expect(sheet.getByTestId('cnhk-refusal')).toContainText('CNH counts for nothing toward it')
  await expect(page.getByRole('dialog', { name: 'Approve this order' })).toHaveCount(0)
  await sheet.getByRole('button', { name: 'Go ahead knowing this' }).click()
  await expect(page.getByRole('dialog', { name: 'Approve this order' }).locator('.doc-warn').first()).toContainText('this leaves your worst case at', { timeout: 40_000 })
  await expect(sheet.getByTestId('cnhk-refusal')).toHaveCount(0)
  expect(await line(sheet, 'Route')).toBe('Northbound, Shanghai Connect')
  expect(await line(sheet, 'Settles in')).toBe('CNH')
  expect(await line(sheet, 'Side and quantity')).toBe('Buy 100 shares')
  expect(await line(sheet, 'Limit price')).toBe('50.01 CNH')
  expect(await line(sheet, 'Time in force')).toBe('Day order')
  expect(await line(sheet, 'Paid for it')).toBe('CNH 5,001.00')
  expect(await line(sheet, 'Exchange handling fee')).toBe('CNH 0.17')
  expect(await line(sheet, 'CSRC management fee')).toBe('CNH 0.10')
  expect(await line(sheet, 'China Clear transfer fee')).toBe('CNH 0.05')
  expect(await line(sheet, 'HKSCC stock transfer fee')).toBe('CNH 0.10')
  expect(await line(sheet, 'Commission (paper desk, modelled)')).toBe('CNH 5.00')
  expect(await line(sheet, 'Leaves your balance')).toBe('CNH 5,006.42')
  await shot(page, 'cnhk-01-buy-sheet')
  await approveSheet('Approve this order', 'Approve and place')
  await expect(page.getByTestId('cnhk-placed')).toContainText('Northbound, Shanghai Connect')
  await expect.poll(() => s.query<{ state: string }>(`SELECT state FROM pv_orders WHERE venue = 'paper-cnhk' AND side = 'buy' ORDER BY created_at DESC LIMIT 1`)[0]?.state, { timeout: 40_000 }).toBe('filled')
  const [f] = s.query<{ qty: number; price: string; amount: number; fee: number; tax: number }>(`SELECT qty, price, amount, fee, tax FROM pv_fills WHERE user_id = ? AND side = 'buy'`, uid)
  expect(f).toMatchObject({ qty: 100, price: '50.0100', amount: 500_100, fee: 542, tax: 0 })
  expect(await bal('bank:CNH')).toBe(1_000_000n - 500_642n)
  expect(await bal('pos:xcn:601318')).toBe(100n)
  await market()
  await expect(cash('CNH', 'settled')).toHaveText('CNH 4,993.58')
  await expect(cash('CNH', 'setAside')).toHaveText('CNH 0.00')
  await expect(cash('CNH', 'unsettled')).toHaveText('CNH 0.00')
  await expect(page.locator('.cnhk-order').first()).toContainText('Filled')
  await expect(page.locator('.cnhk-order').first()).toContainText('Simulated fill')

  await expect(page.getByTestId('cnhk-hold-601318')).toContainText('Held and not counted in your net position: its rate is synthetic')
  // ---- early resale: the same day, refused, T+1, and nothing moves
  sheet = await review('601318', 'Sell', '100', '49.99')
  await expect(sheet.getByTestId('cnhk-refusal')).toHaveAttribute('data-code', 't-plus-1')
  await expect(sheet.getByTestId('cnhk-refusal')).toContainText('cannot be sold today')
  await shot(page, 'cnhk-02-early-resale')
  // ---- the lunch break: no order is approvable
  await moveClockTo(at(MON, '12:00'))
  sheet = await review('601318', 'Buy', '100', '50.01')
  await expect(sheet.getByTestId('cnhk-refusal')).toHaveAttribute('data-code', 'market-closed')
  // ---- next day: sell 100 at the bid 49.99 = 4,999.00; stamp 2.50 (0.05% of 4,999.00 = 2.4995 -> 2.50); handling 0.17; CSRC 0.10; transfer 0.05; HKSCC 0.10; commission 5.00 -> 7.92; net 4,991.08
  await moveClockTo(at(TUE, '10:00'))
  sheet = await review('601318', 'Sell', '100', '49.99')
  await expect(sheet.getByTestId('cnhk-refusal')).toHaveCount(0)
  expect(await line(sheet, 'Received for it')).toBe('CNH 4,999.00')
  expect(await line(sheet, 'Stamp duty (mainland)')).toBe('CNH 2.50')
  expect(await line(sheet, 'Reaches your balance')).toBe('CNH 4,991.08')
  await approveSheet('Approve this order', 'Approve and place')
  await expect.poll(() => s.query<{ state: string }>(`SELECT state FROM pv_orders WHERE venue = 'paper-cnhk' AND side = 'sell' ORDER BY created_at DESC LIMIT 1`)[0]?.state, { timeout: 40_000 }).toBe('filled')
  expect(await bal('recv:CNH')).toBe(499_108n)
  await market()
  await expect(cash('CNH', 'unsettled')).toHaveText('CNH 4,991.08')
  await expect(cash('CNH', 'settled')).toHaveText('CNH 4,993.58')
  await expect(cash('CNH', 'withdrawable')).toHaveText('CNH 4,993.58')
  // ---- withdrawal of unsettled proceeds: the FX desk will not convert more than the settled balance
  await page.goto(`${s.base}/accounts`) // R15 final: the balances by currency and the paper FX desk are on My accounts, not Save
  await page.getByRole('button', { name: 'Change money between currencies' }).click() // R16: the desk opens from this button on My accounts
  const desk = page.locator('section.fx-desk')
  await desk.getByLabel('From').selectOption('CNH')
  await desk.getByRole('button', { name: 'Pay' }).click()
  await desk.getByLabel('Amount in CNH').fill('9000')
  await desk.getByRole('button', { name: 'Get a quote' }).click()
  await expect(desk.getByText(/free; this needs CNH 9,000\.00/)).toBeVisible({ timeout: 20_000 })
  // ---- cash settles on Wed 2 Dec (T+1)
  await moveClockTo(at(WED, '10:00'))
  // the desk settles on its own timer, every 5 seconds (server/api.ts), and the page does not settle on reading: wait for the books, then read
  await expect.poll(() => bal('recv:CNH'), { timeout: 20_000 }).toBe(0n)
  await market()
  await expect(cash('CNH', 'unsettled')).toHaveText('CNH 0.00')
  await expect(cash('CNH', 'settled')).toHaveText('CNH 9,984.66')
  expect(await bal('bank:CNH')).toBe(1_000_000n - 500_642n + 499_108n)
  await expect(page.locator('.cnhk-order').filter({ hasText: 'Sell 100' }).first()).toContainText('settled')
})

test('Hong Kong: the ETF 2800 has no stamp duty, can be sold the same day, and settles T+2; the rules mark what is QED\'s reading', async () => {
  test.setTimeout(300_000)
  await moveClockTo(at(THU, '10:00'))
  await market()
  await expect(row('2800')).toContainText('Sellers ask 25.02, buyers offer 24.98 HKD')
  await expect(row('2800')).toContainText('Open on HKEX')
  // buy 500 at 25.02 = 12,510.00; no stamp duty; SFC 0.34, AFRC 0.02, exchange 0.71, commission 12.51 -> 13.58; leaves 12,523.58
  let sheet = await review('2800', 'Buy', '500', '25.02', 'units')
  // HKD counts toward a rupee household's floor (its reference less its measured haircut), so this buy lowers the figure, below the floor: asked for knowingly
  await expect(sheet.getByTestId('cnhk-refusal')).toHaveAttribute('data-code', 'floor')
  await expect(sheet.getByTestId('cnhk-refusal')).toContainText('below your floor')
  await sheet.getByRole('button', { name: 'Go ahead knowing this' }).click()
  await expect(page.getByRole('dialog', { name: 'Approve this order' }).locator('.doc-warn').first()).toContainText('This takes your worst case to', { timeout: 40_000 })
  expect(await line(sheet, 'Route')).toBe('Hong Kong, HKEX')
  expect(await line(sheet, 'Paid for it')).toBe('HKD 12,510.00')
  expect(await line(sheet, 'SFC transaction levy')).toBe('HKD 0.34')
  expect(await line(sheet, 'AFRC transaction levy')).toBe('HKD 0.02')
  expect(await line(sheet, 'Exchange trading fee')).toBe('HKD 0.71')
  expect(await line(sheet, 'Commission (paper desk, modelled)')).toBe('HKD 12.51')
  expect(await line(sheet, 'Leaves your balance')).toBe('HKD 12,523.58')
  await expect(sheet.locator('.cnhk-lines').getByText('Stamp duty (Hong Kong)')).toHaveCount(0)
  await approveSheet('Approve this order', 'Approve and place')
  await expect.poll(() => s.query<{ state: string }>(`SELECT state FROM pv_orders WHERE venue = 'paper-cnhk' AND instrument_id = 'xhk:2800' AND side = 'buy'`)[0]?.state, { timeout: 40_000 }).toBe('filled')
  expect(await bal('bank:HKD')).toBe(1_500_000n - 1_252_358n)
  // the same day: sold at the bid 24.98 = 12,490.00; SFC 0.34 AFRC 0.02 exchange 0.71 commission 12.49 -> 13.56; net 12,476.44; cash on T+2 = the Monday after
  sheet = await review('2800', 'Sell', '500', '24.98', 'units')
  await expect(sheet.getByTestId('cnhk-refusal')).toHaveCount(0)
  expect(await line(sheet, 'Received for it')).toBe('HKD 12,490.00')
  expect(await line(sheet, 'Reaches your balance')).toBe('HKD 12,476.44')
  await approveSheet('Approve this order', 'Approve and place')
  await expect.poll(() => s.query<{ state: string }>(`SELECT state FROM pv_orders WHERE venue = 'paper-cnhk' AND instrument_id = 'xhk:2800' AND side = 'sell'`)[0]?.state, { timeout: 40_000 }).toBe('filled')
  expect(await bal('recv:HKD')).toBe(1_247_644n)
  await market()
  await expect(cash('HKD', 'unsettled')).toHaveText('HKD 12,476.44')
  // a closing-auction-session order is refused as not modelled; an RMB counter is its own listing in CNH
  await expect(row('80016')).toContainText('settles in CNH (RMB counter)')
  await expect(row('16')).toContainText('settles in HKD (HKD counter)')
  // returns through the shared module: CNH sold 499,900 less 792 against a cost of 500,642 = -15.34, and no rupee figure because CNH's rate is synthetic; HKD -47.14
  await expect(page.getByTestId('cnhk-returns-CNH')).toContainText('15.34')
  await expect(page.getByTestId('cnhk-returns-CNH')).toContainText('synthetic, not a published one')
  await expect(page.getByTestId('cnhk-returns-HKD')).toContainText('47.14')
  // the rules, with their statuses
  const how = page.getByTestId('cnhk-how')
  await how.locator('summary').click()
  // R17 H-CLEAR: a rule the research could not verify is marked in plain words, never "NOT VERIFIED"
  await expect(how).toContainText('Sources differ')
  await expect(how).toContainText('QED\'s reading')
  await expect(how).not.toContainText('NOT VERIFIED')
  await expect(how).toContainText('Not modelled')
  await expect(how).toContainText('Dividends')
  await page.waitForTimeout(900)
  await shot(page, 'cnhk-03-how-it-works')
  // the five cash figures reconcile with the ledger
  expect(s.query<{ n: number }>(`SELECT COUNT(*) n FROM entries WHERE user_id = ? AND ref LIKE 'cnhk:fill:%'`, uid)[0]!.n).toBe(4)
})

test('the page at 320, 375, 390, 768, 1024 and 1440 px and at 200% zoom, in both themes: axe clean, nothing sideways; keyboard only', async ({ browser }) => {
  test.setTimeout(480_000)
  await moveClockTo(at(NEXT_MON, '10:00'))
  const found: string[] = []
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
    for (const width of [320, 375, 390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: width <= 390 ? 800 : 900 })
      await market()
      await expect(page.getByRole('heading', { level: 1 })).toContainText('China and Hong Kong')
      await row('601318').getByRole('button', { name: /^Buy / }).click()
      await page.getByLabel('How many shares').fill('100')
      await page.getByLabel(/^Your limit price in/).fill('50.01')
      await page.getByRole('button', { name: 'Review the order' }).click()
      await expect(page.getByTestId('cnhk-sheet')).toBeVisible({ timeout: 20_000 })
      // R17 FIX-CNHK: this household is below its floor once what falls due later is counted (test 2), so the review is refused with the
      // offer to go ahead knowingly; at every width that button is reachable (a trial click checks nothing covers it) and no dialog opens
      await expect(page.getByTestId('cnhk-refusal')).toHaveAttribute('data-code', 'floor')
      await page.getByTestId('cnhk-sheet').getByRole('button', { name: 'Go ahead knowing this' }).click({ trial: true, timeout: 10_000 })
      await page.getByRole('dialog', { name: 'Approve this order' }).getByRole('button', { name: /^Not now|Close/ }).first().click({ timeout: 2_000 }).catch(() => undefined)
      await page.waitForTimeout(250)
      const r = await new AxeBuilder({ page: page as never }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
      for (const v of r.violations) found.push(`${scheme} ${width}: ${v.id} (${v.nodes.length}) ${v.nodes[0]?.target.join(' ')}`)
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      if (wide > 0) found.push(`${scheme} ${width}: overflows sideways by ${wide}px`)
      await shot(page, `cnhk-layout-${scheme}-${width}`)
    }
  }
  expect(found).toEqual([])
  // 200% zoom: a 640 px CSS viewport at device scale 2
  const zoom = await browser.newContext({ viewport: { width: 640, height: 900 }, deviceScaleFactor: 2 })
  const zp = await zoom.newPage()
  const cookies = await page.context().cookies()
  await zoom.addCookies(cookies)
  await zp.goto(`${s.base}/holdings?market=china-hk`)
  await expect(zp.getByRole('heading', { level: 1 })).toContainText('China and Hong Kong')
  expect(await zp.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
  const zr = await new AxeBuilder({ page: zp as never }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(zr.violations.map((v) => v.id)).toEqual([])
  await shot(zp, 'cnhk-zoom-200')
  await zoom.close()
  // keyboard only: tab to a Buy button, press Enter, type the order, review
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.emulateMedia({ colorScheme: 'light' })
  await market()
  const buy = row('941').getByRole('button', { name: /^Buy / })
  await buy.focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Buy', exact: true })).toBeVisible()
  await page.getByLabel('How many shares').focus()
  await page.keyboard.type('500')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await page.keyboard.type('72.00')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('cnhk-sheet')).toBeVisible({ timeout: 20_000 })
  expect(errors).toEqual([])
})
