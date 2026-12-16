/**
 * R15 UX-A: whole-page photographs of Home, Spend and Save from the running R14 spend-save fixture
 * (scripts/r14-spend-save-fixture.ts), for each household, width and theme, with a report of console errors and anything
 * wider than the page.
 *
 *   QED_FIXTURE_FILE=data/r15-fixture.json QED_UI=http://127.0.0.1:6672 node scripts/r15-ux-a-shots.ts <label> [household ...]
 *
 * QED_WIDTHS (default 1440,1024,768,390,320); "640@2" is a 640 CSS px viewport at two device pixels per CSS pixel, the
 * layout equivalent of 200% browser zoom at 1280 px. QED_THEMES dark|light|dark,light. QED_ROUTES narrows the routes.
 * Writes evidence/design/r15-ux-a/<label>/<household>-<route>-<width>[-light].png and report.json.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, type Page } from '@playwright/test'

const app = join(import.meta.dirname, '..')
const fx = JSON.parse(readFileSync(process.env.QED_FIXTURE_FILE ?? join(app, 'data', 'r15-fixture.json'), 'utf8')) as { base: string; households: Record<string, { cookie: string }> }
const label = process.argv[2] ?? 'shots'
const only = process.argv.slice(3)
import { fixtureBase } from './lib/target.ts'
// D-268: never the review build, whatever QED_UI or the fixture file says
const base = fixtureBase(process.env.QED_UI ?? fx.base)
const widths = (process.env.QED_WIDTHS ?? '1440,1024,768,390,320').split(',')
const themes = (process.env.QED_THEMES ?? 'dark').split(',') as ('light' | 'dark')[]
const routes = (process.env.QED_ROUTES ?? '/,/pay,/save').split(',')
const out = join(app, 'evidence', 'design', 'r15-ux-a', label)
mkdirSync(out, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const report: Record<string, { errors: string[]; overflow: string[] }> = {}

async function settled(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle').catch(() => undefined)
  await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]') && document.fonts.status === 'loaded', undefined, { timeout: 20_000 }).catch(() => undefined)
  await page.waitForTimeout(700)
}
const overflow = (page: Page): Promise<string[]> => page.evaluate(() => {
  const w = document.documentElement.clientWidth
  const bad: string[] = []
  if (document.documentElement.scrollWidth > w + 1) bad.push(`page scrollWidth ${document.documentElement.scrollWidth} > ${w}`)
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('main *'))) {
    const r = el.getBoundingClientRect()
    if (r.width > 0 && r.right > w + 1 && !el.closest('.table-scroll, .sr')) bad.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]} ${Math.round(r.right - w)}px`)
    if (bad.length > 8) break
  }
  return bad
})

for (const theme of themes) {
  for (const [key, h] of Object.entries(fx.households)) {
    if (only.length && !only.includes(key)) continue
    const [name, value] = [h.cookie.slice(0, h.cookie.indexOf('=')), h.cookie.slice(h.cookie.indexOf('=') + 1)]
    for (const spec of widths) {
      const [w, scale] = spec.split('@').map(Number) as [number, number | undefined]
      const ctx = await browser.newContext({ viewport: { width: w, height: w < 600 ? 844 : 900 }, colorScheme: theme, deviceScaleFactor: scale ?? 1, reducedMotion: 'reduce', locale: 'en-IN', timezoneId: 'Asia/Kolkata' })
      await ctx.addCookies([{ name, value, url: base }])
      const page = await ctx.newPage()
      for (const route of routes) {
        const errors: string[] = []
        const onConsole = (m: { type(): string; text(): string }) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)) }
        page.on('console', onConsole)
        await page.goto(base + route)
        await settled(page)
        const file = `${key}-${route === '/' ? 'home' : route.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '')}-${spec.replace('@', 'x')}${theme === 'light' ? '-light' : ''}.png`
        await page.screenshot({ path: join(out, file), fullPage: true })
        report[file] = { errors, overflow: await overflow(page) }
        page.off('console', onConsole)
      }
      await ctx.close()
    }
  }
}
writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 1))
const bad = Object.entries(report).filter(([, r]) => r.errors.length || r.overflow.length)
console.log(`${Object.keys(report).length} pictures in ${out}; ${bad.length} with errors or overflow`)
for (const [f, r] of bad) console.log(' ', f, JSON.stringify(r).slice(0, 300))
await browser.close()
