/**
 * The China and Hong Kong page for three households, read at 1440 and 390 px: a rupee household (every market is open and rupees are
 * converted first), a US-dollar household (nothing is open, with the reason, and no ticket) and a Hong Kong dollar household (only the
 * Hong Kong dollar listings, a buy paid from its own bank account in Hong Kong dollars with no rupee figure). axe at both widths. Frozen
 * test prices and a moved clock as in cnhk-journey.spec.ts; the days after the calendar's end are opened by the test stack's fixture.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AxeBuilder } from '@axe-core/playwright'
import { expect, type Page, test } from '../support/test.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { extraPort, startExtraStack } from '../support/stack.ts'
import { zonedInstant, zonedParts } from '../../shared/zone.ts'
import { fillHousehold } from '../support/household.ts' // R17 G-SETUP: every set-up field, typed

const PORT = Number(process.env.QED_CNHK_HOUSEHOLDS_PORT ?? extraPort(220))
const SHOTS = process.env.QED_SHOTS ?? ''
test.describe.configure({ mode: 'serial' })
let s: Awaited<ReturnType<typeof startExtraStack>>
let dir = '', clockFile = ''
test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'qed-cnhkh-'))
  clockFile = join(dir, 'clock-offset'); writeFileSync(clockFile, '0')
  s = await startExtraStack(PORT, { QED_PRESENTATION: '1', QED_TEST_STACK: '1', QED_TEST_CNHK_FREEZE: '1', QED_TEST_CNHK_CALENDAR_OPEN: '1', QED_TEST_CLOCK_FILE: clockFile, QED_SESSION_IDLE_MINUTES: '200000', QED_SESSION_MAX_MINUTES: '200000' })
})
test.afterAll(async () => { await s?.stop(); if (dir) rmSync(dir, { recursive: true, force: true }) })

function monday(): string {
  const from = Math.max(Date.now() + 86_400_000, zonedInstant('2027-01-04', '00:00', 'Asia/Hong_Kong'))
  for (let k = 0; k < 8; k++) { const p = zonedParts(from + k * 86_400_000, 'Asia/Hong_Kong'); if (p.weekday === 1) return p.date }
  throw new Error('no Monday')
}
const shot = async (page: Page, name: string): Promise<void> => { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: join(SHOTS, `${name}.png`) }) } }

async function household(browser: import('@playwright/test').Browser, home: string): Promise<{ page: Page; id: string }> {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await ctx.newPage()
  await addAuthenticator(page)
  const handle = `h${home.toLowerCase()}${Date.now().toString(36)}`
  await page.goto(`${s.base}/`)
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill(`${home} Household`)
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  if (home !== 'INR') await page.getByLabel('Home currency').selectOption(home)
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  return { page, id: s.query<{ id: string }>('SELECT id FROM users WHERE handle = ?', handle)[0]!.id }
}
async function look(page: Page, name: string): Promise<void> {
  for (const [w, h] of [[1440, 900], [390, 844]] as const) {
    await page.setViewportSize({ width: w, height: h })
    await page.goto(`${s.base}/holdings?market=china-hk`)
    await expect(page.getByRole('heading', { level: 1 })).toContainText('China and Hong Kong')
    await page.waitForTimeout(500)
    await shot(page, `cnhk-${name}-${w}`)
    const r = await new AxeBuilder({ page: page as never }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
    expect(r.violations.map((v) => `${v.id} ${v.nodes[0]?.target.join(' ')}`), `${name} ${w}`).toEqual([])
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
  }
}

/** The ticket's own listing is what the review names and sends: its id and its route, whatever the household may open first. */
async function reviewsWhatTheTicketShows(page: Page, shown: string, id: string, route: string, limit: string): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`${s.base}/holdings?market=china-hk`)
  const head = page.locator('.cnhk-ticket p').first()
  await expect(head).toContainText(shown)
  await expect(page.locator('.cnhk-ticket')).not.toContainText('NOT VERIFIED')
  await page.getByLabel('How many shares').fill('100')
  await page.getByLabel(/^Your limit price in/).fill(limit)
  const sent = page.waitForRequest((r) => r.url().endsWith('/api/cnhk/sheet'))
  await page.getByRole('button', { name: 'Review the order' }).click()
  expect(JSON.parse((await sent).postData() ?? '{}')).toMatchObject({ listingId: id, route })
  await expect(page.getByTestId('cnhk-sheet')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('cnhk-sheet').locator('h3').first()).toContainText(shown) // the review names the listing the ticket is headed with
}

