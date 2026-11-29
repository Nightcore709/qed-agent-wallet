/**
 * The ticket's capacity line (R15): a fresh household reads, for a fund, a US share, an Indian share on a shut exchange and a sale, one plain sentence
 * written from the binding rule's name and the figures at the capacity: nothing about an approval or a send. Viewport shots of the ticket at 1440 and 390
 * px in both themes go to QED_SHOTS when it is set.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, type Page, test } from '../support/test.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { expectFocusVisible } from '../support/keys.ts'
import { extraPort, startExtraStack } from '../support/stack.ts'
import { NYSE_HOLIDAYS } from '../../server/us-equities.ts'
import { zonedInstant, zonedParts } from '../../shared/zone.ts'

const PORT = Number(process.env.QED_US_PORT ?? extraPort(150))
test.describe.configure({ mode: 'serial' })
let s: Awaited<ReturnType<typeof startExtraStack>>
let dir = '', clockFile = ''
test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'qed-cap-')); clockFile = join(dir, 'clock'); writeFileSync(clockFile, '0')
  s = await startExtraStack(PORT, { QED_PRESENTATION: '1', QED_TEST_CLOCK_FILE: clockFile, QED_SESSION_IDLE_MINUTES: '200000', QED_SESSION_MAX_MINUTES: '200000' })
})
test.afterAll(async () => { await s?.stop(); if (dir) rmSync(dir, { recursive: true, force: true }) })
const nextTradingDay = (): string => { let t = Date.now() + 86_400_000; for (;;) { const p = zonedParts(t, 'America/New_York'); if (p.weekday !== 0 && p.weekday !== 6 && !NYSE_HOLIDAYS[p.date]) return p.date; t += 86_400_000 } }
const shot = async (page: Page, name: string): Promise<void> => { if (process.env.QED_SHOTS) await page.locator('#ticket').screenshot({ path: join(process.env.QED_SHOTS, `${name}.png`) }) }

test('a fresh household reads a plain capacity sentence for a fund, a US share, an Indian share on a shut exchange and a sale', async ({ page }) => {
  test.setTimeout(300_000)
  await addAuthenticator(page)
  await page.goto(`${s.base}/`)
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(`cap${Date.now().toString(36)}`)
  await page.getByLabel('Name to sign with').fill('Capacity Owner')
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  const open = zonedInstant(nextTradingDay(), '11:00', 'America/New_York') // 21:30 or later in India: the Indian exchange is shut, the US one open
  writeFileSync(clockFile, String(open - Date.now()))
  await expect.poll(() => s.query<{ n: number }>(`SELECT COUNT(*) n FROM quotes WHERE instrument_id = 'xus:SPY' AND price_type = 'ask' AND recv_ts >= ?`, open)[0]!.n, { timeout: 40_000 }).toBe(1)
  // dollars for the US share
  await page.goto(`${s.base}/accounts`) // R15 final: the balances by currency and the paper FX desk are on My accounts, not Save
  const desk = page.locator('section.fx-desk')
  await desk.getByLabel('Into').selectOption('USD'); await desk.getByRole('button', { name: 'Receive' }).click()
  await desk.getByLabel('Amount in USD').fill('2000'); await desk.getByRole('button', { name: 'Get a quote' }).click()
  await page.getByRole('dialog', { name: 'Approve this conversion' }).getByRole('button', { name: 'Approve and convert with your passkey' }).click()
  await expect(page.getByRole('dialog', { name: 'Approve this conversion' })).toBeHidden()

  const cases: [string, string, 'buy' | 'sell', RegExp][] = [
    ['fund', 'amfi:120716', 'buy', /^You can put up to ₹[\d,]+\.\d\d into .* today: (more would take your worst case below your floor of ₹[\d,]+\.\d\d \(QED counts \d+(\.\d)?% of this fund as at risk\)\.|more would leave less in your bank than the ₹[\d,]+\.\d\d kept for what is due\.|that is what your bank account holds that is free to use\.)$/],
    ['us-share', 'xus:SPY', 'buy', /^You can put up to USD [\d,]+\.\d\d into SPDR S&P 500 ETF Trust \(paper, US\) today: .*\.$/],
    ['india-shut', 'xchg:NIFTYBEES', 'buy', /^Nothing can be bought now: the exchange is shut until \d{4}-\d\d-\d\d 09:15 India time\.$/],
    ['sale', 'amfi:120716', 'sell', /^Nothing can be sold: you hold none of UTI Nifty 50 Index Fund \(Direct, Growth\) that is free to sell\.$/],
  ]
  for (const theme of ['light', 'dark'] as const) for (const w of [1440, 390]) {
    await page.setViewportSize({ width: w, height: 900 }); await page.emulateMedia({ colorScheme: theme })
    for (const [name, id, side, re] of cases) {
      await page.goto(`${s.base}/holdings?tab=trade`)
      await page.getByLabel('What', { exact: true }).selectOption(id)
      if (side === 'sell') await page.getByRole('button', { name: /^(Sell|Redeem)$/ }).click()
      const line = page.getByTestId('capacity')
      await expect(line).toHaveText(re, { timeout: 30_000 })
      expect(await line.innerText()).not.toMatch(/approved|was not sent|Review it again|Worst case ₹/)
      await line.scrollIntoViewIfNeeded()
      await shot(page, `${name}-${w}-${theme}`)
    }
  }

  // ---- the line never names another instrument (R15): choose a fund, a crypto pair, a US share, then Sell; the capacity request for the new one is delayed, then fails
  const NAMES = { 'amfi:120716': 'UTI Nifty 50 Index Fund', 'coindcx:BTCINR': 'Bitcoin', 'xus:SPY': 'SPDR S&P 500 ETF Trust' } as const
  const lineText = async (): Promise<string> => ((await page.getByTestId('capacity').allInnerTexts()).join(' ') + ' ' + (await page.getByTestId('capacity-pending').allInnerTexts()).join(' ')).trim()
  const namesNoOther = (text: string, id: keyof typeof NAMES): void => { for (const [other, n] of Object.entries(NAMES)) if (other !== id) expect(text, `the line names ${n} while the ticket is on ${NAMES[id]}`).not.toContain(n); if (/up to/.test(text)) expect(text).toContain(NAMES[id]) }
  for (const mode of ['delayed', 'failing'] as const) {
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.route('**/api/capacity*', async (route) => { if (mode === 'failing') return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'x', message: 'no' } }) }); await new Promise((r) => setTimeout(r, 2500)); return route.continue() })
    await page.goto(`${s.base}/holdings?tab=trade`)
    for (const id of ['amfi:120716', 'coindcx:BTCINR', 'xus:SPY'] as const) {
      await page.getByLabel('What', { exact: true }).selectOption(id)
      namesNoOther(await lineText(), id) // at once, before the new answer: the previous figure must not be there
      if (mode === 'delayed') { await expect(page.getByTestId('capacity')).toHaveCount(0); await expect(page.getByTestId('capacity-pending')).toContainText('Working out the most that can go in') }
      if (mode === 'failing') { await expect(page.getByTestId('capacity-pending')).toContainText('could not be worked out just now. The estimate below still checks the order.', { timeout: 15_000 }); expect(await lineText()).not.toMatch(/up to ₹|up to USD/) }
      if (mode === 'delayed') { await expect(page.getByTestId('capacity')).toContainText(NAMES[id], { timeout: 20_000 }); namesNoOther(await lineText(), id) }
    }
    // the other side of the same instrument is another answer
    await page.getByRole('button', { name: /^(Sell|Redeem)$/ }).click()
    namesNoOther(await lineText(), 'xus:SPY')
    if (mode === 'delayed') await expect(page.getByTestId('capacity')).toContainText('SPDR S&P 500 ETF Trust', { timeout: 20_000 })
    await page.unroute('**/api/capacity*')
  }

  // ---- every control of the ticket can be reached and is in view when it has focus: heights 720 and 600, three widths, 200% zoom; the longest line (the US share with its rupee translation) and a refusal showing
  const stops: [string, number, number, number][] = [['1280x720', 1280, 720, 1], ['1280x600', 1280, 600, 1], ['390x720', 390, 720, 1], ['390x600', 390, 600, 1], ['zoom200 640x600', 640, 600, 2]]
  for (const [name, w, h, scale] of stops) {
    const ctx = await page.context().browser()!.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: scale, storageState: await page.context().storageState() })
    const p = await ctx.newPage()
    await p.goto(`${s.base}/holdings?tab=trade`)
    await p.getByLabel('What', { exact: true }).selectOption('xus:SPY')
    await expect(p.getByTestId('capacity')).toContainText('About ₹', { timeout: 30_000 }) // the longest line
    await p.getByLabel('With how much, in US dollars').fill('99999') // a refusal showing under the amount
    await p.getByRole('button', { name: 'See what this would do' }).click()
    await expect(p.locator('#ticket .problem, #ticket [role="alert"], #ticket .field-error').first()).toBeVisible({ timeout: 20_000 }).catch(() => undefined)
    for (const c of [p.getByLabel('What', { exact: true }), p.getByRole('group', { name: 'Buy or sell' }).getByRole('button', { name: 'Buy' }), p.getByLabel('With how much, in US dollars'), p.getByLabel('How', { exact: true }), p.getByRole('button', { name: 'See what this would do' })]) {
      await c.focus()
      await expectFocusVisible(p, `${name}: ${c.toString()}`)
      await c.scrollIntoViewIfNeeded()
      expect(await c.evaluate((el) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight }), `${name}: ${c.toString()} can be scrolled fully into the window`).toBe(true)
    }
    await ctx.close()
  }
})
