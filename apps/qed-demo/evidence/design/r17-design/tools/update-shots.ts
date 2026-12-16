// R17 design lane: the line that offers a new version of QED (src/ui/update-line.tsx), on the lane's OWN seeded stack. The platform
// lane's service worker is not merged yet, so the page is told what that worker's registration tells it: the window event
// "qed:update-ready" with a detail.apply() (src/main.tsx on claude/r17-platform). Here apply() only records that it was called;
// nothing reloads, nothing is signed. For each width and theme: the line in the shell (signed in) and on the signed-out page;
// that it waits while a field holds typed input, and while a sheet is open; that Tab reaches "Reload"; that "Not now" keeps it
// away for the tab; that it is one line however often the event comes, and stays as pages change.
//
//   QED_WALK_BASE=… QED_DEMO_ACCOUNTS=… node evidence/design/r17-design/tools/update-shots.ts <out dir> <account>
import { mkdirSync, writeFileSync } from 'node:fs'
import { chromium, type Page } from '@playwright/test'
const { enter, WALK_BASE } = await import('../../../../browser/support/r15.ts')
const [out, account] = process.argv.slice(2)
if (!out || !account) { console.error('usage: update-shots.ts <out dir> <account>'); process.exit(2) }
mkdirSync(out, { recursive: true })
const b = await chromium.launch({ channel: 'chrome' })
const rows: Record<string, unknown>[] = []
const ready = async (page: Page): Promise<void> => { await page.evaluate(() => { (window as unknown as { __applied?: number }).__applied = 0; window.dispatchEvent(new CustomEvent('qed:update-ready', { detail: { apply: () => { (window as unknown as { __applied: number }).__applied++ } } })) }) }
const shown = (page: Page): Promise<number> => page.locator('[data-testid="update-ready"]').count()
const settle = async (page: Page): Promise<void> => { await page.waitForLoadState('networkidle').catch(() => undefined); await page.waitForTimeout(900) }
for (const [w, theme] of [[1440, 'dark'], [1440, 'light'], [375, 'dark'], [375, 'light']] as const) {
  const h = w < 600 ? 844 : 900
  // signed in: the shell
  const e = await enter(b as never, account, { width: w, height: h })
  const page = e.page as unknown as Page
  await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
  await page.goto('/'); await settle(page)
  await ready(page); await ready(page) // told twice, as the worker's registration may: one line
  await page.waitForTimeout(400)
  const once = await shown(page)
  await page.screenshot({ path: `${out}/update-shell-${w}-${theme}.png` })
  // pages change: the line stays, once
  await page.locator('nav[aria-label] a[href="/activity"]').first().click().catch(async () => { await page.evaluate(() => { history.pushState({}, '', '/activity'); dispatchEvent(new PopStateEvent('popstate')) }) })
  await settle(page)
  const afterNav = await shown(page)
  // a typed field holds it back; emptied again, it returns
  const search = page.getByLabel('Search the ledger').or(page.locator('main input[type="search"]')).first()
  let whileTyping = -1, afterEmpty = -1
  if (await search.count()) { await search.fill('rent'); await page.keyboard.type(' '); await page.waitForTimeout(1800); whileTyping = await shown(page); await search.fill(''); await search.press('Backspace').catch(() => undefined); await page.waitForTimeout(1800); afterEmpty = await shown(page) }
  // an open sheet holds it back (on a phone, Activity's filters are a sheet)
  let whileSheet = -1
  if (w < 760) { const f = page.locator('button.ac-filters-toggle').first(); if (await f.count()) { await f.click(); await page.waitForTimeout(1800); whileSheet = await shown(page); await page.keyboard.press('Escape'); await page.waitForTimeout(400) } }
  // keyboard: Tab from the top reaches Reload
  await page.goto('/'); await settle(page); await ready(page); await page.waitForTimeout(400)
  let reached = 0
  for (let i = 0; i < 40 && !reached; i++) { await page.keyboard.press('Tab'); reached = await page.evaluate(() => (document.activeElement?.textContent === 'Reload' ? 1 : 0)) }
  if (reached) await page.screenshot({ path: `${out}/update-shell-focus-${w}-${theme}.png` })
  const live = await page.locator('.update-line[role="status"][aria-live="polite"]').count()
  // "Reload" asks the worker to take over (here: counted); "Not now" keeps it away for the tab
  await page.locator('[data-testid="update-ready"] button', { hasText: 'Reload' }).click()
  const applied = await page.evaluate(() => (window as unknown as { __applied: number }).__applied)
  await page.locator('[data-testid="update-ready"] button', { hasText: 'Not now' }).click()
  await page.waitForTimeout(300)
  const afterLater = await shown(page)
  await ready(page); await page.waitForTimeout(400)
  const againAfterLater = await shown(page)
  await e.context.close()
  // signed out: the welcome page
  const c = await b.newContext({ baseURL: WALK_BASE, viewport: { width: w, height: h }, reducedMotion: 'reduce' })
  const p2 = await c.newPage()
  await p2.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
  await p2.goto('/'); await settle(p2); await ready(p2); await p2.waitForTimeout(400)
  const signedOut = await shown(p2)
  await p2.screenshot({ path: `${out}/update-signed-out-${w}-${theme}.png` })
  await c.close()
  const row = { width: w, theme, once, afterNav, whileTyping, afterEmpty, whileSheet, tabReachesReload: !!reached, liveRegion: live, reloadAsked: applied, afterLater, againAfterLater, signedOut }
  rows.push(row)
  console.log(JSON.stringify(row))
}
writeFileSync(`${out}/update.json`, JSON.stringify(rows, null, 1) + '\n')
await b.close()