test('rupee, US-dollar and Hong Kong dollar households read the page at 1440 and 390 px; the Hong Kong dollar household buys in its own currency', async ({ browser }) => {
  test.setTimeout(420_000)
  const at = zonedInstant(monday(), '10:00', 'Asia/Hong_Kong')
  writeFileSync(clockFile, String(Math.round(at - Date.now()))); await new Promise((r) => setTimeout(r, 400))

  const inr = await household(browser, 'INR')
  await look(inr.page, 'rupee')
  await expect(inr.page.locator('li.cnhk-row')).toHaveCount(16)
  await expect(inr.page.getByTestId('cnhk-synthetic')).toContainText('Nothing is sent to an exchange or a broker')
  await inr.page.getByTestId('cnhk-not-built').locator('summary').click()
  await expect(inr.page.getByTestId('cnhk-not-built')).toContainText('Mainland domestic access is for investors resident in mainland China')

  const usd = await household(browser, 'USD')
  await look(usd.page, 'dollar')
  await expect(usd.page.locator('li.cnhk-row')).toHaveCount(0)
  await expect(usd.page.getByTestId('cnhk-shut')).toContainText('never converts one foreign currency into another')
  await expect(usd.page.getByRole('button', { name: 'Review the order' })).toHaveCount(0)

  const hkd = await household(browser, 'HKD')
  await look(hkd.page, 'hkd')
  await expect(hkd.page.locator('li.cnhk-row')).toHaveCount(5)
  await expect(hkd.page.locator('li.cnhk-row[data-code="80016"]')).toHaveCount(0)
  await reviewsWhatTheTicketShows(hkd.page, 'TENCENT HOLDINGS', 'lst:XHKG:700', 'hk-direct', '475.00')
  await reviewsWhatTheTicketShows(inr.page, 'PING AN INSURANCE', 'lst:XSHG:601318', 'northbound-shanghai', '50.01')
  const page = hkd.page
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`${s.base}/holdings?market=china-hk`)
  await page.locator('li.cnhk-row[data-code="2800"]').getByRole('button', { name: /^Buy / }).click()
  await page.getByLabel('How many units').fill('500')
  await page.getByLabel(/^Your limit price in/).fill('25.02')
  await page.getByRole('button', { name: 'Review the order' }).click()
  // the household's default figures (since R17 G-RATES, f2df7ae5, at the ECB's set of 9 Dec 2026) leave a worst case above a floor of HKD 43,000.00 (since R17 EXCHANGE, 51da7aa2,
  // a converted floor is rounded up, where it was HKD 42,000.00): a buy that costs HKD 12,523.58 would go below it, so it is refused
  // in Hong Kong dollars
  await expect(page.getByTestId('cnhk-refusal')).toHaveAttribute('data-code', 'floor', { timeout: 20_000 })
  await expect(page.getByTestId('cnhk-refusal')).toContainText('HKD')
  await expect(page.getByTestId('cnhk-sheet')).not.toContainText('In rupees')
  await expect(page.getByRole('dialog', { name: 'Approve this order' })).toHaveCount(0)
  // a resting order at 22.00 (HKD 11,000.00 and charges) is refused on the second figure: R17 P8 counts the instalments on record that
  // fall due after the next 30 days. Since R17 G-RATES (f2df7ae5, the ECB's set of 9 Dec 2026) the example's instalments in Hong Kong
  // dollars are HKD 850 and HKD 1,700 a month, so four of them are HKD 10,200.00 (HKD 10,160.00 at the set before, from HKD 2,540 a month).
  await page.getByLabel(/^Your limit price in/).fill('22.00')
  await page.getByRole('button', { name: 'Review the order' }).click()
  await expect(page.getByTestId('cnhk-refusal')).toHaveAttribute('data-code', 'floor', { timeout: 20_000 })
  await expect(page.getByTestId('cnhk-refusal')).toContainText('Counting the HKD 10,200.00 on record that falls due after the next 30 days')
  await expect(page.getByRole('dialog', { name: 'Approve this order' })).toHaveCount(0)
  await shot(page, 'cnhk-hkd-floor-refusal-1440')
  // R17 FIX-CNHK (SPECS-M fault 1): the owner may go ahead knowingly, as on the rupee desk's sheet; nothing was asked for until they press it,
  // then the warning comes first on the sheet they sign with the passkey, and the signed document records it
  const asked = page.waitForRequest((r) => r.url().endsWith('/api/cnhk/sheet'))
  await page.getByTestId('cnhk-sheet').getByRole('button', { name: 'Go ahead knowing this' }).click()
  expect(JSON.parse((await asked).postData() ?? '{}')).toMatchObject({ acknowledgeFloor: true, limitPrice: '22.00' })
  const sheet = page.getByRole('dialog', { name: 'Approve this order' })
  await expect(sheet).toBeVisible({ timeout: 40_000 })
  await expect(sheet.locator('.doc-warn').first()).toContainText('With the HKD 10,200 on record that falls due after the next 30 days counted, this takes your worst case to') // four instalments of HKD 2,550 (R17 G-RATES, f2df7ae5)
  await expect(sheet.locator('.doc-warn').first()).toContainText('You may do it yourself; QED\'s instructions may not.')
  await shot(page, 'cnhk-hkd-knowingly-1440')
  await sheet.getByRole('button', { name: 'Approve and place with your passkey' }).click()
  await expect(sheet).toBeHidden({ timeout: 40_000 })
  await expect.poll(() => s.query<{ state: string }>(`SELECT state FROM pv_orders WHERE user_id = ? AND venue = 'paper-cnhk'`, hkd.id)[0]?.state, { timeout: 40_000 }).toBe('new')
  expect(JSON.parse(s.query<{ m: string }>(`SELECT meta_json m FROM pv_orders WHERE user_id = ? AND venue = 'paper-cnhk'`, hkd.id)[0]!.m)).toMatchObject({ acknowledgedFloor: false, acknowledgedLaterDues: true })
  const signed = JSON.parse(s.query<{ d: string }>(`SELECT document d FROM approvals WHERE user_id = ? AND purpose = 'cnhk-order' AND consumed_at IS NOT NULL`, hkd.id)[0]!.d) as { acknowledged: unknown; warnings: string[] }
  // R17 FIX-CLAIMS: the warning shown is the later-dues one, so that acknowledgement is recorded, not the floor's (until then: belowFloor true)
  expect(signed).toMatchObject({ acknowledged: { belowFloor: false, belowFloorWithLaterDues: true } })
  expect(signed.warnings[0]).toContain('falls due after the next 30 days counted')
  await expect.poll(() => s.query<{ v: string }>(`SELECT h.amount_text v FROM holds h JOIN accounts a ON a.id = h.account_id WHERE a.user_id = ? AND a.code = 'bank' AND h.released_at IS NULL`, hkd.id).reduce((t, r) => t + BigInt(r.v), 0n)).toBeGreaterThan(1_100_000n)
  await page.goto(`${s.base}/holdings?market=china-hk`)
  await expect(page.getByTestId('cnhk-cash-HKD-setAside')).toContainText('HKD 11,0')
  await page.getByRole('button', { name: /^Cancel the order for/ }).click()
  await expect.poll(() => s.query<{ state: string }>(`SELECT state FROM pv_orders WHERE user_id = ? AND venue = 'paper-cnhk'`, hkd.id)[0]?.state, { timeout: 40_000 }).toBe('cancelled')
  await page.goto(`${s.base}/holdings?market=china-hk`)
  await expect(page.getByTestId('cnhk-cash-HKD-setAside')).toHaveText('HKD 0.00')
  await shot(page, 'cnhk-hkd-after-buy-1440')
  // the rupee household's own balances are untouched by the Hong Kong dollar household's order
  expect(s.query<{ n: number }>(`SELECT COUNT(*) n FROM pv_orders WHERE user_id = ?`, inr.id)[0]!.n).toBe(0)
})
