/**
 * R15 UX-B: content CLIPPED past the right edge, found by element right edges (scrollWidth cannot see content hidden by an
 * overflow-hidden ancestor). For each route, width and theme it lists the elements whose right edge is beyond the viewport
 * (or beyond their nearest clipping ancestor's right edge) that are not inside a scroll container that scrolls sideways on
 * purpose, with the clipping ancestor's class. Also lists pressable controls under 24 px high (inline links inside a
 * sentence excluded: WCAG 2.5.8 allows them).
 *
 *   node scripts/r15-ux-b-edges.ts <routes,comma> [widths=320,360,390,768] [themes=dark,light]   QED_FIXTURE_FILE=data/design-business.json to change account
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
const app = join(import.meta.dirname, '..')
const fx = JSON.parse(readFileSync(process.env.QED_FIXTURE_FILE ?? join(app, 'data', 'design-fixture.json'), 'utf8')) as { base: string; cookie: string }
const eq = fx.cookie.indexOf('=')
const [routesArg = '/vault', widthsArg = '320,360,390,768', themesArg = 'dark,light'] = process.argv.slice(2)
const browser = await chromium.launch({ channel: 'chrome', headless: true })
for (const route of routesArg.split(',')) for (const theme of themesArg.split(',')) for (const w of widthsArg.split(',').map(Number)) {
  const ctx = await browser.newContext({ viewport: { width: w, height: 900 }, colorScheme: theme === 'light' ? 'light' : 'dark', reducedMotion: 'reduce' })
  if (process.env.QED_ANON !== '1') await ctx.addCookies([{ name: fx.cookie.slice(0, eq), value: fx.cookie.slice(eq + 1), domain: new URL(fx.base).hostname, path: '/', httpOnly: true, sameSite: 'Lax' }])
  const page = await ctx.newPage()
  await page.goto(fx.base + route, { waitUntil: 'domcontentloaded' })
  await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {})
  await page.waitForTimeout(1800)
  const r = await page.evaluate((vw) => {
    const out: string[] = []; const small: string[] = []
    const desc = (e: Element) => `${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}${e.className && typeof e.className === 'string' ? '.' + e.className.trim().split(/\s+/).slice(0, 2).join('.') : ''}`
    const sidewaysScroller = (e: Element): boolean => { for (let p: Element | null = e; p && p !== document.body; p = p.parentElement) { const c = getComputedStyle(p); if ((c.overflowX === 'auto' || c.overflowX === 'scroll') && p.scrollWidth > p.clientWidth + 1) return true } return false }
    const clipper = (e: Element): Element | null => { for (let p = e.parentElement; p && p !== document.documentElement; p = p.parentElement) { const c = getComputedStyle(p); if (c.overflowX !== 'visible') return p } return null }
    for (const e of Array.from(document.body.querySelectorAll('*'))) {
      const r = e.getBoundingClientRect(); const cs = getComputedStyle(e)
      if (r.width === 0 || r.height === 0 || cs.visibility === 'hidden' || cs.display === 'none' || e.closest('svg') && e.tagName !== 'svg') continue
      if (!(e.childNodes.length && Array.from(e.childNodes).some((n) => n.nodeType === 3 && (n.textContent ?? '').trim()) || ['INPUT', 'BUTTON', 'A', 'IMG', 'SELECT', 'TEXTAREA'].includes(e.tagName))) continue
      if (e.closest('thead') && getComputedStyle(e.closest('thead')!).clipPath !== 'none') continue // a header visually hidden on purpose (stacked table)
      const edge = r.right
      const c = clipper(e)
      const limit = c ? Math.min(c.getBoundingClientRect().right, vw) : vw
      if (edge > limit + 1 && !sidewaysScroller(e)) out.push(`${desc(e)} right ${Math.round(edge)} > ${Math.round(limit)} (clip ${c ? desc(c) : 'viewport'}) "${((e as HTMLElement).innerText || '').trim().slice(0, 30).replace(/\n/g, ' ')}"`)
      if (['A', 'BUTTON', 'INPUT', 'SELECT', 'SUMMARY'].includes(e.tagName) && (e as HTMLInputElement).type !== 'hidden' && r.height < 24 && !(e.tagName === 'A' && cs.display === 'inline')) small.push(`${desc(e)} ${Math.round(r.width)}x${Math.round(r.height)} "${((e as HTMLElement).innerText || e.getAttribute('aria-label') || '').trim().slice(0, 24)}"`)
    }
    return { out: [...new Set(out)].slice(0, 8), n: out.length, small: [...new Set(small)].slice(0, 5), ns: small.length }
  }, w)
  console.log(`${route} ${w} ${theme}: clipped ${r.n}${r.n ? ' ' + JSON.stringify(r.out) : ''} | under24 ${r.ns}${r.ns ? ' ' + JSON.stringify(r.small) : ''}`)
  await ctx.close()
}
await browser.close()
