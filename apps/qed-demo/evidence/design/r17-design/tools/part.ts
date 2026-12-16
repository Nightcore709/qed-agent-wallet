// R17 design lane: one part of a page, photographed at full size for a closer look (the pinned bars are hidden for the picture only,
// so they do not lie over the part). Reads a page; with PRESS it clicks the named disclosures or buttons first (never a control
// that sends anything: the lane names only summaries, tabs and "show" buttons).
//
//   QED_WALK_BASE=… QED_DEMO_ACCOUNTS=… node evidence/design/r17-design/tools/part.ts <out.png> <account|signed-out> <route> <selector> [width=1440] [theme=dark]
//   PRESS="details.gr-fold > summary|…"   clicked in order before the picture      WAIT=ms after pressing (default 600)
//   FULL=1 photographs the whole page instead (bars hidden), so nothing pinned lies over it
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { chromium, type Page } from '@playwright/test'
const { enter, WALK_BASE } = await import('../../../../browser/support/r15.ts')
const [out, account, route, selector, widthArg = '1440', theme = 'dark'] = process.argv.slice(2)
if (!out || !account || !route || !selector) { console.error('usage: part.ts <out.png> <account|signed-out> <route> <selector> [width] [theme]'); process.exit(2) }
mkdirSync(dirname(out), { recursive: true })
const w = Number(widthArg), h = w < 600 ? 844 : 900
const b = await chromium.launch({ channel: 'chrome' })
let page: Page
let close: () => Promise<void>
if (account === 'signed-out') { const c = await b.newContext({ baseURL: WALK_BASE, viewport: { width: w, height: h }, reducedMotion: 'reduce' }); page = await c.newPage(); close = () => c.close() }
else { const e = await enter(b as never, account, { width: w, height: h }); page = e.page as unknown as Page; close = () => e.context.close() }
await page.emulateMedia({ colorScheme: theme === 'light' ? 'light' : 'dark', reducedMotion: 'reduce' })
await page.goto(route); await page.waitForLoadState('networkidle').catch(() => undefined); await page.waitForTimeout(900)
for (const sel of (process.env.PRESS ?? '').split('|').map((x) => x.trim()).filter(Boolean)) { await page.locator(sel).first().click({ timeout: 5000 }).catch((x: Error) => console.log(`could not press ${sel}: ${x.message.slice(0, 80)}`)); await page.waitForTimeout(Number(process.env.WAIT ?? 600)) }
// the page's Content-Security-Policy refuses a <style> a script adds; a constructed stylesheet (CSSOM) is not an inline style
await page.evaluate((css) => { const sheet = new CSSStyleSheet(); sheet.replaceSync(css); document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet] }, '.topbar,.dock,.app::before,.app::after,.banner,.pres-note{visibility:hidden!important}')
await page.waitForTimeout(150)
if (process.env.FULL === '1') await page.screenshot({ path: out, fullPage: true })
else {
  const el = page.locator(selector).first()
  await el.waitFor({ timeout: 15_000 })
  await el.screenshot({ path: out })
  const box = await el.boundingBox()
  console.log(`${account} ${route} ${selector} @${w} ${theme}: ${box ? `${Math.round(box.width)} by ${Math.round(box.height)} px` : 'no box'} | words ${await el.evaluate((n) => ((n as HTMLElement).innerText ?? '').trim().split(/\s+/).filter(Boolean).length)} | ${out}`)
}
await close(); await b.close()
