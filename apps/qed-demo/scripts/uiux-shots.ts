// Pictures of pages on a seeded stack, for looking at (R16 UI/UX window). Signs in a seeded account with the seed's accounts file
// (read at run time; nothing printed), opens each route and keeps a full-page picture. Presses nothing.
//   QED_WALK_BASE=… QED_DEMO_ACCOUNTS=… node scripts/uiux-shots.ts <out dir> <account> <width> <route> [<route> …]
//   account: returning | dollar | business.owner | first-time …   QED_SHOT_THEME=light for the light theme (default dark)
import { mkdirSync } from 'node:fs'
import { chromium } from '@playwright/test'
const { enter } = await import('../browser/support/r15.ts')
const { overflowCulprits } = await import('../browser/support/overflow.ts')
const [out, account, widthArg, ...routes] = process.argv.slice(2)
if (!out || !account || !widthArg || !routes.length) { console.error('usage: uiux-shots.ts <out dir> <account> <width> <route> …'); process.exit(2) }
const w = Number(widthArg), h = w < 600 ? 844 : 900
mkdirSync(out, { recursive: true })
const b = await chromium.launch({ channel: 'chrome' })
const e = await enter(b as never, account, { width: w, height: h })
await e.page.emulateMedia({ colorScheme: process.env.QED_SHOT_THEME === 'light' ? 'light' : 'dark' })
const errs: string[] = []
e.page.on('console', (m: { type(): string; text(): string }) => { if (m.type() === 'error') errs.push(m.text().slice(0, 140)) })
e.page.on('pageerror', (x: Error) => errs.push('pageerror: ' + x.message.slice(0, 140)))
for (const route of routes) {
  try {
    await e.page.goto(route); await e.page.waitForLoadState('networkidle').catch(() => undefined); await e.page.waitForTimeout(900)
    const name = `${account}${route.replace(/[/?=&#]/g, '_')}-${w}.png`
    await e.page.screenshot({ path: `${out}/${name}`, fullPage: true })
    const past = w <= 390 ? (await overflowCulprits(e.page)).slice(0, 3) : []
    const size = await e.page.evaluate(() => ({ height: document.documentElement.scrollHeight, words: ((document.querySelector('main') as HTMLElement | null)?.innerText ?? '').trim().split(/\s+/).length }))
    console.log(`${account} ${route} @${w}: ${size.height}px tall, ${size.words} visible words in main | ${past.length ? past.map((x: { past: number; selector: string }) => `${x.past}px past ${x.selector}`).join('; ') : 'fits'} | console errors ${errs.length} | ${out}/${name}`)
  } catch (x) { console.log(`${account} ${route} @${w}: FAILED ${(x as Error).message.slice(0, 200)}`) }
}
await e.context.close(); await b.close()
