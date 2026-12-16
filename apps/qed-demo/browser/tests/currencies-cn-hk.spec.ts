/**
 * CNY, CNH, HKD and JPY side by side, in the browser (R15, CURRENCY lane; owner's 28 Nov directive, section 7).
 *
 * A household holds the onshore renminbi (CNY), the offshore renminbi (CNH), Hong Kong dollars (HKD) and yen (JPY) at the paper
 * bank. Each is written with its code ("CNY 1,500.00", "CNH 2,500.50", never a yen or yuan sign); CNH says it is not an ISO 4217
 * code; a typed "¥500" is read against the field (yen in the yen field, refused in the Hong Kong dollar field); HKD's reference is the HKMA's figure crossed with the dollar
 * (attributed on the screen), CNY's and CNH's are labelled synthetic; the desk quotes CNH with its synthetic label visible, and
 * yen converts and files a receipt. (The "no reference rate recorded" refusal is a unit-test state now: no currency ships in it.) the statement
 * (the passbook) carries each currency's code. At 1440 and 390 px, with no sideways scroll.
 *
 * The balances are made at the desk through the screen, each conversion approved with the passkey, at the rates the product ships.
 * Screenshots go to QED_CNHK_SHOTS (default evidence/design/r15-currency).
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Locator, type Page, test } from '../support/test.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { APP, extraPort, query, startExtraStack } from '../support/stack.ts'
import { openHouseholdIn, fillHousehold } from '../support/household.ts'
import { formatMoney } from '../../shared/home-money.ts'
import { approve, newOwner, railGet, shot as vshot, treasury, vaultRecord } from '../support/vault.ts'
import { evidenceDir } from '../support/evidence-dir.ts'

const PORT = Number(process.env.QED_CNHK_PORT ?? extraPort(66))
let s: Awaited<ReturnType<typeof startExtraStack>>
test.beforeAll(async () => { s = await startExtraStack(PORT, { QED_PRESENTATION: '1', QED_QUOTE_TTL_SEC: '60' }) })
test.afterAll(async () => { await s?.stop() })
test.describe.configure({ mode: 'serial' }) // one extra stack serves the first test; the second uses the suite's own stack with its wallet service

const SHOTS = process.env.QED_CNHK_SHOTS ?? evidenceDir(['design', 'r15-currency'])
async function shot(page: Page, name: string, part: Locator): Promise<void> {
  mkdirSync(SHOTS, { recursive: true })
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    await part.scrollIntoViewIfNeeded()
    await part.screenshot({ path: join(SHOTS, `${name}-${width}.png`), animations: 'disabled' })
  }
  await page.setViewportSize({ width: 1280, height: 860 })
}
/** No sideways scroll and no clipped text at this width. */
async function noOverflow(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `sideways scroll at ${width} px`).toBeLessThanOrEqual(1)
}

