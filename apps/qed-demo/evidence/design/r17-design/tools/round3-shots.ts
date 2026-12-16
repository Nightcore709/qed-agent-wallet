// R17 design lane, round 3: pictures of every screen the round changed, at 1440, 768, 375 and 320 px in dark and light, on the lane's
// OWN seeded stack. Set-up's time-zone question (an account that has not opened its household; nothing is submitted), Ask's engine
// line, Home's board (laid out a frame after its observer asks), and the approval sheet on a request whose stored document cannot be
// read. For the sheet, the request's own view (GET /api/approvals/:id) is answered IN THE BROWSER with the server's unreadable shape
// (server/approvals.ts unreadableApproval, a tampered row's reason); the sheet is closed with its own button, which withdraws the
// request. Each set of eight is also laid on one contact sheet, to be looked at together.
//
//   QED_WALK_BASE=… QED_DEMO_ACCOUNTS=… node evidence/design/r17-design/tools/round3-shots.ts <out dir> <setup account>
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { chromium, type Page } from '@playwright/test'
const { enter } = await import('../../../../browser/support/r15.ts')
const [out, setupAccount] = process.argv.slice(2)
if (!out || !setupAccount) { console.error('usage: round3-shots.ts <out dir> <setup account>'); process.exit(2) }
mkdirSync(out, { recursive: true })
const b = await chromium.launch({ channel: 'chrome' })
const log = (o: Record<string, unknown>): void => { appendFileSync(`${out}/round3.jsonl`, `${JSON.stringify(o)}\n`); console.log(JSON.stringify(o).slice(0, 220)) }
type Theme = 'light' | 'dark'
const WIDTHS = [1440, 768, 375, 320] as const
const THEMES: Theme[] = ['dark', 'light']
const shots: Record<string, string[]> = {}
const keep = (set: string, file: string): void => { (shots[set] ??= []).push(file) }

async function session(account: string, width: number, theme: Theme): Promise<{ page: Page; close: () => Promise<void> }> {
  const e = await enter(b as never, account, { width, height: width < 600 ? 844 : 900, theme: 'system' })
  const page = e.page as unknown as Page
  await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
  return { page, close: () => e.context.close() }
}
async function go(p: Page, route: string): Promise<void> { await p.goto(route); await p.waitForLoadState('networkidle').catch(() => undefined); await p.waitForTimeout(900) }
async function part(p: Page, sel: string, set: string, file: string, what: string): Promise<void> {
  try {
    // the bars pinned to the window are hidden for an element's picture (a constructed sheet: CSSOM, which the page's policy allows)
    await p.evaluate(() => { const w = window as unknown as { __bars?: CSSStyleSheet }; if (!w.__bars) { w.__bars = new CSSStyleSheet(); w.__bars.replaceSync('.topbar,.dock,.app::before,.app::after{visibility:hidden!important}'); document.adoptedStyleSheets = [...document.adoptedStyleSheets, w.__bars] } })
    const el = p.locator(sel).first(); await el.waitFor({ timeout: 15_000 }); await el.scrollIntoViewIfNeeded(); await p.waitForTimeout(300)
    await el.screenshot({ path: `${out}/${file}` }); keep(set, file)
    log({ file, what, sel, text: await el.evaluate((n) => ((n as HTMLElement).innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 300)) })
  } catch (x) { log({ file, what, sel, error: (x as Error).message.slice(0, 200) }) }
}
const over = (p: Page): Promise<number> => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

