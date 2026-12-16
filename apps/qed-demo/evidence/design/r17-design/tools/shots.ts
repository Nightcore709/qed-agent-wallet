// R17 design lane: pictures, word counts and sideways overflow of pages on the lane's own seeded stack, at several widths and in both themes.
// The lane's own copy of scripts/uiux-shots.ts (same sign-in, same word count: the visible words of <main>), looping widths and themes in one
// browser and writing one line per page to <out dir>/pages.jsonl. It opens pages and reads them; it presses nothing.
//
//   QED_WALK_BASE=… QED_DEMO_ACCOUNTS=… node evidence/design/r17-design/tools/shots.ts <out dir> <account|signed-out> <route> [<route> …]
//   WIDTHS=1440,768,375,320 (default)   THEMES=dark,light (default)
//   PARTS="trade=.gr-trade|composer=.cp-form"   also counts the visible words inside each named part (every match, added), where it is on the page
//   OPEN=".gr-more > summary"                  clicks these before the picture (a disclosure to show open); default none
import { appendFileSync, mkdirSync } from 'node:fs'
import { chromium, type Page } from '@playwright/test'
const { enter, WALK_BASE } = await import('../../../../browser/support/r15.ts')
const { overflowCulprits } = await import('../../../../browser/support/overflow.ts')

const [out, account, ...routes] = process.argv.slice(2)
if (!out || !account || !routes.length) { console.error('usage: shots.ts <out dir> <account|signed-out> <route> …'); process.exit(2) }
const widths = (process.env.WIDTHS ?? '1440,768,375,320').split(',').map(Number)
const themes = (process.env.THEMES ?? 'dark,light').split(',')
const parts = (process.env.PARTS ?? '').split('|').map((x) => x.trim()).filter(Boolean).map((x) => { const i = x.indexOf('='); return [x.slice(0, i), x.slice(i + 1)] as const })
const open = (process.env.OPEN ?? '').split('|').map((x) => x.trim()).filter(Boolean)
mkdirSync(out, { recursive: true })
const heightOf = (w: number): number => (w < 600 ? 844 : 900)

const b = await chromium.launch({ channel: 'chrome' })
let page: Page
let close: () => Promise<void>
if (account === 'signed-out') {
  const context = await b.newContext({ baseURL: WALK_BASE, viewport: { width: widths[0]!, height: heightOf(widths[0]!) }, reducedMotion: 'reduce' })
  page = await context.newPage(); close = () => context.close()
} else {
  const e = await enter(b as never, account, { width: widths[0]!, height: heightOf(widths[0]!) })
  page = e.page as unknown as Page; close = () => e.context.close()
}
const errs: string[] = []
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 140)) })
page.on('pageerror', (x) => errs.push('pageerror: ' + x.message.slice(0, 140)))

for (const theme of themes) {
  await page.emulateMedia({ colorScheme: theme === 'light' ? 'light' : 'dark', reducedMotion: 'reduce' })
  for (const w of widths) {
    await page.setViewportSize({ width: w, height: heightOf(w) })
    for (const route of routes) {
      const before = errs.length
      try {
        await page.goto(route); await page.waitForLoadState('networkidle').catch(() => undefined); await page.waitForTimeout(900)
        for (const sel of open) for (const el of await page.locator(sel).all()) await el.click().catch(() => undefined)
        if (open.length) await page.waitForTimeout(300)
        const name = `${account}${route.replace(/[/?=&#%:]/g, '_')}-${w}-${theme}.png`
        await page.screenshot({ path: `${out}/${name}`, fullPage: true })
        const past = (await overflowCulprits(page)).slice(0, 3)
        const size = await page.evaluate((parts) => {
          const words = (el: Element | null): number | null => { if (!el) return null; const t = ((el as HTMLElement).innerText ?? '').trim(); return t ? t.split(/\s+/).length : 0 }
          // a part may be several elements (the Trade tab's ticket, orders and disclosures): their words are added, an element inside another match counted once
          const sum = (s: string): number | null => { const all = Array.from(document.querySelectorAll(s)); const top = all.filter((el) => !all.some((o) => o !== el && o.contains(el))); return top.length ? top.reduce((n, el) => n + (words(el) ?? 0), 0) : null }
          return { at: location.pathname + location.search, height: document.documentElement.scrollHeight, words: words(document.querySelector('main')) ?? 0, parts: Object.fromEntries(parts.map(([n, s]) => [n, sum(s)])) }
        }, parts)
        const line = { account, route, at: size.at, width: w, theme, height: size.height, words: size.words, parts: size.parts, overflow: past.map((x: { past: number; selector: string }) => `${x.past}px past ${x.selector}`), errors: errs.slice(before), file: name }
        appendFileSync(`${out}/pages.jsonl`, JSON.stringify(line) + '\n')
        const partWords = Object.entries(size.parts).filter(([, v]) => v !== null).map(([k, v]) => `${k} ${v}`).join(', ')
        console.log(`${account} ${route} @${w} ${theme}: ${size.height}px tall, ${size.words} words in main${partWords ? ` (${partWords})` : ''} | ${past.length ? line.overflow.join('; ') : 'fits'} | errors ${errs.length - before} | ${name}`)
      } catch (x) { console.log(`${account} ${route} @${w} ${theme}: FAILED ${(x as Error).message.slice(0, 200)}`) }
    }
  }
}
await close(); await b.close()
