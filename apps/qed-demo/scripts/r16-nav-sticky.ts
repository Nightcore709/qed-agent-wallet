// R16 navigation lane: does the composer's "What signing would allow" panel stay in view while the steps scroll?
//   QED_WALK_BASE=… QED_DEMO_ACCOUNTS=… node scripts/r16-nav-sticky.ts <out dir> <account> <width> <route>
import { mkdirSync } from 'node:fs'
import { chromium } from '@playwright/test'
const { enter } = await import('../browser/support/r15.ts')
const [out, account, widthArg, route] = process.argv.slice(2)
const w = Number(widthArg)
mkdirSync(out!, { recursive: true })
const b = await chromium.launch({ channel: 'chrome' })
const e = await enter(b as never, account!, { width: w, height: w < 600 ? 844 : 900 })
await e.page.emulateMedia({ colorScheme: 'dark' })
await e.page.goto(route!); await e.page.waitForLoadState('networkidle').catch(() => undefined); await e.page.waitForTimeout(1200)
for (const y of [0, 700, 1400]) {
  await e.page.evaluate((to) => window.scrollTo(0, to), y); await e.page.waitForTimeout(400)
  const s = await e.page.evaluate(() => { const a = document.querySelector('.cw-live') as HTMLElement; const r = a.getBoundingClientRect(); return `panel top ${Math.round(r.top)}px, bottom ${Math.round(r.bottom)}px of ${window.innerHeight}px; position ${getComputedStyle(a).position}; data-sticky ${a.getAttribute('data-sticky')}; scrolls inside ${a.scrollHeight > a.clientHeight}` })
  const file = `${out}/${account}-${w}-sticky-${y}.png`
  await e.page.screenshot({ path: file })
  console.log(`scrolled ${y}: ${s} | ${file}`)
}
await e.context.close(); await b.close()
