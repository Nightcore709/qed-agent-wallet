/**
 * R15 UX-A: a keyboard-only walk of Home, Spend, Save and Grow of a SEEDED household (scripts/demo-stack.ts and
 * scripts/demo-seed.ts), at 1440, 1024 and 390 px, and three measurements at 390, 360 and 320 px:
 *   order     the stops Tab visits, as sections, and every place the order goes against reading order (left column before
 *             right, top to bottom within a column; WCAG 2.4.3)
 *   targets   every pressable thing under 24 px high or wide (WCAG 2.5.8), a link inside a sentence set apart
 *   edges     every element whose right (or left) edge is past the page, or past an ancestor that clips it (overflow hidden),
 *             which a scrollWidth check does not see
 * The password is read from the seed's file when the script runs and is never printed.
 *
 *   node scripts/r15-ux-a-walk.ts <returning|dollar> [base] [accounts file]      writes evidence/design/r15-ux-a/walk-<who>.json
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, type Page } from '@playwright/test'

const app = join(import.meta.dirname, '..')
const who = process.argv[2] ?? 'returning'
const base = process.argv[3] ?? 'http://localhost:6674'
const file = process.argv[4] ?? join(app, 'data', 'r15-demo-accounts.json')
const acct = (JSON.parse(readFileSync(file, 'utf8')) as { people: Record<string, { handle: string; password: string }> }).people[who]!
const ROUTES = ['/', '/pay', '/save', '/holdings']

async function signIn(page: Page): Promise<void> {
  await page.goto(base + '/')
  await page.getByLabel('Email or handle').fill(acct.handle)
  await page.getByLabel('Password', { exact: true }).fill(acct.password)
  await page.getByRole('button', { name: 'Sign in with your password' }).click()
  await page.waitForURL((u) => !/sign|login/i.test(u.pathname), { timeout: 20_000 }).catch(() => undefined)
  await page.waitForTimeout(2500)
}
async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle').catch(() => undefined)
  await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]') && document.fonts.status === 'loaded', undefined, { timeout: 25_000 }).catch(() => undefined)
  await page.waitForTimeout(900)
}

interface Stop { name: string; section: string; col: 'L' | 'R' | 'W'; y: number; x: number }
async function tabWalk(page: Page, w: number): Promise<{ stops: Stop[]; breaks: string[] }> {
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); window.scrollTo(0, 0) })
  const stops: Stop[] = []
  for (let i = 0; i < 260; i++) {
    await page.keyboard.press('Tab')
    const s = await page.evaluate((vw) => {
      const e = document.activeElement as HTMLElement | null
      if (!e || e === document.body) return null
      if (e.closest('.topbar, .dock, nav.dock')) return { skip: true as const }
      const r = e.getBoundingClientRect()
      const card = e.closest('section, aside, article, [role="dialog"], form, header') as HTMLElement | null
      const h = card?.querySelector('h1, h2, h3')?.textContent?.trim().slice(0, 34) ?? card?.getAttribute('aria-label') ?? '(page)'
      const board = e.closest('.board, .hm-grid')
      const cx = r.left + r.width / 2
      const col: 'L' | 'R' | 'W' = board && vw >= 900 ? (card && card.getBoundingClientRect().width > vw * 0.6 ? 'W' : (card ? card.getBoundingClientRect().left : cx) < vw / 2 ? 'L' : 'R') : 'W'
      return { skip: false as const, name: `${e.tagName.toLowerCase()} ${(e.getAttribute('aria-label') ?? e.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 30)}`, section: h, col, y: Math.round(r.top + scrollY), x: Math.round(r.left) }
    }, w)
    if (s === null) break
    if (s.skip) continue
    stops.push(s)
  }
  const breaks: string[] = []
  let lastCol: 'L' | 'R' | 'W' | null = null
  const lastY: Record<string, number> = {}
  for (const s of stops) {
    if (s.col !== 'W' && lastCol === 'R' && s.col === 'L') breaks.push(`right column back to left: ${s.name} (${s.section})`)
    if (s.col !== 'W') { if (lastY[s.col] !== undefined && s.y < lastY[s.col]! - 24) breaks.push(`up in the ${s.col} column: ${s.name} (${s.section}) y ${s.y} after ${lastY[s.col]}`); lastY[s.col] = s.y }
    if (s.col !== 'W') lastCol = s.col
  }
  return { stops, breaks }
}
const sections = (stops: Stop[]): string[] => stops.reduce<string[]>((a, s) => (a[a.length - 1] === `${s.col}:${s.section}` ? a : [...a, `${s.col}:${s.section}`]), [])

async function measure(page: Page): Promise<{ small: string[]; inline: string[]; edges: string[] }> {
  return page.evaluate(() => {
    const vw = document.documentElement.clientWidth
    const small: string[] = [], inline: string[] = [], edges: string[] = []
    const vis = (e: Element) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 2 && r.height > 2 && cs.visibility !== 'hidden' && cs.display !== 'none' && !e.closest('.sr') }
    const label = (e: Element) => `${e.tagName.toLowerCase()}.${String(e.className).split(' ')[0]} "${((e.getAttribute('aria-label') ?? e.textContent) ?? '').trim().replace(/\s+/g, ' ').slice(0, 28)}"`
    for (const e of Array.from(document.querySelectorAll<HTMLElement>('main button, main a[href], main summary, main [role="button"], main [role="tab"], main input:not([type=hidden]), main select, main textarea, main [role="radio"], main [role="switch"]'))) {
      if (!vis(e)) continue
      if (e.matches('input[type=radio], input[type=checkbox]') && e.closest('label')) continue // the label is the target
      const r = e.getBoundingClientRect()
      if (r.height >= 24 && r.width >= 24) continue
      const p = e.closest('p, li, dd, small, span:not([class*=btn])')
      const sentence = e.tagName === 'A' && p && ((p.textContent ?? '').trim().length - (e.textContent ?? '').trim().length) > 24
      ;(sentence ? inline : small).push(`${label(e)} ${Math.round(r.width)}x${Math.round(r.height)}`)
    }
    for (const e of Array.from(document.querySelectorAll<HTMLElement>('main *, body > div *'))) {
      if (!vis(e) || e.closest('.table-scroll, .jump, [data-scroll], .seg, .subnav, svg, .dock, .topbar')) continue
      const hasText = Array.from(e.childNodes).some((n) => n.nodeType === 3 && (n.textContent ?? '').trim().length > 0)
      if (!hasText && !e.matches('button, a, input, select')) continue
      const r = e.getBoundingClientRect()
      if (r.right > vw + 1 || r.left < -1) { edges.push(`past the page: ${label(e)} left ${Math.round(r.left)} right ${Math.round(r.right)} of ${vw}`); continue }
      for (let a = e.parentElement; a && a !== document.body; a = a.parentElement) {
        const cs = getComputedStyle(a)
        if (/(hidden|clip)/.test(cs.overflowX)) { const ar = a.getBoundingClientRect(); if (r.right > ar.right + 1 || r.left < ar.left - 1) { edges.push(`clipped by ${label(a)}: ${label(e)} right ${Math.round(r.right)} of ${Math.round(ar.right)}`); break } }
        if (/(auto|scroll)/.test(cs.overflowX)) break
      }
      if (/(hidden|clip)/.test(getComputedStyle(e).overflowX) && e.scrollWidth > e.clientWidth + 2 && getComputedStyle(e).textOverflow !== 'ellipsis') edges.push(`own text cut: ${label(e)} scrollWidth ${e.scrollWidth} client ${e.clientWidth}`)
    }
    return { small: [...new Set(small)], inline: [...new Set(inline)], edges: [...new Set(edges)] }
  })
}

const browser = await chromium.launch({ channel: 'chrome', headless: true })
const out: Record<string, unknown> = {}
for (const w of [1440, 1024, 390, 360, 320]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: w < 600 ? 844 : 900 }, reducedMotion: 'reduce', locale: 'en-IN', timezoneId: 'Asia/Kolkata', colorScheme: 'dark' })
  const page = await ctx.newPage()
  await signIn(page)
  for (const route of ROUTES) {
    await page.goto(base + route); await settle(page)
    const rec: Record<string, unknown> = {}
    if (w === 1440 || w === 1024 || w === 390) { const t = await tabWalk(page, w); rec.order = sections(t.stops); rec.stops = t.stops.length; rec.orderBreaks = t.breaks }
    if (w <= 390) Object.assign(rec, await measure(page))
    out[`${w} ${route}`] = rec
    const r = rec as { orderBreaks?: string[]; small?: string[]; edges?: string[] }
    console.log(`${w} ${route}: stops ${rec.stops ?? '-'}; order breaks ${r.orderBreaks?.length ?? '-'}; under 24 px ${r.small?.length ?? '-'}; edges ${r.edges?.length ?? '-'}`)
  }
  await ctx.close()
}
mkdirSync(join(app, 'evidence', 'design', 'r15-ux-a'), { recursive: true })
writeFileSync(join(app, 'evidence', 'design', 'r15-ux-a', `walk-${who}.json`), JSON.stringify(out, null, 1))
await browser.close()
