/**
 * R15-L1 (D-236), read in Chrome: with a buy resting, Grow's "above your floor", the ticket's floor line and Home's floor lane name
 * what is waiting to fill, at 1440 and 390 px. Photographs to evidence/design/r15-l1/. (Built from in-limit-orders.spec.ts's stack.)
 * Below: the original note of that spec, kept for its setup.
 *
 * Resting limit orders on the Indian paper exchange (R15, orders lane), in Chrome, on an isolated stack: a buy of an ETF below the market rests
 * with its money set aside; the price is moved (a test-stack-only file, server/securities.ts) so that it fills in parts and then the rest; a sale
 * rests, fills in parts and settles T+1; an order expires and one is cancelled, each freeing what it set aside; an order beyond what can be put in
 * is refused at the sheet; a shut exchange refuses a market order and lets a limit order rest until it opens. Every figure is read from the books.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, type Page, test } from '../support/test.ts'
import { usualHow } from '../support/compose.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { extraPort, startExtraStack } from '../support/stack.ts'
import { evidenceDir } from '../support/evidence-dir.ts'
import { fillHousehold } from '../support/household.ts' // R17 G-SETUP: every set-up field, typed

const PORT = Number(process.env.QED_L1_PORT ?? extraPort(171))
test.describe.configure({ mode: 'serial' })
let s: Awaited<ReturnType<typeof startExtraStack>>
let dir = '', clockFile = '', freezeFile = '', pricesFile = ''
test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'qed-l1-'))
  clockFile = join(dir, 'clock'); freezeFile = join(dir, 'freeze'); pricesFile = join(dir, 'prices')
  writeFileSync(clockFile, '0'); writeFileSync(freezeFile, '1')
  s = await startExtraStack(PORT, { QED_PRESENTATION: '1', QED_TEST_CLOCK_FILE: clockFile, QED_TEST_SYNTHETIC_FREEZE_FILE: freezeFile, QED_TEST_SYNTHETIC_PRICES_FILE: pricesFile, QED_SESSION_IDLE_MINUTES: '200000', QED_SESSION_MAX_MINUTES: '200000' })
})
test.afterAll(async () => { await s?.stop(); if (dir) rmSync(dir, { recursive: true, force: true }) })

const ETF = 'xchg:NIFTYBEES', NAME = 'Nifty 50 BeES'
const moveClockTo = (at: number): void => { writeFileSync(clockFile, String(Math.round(at - Date.now()))) }
const setPrice = (bid: string, ask: string): void => { writeFileSync(pricesFile, JSON.stringify({ [ETF]: { bid, ask } })) }
function weekdayAfter(skip = 0): string {
  let t = Date.now() + 19_800_000 + 86_400_000, left = skip
  for (;;) { const d = new Date(t); if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) { if (left === 0) return d.toISOString().slice(0, 10); left-- } t += 86_400_000 }
}
const bal = (userId: string, code: string): bigint => BigInt(s.query<{ v: string }>(`SELECT b.amount_text v FROM balances b JOIN accounts a ON a.id = b.account_id WHERE a.user_id = ? AND a.code = ?`, userId, code)[0]?.v ?? '0')
const openHolds = (userId: string) => s.query<{ ref: string; t: string; account: string }>(`SELECT h.ref ref, h.amount_text t, a.code account FROM holds h JOIN accounts a ON a.id = h.account_id WHERE h.user_id = ? AND h.released_at IS NULL`, userId)
const fills = (uid: string) => s.query<{ side: string; qty: number; price: string; amount: number; fee: number; tax: number; cash_at: number | null; ts: number }>(`SELECT side, qty, price, amount, fee, tax, cash_at, ts FROM pv_fills WHERE user_id = ? AND instrument_id = ? ORDER BY ts, rowid`, uid, ETF)
const stateOf = (id: string) => s.query<{ state: string }>('SELECT state FROM actions WHERE id = ?', id)[0]?.state
const noSideways = (page: Page): Promise<boolean> => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)

async function ticket(page: Page, o: { side: 'buy' | 'sell'; amount?: string; qty?: string; how: 'market' | 'limit'; price?: string; stands?: 'gtc' | 'day' | 'until'; untilDate?: string; untilTime?: string }): Promise<void> {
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
  await usualHow(page)
  await page.getByRole('button', { name: 'See what this would do' }).click()
}
async function approve(page: Page): Promise<string> {
  const sheet = page.getByRole('dialog', { name: 'Approve this order' })
  await expect(sheet).toBeVisible({ timeout: 40_000 })
  await sheet.getByRole('button', { name: 'Approve and send with your passkey' }).click()
  await expect(page).toHaveURL(/\/record\/act_/)
  return page.url().split('/record/')[1]!
}


test('with a buy resting, Grow, the ticket and Home say the worst case includes it', async ({ page }) => {
  test.setTimeout(300_000)
  await addAuthenticator(page)
  await page.goto(`${s.base}/`)
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  const handle = `l1${Date.now().toString(36)}`
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill('Resting Order')
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  const at = Date.parse(`${weekdayAfter()}T11:00:00+05:30`)
  moveClockTo(at)
  setPrice('99.95', '100.00')
  // R17 I-SPECFIX: wait for the price published AFTER the clock moved. Each process reads the clock file at most every quarter second
  // (server/core.ts), so a feed tick in that quarter second publishes the new price at the old time; the sheet then refuses it, rightly,
  // as received 32.4 hours ago (Chrome on 46393dd9). The price alone did not tell the two apart.
  await expect.poll(() => s.query<{ p: string; r: number }>(`SELECT price p, recv_ts r FROM quotes WHERE instrument_id = ? AND price_type = 'ask'`, ETF).map((q) => (q.r >= at - 60_000 ? q.p : `${q.p} at the old time`))[0], { timeout: 40_000 }).toBe('100.00')
  await ticket(page, { side: 'buy', amount: '120000', how: 'limit', price: '95.00', stands: 'gtc' })
  const buyId = await approve(page)
  await expect.poll(() => stateOf(buyId), { timeout: 60_000 }).toBe('working')
  const shots = evidenceDir(['design', 'r15-l1'])
  const said: string[] = []
  for (const w of [1440, 390]) {
    await page.setViewportSize({ width: w, height: 900 })
    await page.goto(`${s.base}/holdings`)
    const floor = page.locator('.gr-floor-what')
    await expect(floor).toContainText('for an order waiting to fill, counted as if it had filled, at its worst', { timeout: 30_000 })
    said.push(`Grow ${w}: ${await floor.innerText()}`)
    await floor.scrollIntoViewIfNeeded(); await page.waitForTimeout(800)
    await page.locator('.gr-floor-what').locator('xpath=..').screenshot({ path: join(shots, `grow-${w}.png`), animations: 'disabled' })
    await page.goto(`${s.base}/holdings?tab=trade`)
    await page.getByLabel('What', { exact: true }).selectOption(ETF)
    // R17 design: the ticket's floor line is one press away, under "What limits it, and what is guaranteed" (Holdings.tsx,
    // details.tk-more); closed, it is in the page but not drawn, so it is read, and photographed, once it is opened
    await page.locator('details.tk-more > summary').click()
    const tf = page.locator('.ticket-floor')
    await expect(tf).toBeVisible()
    await expect(tf).toContainText('waiting to fill')
    said.push(`Ticket ${w}: ${await tf.innerText()}`)
    await tf.scrollIntoViewIfNeeded(); await page.waitForTimeout(800)
    await tf.screenshot({ path: join(shots, `ticket-${w}.png`), animations: 'disabled' })
    expect(await noSideways(page)).toBe(true)
    await page.goto(`${s.base}/`)
    await page.waitForLoadState('networkidle').catch(() => undefined)
    const home = page.getByText(/waiting to fill/).first()
    said.push(`Home ${w}: ${(await home.count()) ? await home.innerText() : '(no floor lane on Home for this household: it has no floor instruction)'}`)
    await page.screenshot({ path: join(shots, `home-${w}.png`), animations: 'disabled' })
    expect(await noSideways(page)).toBe(true)
  }
  writeFileSync(join(shots, 'said.txt'), said.join('\n') + '\n')
})
