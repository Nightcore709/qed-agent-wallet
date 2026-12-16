/**
 * R15 lane UX-B: axe-core (WCAG 2.0, 2.1 and 2.2 level A and AA) over the screens this lane changed, in dark and light, at
 * 1440, 768, 390 and 320 px and at a 640 px viewport with a device scale factor of 2 (the layout equivalent of 200% browser
 * zoom at 1280 px), and a Tab walk that checks a control taking focus is never covered by the top bar or the dock.
 * It reads pages; it submits nothing. An automated pass finds a minority of faults and does not replace a keyboard walk
 * or a screen reader.
 *
 *   node scripts/r15-ux-b-axe.ts [routes comma list]        (a design fixture must be running; QED_ANON=1 for signed-out routes)
 */
import { AxeBuilder } from '@axe-core/playwright'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, type Page } from '@playwright/test'

const app = join(import.meta.dirname, '..')
const fx = JSON.parse(readFileSync(process.env.QED_FIXTURE_FILE ?? join(app, 'data', 'design-fixture.json'), 'utf8')) as { base: string; cookie: string }
const eq = fx.cookie.indexOf('=')
const routes = (process.argv[2] ?? '/earn,/protect,/your-data,/activity,/earn/bounties').split(',')
const sizes: [number, number][] = [[1440, 1], [768, 1], [390, 1], [320, 1], [640, 2]]
const browser = await chromium.launch({ channel: 'chrome', headless: true })
let bad = 0
for (const route of routes) {
  for (const scheme of ['dark', 'light'] as const) {
    for (const [w, dsf] of sizes) {
      const ctx = await browser.newContext({ viewport: { width: w, height: 900 }, colorScheme: scheme, deviceScaleFactor: dsf, reducedMotion: 'reduce' })
      if (process.env.QED_ANON !== '1') await ctx.addCookies([{ name: fx.cookie.slice(0, eq), value: fx.cookie.slice(eq + 1), domain: new URL(fx.base).hostname, path: '/', httpOnly: true, sameSite: 'Lax' }])
      const page: Page = await ctx.newPage()
      await page.goto(fx.base + route, { waitUntil: 'domcontentloaded' })
      await page.waitForSelector('main h1, .access h2, .access-title', { timeout: 20_000 }).catch(() => {})
      await page.waitForTimeout(1500)
      const r = await new AxeBuilder({ page: page as never }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
      const v = r.violations.map((x) => `${x.id}(${x.impact}) x${x.nodes.length} ${x.nodes[0]?.target.join(' ')}`)
      // a Tab walk: nothing that takes focus sits under a pinned bar
      const hidden: string[] = []
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      for (let i = 0; i < 70; i++) {
        await page.keyboard.press('Tab')
        await page.waitForTimeout(60)
        const h = await page.evaluate(() => {
          const e = document.activeElement as HTMLElement | null
          if (!e || e === document.body) return null
          const r = e.getBoundingClientRect()
          if (r.width === 0 || r.height === 0) return null
          const x = Math.min(Math.max(r.left + r.width / 2, 1), innerWidth - 1), y = Math.min(Math.max(r.top + Math.min(r.height / 2, 12), 1), innerHeight - 1)
          const top = document.elementFromPoint(x, y)
          const covered = !!top && top !== e && !e.contains(top) && !top.contains(e)
          return covered ? `${e.tagName.toLowerCase()} "${(e.innerText || e.getAttribute('aria-label') || '').trim().slice(0, 30)}" under ${top!.tagName.toLowerCase()}.${String(top!.className).slice(0, 30)}` : null
        })
        if (h) hidden.push(h)
      }
      const ok = v.length === 0 && hidden.length === 0
      if (!ok) bad++
      console.log(`${ok ? 'PASS' : 'FAIL'}  ${route} ${w}${dsf === 2 ? '@2x' : ''} ${scheme}${v.length ? ' axe: ' + v.join('; ') : ''}${hidden.length ? ' covered: ' + [...new Set(hidden)].slice(0, 3).join('; ') : ''}`)
      await ctx.close()
    }
  }
}
await browser.close()
console.log(bad ? `${bad} combinations with a finding` : 'no findings')
process.exitCode = bad ? 1 : 0