test('a household holds CNY, CNH, HKD and JPY side by side: codes, no rate, a typed ¥ asks, a receipt, the statement', async ({ browser }) => {
  test.setTimeout(240_000)
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } })
  const page = await ctx.newPage()
  await addAuthenticator(page)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  const handle = `cnhk${Date.now().toString(36)}`
  await page.goto(`${s.base}/`)
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill('Mei Lin Wong')
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  const [me] = s.query<{ id: string }>('SELECT id FROM users WHERE handle = ?', handle)

  // ---- the household changes rupees into yen, CNY, CNH and HKD at the desk, each approved with its passkey (the shipped rates)
  await page.goto(`${s.base}/accounts`) // R15 final: the balances by currency and the paper FX desk are on My accounts, not Save
  await page.getByRole('button', { name: 'Change money between currencies' }).click() // R16: the desk opens from this button on My accounts
  const convertDesk = page.locator('section.fx-desk')
  await expect(convertDesk.getByRole('heading', { name: 'Change money between currencies' })).toBeVisible()
  for (const [code, amount] of [['JPY', '120000'], ['CNY', '1500.00'], ['CNH', '2500.50'], ['HKD', '3200.00']] as const) {
    await convertDesk.getByLabel('Into', { exact: true }).selectOption(code)
    await convertDesk.getByRole('button', { name: 'Receive' }).click()
    await convertDesk.getByLabel(`Amount in ${code}`).fill(amount)
    await convertDesk.getByRole('button', { name: 'Get a quote' }).click()
    const sheetFor = page.getByRole('dialog', { name: 'Approve this conversion' })
    await expect(sheetFor).toBeVisible()
    await sheetFor.getByRole('button', { name: 'Approve and convert with your passkey' }).click()
    await expect(page.locator('article.fx-fill')).toContainText(code)
  }

  // ---- Save: four balances, each in its own code; CNH says it is not ISO; the three without a rate say so
  await page.goto(`${s.base}/accounts`) // R15 final: the balances by currency and the paper FX desk are on My accounts, not Save
  const balances = page.getByTestId('by-currency-save')
  await expect(balances.getByRole('heading', { name: 'Balances by currency' })).toBeVisible()
  const rows: [string, string][] = [['JPY', 'JPY 120,000'], ['CNY', 'CNY 1,500.00'], ['CNH', 'CNH 2,500.50'], ['HKD', 'HKD 3,200.00']]
  for (const [code, text] of rows) await expect(balances.locator(`[data-currency="${code}"] .ccy-bal`)).toHaveText(text)
  await expect(balances.locator('[data-currency="CNH"] .ccy-name')).toContainText('Chinese renminbi, offshore')
  await expect(balances.locator('[data-currency="CNH"] .ccy-name')).toContainText('not an ISO 4217 code')
  await expect(balances.locator('[data-currency="CNY"] .ccy-name')).toContainText('Chinese renminbi, onshore')
  await expect(balances.locator('[data-currency="CNY"] .ccy-name')).toContainText('2 decimal places (ISO 4217)')
  await expect(balances.locator('[data-currency="HKD"] .ccy-name')).toContainText('Hong Kong dollar')
  // R17 G-RATES (f2df7ae5): the yen is priced from the ECB's set of 9 Dec 2026, its rupee rate QED's own cross of two figures of that file
  await expect(balances.locator('[data-currency="JPY"] .ccy-val')).toContainText('at ₹0.573831 per JPY')
  // CNY and CNH say their rates are synthetic; HKD names the HKMA figure it is crossed from
  for (const code of ['CNY', 'CNH']) { await expect(balances.locator(`[data-currency="${code}"] .ccy-val`)).toContainText(`per ${code}`); await expect(balances.locator(`[data-currency="${code}"] .ccy-val`)).toContainText('synthetic') }
  await expect(balances.locator('[data-currency="HKD"] .ccy-val')).toContainText('per HKD')
  await expect(balances.getByTestId('ccy-total')).toHaveText(/^about ₹/)
  await balances.getByText('Where each rate comes from').click()
  const sources = balances.locator('.ccy-src')
  await expect(sources).toContainText('Hong Kong Monetary Authority')
  await expect(sources).toContainText('7.8455 Hong Kong dollars to the US dollar, end of day 31 Oct 2026')
  await expect(sources).toContainText("QED's own calculation")
  await expect(sources).toContainText('an illustrative figure chosen by QED on 28 Nov 2026, not a published rate')
  // no yen or yuan sign is ever written by QED
  await expect(balances).not.toContainText(/[¥￥元]/)
  await shot(page, 'save-balances', balances)

  // ---- the desk: CNH quotes at its synthetic rate, with the label on the sheet; nothing is approved
  await page.getByRole('button', { name: 'Change money between currencies' }).click() // R16: the desk opens from this button on My accounts
  const desk = page.locator('section.fx-desk')
  await desk.getByLabel('Into', { exact: true }).selectOption('CNH')
  await desk.getByRole('button', { name: 'Receive' }).click()
  await desk.getByLabel('Amount in CNH').fill('CNH 100.00')
  await desk.getByRole('button', { name: 'Get a quote' }).click()
  const cnhSheet = page.getByRole('dialog', { name: 'Approve this conversion' })
  await expect(cnhSheet).toBeVisible()
  await expect(cnhSheet.getByText('CNH 100.00', { exact: true })).toBeVisible()
  await expect(cnhSheet).toContainText('synthetic')
  await expect(cnhSheet).toContainText('not a published rate')
  await expect(cnhSheet).toContainText('per CNH')
  await shot(page, 'desk-quotes-cnh-synthetic', cnhSheet)
  await page.keyboard.press('Escape')
  await expect(cnhSheet).toHaveCount(0)
  // a typed sign is read against the field: "¥500" cannot mean Hong Kong dollars and is refused, never converted or guessed
  await desk.getByLabel('Into', { exact: true }).selectOption('HKD')
  await desk.getByLabel('Amount in HKD').fill('¥500')
  await desk.getByRole('button', { name: 'Get a quote' }).click()
  await expect(desk.getByText(/"¥" cannot mean HKD, and this field takes HKD|This field takes HKD/).first()).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Approve this conversion' })).toHaveCount(0)
  await shot(page, 'desk-refuses-yen-sign-in-hkd-field', desk)
  // in the yen field the same sign is yen: the sheet that opens names JPY, and it is closed without approving
  await desk.getByLabel('Into', { exact: true }).selectOption('JPY')
  await desk.getByLabel('Amount in JPY').fill('¥500')
  await desk.getByRole('button', { name: 'Get a quote' }).click()
  const yenSheet = page.getByRole('dialog', { name: 'Approve this conversion' })
  await expect(yenSheet).toBeVisible()
  await expect(yenSheet).toContainText('JPY 500')
  await page.keyboard.press('Escape')
  await expect(yenSheet).toHaveCount(0)

  // ---- yen has a recorded rate: a conversion is approved, filled, and its receipt names JPY
  await desk.getByLabel('Amount in JPY').fill('JPY 1000')
  await desk.getByRole('button', { name: 'Get a quote' }).click()
  const sheet = page.getByRole('dialog', { name: 'Approve this conversion' })
  await expect(sheet).toBeVisible()
  await expect(sheet.getByText('JPY 1,000', { exact: true })).toBeVisible()
  await sheet.getByRole('button', { name: 'Approve and convert with your passkey' }).click()
  const fill = page.locator('article.fx-fill')
  await expect(fill).toContainText('JPY 1,000')
  await expect(fill).toContainText('per JPY')
  await shot(page, 'receipt-jpy', fill)
  await expect(balances.locator('[data-currency="JPY"] .ccy-bal')).toHaveText('JPY 121,000')
  expect(s.query<{ buy_ccy: string; buy_text: string }>(`SELECT buy_ccy, buy_text FROM fx_fills WHERE user_id = ? AND buy_ccy IN ('CNY','CNH','HKD','JPY') ORDER BY filled_at`, me!.id).map((r) => `${r.buy_ccy} ${r.buy_text}`)).toEqual(['JPY 120000', 'CNY 150000', 'CNH 250050', 'HKD 320000', 'JPY 1000'])

  // ---- the statement: each conversion's line carries its currency's code. Since R17 FIX-V1 C-2 (d6a572a6) the statement's words join a
  // code to its figure with a no-break space, so the figure never breaks from its code: \s matches it (and a space); the figure is exact
  await page.goto(`${s.base}/passbook`)
  for (const text of [/into CNY\s1,500\.00 /, /into CNH\s2,500\.50 /, /into HKD\s3,200\.00 /, /into JPY\s1,000 /]) await expect(page.getByText(text).first()).toBeVisible()
  await shot(page, 'statement', page.locator('main').first())

  // ---- My accounts: balances by currency (they moved there from Home in the R15 final stretch)
  await page.goto(`${s.base}/accounts`)
  const home = page.getByTestId('by-currency-save')
  await expect(home.locator('[data-currency="CNH"] .ccy-bal')).toHaveText('CNH 2,500.50')
  await expect(home.locator('[data-currency="CNY"] .ccy-bal')).toHaveText('CNY 1,500.00')

  // ---- widths: no sideways scroll at 1440 and 390 px on the pages that carry the money
  for (const path of ['/save', '/', '/passbook']) {
    await page.goto(`${s.base}${path}`)
    for (const width of [1440, 390]) await noOverflow(page, width)
  }
  expect(errors).toEqual([])
  await ctx.close()
})

