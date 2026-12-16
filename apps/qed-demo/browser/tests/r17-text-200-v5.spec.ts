/**
 * R17 FIX-V5 (M-1, M-2): the screens the delta walk found laid out wider than the screen with the text at 200% (Chrome's default
 * font size 32 px from the first paint), and Save's facts list, at 320 and 375 px, at 100% and 200% text:
 *   - M-1: Grow's Research and Automate tabs, the China and Hong Kong desk, Grow's idea page and the stress lab draw no line of text
 *     past the window or past the box it sits in (the Active and Draft stamps, sentences cut off), and the page does not scroll sideways;
 *   - M-2: every figure on Save (a currency code with its digits) is drawn whole on one line, inside its panel.
 * Only what is drawn counts (the method of r17-text-200.spec.ts). WCAG 2.2 1.4.4 (resize text) and 1.4.10 (reflow).
 * With QED_WRITE_EVIDENCE=1 one picture of Save's facts at 320 px, 200% text, dark, is kept under evidence/design/r17-visual-fixes/.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type Browser, expect, type Page, test } from '../support/test.ts'
import { extraPort, startExtraStack } from '../support/stack.ts'
import { evidenceDir } from '../support/evidence-dir.ts'
import { type Household, makeHousehold } from '../../scripts/lib/r17-sweep/household.ts'

const PORT = extraPort(4)
const EVIDENCE = evidenceDir(['design', 'r17-visual-fixes'])
type Home = 'HKD' | 'INR'
test.describe.configure({ mode: 'serial' })
let s: Awaited<ReturnType<typeof startExtraStack>>
let dir = ''
const hh = {} as Record<Home, Household>

test.beforeAll(async () => {
  test.setTimeout(600_000)
  dir = mkdtempSync(join(tmpdir(), 'qed-text200v5-'))
  const clockFile = join(dir, 'clock'); writeFileSync(clockFile, '0')
  s = await startExtraStack(PORT, { QED_PRESENTATION: '1', QED_TEST_CLOCK_FILE: clockFile, QED_TEST_CNHK_CALENDAR_OPEN: '1', QED_SESSION_IDLE_MINUTES: '720', QED_SESSION_MAX_MINUTES: '10080' })
  for (const c of ['HKD', 'INR'] as const) {
    hh[c] = await makeHousehold(s.base, PORT, c, 'seeded')
    expect(hh[c].opened, `${c} was not opened: ${JSON.stringify(hh[c].refusal)}`).toBe(true)
  }
})
test.afterAll(async () => { await s?.stop(); if (dir) rmSync(dir, { recursive: true, force: true }) })

async function open(browser: Browser, c: Home, big: boolean): Promise<Page> {
  const ctx = await browser.newContext({ deviceScaleFactor: 1, reducedMotion: 'reduce', colorScheme: 'dark' })
  const [name, ...v] = hh[c].cookie.split('=')
  await ctx.addCookies([{ name: name!, value: v.join('='), url: s.base }])
  const page = await ctx.newPage()
  page.setDefaultTimeout(20_000)
  if (big) { const cdp = await ctx.newCDPSession(page); await cdp.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 26 } }) }
  return page
}
const settle = async (page: Page): Promise<void> => { await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))); await page.waitForTimeout(150) }
async function visit(page: Page, path: string): Promise<void> {
  await page.goto(`${s.base}${path}`, { waitUntil: 'domcontentloaded' })
  await page.locator('h1').first().waitFor({ timeout: 30_000 })
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; try { localStorage.setItem('qed-theme', 'dark') } catch { /* private mode */ } })
  await expect.poll(() => page.evaluate(() => !document.querySelector('main .skel, main [aria-busy="true"]')), { timeout: 8_000 }).toBe(true).catch(() => undefined)
  await page.evaluate(async () => { for (let i = 0; i < 80; i++) { const y = scrollY; scrollBy(0, Math.max(300, innerHeight - 80)); await new Promise((r) => setTimeout(r, 40)); if (scrollY === y) break } scrollTo(0, 0) })
  await settle(page)
}

