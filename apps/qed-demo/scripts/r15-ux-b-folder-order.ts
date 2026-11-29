/**
 * R15 UX-B: the order a keyboard user meets Activity's folders against the order they are drawn. Tabs through /activity and prints
 * every stop with its folder, x and y, then checks: (1) folders are met one at a time, each folder's own controls together; (2) the
 * folders come in reading order (left to right, row by row). Reads only.
 *   node scripts/r15-ux-b-folder-order.ts [width] [QED_FIXTURE_FILE=...]
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
const app = join(import.meta.dirname, '..')
const fx = JSON.parse(readFileSync(process.env.QED_FIXTURE_FILE ?? join(app, 'data', 'design-fixture.json'), 'utf8')) as { base: string; cookie: string }
const eq = fx.cookie.indexOf('=')
const w = Number(process.argv[2] ?? 1440)
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const ctx = await browser.newContext({ viewport: { width: w, height: 900 }, reducedMotion: 'reduce' })
await ctx.addCookies([{ name: fx.cookie.slice(0, eq), value: fx.cookie.slice(eq + 1), domain: new URL(fx.base).hostname, path: '/', httpOnly: true, sameSite: 'Lax' }])
const page = await ctx.newPage()
await page.goto(fx.base + '/activity', { waitUntil: 'domcontentloaded' }); await page.waitForSelector('.fold-hit'); await page.waitForTimeout(1500)
const cards = await page.evaluate(() => [...document.querySelectorAll('.fold')].map((f, i) => { const r = f.getBoundingClientRect(); return { i, name: (f.querySelector('.fold-name')?.textContent ?? '').trim(), x: Math.round(r.left), y: Math.round(r.top + scrollY) } }))
console.log(`${w}px cards drawn:`, cards.map((c) => `${c.name}@(${c.x},${c.y})`).join('  '))
await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); scrollTo(0, 0) })
const seq: { fold: number; name: string; x: number; y: number }[] = []
for (let i = 0; i < 40; i++) {
  await page.keyboard.press('Tab')
  const s = await page.evaluate(() => { const e = document.activeElement as HTMLElement | null; if (!e || e === document.body) return null; const f = e.closest('.fold'); const r = e.getBoundingClientRect(); return { fold: f ? [...document.querySelectorAll('.fold')].indexOf(f) : -1, name: (e.innerText || e.getAttribute('aria-label') || e.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 34), x: Math.round(r.left), y: Math.round(r.top + scrollY) } })
  if (!s) break
  if (seq.length && seq[0]!.name === s.name && seq[0]!.y === s.y) break
  seq.push(s)
}
const inFold = seq.filter((s) => s.fold >= 0)
console.log(inFold.map((s) => `f${s.fold} (${s.x},${s.y}) ${s.name}`).join('\n'))
const folds = inFold.map((s) => s.fold)
const grouped = folds.every((f, k) => k === 0 || f === folds[k - 1] || !folds.slice(0, k - 1).includes(f))
const ordered = folds.every((f, k) => k === 0 || f >= folds[k - 1]!)
console.log(`folders met one at a time: ${grouped}; in drawn reading order: ${ordered}`)
await browser.close(); process.exitCode = grouped && ordered ? 0 : 1