// ---- the blockchain wallet with a renminbi treasury (R15): CNY, CNH and HKD are three different test tokens, chosen at setup under the passkey

test('a household chooses test onshore renminbi, offshore renminbi and Hong Kong dollars for its wallet under its passkey; the wallet names each in its own units', async ({ page }) => {
  test.setTimeout(240_000)
  await addAuthenticator(page)
  const handle = await newOwner(page)
  const [me] = query<{ id: string }>('SELECT id FROM users WHERE handle = ?', handle)
  await page.goto('/vault')
  await expect(page.getByRole('heading', { name: 'Set up your wallet' })).toBeVisible({ timeout: 20_000 })
  await page.getByText('Test tokens: test rupees, test dollars and test euros, the usual ones').click()
  const options = await page.getByLabel('The treasury holds').locator('option').allTextContents()
  expect(options.length).toBe(11)
  expect(options.join('|')).toMatch(/Onshore Renminbi.*Offshore Renminbi.*Hong Kong Dollar/i)
  await page.getByLabel('The treasury holds').selectOption('CNY')
  await page.getByLabel('The reserve holds').selectOption('CNH')
  await page.getByLabel('Conversions may pass through').selectOption('HKD')
  await page.getByRole('button', { name: 'Confirm with your passkey, sign the test tokens and set it up' }).click()
  await expect(page.getByText('Your wallet is waiting for you to accept it')).toBeVisible({ timeout: 60_000 })
  const rec = vaultRecord(me!.id) as { railId: string; request: { currencies?: unknown } }
  expect(rec.request.currencies).toEqual({ treasury: 'CNY', reserve: 'CNH', route: 'HKD' })
  expect(await railGet(`/workspaces/${rec.railId}`)).toMatchObject({ asset: { symbol: 'tCNY', decimals: 2 }, reserveAsset: { symbol: 'tCNH', decimals: 2 }, routeAsset: { symbol: 'tHKD', decimals: 2 } })
  await page.getByRole('button', { name: 'Review it and accept with your passkey' }).click()
  await approve(page, /Your owner account runs these 2 calls.*acceptOwnership/)
  await page.goto('/vault')
  await expect(page.locator('.vt-head')).toContainText('Test onshore renminbi and test offshore renminbi of no value, on a chain on this QED installation')
  const byCurrency = page.locator('.vt-bycur')
  await byCurrency.scrollIntoViewIfNeeded()
  await expect(byCurrency.locator('dt')).toHaveText(['Test onshore renminbi', 'Test offshore renminbi'])
  await expect(page.locator('.vt-hold')).not.toContainText(/[¥￥元₹€£]/)
  await vshot(page, 'r15-01-wallet-in-renminbi')
  await expect(treasury(page).locator('.lead')).toContainText(/CNY|8,452/)
})