/** Lines of text drawn past the window or past their box, the page's sideways scroll, and figures of Save not drawn whole. */
const measure = (page: Page, figures: boolean): Promise<string[]> => page.evaluate((figs) => {
  const out: string[] = []
  const cs = (e: Element) => getComputedStyle(e)
  const path = (el: Element | null): string => { const p: string[] = []; for (let e = el; e && e !== document.body && p.length < 4; e = e.parentElement) p.unshift(e.tagName.toLowerCase() + (e.classList.length ? `.${[...e.classList].slice(0, 2).join('.')}` : '')); return p.join('>') }
  const hidden = (el: Element): boolean => {
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return true
    for (let e: Element | null = el; e && e !== document.body; e = e.parentElement) {
      if (e.matches('.sr, .sr-only, [aria-hidden="true"], svg, option, script, style, template')) return true
      const st = cs(e); if (st.clipPath === 'inset(50%)' || (st.position === 'absolute' && e.getBoundingClientRect().width <= 1)) return true
    }
    for (let d = el.closest('details:not([open])'); d; d = d.parentElement?.closest('details:not([open])') ?? null) { const sm = d.querySelector(':scope > summary'); if (!sm || !sm.contains(el)) return true }
    return false
  }
  const pinned = (el: Element): boolean => { for (let e: Element | null = el; e; e = e.parentElement) { const p = cs(e).position; if (p === 'fixed' || p === 'sticky') return true } return false }
  const inScroller = (el: Element): boolean => { for (let e = el.parentElement; e && e !== document.body; e = e.parentElement) { const st = cs(e); if (/(auto|scroll)/.test(st.overflowX) && e.scrollWidth > e.clientWidth + 1) return true } return false }
  const boxOf = (el: Element): Element | null => {
    for (let e: Element | null = el; e && e !== document.body; e = e.parentElement) {
      const st = cs(e)
      if ((parseFloat(st.borderRightWidth) > 0 && st.borderRightStyle !== 'none') || (st.backgroundColor !== 'rgba(0, 0, 0, 0)' && st.backgroundColor !== 'transparent') || st.backgroundImage !== 'none') return e
    }
    return null
  }
  const W = document.documentElement.clientWidth
  if (document.documentElement.scrollWidth > W + 1) out.push(`the page scrolls sideways: ${document.documentElement.scrollWidth} px of ${W}`)
  const walker = document.createTreeWalker(document.querySelector('main') ?? document.body, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const p = n.parentElement
    if (!p || !(n.textContent ?? '').trim() || hidden(p) || pinned(p) || inScroller(p)) continue
    const rg = document.createRange(); rg.selectNodeContents(n)
    for (const r of rg.getClientRects()) {
      if (r.width < 2 || r.height < 4) continue
      const t = (n.textContent ?? '').trim().slice(0, 50)
      const past = Math.max(r.right - W, -r.left)
      if (past > 1) { out.push(`"${t}" runs ${Math.round(past)} px past the window (${path(p)})`); break }
      const box = boxOf(p)
      if (box) { const b = box.getBoundingClientRect(), over = Math.max(r.right - b.right, b.left - r.left); if (over > 1) { out.push(`"${t}" runs ${Math.round(over)} px past its box (${path(p)} in ${path(box)})`); break } }
    }
  }
  if (figs) {
    const re = /[−-]?(?:₹|HK\$|US\$|\$|(?:HKD|USD|INR)\s)[−-]?\d[\d,]*(?:\.\d+)?/g
    const tw = document.createTreeWalker(document.querySelector('main') ?? document.body, NodeFilter.SHOW_TEXT)
    for (let n = tw.nextNode(); n; n = tw.nextNode()) {
      const p = n.parentElement
      if (!p || hidden(p) || pinned(p)) continue
      for (const m of (n.textContent ?? '').matchAll(re)) {
        const r2 = document.createRange(); r2.setStart(n, m.index!); r2.setEnd(n, m.index! + m[0].length)
        const ys: number[] = []; let left = 1e9, right = -1e9
        for (const q of r2.getClientRects()) { if (q.width < 0.5) continue; if (!ys.some((y) => Math.abs(y - q.top) < 4)) ys.push(q.top); left = Math.min(left, q.left); right = Math.max(right, q.right) }
        if (ys.length > 1) out.push(`the figure "${m[0]}" is broken over ${ys.length} lines (${path(p)})`)
        const panel = p.closest('.sv-auto, .panel, section')
        if (panel && !inScroller(p)) { const b = panel.getBoundingClientRect(); if (right > b.right + 1 || left < b.left - 1) out.push(`the figure "${m[0]}" runs outside its panel (${path(p)})`) }
      }
    }
  }
  return out
}, figures)

const GROW = ['/holdings?tab=research', '/holdings?tab=automate', '/holdings?market=china-hk', '/holdings/idea', '/holdings/lab/stress']
test('Grow, the China and Hong Kong desk and Save at 320 and 375 px, 100% and 200% text', async ({ browser }) => {
  test.setTimeout(900_000)
  const found: string[] = []
  for (const c of ['INR', 'HKD'] as const) for (const big of [false, true]) {
    const page = await open(browser, c, big)
    for (const w of [320, 375]) {
      await page.setViewportSize({ width: w, height: 700 })
      const tag = `${c} ${w} px ${big ? '200%' : '100%'} text`
      for (const path of c === 'INR' ? GROW : []) { await visit(page, path); for (const f of [...new Set(await measure(page, false))].slice(0, 8)) found.push(`${tag} ${path}: ${f}`) }
      await visit(page, '/save')
      for (const f of [...new Set(await measure(page, true))].slice(0, 8)) found.push(`${tag} /save: ${f}`)
      if (c === 'HKD' && big && w === 320) {
        const facts = page.locator('.sv-auto').first()
        if (await facts.count()) {
          await facts.scrollIntoViewIfNeeded(); await settle(page)
          mkdirSync(EVIDENCE, { recursive: true })
          await page.screenshot({ path: join(EVIDENCE, 'V5-M2-320-text200-dark.png'), animations: 'disabled' })
        }
      }
    }
    await page.context().close()
  }
  expect(found, found.join('\n')).toEqual([])
})
