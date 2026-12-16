// R16 navigation lane: the first screen of each route (viewport only), to look at the bars and tab rows.
//   QED_WALK_BASE=… QED_DEMO_ACCOUNTS=… node scripts/r16-nav-top.ts <out dir> <account> <width> <route> …
import { mkdirSync } from 'node:fs'
import { chromium } from '@playwright/test'
const { enter } = await import('../browser/support/r15.ts')
const [out, account, widthArg, ...routes] = process.argv.slice(2)
const w = Number(widthArg), h = w < 600 ? 844 : 900
mkdirSync(out!, { recursive: true })
const b = await chromium.launch({ channel: 'chrome' })
const e = await enter(b as never, account!, { width: w, height: h })
await e.page.emulateMedia({ colorScheme: 'dark' })
for (const route of routes) {
  await e.page.goto(route); await e.page.waitForLoadState('networkidle').catch(() => undefined); await e.page.waitForTimeout(800)
  const rows = await e.page.evaluate(() => [...document.querySelectorAll('.secnav, .secnav-more:not([hidden])')].map((el) => { const r = (el as HTMLElement).getBoundingClientRect(); return `${el.className.split(' ')[0]} ${Math.round(r.height)}px high, scrolls ${(el as HTMLElement).scrollWidth > (el as HTMLElement).clientWidth}` }).join('; '))
  const size = await e.page.evaluate(() => ({ height: document.documentElement.scrollHeight, shown: ((document.querySelector('main') as HTMLElement | null)?.innerText ?? '').trim().split(/\s+/).length }))
  const file = `${out}/${account}${route.replace(/[/?=&#]/g, '_')}-${w}-top.png`
  await e.page.screenshot({ path: file })
  console.log(`${route} @${w}: ${size.height}px tall, ${size.shown} words in view | ${rows || 'no section tabs'} | ${file}`)
}
await e.context.close(); await b.close()