// ---- D-197: a household reads its own currency's name. A dollar, a pound and a Hong Kong dollar household walked through the screens.
/**
 * Lines that may name the rupee: the plain statement that a part works in rupees (since R17 H-CLEAR: "Works in rupees", "... works in
 * rupees, and your household runs in ..."), and the rate the starting figures were converted at.
 * R17 design (e7aee8f3, item 7) words Grow's next step for a household that can buy nothing as "Buying here works in rupees, and your home
 * currency is <its currency>": the same plain statement, matched exactly.
 */
const RUPEE_OK = /rupees only|works in rupees, and your home currency is|works in rupees, and your household runs in|^Works in rupees$|works in rupees, and QED never converts|closed to you|not available in your home currency|converted at [\d.,]+ rupees to one|Rate: FBIL|rupees? to the (US )?dollar|starting figures|test rupees|test tINR|are not rupees and are not|rupees_only/i
const FOREIGN_NAME = /rupee|₹|paise|\bINR\b|lakh|crore/i

test.describe('a household in another currency reads its own currency\'s name', () => {
  for (const [code, label] of [['USD', 'US dollar'], ['GBP', 'Pound sterling'], ['HKD', 'Hong Kong dollar']] as const) {
    test(`${code}: Home, Spend, Save, Grow, Earn, Protect, Activity and the instruction composer name no rupee`, async ({ browser }) => {
      test.setTimeout(240_000)
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } })
      const page = await ctx.newPage()
      await addAuthenticator(page)
      const handle = `d197${code.toLowerCase()}${Date.now().toString(36)}`
      await page.goto(`${s.base}/`)
      await page.getByRole('button', { name: 'Create an account' }).click()
      await page.getByRole('button', { name: 'Use a passkey instead' }).click()
      await page.getByLabel('Handle').fill(handle)
      await page.getByLabel('Name to sign with').fill('Mei Lin Wong')
      await page.getByRole('button', { name: 'Create account with a passkey' }).click()
      await page.getByRole('button', { name: 'Continue' }).click()
      await openHouseholdIn(page, code, (sql, ...p) => s.query<{ profile_json: string | null }>(sql, ...p), handle)
      const seen: string[] = []
      const refused: string[] = []
      let here = '', apiSeen = 0
      page.on('response', (r) => { if (r.url().includes('/api/')) apiSeen++; if (r.status() >= 400 && r.url().includes('/api/')) refused.push(`${here}: ${r.status()} ${new URL(r.url()).pathname}`) })
      page.on('console', (m) => { if (m.type() === 'error') refused.push(`${here}: console ${m.text().slice(0, 120)}`) })
      const CLOSED = ['/holdings/idea', '/holdings/lab', '/holdings/lab/stress', '/instructions/new?kind=invest', '/instructions/new?kind=swp', '/vault', '/vault/treasury', '/workspace/desk', '/earn/bounties', '/settle']
      for (const path of ['/', '/pay', '/save', '/holdings', '/holdings?market=china-hk', ...CLOSED, '/earn', '/protect', '/more', '/safeguards', '/activity', '/passbook', '/instructions', '/instructions/new', '/instructions/new?kind=goal', '/workspace', '/tax']) {
        here = path
        await page.goto(`${s.base}${path}`)
        await page.waitForLoadState('networkidle')
        await page.waitForTimeout(400)
        const text = await page.locator('body').innerText()
        for (const line of text.split('\n').map((x) => x.trim()).filter(Boolean)) if (FOREIGN_NAME.test(line) && !RUPEE_OK.test(line)) seen.push(`${path}: ${line.slice(0, 200)}`)
        if (path === '/more' || path === '/protect') {
          await expect(page.locator('a[href="/vault"]')).toHaveCount(0)
          await expect(page.locator('a[href="/workspace/desk"]')).toHaveCount(0)
        }
        if (path === '/protect') {
          // R15 (the walk, round 2): the blockchain wallet is closed to this household, so Protect offers none: no "Extra protection" card
          // beside the spending limit, no "Set it up", and the path of a payment has no step for a wallet it cannot have
          // since R16 (2bc1f863) Protect is a security centre: the spending limit is the line of its "Your limits" tile; "Who enforces
          // what" has no step for a wallet the household cannot have (You approve, QED checks), "Extra protection" is not drawn, and the
          // rules in full, one press away, say why (src/screens/Protect.tsx)
          await expect(page.getByRole('heading', { name: 'Your limits' })).toBeVisible({ timeout: 30_000 })
          await expect(page.locator('#pr-floor')).toContainText(/QED's spending limit|QED can spend nothing/)
          await expect(page.getByRole('heading', { name: 'Extra protection' })).toHaveCount(0)
          await expect(page.getByRole('link', { name: /Set it up|Set up the blockchain wallet/ })).toHaveCount(0)
          await expect(page.locator('.pr-steps > li')).toHaveCount(2)
          await expect(page.locator('.pr-steps > li[data-stop="chain"]')).toHaveCount(0)
          await page.locator('summary', { hasText: 'The rules in full' }).click()
          await expect(page.getByTestId('wallet-closed')).toContainText('works in rupees, and your household runs in')
        }
        if (path === '/earn') {
          // R15 (the walk's blocker): the household's own income is its bank money, in its home currency. Only Earn's practice money
          // (escrow, the directory, work on the chain) is test rupees. The salary on record read "₹1,300.00 in test rupees" to a
          // dollar household, a line the scan above lets through because it says "test rupees".
          // Earn is in tabs; the household's income is the "Money in" tab's, in its region of that name (src/screens/Earn.tsx EARN_TABS)
          await page.getByRole('tab', { name: 'Money in' }).click()
          const income = page.getByRole('region', { name: 'Money in', exact: true })
          await expect(income.getByRole('heading', { name: 'Coming up' })).toBeVisible({ timeout: 30_000 })
          const salary = ((await (await page.request.get(`${s.base}/api/home`)).json()) as { profile: { income: number } }).profile.income
          expect(salary, `${code}: the household has a salary on record`).toBeGreaterThan(0)
          await expect(income, `${code}: the salary is written in the home currency`).toContainText(formatMoney(salary, code, { paise: true }))
          await expect(income, `${code}: no rupee stands beside the household's own income`).not.toContainText(/₹|rupee|paise|\bINR\b/i)
        }
        if (path === '/') {
          // "Find savings" (was "Ways to do better"; R15 final): worked out on request; a household outside the rupee is shown none that works in rupees only
          await page.getByRole('button', { name: /find savings|check again/i }).click()
          await page.waitForTimeout(1200)
          for (const href of await page.locator('.hm-better a').evaluateAll((els) => els.map((e) => e.getAttribute('href') ?? ''))) expect(href).not.toMatch(/kind=(invest|swp|sweep|paydown|exit|floor|mix|split)/)
          await expect(page.locator('.hm-better')).not.toContainText(/rupee|₹/i)
        }
        if (CLOSED.includes(path)) {
          // a rupee-only page reached by a typed address: the one sentence with the household's currency, a way back, none of its content
          const closedPage = page.getByTestId('closed-page')
          await expect(closedPage).toContainText('works in rupees, and your household runs in') // R17 H-CLEAR: src/ui/closed.tsx closedSentence
          await expect(closedPage).toContainText(label.includes('Pound') ? 'Pound sterling (GBP)' : `(${code})`)
          await expect(closedPage.getByRole('link')).toHaveCount(1)
          if (code === 'USD' && path === '/holdings/idea') {
            await page.setViewportSize({ width: 1440, height: 900 }); await page.screenshot({ path: join(SHOTS, 'd197-closed-idea-USD-1440.png'), fullPage: true, animations: 'disabled' })
            await page.setViewportSize({ width: 390, height: 844 }); await page.screenshot({ path: join(SHOTS, 'd197-closed-idea-USD-390.png'), fullPage: true, animations: 'disabled' })
            await page.setViewportSize({ width: 1280, height: 860 })
          }
        }
        if (path === '/holdings?market=china-hk' && code === 'USD') {
          await page.setViewportSize({ width: 1440, height: 900 }); await page.screenshot({ path: join(SHOTS, 'd197-chinahk-USD-1440.png'), fullPage: true, animations: 'disabled' })
          await page.setViewportSize({ width: 1280, height: 860 })
          writeFileSync(join(SHOTS, 'd197-chinahk-USD.txt'), await page.locator('body').innerText())
        }
        if (path === '/holdings') {
          // R15 GROW: the entries are in Research and Automate; a household that works in another currency is offered only what is open to it
          const parts = page.getByRole('navigation', { name: 'Parts of Grow' })
          await expect(page.getByTestId('grow-closed')).toContainText('work in rupees only')
          await parts.getByRole('link', { name: 'Research' }).click()
          const entries = page.locator('.gr-entries')
          await expect(entries.getByRole('link', { name: 'Test an idea' })).toHaveCount(0)
          await expect(entries.getByRole('link', { name: 'Portfolio lab' })).toHaveCount(0)
          // R17 review item 7: the China and Hong Kong desk is offered only to a home it takes an order from (the parts table: rupee,
          // offshore renminbi and Hong Kong dollar households; src/ui/closed.tsx deskOpen): the Hong Kong dollar household, not the
          // dollar or pound one
          await expect(entries.getByRole('link', { name: 'China and Hong Kong' })).toHaveCount(code === 'HKD' ? 1 : 0)
          // Trade: since R17 DF-7 (43f296cd) a household with nothing to buy here is not offered Trade as a part; its address, typed, gives
          // a closed state, no form and no request that can only fail, and points a Hong Kong dollar household to the desk
          if (code === 'USD') { await parts.getByRole('link', { name: 'Trade' }).click(); await expect(page.getByLabel('What', { exact: true })).toBeVisible(); await expect(page.getByTestId('trade-closed')).toHaveCount(0) }
          else {
            await expect(parts.getByRole('link', { name: 'Trade' })).toHaveCount(0)
            await page.goto(`${s.base}/holdings?tab=trade`)
            await expect(page.getByTestId('trade-closed')).toContainText('works in rupees')
            await expect(page.getByLabel('What', { exact: true })).toHaveCount(0)
            await expect(page.getByRole('button', { name: 'See what this would do' })).toHaveCount(0)
            await expect(page.getByTestId('trade-closed').getByRole('link', { name: /open the China and Hong Kong desk/ })).toHaveCount(code === 'HKD' ? 1 : 0)
            for (const w of [1440, 390]) { await page.setViewportSize({ width: w, height: 800 }); await page.screenshot({ path: join(SHOTS, `grow-trade-closed-${code}-${w}.png`), fullPage: true, animations: 'disabled' }) }
            await page.setViewportSize({ width: 1280, height: 860 })
          }
          // investing regularly works in rupees only: since R17 DF-7 it is not offered as a part at all (it was "Automate" in R15)
          await expect(parts.getByRole('link', { name: 'Invest regularly' })).toHaveCount(0)
          await expect(parts.getByRole('link', { name: 'Automate' })).toHaveCount(0)
          await parts.getByRole('link', { name: 'Portfolio' }).click()
          if (code === 'USD') {
            await page.setViewportSize({ width: 1440, height: 900 }); await page.screenshot({ path: join(SHOTS, 'd197-grow-USD-1440.png'), fullPage: true, animations: 'disabled' })
            await page.setViewportSize({ width: 390, height: 844 }); await page.screenshot({ path: join(SHOTS, 'd197-grow-USD-390.png'), fullPage: true, animations: 'disabled' })
            await page.setViewportSize({ width: 1280, height: 860 })
          }
        }
        if (path === '/instructions/new') {
          await expect(page.getByTestId('kinds-closed')).toContainText('work in rupees only')
          await expect(page.getByTestId('kinds-closed')).toContainText(label.replace('Pound sterling', 'Pound sterling'))
          await expect(page.getByText(/Buy a fixed rupee amount|Redeem a fixed rupee amount/)).toHaveCount(0)
          await page.setViewportSize({ width: 1440, height: 900 })
          mkdirSync(SHOTS, { recursive: true })
          await page.screenshot({ path: join(SHOTS, `d197-composer-${code}-1440.png`), fullPage: true, animations: 'disabled' })
          await page.setViewportSize({ width: 390, height: 844 })
          await page.screenshot({ path: join(SHOTS, `d197-composer-${code}-390.png`), fullPage: true, animations: 'disabled' })
          await page.setViewportSize({ width: 1280, height: 860 })
        }
      }
      // R15: nor do Activity's folders or Security offer a wallet that is closed to the household (each led to a page that says "not offered")
      here = '/activity?view=folders'
      await page.goto(`${s.base}/activity?view=folders`)
      await expect(page.locator('.fold-name').first()).toBeVisible({ timeout: 30_000 })
      await expect(page.locator('.fold-name')).toHaveText(['Receipts', 'Proof', 'Instructions'])
      await expect(page.locator('a[href="/vault"]')).toHaveCount(0)
      here = '/security'
      await page.goto(`${s.base}/security`)
      await expect(page.getByRole('heading', { name: 'Passkeys' }).first()).toBeVisible({ timeout: 30_000 })
      await expect(page.locator('a[href="/vault"]')).toHaveCount(0)
      await expect(page.locator('#wallet-signers')).toHaveCount(0)
      expect(apiSeen, 'the listener saw the API calls').toBeGreaterThan(40)
      expect(refused, `a refused request or a console error for a ${code} household`).toEqual([])
      expect(seen, `a rupee in a ${code} household's screens`).toEqual([])
      await ctx.close()
    })
  }
})

