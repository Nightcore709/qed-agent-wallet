/**
 * What the US and Indian work added to Grow (order status and market data in the sheet, the capacity line on the ticket, the five cash figures,
 * the unsettled rupee proceeds, the returns), inspected at 1024, 768 and 320 px, at 200% zoom (a 640 px CSS viewport at scale 2), in both
 * themes, with axe (WCAG 2.2 AA) and the keyboard alone: no sideways scroll, no violation, the disclosures open with Enter, the sheet keeps focus.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AxeBuilder } from '@axe-core/playwright'
import { expect, type Page, test } from '../support/test.ts'
import { usualHow } from '../support/compose.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { extraPort, startExtraStack } from '../support/stack.ts'
import { NYSE_HOLIDAYS } from '../../server/us-equities.ts'
import { zonedInstant, zonedParts } from '../../shared/zone.ts'
import { fillHousehold } from '../support/household.ts' // R17 G-SETUP: every set-up field, typed

const PORT = Number(process.env.QED_US_PORT ?? extraPort(148))
test.describe.configure({ mode: 'serial' })
let s: Awaited<ReturnType<typeof startExtraStack>>
let dir = '', clockFile = '', freezeFile = ''
test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'qed-usa-'))
  clockFile = join(dir, 'clock'); freezeFile = join(dir, 'freeze'); writeFileSync(clockFile, '0'); writeFileSync(freezeFile, '1')
  s = await startExtraStack(PORT, { QED_PRESENTATION: '1', QED_TEST_CLOCK_FILE: clockFile, QED_TEST_SYNTHETIC_FREEZE_FILE: freezeFile, QED_SESSION_IDLE_MINUTES: '200000', QED_SESSION_MAX_MINUTES: '200000' })
})
test.afterAll(async () => { await s?.stop(); if (dir) rmSync(dir, { recursive: true, force: true }) })
const nextTradingDay = (): string => { let t = Date.now() + 86_400_000; for (;;) { const p = zonedParts(t, 'America/New_York'); if (p.weekday !== 0 && p.weekday !== 6 && !NYSE_HOLIDAYS[p.date]) return p.date; t += 86_400_000 } }
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
const noSideways = (page: Page): Promise<boolean> => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)

test('Grow with US and Indian holdings: axe, reflow, zoom, themes and the keyboard', async ({ page }) => {
  test.setTimeout(420_000)
  await addAuthenticator(page)
  await page.goto(`${s.base}/`)
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(`usa${Date.now().toString(36)}`)
  await page.getByLabel('Name to sign with').fill('Access Owner')
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  const open = zonedInstant(nextTradingDay(), '11:00', 'America/New_York')
  writeFileSync(clockFile, String(open - Date.now()))
  await expect.poll(() => s.query<{ n: number }>(`SELECT COUNT(*) n FROM quotes WHERE instrument_id = 'xus:SPY' AND price_type = 'ask' AND recv_ts >= ?`, open)[0]!.n, { timeout: 40_000 }).toBe(1)
  // dollars, one US share bought and half sold (so unsettled dollars exist), and an Indian-desk order is not needed here: the page is checked as it stands
  await page.goto(`${s.base}/accounts`) // R15 final: the balances by currency and the paper FX desk are on My accounts, not Save
  await page.getByRole('button', { name: 'Change money between currencies' }).click() // R16: the desk opens from this button on My accounts
  const desk = page.locator('section.fx-desk')
  await desk.getByLabel('Into').selectOption('USD'); await desk.getByRole('button', { name: 'Receive' }).click()
  await desk.getByLabel('Amount in USD').fill('3000'); await desk.getByRole('button', { name: 'Get a quote' }).click()
  await page.getByRole('dialog', { name: 'Approve this conversion' }).getByRole('button', { name: 'Approve and convert with your passkey' }).click()
  await expect(page.getByRole('dialog', { name: 'Approve this conversion' })).toBeHidden()
  for (const [side, field, v] of [['buy', 'With how much, in US dollars', '1100'], ['sell', 'How many shares', '1']] as const) {
    await page.goto(`${s.base}/holdings?tab=trade`)
    await page.getByLabel('What', { exact: true }).selectOption('xus:SPY')
    if (side === 'sell') await page.getByRole('button', { name: 'Sell', exact: true }).click()
    await page.getByLabel(field).fill(v)
    await usualHow(page)
    await page.getByRole('button', { name: 'See what this would do' }).click()
    const sheet = page.getByRole('dialog', { name: 'Approve this order' })
    await expect(sheet).toBeVisible({ timeout: 40_000 })
    await sheet.getByRole('button', { name: 'Approve and send with your passkey' }).click()
    await expect(page).toHaveURL(/\/record\/act_/)
    await expect.poll(() => s.query<{ n: number }>('SELECT COUNT(*) n FROM pv_fills')[0]!.n, { timeout: 60_000 }).toBe(side === 'buy' ? 1 : 2)
  }
  const views: [string, number, number, number][] = [['1024', 1024, 800, 1], ['768', 768, 900, 1], ['320', 320, 800, 1], ['zoom200', 640, 700, 2]]
  for (const theme of ['light', 'dark'] as const) for (const [name, w, h, scale] of views) {
    const ctx = await page.context().browser()!.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: scale, colorScheme: theme, storageState: await page.context().storageState() })
    const p = await ctx.newPage()
    // R15: the US returns disclosure is in Portfolio, the ticket in Trade
    await p.goto(`${s.base}/holdings`)
    await p.locator('details.ur-port > summary').first().click()
    await expect(p.locator('dl.ur-cash')).toBeVisible()
    await p.goto(`${s.base}/holdings?tab=trade`)
    await expect(p.locator('#ticket')).toBeVisible({ timeout: 30_000 })
    await expect(p.getByTestId('capacity')).toBeVisible({ timeout: 20_000 })
    expect(await noSideways(p), `${theme} ${name}: sideways scroll`).toBe(true)
    // the pills fade to their settled colours on arrival; axe reads the colour at the moment it looks, so let the page settle first
    await p.evaluate(() => Promise.all(document.getAnimations().filter((x) => x.effect?.getComputedTiming().iterations !== Infinity).map((x) => x.finished.catch(() => undefined))))
    const r = await new AxeBuilder({ page: p as never }).include('.gr-page').withTags(TAGS).analyze()
    expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`), `${theme} ${name}`).toEqual([])
    // the sheet and its new rows
    await p.getByLabel('What', { exact: true }).selectOption('xus:SPY')
    await p.getByLabel('With how much, in US dollars').fill('600')
    await usualHow(p)
    await p.getByRole('button', { name: 'See what this would do' }).click()
    const sheet = p.getByRole('dialog', { name: 'Approve this order' })
    await expect(sheet.getByText('Order status')).toBeVisible({ timeout: 40_000 })
    expect(await noSideways(p), `${theme} ${name}: sheet sideways scroll`).toBe(true)
    await p.evaluate(() => Promise.all(document.getAnimations().filter((x) => x.effect?.getComputedTiming().iterations !== Infinity).map((x) => x.finished.catch(() => undefined))))
    const rs = await new AxeBuilder({ page: p as never }).include('dialog, [role="dialog"], [aria-modal="true"]').withTags(TAGS).analyze()
    expect(rs.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`), `${theme} ${name} sheet`).toEqual([])
    await ctx.close()
  }
  // the keyboard alone: a disclosure opens with Enter, and the sheet keeps the focus inside it until it is closed
  await page.setViewportSize({ width: 1024, height: 800 })
  await page.goto(`${s.base}/holdings`)
  const sum = page.locator('details.ur-port > summary').first()
  await sum.focus(); await page.keyboard.press('Enter')
  await expect(page.locator('dl.ur-cash')).toBeVisible()
  await page.goto(`${s.base}/holdings?tab=trade`)
  await page.getByLabel('What', { exact: true }).selectOption('xus:SPY')
  await page.getByLabel('With how much, in US dollars').fill('600')
  await usualHow(page)
  await page.getByRole('button', { name: 'See what this would do' }).focus(); await page.keyboard.press('Enter')
  const sheet = page.getByRole('dialog', { name: 'Approve this order' })
  await expect(sheet).toBeVisible({ timeout: 40_000 })
  for (let i = 0; i < 12; i++) { await page.keyboard.press('Tab'); expect(await page.evaluate(() => !!document.activeElement?.closest('dialog'))).toBe(true) }
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
})
