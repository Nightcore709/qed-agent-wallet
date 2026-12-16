/**
 * R15 UX-A: axe-core (WCAG 2.0 to 2.2, A and AA) and a keyboard check over Home, Spend and Save of the R14 spend-save
 * fixture, in both themes at 1440, 390 and 320 px; and the compose form for a saving instruction. For each page it also
 * tabs through every control and fails when a focused control is hidden under the pinned top bar or the dock, or has
 * no visible outline. An automated pass finds a minority of faults: it does not replace a keyboard walk or a screen reader.
 *
 *   QED_FIXTURE_FILE=data/r15-fixture.json node scripts/r15-ux-a-axe.ts [household]     writes evidence/design/r15-ux-a/axe.json
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { AxeBuilder } from '@axe-core/playwright'
import { chromium } from '@playwright/test'

const app = join(import.meta.dirname, '..')
const fx = JSON.parse(readFileSync(process.env.QED_FIXTURE_FILE ?? join(app, 'data', 'r15-fixture.json'), 'utf8')) as { base: string; households: Record<string, { cookie: string }> }
const key = process.argv[2] ?? 'inr-data'
const h = fx.households[key]!
const routes = (process.env.QED_ROUTES ?? '/,/pay,/save,/instructions/new?kind=sweep&from=/save').split(',')
const widths = [1440, 390, 320]
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const out: Record<string, unknown> = {}
let bad = 0
for (const scheme of ['dark', 'light'] as const) for (const w of widths) {
  const ctx = await browser.newContext({ viewport: { width: w, height: w < 600 ? 844 : 900 }, colorScheme: scheme, reducedMotion: 'reduce', locale: 'en-IN', timezoneId: 'Asia/Kolkata' })
  await ctx.addCookies([{ name: h.cookie.slice(0, h.cookie.indexOf('=')), value: h.cookie.slice(h.cookie.indexOf('=') + 1), url: fx.base }])
  const page = await ctx.newPage()
  for (const route of routes) {
    await page.goto(fx.base + route); await page.waitForLoadState('networkidle').catch(() => undefined)
    await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]') && document.fonts.status === 'loaded', undefined, { timeout: 20_000 }).catch(() => undefined)
    await page.waitForTimeout(800)
    const r = await new AxeBuilder({ page: page as never }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
    const v = r.violations.map((x) => ({ id: x.id, impact: x.impact, nodes: x.nodes.length, first: x.nodes[0]?.target?.join(' ').slice(0, 120) }))
    // keyboard: Tab through the page; every focused control must be outlined and not under the pinned bars
    const problems: string[] = []
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    for (let i = 0; i < 90; i++) {
      await page.keyboard.press('Tab')
      const f = await page.evaluate(() => {
        const e = document.activeElement as HTMLElement | null
        if (!e || e === document.body || e.closest('.topbar, .dock')) return null // the pinned bars' own controls are the shell's (UX-B)
        const r = e.getBoundingClientRect()
        const cs = getComputedStyle(e)
        const top = document.querySelector('.topbar')?.getBoundingClientRect(), dock = document.querySelector('.dock')?.getBoundingClientRect()
        const hid = (b: DOMRect | undefined) => !!b && r.width > 0 && r.bottom > b.top + 2 && r.top < b.bottom - 2 && r.right > b.left && r.left < b.right
        const inView = r.bottom > 0 && r.top < innerHeight
        const outlined = cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 2 || cs.boxShadow !== 'none'
        return { name: `${e.tagName.toLowerCase()} ${(e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 40)}`, underTop: inView && hid(top), underDock: inView && hid(dock), outlined, w: r.width, hgt: r.height }
      })
      if (!f) continue
      if (f.underTop) problems.push(`under the top bar: ${f.name}`)
      if (f.underDock) problems.push(`under the dock: ${f.name}`)
      if (!f.outlined) problems.push(`no outline: ${f.name}`)
    }
    out[`${scheme} ${w} ${route}`] = { axe: v, keyboard: [...new Set(problems)].slice(0, 8) }
    if (v.length || problems.length) { bad++; console.log(`${scheme} ${w} ${route}`, JSON.stringify({ axe: v, keyboard: [...new Set(problems)].slice(0, 5) }).slice(0, 500)) }
  }
  await ctx.close()
}
mkdirSync(join(app, 'evidence', 'design', 'r15-ux-a'), { recursive: true })
writeFileSync(join(app, 'evidence', 'design', 'r15-ux-a', `axe-${key}.json`), JSON.stringify(out, null, 1))
console.log(`${Object.keys(out).length} page states; ${bad} with findings`)
await browser.close()