// ---- D-253 (R15-L3): what the person chose is what is opened, or nothing is opened
test.describe('the home currency chosen at set-up is the one that is opened', () => {
  const profileOf = (handle: string): { setup?: boolean; homeCurrency?: string } | null => { const [u] = s.query<{ profile_json: string | null }>('SELECT profile_json FROM users WHERE handle = ?', handle); return u?.profile_json ? JSON.parse(u.profile_json) : null }
  async function toSetup(page: Page, handle: string): Promise<void> {
    await page.goto(`${s.base}/`)
    await page.getByRole('button', { name: 'Create an account' }).click()
    await page.getByRole('button', { name: 'Use a passkey instead' }).click()
    await page.getByLabel('Handle').fill(handle)
    await page.getByLabel('Name to sign with').fill('Mei Lin Wong')
    await page.getByRole('button', { name: 'Create account with a passkey' }).click()
    await page.getByRole('button', { name: 'Continue' }).click()
    await expect(page.getByLabel('Home currency')).toBeVisible()
  }
  /** The defaults answer is held for `ms` (per currency), as a slow connection would hold it. */
  const slowDefaults = async (page: Page, holdMs: Record<string, number>, fail: string[] = []): Promise<void> => {
    await page.route('**/api/household/defaults*', async (route) => {
      const c = new URL(route.request().url()).searchParams.get('currency') ?? ''
      if (fail.includes(c)) { await new Promise((r) => setTimeout(r, holdMs[c] ?? 0)); return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'server_error', message: 'The example figures could not be read just now.' } }) }) }
      await new Promise((r) => setTimeout(r, holdMs[c] ?? 0))
      return route.continue()
    })
  }
  const open = (page: Page): Locator => page.getByRole('button', { name: 'Open the household' })
  test.describe.configure({ mode: 'default' }) // each of these is judged on its own, so a failure on old code shows all of them
  /** The outcome that matters, whatever the screen offers: a household opened in the gap is USD, or none is opened; never the rupee. */
  const never = (handle: string, chose: string): void => { const p = profileOf(handle); expect(p?.setup ? p.homeCurrency ?? 'INR' : chose, `a household opened in the gap must be ${chose}, or none`).toBe(chose) }

  test('choosing USD and pressing Open at once (mouse): nothing opens in rupees; once the figures are there the household opens in US dollars', async ({ browser }) => {
    test.setTimeout(120_000)
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } }); const page = await ctx.newPage(); await addAuthenticator(page)
    await slowDefaults(page, { USD: 1500 })
    const handle = `race${Date.now().toString(36)}`
    await toSetup(page, handle)
    await page.getByLabel('Home currency').selectOption('USD')
    await open(page).click({ force: true, timeout: 1000 }).catch(() => undefined) // pressed at once, in the gap
    await page.waitForTimeout(800)
    never(handle, 'USD')
    expect(profileOf(handle)?.setup ?? false).toBe(false) // nothing was opened in the gap
    await expect(page.getByLabel('Home currency')).toHaveValue('USD') // shown at once
    await expect(open(page)).toBeDisabled()
    await expect(open(page)).toHaveAccessibleDescription(/Reading the example figures in US dollar/)
    await expect(open(page)).toBeEnabled({ timeout: 10_000 })
    await expect(page.locator('.sp-figure')).toContainText('USD')
    await fillHousehold(page); await open(page).click()
    await expect(open(page)).toHaveCount(0)
    expect(profileOf(handle)).toMatchObject({ setup: true, homeCurrency: 'USD' })
    await page.goto(`${s.base}/`)
    await expect(page.locator('body')).toContainText('USD')
    await expect(page.locator('body')).not.toContainText('₹')
    await ctx.close()
  })

  test('the keyboard path: Enter in a field while the figures are on their way opens nothing; after they appear it opens in US dollars', async ({ browser }) => {
    test.setTimeout(120_000)
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } }); const page = await ctx.newPage(); await addAuthenticator(page)
    await slowDefaults(page, { USD: 1500 })
    const handle = `raceb${Date.now().toString(36)}`
    await toSetup(page, handle)
    await page.getByLabel('Home currency').selectOption('USD')
    await page.getByLabel('Salary, each month').press('Enter')
    await page.waitForTimeout(800)
    never(handle, 'USD')
    expect(profileOf(handle)?.setup ?? false).toBe(false)
    await expect(open(page)).toBeEnabled({ timeout: 10_000 })
    await fillHousehold(page)
    await page.getByLabel('Salary, each month').press('Enter')
    await expect(open(page)).toHaveCount(0)
    expect(profileOf(handle)).toMatchObject({ setup: true, homeCurrency: 'USD' })
    await ctx.close()
  })

  test('two quick changes, USD then GBP: only the last answer is applied; the earlier one arriving late is dropped', async ({ browser }) => {
    test.setTimeout(120_000)
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } }); const page = await ctx.newPage(); await addAuthenticator(page)
    await slowDefaults(page, { USD: 2500, GBP: 100 })
    const handle = `racec${Date.now().toString(36)}`
    await toSetup(page, handle)
    await page.getByLabel('Home currency').selectOption('USD')
    await page.getByLabel('Home currency').selectOption('GBP')
    await expect(open(page)).toBeEnabled({ timeout: 10_000 })
    await expect(page.locator('.sp-figure')).toContainText('£')
    await page.waitForTimeout(3000) // the USD answer has arrived by now, and changed nothing
    await expect(page.getByLabel('Home currency')).toHaveValue('GBP')
    await expect(page.locator('.sp-figure')).toContainText('£')
    await expect(page.getByText(/converted at [\d.]+ rupees to one Pound sterling/)).toBeVisible()
    await fillHousehold(page); await open(page).click()
    await expect(open(page)).toHaveCount(0)
    expect(profileOf(handle)).toMatchObject({ setup: true, homeCurrency: 'GBP' })
    await ctx.close()
  })

  test('a defaults request that fails: the choice returns to the currency whose figures are on the screen, with the error beside the field', async ({ browser }) => {
    test.setTimeout(120_000)
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } }); const page = await ctx.newPage(); await addAuthenticator(page)
    await slowDefaults(page, { USD: 1000 }, ['USD'])
    const handle = `raced${Date.now().toString(36)}`
    await toSetup(page, handle)
    await page.getByLabel('Home currency').selectOption('USD')
    await expect(page.getByLabel('Home currency')).toHaveValue('USD') // shown at once, while the figures are on their way
    await expect(page.getByText('The example figures could not be read just now.')).toBeVisible()
    // R17 G-SETUP: nothing was chosen before (set-up starts empty), so the choice returns to nothing chosen
    await expect(page.getByLabel('Home currency')).toHaveValue('')
    await expect(open(page)).toBeEnabled()
    await fillHousehold(page, { currency: 'INR' }); await open(page).click()
    await expect(open(page)).toHaveCount(0)
    expect(profileOf(handle)?.homeCurrency).toBeUndefined() // the rupee writes nothing: the household is a rupee one, because the figures were the rupee's
    await ctx.close()
  })
})
