// R17 design lane, DF-4's rendered check: the sentence Security writes under a passkey in its first 24 hours, for each account named.
// The lane's stack runs the test stack's shortened delays (a cool-off of 6 seconds), so a passkey added a minute ago is already out
// of its cool-off. The page's own reading (/api/security) is therefore altered IN THE BROWSER before the page draws it: the newest
// passkey's cool-off is set to end a day from now. Nothing else is changed: the limit and its words are the server's own
// (delays.newPasskeyLimitPaise, delays.newPasskeyLimitText). Nothing on the server changes and nothing is signed.
//
//   QED_WALK_BASE=… QED_DEMO_ACCOUNTS=… node evidence/design/r17-design/tools/cool-off.ts <out dir> <account> [<account> …]
import { mkdirSync, writeFileSync } from 'node:fs'
import { chromium, type Page } from '@playwright/test'
const { enter } = await import('../../../../browser/support/r15.ts')
const [out, ...accounts] = process.argv.slice(2)
if (!out || !accounts.length) { console.error('usage: cool-off.ts <out dir> <account> …'); process.exit(2) }
mkdirSync(out, { recursive: true })
const b = await chromium.launch({ channel: 'chrome' })
const rows: Record<string, unknown>[] = []
for (const account of accounts) {
  const e = await enter(b as never, account, { width: 1440, height: 900 })
  const page = e.page as unknown as Page
  let delays: unknown = null
  await page.route('**/api/security', async (route) => {
    const res = await route.fetch()
    const body = (await res.json()) as { passkeys?: { createdAt: number; coolOffUntil?: number | null; removedAt: number | null }[]; delays?: unknown }
    delays = body.delays ?? null
    const live = (body.passkeys ?? []).filter((p) => !p.removedAt)
    const newest = live.sort((x, y) => y.createdAt - x.createdAt)[0]
    if (newest && live.length > 1) newest.coolOffUntil = Date.now() + 86_400_000
    await route.fulfill({ response: res, json: body })
  })
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
  await page.goto('/security'); await page.waitForLoadState('networkidle').catch(() => undefined); await page.waitForTimeout(900)
  const line = page.locator('p.sy-s.wait', { hasText: 'cannot approve' }).first()
  const found = await line.count()
  const said = found ? (await line.innerText()).replace(/\s+/g, ' ').trim() : null
  if (found) {
    await page.evaluate((css) => { const sheet = new CSSStyleSheet(); sheet.replaceSync(css); document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet] }, '.topbar,.dock,.app::before,.app::after,.banner,.pres-note{visibility:hidden!important}')
    await line.locator('xpath=ancestor::li[1]').screenshot({ path: `${out}/cool-off-${account}.png` }).catch(async () => line.screenshot({ path: `${out}/cool-off-${account}.png` }))
  }
  rows.push({ account, delays, said, file: found ? `cool-off-${account}.png` : null })
  console.log(`${account}: ${said ?? 'no passkey in its cool-off to say it of'} | server delays ${JSON.stringify(delays)}`)
  await e.context.close()
}
writeFileSync(`${out}/cool-off.json`, JSON.stringify(rows, null, 1) + '\n')
await b.close()
