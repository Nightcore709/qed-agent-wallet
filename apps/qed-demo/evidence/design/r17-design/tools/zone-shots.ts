// R17 design lane, the lead's decision D-c: a household that keeps another zone (London here) reads every time in its zone, with
// the zone named; India's markets and rails keep India's hours and say so. And the China and Hong Kong desk, its address typed by a
// household it takes no order from, says why and offers one step. Pictures on the lane's OWN seeded stack; nothing is sent or signed.
//
//   QED_WALK_BASE=… QED_DEMO_ACCOUNTS=… node evidence/design/r17-design/tools/zone-shots.ts <out dir> <zone account> <desk-closed account>
import { appendFileSync, mkdirSync } from 'node:fs'
import { chromium, type Page } from '@playwright/test'
const { enter } = await import('../../../../browser/support/r15.ts')
const [out, zoned, closed] = process.argv.slice(2)
if (!out || !zoned || !closed) { console.error('usage: zone-shots.ts <out dir> <zone account> <desk-closed account>'); process.exit(2) }
mkdirSync(out, { recursive: true })
const b = await chromium.launch({ channel: 'chrome' })
const log = (o: Record<string, unknown>): void => { appendFileSync(`${out}/zone.jsonl`, `${JSON.stringify(o)}\n`); console.log(JSON.stringify(o).slice(0, 240)) }
type Theme = 'light' | 'dark'

async function session(account: string, width: number, theme: Theme): Promise<{ page: Page; close: () => Promise<void> }> {
  const e = await enter(b as never, account, { width, height: width < 600 ? 844 : 900, theme: 'system' })
  const page = e.page as unknown as Page
  await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
  return { page, close: () => e.context.close() }
}
async function go(p: Page, route: string): Promise<void> { await p.goto(route); await p.waitForLoadState('networkidle').catch(() => undefined); await p.waitForTimeout(1000) }
async function part(p: Page, sel: string, file: string, what: string): Promise<void> {
  try {
    await p.evaluate(() => { const w = window as unknown as { __bars?: CSSStyleSheet }; if (!w.__bars) { w.__bars = new CSSStyleSheet(); w.__bars.replaceSync('.topbar,.dock,.app::before,.app::after{visibility:hidden!important}'); document.adoptedStyleSheets = [...document.adoptedStyleSheets, w.__bars] } })
    const el = p.locator(sel).first(); await el.waitFor({ timeout: 15_000 }); await el.scrollIntoViewIfNeeded(); await p.waitForTimeout(250)
    await el.screenshot({ path: `${out}/${file}` })
    log({ file, what, sel, text: await el.evaluate((n) => ((n as HTMLElement).innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 400)) })
  } catch (x) { log({ file, what, sel, error: (x as Error).message.slice(0, 200) }) }
}

// ---- the London household: its days, its times, its zone named
{
  const { page, close } = await session(zoned, 1440, 'dark')
  await go(page, '/')
  log({ key: 'session-zone', zone: await page.evaluate(async () => ((await (await fetch('/api/session')).json()) as { profile?: { timeZone?: string } }).profile?.timeZone ?? null) })
  await part(page, '.page-head', 'london-home-head-1440-dark.png', 'the greeting\'s day is London\'s')
  await part(page, '[data-testid="zone-line"]', 'london-zone-line-1440-dark.png', 'the shell names the household\'s zone once, under the page')
  await go(page, '/safeguards')
  await part(page, '#floor .pr-sg-head', 'london-safeguards-asof-1440-dark.png', 'as of, in London\'s time, named')
  await go(page, '/save/auto/new?kind=goal')
  await part(page, 'fieldset:has(> legend:text-is("When it runs")), .pr-cw-step:has(#limits-h)', 'london-goal-when-1440-dark.png', 'a goal\'s clock time and last day are London\'s')
  await close()
}
{
  const { page, close } = await session(zoned, 375, 'light')
  await go(page, '/pay')
  await page.getByRole('button', { name: /Put a bill on record|Add a bill/ }).first().click({ timeout: 5000 }).catch(() => undefined); await page.waitForTimeout(700)
  await part(page, '.pay-add-bill .pay-add-form', 'london-bill-form-375-light.png', 'a bill\'s time is typed in London\'s zone, named')
  await go(page, '/activity')
  await part(page, '.ac-ranges', 'london-activity-dates-375-light.png', 'the dates filter names London\'s zone')
  await close()
}
// ---- India's markets keep India's hours, named: a rupee household's trade ticket and the fund cut-off
{
  const { page, close } = await session('returning', 1440, 'dark')
  await go(page, '/holdings?tab=trade')
  await part(page, '.gr-table-head:has-text("India time")', 'returning-nse-hours-1440-dark.png', 'NSE\'s hours stay India\'s, named')
  await close()
}
// ---- the desk, typed by a household it takes no order from
for (const [w, theme] of [[1440, 'dark'], [375, 'light']] as const) {
  const { page, close } = await session(closed, w, theme)
  await go(page, '/holdings?market=china-hk')
  await part(page, '[data-testid="cnhk-shut"]', `${closed}-desk-closed-${w}-${theme}.png`, 'the desk\'s own words for why, and one step')
  log({ key: 'desk-closed', w, theme, tickets: await page.locator('#cnhk-ticket').count(), lists: await page.locator('.cnhk-list').count() })
  await close()
}
// ---- the three minors from the screens re-walk: Trade's fold, Home's two controls at 320 px, a closed page's way back
{
  const { page, close } = await session('returning', 375, 'light')
  await go(page, '/holdings?tab=trade')
  await part(page, 'details.tk-more', 'returning-trade-fold-375-light.png', 'the fold shows the house chevron')
  await page.setViewportSize({ width: 320, height: 844 }); await go(page, '/')
  await part(page, '.hm-chart-more', 'returning-home-chart-more-320-light.png', 'the two controls under the chart, each a real 44 px box')
  log({ key: 'tap-boxes', boxes: await page.locator('.hm-chart-more .linkish').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(), cs = getComputedStyle(e); return { text: (e as HTMLElement).innerText, top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), padTop: cs.paddingTop, marginTop: cs.marginTop } })) })
  await close()
}
{
  const { page, close } = await session('dollar', 375, 'light')
  await go(page, '/vault')
  await part(page, '[data-testid="closed-page"]', 'dollar-vault-closed-375-light.png', 'the way back is a button')
  log({ key: 'back-target', height: await page.locator('[data-testid="closed-page"] a.btn').first().evaluate((e) => Math.round(e.getBoundingClientRect().height)).catch(() => null) })
  await close()
}
await b.close()