for (const w of WIDTHS) for (const theme of THEMES) {
  // set-up: the time zone beside the home currency (nothing is submitted)
  {
    const { page, close } = await session(setupAccount, w, theme)
    await go(page, '/')
    await part(page, 'form.setup .setup-form', 'setup', `setup-zone-${w}-${theme}.png`, 'set-up: home currency, then the time zone')
    log({ key: 'setup', w, theme, sideways: await over(page), zone: await page.getByLabel('Time zone').inputValue().catch(() => null), options: await page.locator('select:has(option[value="Europe/London"]) option').count() })
    await close()
  }
  // Ask's first screen and Home's board, as the returning household
  {
    const { page, close } = await session('returning', w, theme)
    await go(page, '/ask')
    await part(page, '.ak-hero', 'ask', `ask-hero-${w}-${theme}.png`, 'Ask: the engine line says an AI model, not a person')
    await go(page, '/')
    await part(page, '.hm-grid.board', 'home', `home-board-${w}-${theme}.png`, 'Home: the board, laid out a frame after its observer asks')
    log({ key: 'home', w, theme, sideways: await over(page) })
    // the approval sheet on a request whose stored document cannot be read
    await page.route(/\/api\/approvals\/[^/?]+$/, async (r) => {
      if (r.request().method() !== 'GET') return r.continue()
      const id = new URL(r.request().url()).pathname.split('/').pop()!
      const why = 'The stored document does not match its hash. Nothing was done.'
      return r.fulfill({ json: { id, unreadable: true, subject: 'A request this version of QED cannot read', reason: why, createdAt: Date.now(), expiresAt: Date.now() + 600_000, confirmedAt: null, consumedAt: null, cancelledAt: null, canSign: false, why } })
    })
    await go(page, '/instructions/new?kind=goal')
    try {
      await page.getByLabel('What it is for').fill('Holiday in March')
      await page.getByLabel('How much').fill('60000')
      await page.getByLabel('By', { exact: true }).fill(new Date(Date.now() + 200 * 86_400_000).toISOString().slice(0, 10))
      await page.waitForTimeout(600)
      await page.getByRole('button', { name: 'Review and sign' }).click()
      await page.locator('dialog.sheet[open] #blocked-why').waitFor({ timeout: 20_000 })
      await page.waitForTimeout(500)
      await page.locator('dialog.sheet[open]').screenshot({ path: `${out}/sheet-unreadable-${w}-${theme}.png` }); keep('sheet', `sheet-unreadable-${w}-${theme}.png`)
      const d = page.locator('dialog.sheet[open]')
      log({ key: 'sheet', w, theme, alert: await d.locator('#blocked-why').innerText(), holdButtons: await d.getByRole('button', { name: /^Hold to/ }).count(), keepOpen: await d.getByRole('button', { name: 'Keep it open' }).count(), foot: await d.locator('button').allInnerTexts() })
      await d.getByRole('button', { name: 'Close', exact: true }).last().click()
    } catch (x) { log({ key: 'sheet', w, theme, error: (x as Error).message.slice(0, 200) }) }
    await close()
  }
}
// the device's own zone, named when it differs (one context kept on London's clock)
{
  const e = await enter(b as never, setupAccount, { width: 375, height: 844, theme: 'system' })
  const state = await e.context.storageState(); await e.context.close()
  const ctx = await b.newContext({ storageState: state, viewport: { width: 375, height: 844 }, timezoneId: 'Europe/London', baseURL: process.env.QED_WALK_BASE })
  const page = await ctx.newPage(); await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await go(page, '/')
  await part(page, 'fieldset.setup-group:has(legend:has-text("Your time zone"))', 'device', 'setup-zone-device-london-375-light.png', 'set-up on a device kept on London\'s clock: the device\'s zone is named')
  await ctx.close()
}
// contact sheets: each set of eight on one page, widest first, dark then light
for (const [set, files] of Object.entries(shots)) {
  const html = `<!doctype html><html><body style="margin:0;background:#888;font:12px sans-serif"><div style="display:grid;grid-template-columns:repeat(2,1fr);gap:8px;padding:8px;align-items:start">${files.map((f) => `<figure style="margin:0;background:#fff"><figcaption style="padding:2px 4px">${f}</figcaption><img src="${f}" style="width:100%;display:block"></figure>`).join('')}</div></body></html>`
  writeFileSync(`${out}/contact-${set}.html`, html)
  const ctx = await b.newContext({ viewport: { width: 1400, height: 900 } }); const page = await ctx.newPage()
  await page.goto(`file://${out}/contact-${set}.html`); await page.waitForTimeout(500)
  await page.screenshot({ path: `${out}/contact-${set}.png`, fullPage: true }); await ctx.close()
}
await b.close()
