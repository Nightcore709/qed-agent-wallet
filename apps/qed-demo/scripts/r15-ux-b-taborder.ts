/**
 * R15 UX-B: does the Tab order follow what is drawn? Tabs through a page and lists every step where the next focus is drawn
 * ABOVE the previous one by more than 8 px (inside the same column: its x is within the previous one's width), as
 * "from (y) to (y)". Reads only; submits nothing.
 *   node scripts/r15-ux-b-taborder.ts <route> [width=1440]
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
const app = join(import.meta.dirname, '..')
const fx = JSON.parse(readFileSync(process.env.QED_FIXTURE_FILE ?? join(app, 'data', 'design-fixture.json'), 'utf8')) as { base: string; cookie: string }
const eq = fx.cookie.indexOf('=')
const [route = '/security', w = '1440'] = process.argv.slice(2)
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const ctx = await browser.newContext({ viewport: { width: Number(w), height: 900 }, reducedMotion: 'reduce' })
await ctx.addCookies([{ name: fx.cookie.slice(0, eq), value: fx.cookie.slice(eq + 1), domain: new URL(fx.base).hostname, path: '/', httpOnly: true, sameSite: 'Lax' }])
const page = await ctx.newPage()
await page.goto(fx.base + route, { waitUntil: 'domcontentloaded' })
await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {})
await page.waitForTimeout(1500)
// open every details so what is hidden is not skipped, as a person would who wanted the long way
if (process.env.QED_OPEN === '1') await page.evaluate(() => document.querySelectorAll('details').forEach((d) => { d.open = true }))
await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); window.scrollTo(0, 0) })
let prev: { y: number; x: number; w: number; t: string; col: string; card: string } | null = null
const lastY: Record<string, number> = {}; let lastCol: string | null = null
const back: string[] = []
const seen = new Set<string>(); const seq: string[] = []
for (let i = 0; i < 160; i++) {
  await page.keyboard.press('Tab')
  const f = await page.evaluate(() => {
    const e = document.activeElement as HTMLElement | null
    if (!e || e === document.body) return null
    const r = e.getBoundingClientRect()
    const card = e.closest('[data-col]') as HTMLElement | null
    const wide = card ? card.getBoundingClientRect().width > innerWidth * 0.6 : true
    const col = !card || innerWidth < 900 || wide ? 'W' : card.getBoundingClientRect().left - (card.parentElement as HTMLElement).getBoundingClientRect().left < 40 ? 'L' : 'R'
    return { col, card: (card?.querySelector('h1, h2, h3')?.textContent ?? '').slice(0, 24), y: Math.round(r.top + scrollY), x: Math.round(r.left), w: Math.round(r.width), t: (e.innerText || e.getAttribute('aria-label') || e.tagName).trim().replace(/\s+/g, ' ').slice(0, 34), inMain: !!e.closest('main') }
  })
  if (!f || !f.inMain) { prev = null; continue }
  const key = `${f.t}@${f.y}`
  if (seen.has(key)) break // the order has come round to where it began
  seen.add(key)
  seq.push(`${f.col} ${f.card.slice(0, 14)} y${f.y} ${f.t.slice(0, 22)}`)
  if (prev && f.y < prev.y - 8 && f.x < prev.x + prev.w && f.x + f.w > prev.x) back.push(`"${prev.t}" (y ${prev.y}) -> "${f.t}" (y ${f.y})`)
  if (f.col !== 'W') {
    if (lastCol === 'R' && f.col === 'L') back.push(`right back to left [${f.card}]: "${f.t}" (y ${f.y})`)
    if (lastY[f.col] !== undefined && f.y < lastY[f.col]! - 24) back.push(`up in ${f.col} [${f.card}]: "${f.t}" (y ${f.y}, was ${lastY[f.col]})`)
    lastY[f.col] = f.y; lastCol = f.col
  }
  prev = f
}
console.log(`${route} ${w}: ${back.length} step(s) go back up in the same column`)
for (const b of back) console.log('  ' + b)
if (process.env.QED_SEQ === '1') console.log(seq.join('\n'))
await browser.close()
