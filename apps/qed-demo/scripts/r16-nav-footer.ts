// R16 navigation lane: is the "Where these figures come from" footer anywhere? Opens each route and looks in the page.
//   QED_WALK_BASE=… QED_DEMO_ACCOUNTS=… node scripts/r16-nav-footer.ts <account> <width> <route> …
import { chromium } from '@playwright/test'
const { enter } = await import('../browser/support/r15.ts')
const [account, widthArg, ...routes] = process.argv.slice(2)
const w = Number(widthArg)
const b = await chromium.launch({ channel: 'chrome' })
const e = await enter(b as never, account!, { width: w, height: w < 600 ? 844 : 900 })
let found = 0
for (const route of routes) {
  await e.page.goto(route); await e.page.waitForLoadState('networkidle').catch(() => undefined); await e.page.waitForTimeout(600)
  const r = await e.page.evaluate(() => ({ text: (document.body.textContent ?? '').includes('Where these figures come from'), note: [...document.querySelectorAll('[data-source-note], .source-note')].map((el) => el.querySelector('summary')?.textContent?.trim() ?? el.className).join(' | ') }))
  if (r.text || r.note) { found++; console.log(`${route}: words ${r.text ? 'PRESENT' : 'absent'}; source note: ${r.note || 'none'}`) }
}
console.log(`${account} @${w}: ${routes.length} routes opened, ${found} with the words or a source note`)
await e.context.close(); await b.close()
