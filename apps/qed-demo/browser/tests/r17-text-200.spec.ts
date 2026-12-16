/**
 * R17 FIX-V4a (W1): the money screens with the browser's text at 200% (Chrome's own default font size set to 32 px from the first
 * paint, the method of the R13 audit and of the 7.7.3 walk), at 375 and 1280 px, in a Hong Kong dollar and a rupee household that
 * the R17 sweep seeds (scripts/lib/r17-sweep/household.ts). On every screen the walk listed, after scrolling it to its end:
 *   - no text is drawn over other text (the walk: Accounts' "−HKD 127,950.00" over "Net worth"; the Statement's "HKD 67,000.00"
 *     over "HKD 419.00");
 *   - no line of text runs more than 1 px past the box it is drawn in (a bordered or filled ancestor), and none past the window
 *     (Spend's summary ran 24 px past the edge);
 *   - a figure in a row of figures is drawn on one line, whole.
 * Only what is drawn counts: text a closed fold, a clamp, a scroller or a visually hidden table head does not show is left out, so
 * the checks see what a person sees. WCAG 2.2 1.4.4 (resize text) and 1.4.10 (reflow). src/styles/text-200.r17-fix-v4a.test.ts
 * reads the rules from the stylesheets.
 *
 * With QED_WRITE_EVIDENCE=1 (else browser/results/shots) one picture of the fixed state is kept: Accounts' figures at 375 px, dark,
 * text at 200%, under evidence/design/r17-visual-fixes/. With QED_SHOTS=<folder>, every screen at both widths, for a person to read.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type Browser, expect, type Page, test } from '../support/test.ts'
import { extraPort, startExtraStack } from '../support/stack.ts'
import { evidenceDir } from '../support/evidence-dir.ts'
import { type Household, makeHousehold } from '../../scripts/lib/r17-sweep/household.ts'

const PORT = extraPort(314)
const EVIDENCE = evidenceDir(['design', 'r17-visual-fixes'])
const SHOTS = process.env.QED_SHOTS ?? ''
/** The money screens of the walk (7.7.3), in its order. */
const SCREENS = ['/', '/accounts', '/pay', '/save', '/holdings?tab=portfolio', '/holdings?tab=trade', '/earn', '/protect', '/instructions', '/safeguards', '/security', '/activity', '/passbook', '/ask', '/workspace', '/more', '/readiness']
const WIDTHS = [375, 1280] as const
type Home = 'HKD' | 'INR'
test.describe.configure({ mode: 'serial' })
let s: Awaited<ReturnType<typeof startExtraStack>>
let dir = ''
const hh = {} as Record<Home, Household>

test.beforeAll(async () => {
  test.setTimeout(600_000)
  dir = mkdtempSync(join(tmpdir(), 'qed-text200-'))
  const clockFile = join(dir, 'clock'); writeFileSync(clockFile, '0')
  s = await startExtraStack(PORT, { QED_PRESENTATION: '1', QED_TEST_CLOCK_FILE: clockFile, QED_TEST_CNHK_CALENDAR_OPEN: '1', QED_SESSION_IDLE_MINUTES: '720', QED_SESSION_MAX_MINUTES: '10080' })
  for (const c of ['HKD', 'INR'] as const) {
    hh[c] = await makeHousehold(s.base, PORT, c, 'seeded')
    expect(hh[c].opened, `${c} was not opened: ${JSON.stringify(hh[c].refusal)}`).toBe(true)
  }
})
test.afterAll(async () => { await s?.stop(); if (dir) rmSync(dir, { recursive: true, force: true }) })

/** A page for the household, dark, reduced motion, with the browser's text at 200% (default font 32 px, fixed 26 px), or at
 * the default size given (16 px is the browser's own; 24 px is Chrome's "Very large"). */
async function open(browser: Browser, c: Home, text = 32): Promise<Page> {
  const ctx = await browser.newContext({ deviceScaleFactor: 1, reducedMotion: 'reduce', colorScheme: 'dark' })
  const [name, ...v] = hh[c].cookie.split('=')
  await ctx.addCookies([{ name: name!, value: v.join('='), url: s.base }])
  const page = await ctx.newPage()
  page.setDefaultTimeout(20_000)
  const cdp = await ctx.newCDPSession(page)
  await cdp.send('Page.setFontSizes', { fontSizes: { standard: text, fixed: Math.round((text * 13) / 16) } })
  return page
}
const settle = async (page: Page): Promise<void> => { await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))); await page.waitForTimeout(120) }
/** Open a screen and wait until what it loads has arrived; scroll it to its end and back, so every part is drawn. */
async function visit(page: Page, path: string): Promise<void> {
  await page.goto(`${s.base}${path}`, { waitUntil: 'domcontentloaded' })
  await page.locator('h1').first().waitFor({ timeout: 30_000 })
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; try { localStorage.setItem('qed-theme', 'dark') } catch { /* private mode */ } })
  const loaded = (): Promise<boolean> => page.evaluate(() => !document.querySelector('main .skel, main [aria-busy="true"]'))
  await expect.poll(loaded, { timeout: 6_000 }).toBe(true).catch(() => { read.push(`  ${path}: still loading after 6 s`) })
  await page.evaluate(async () => {
    for (let i = 0; i < 80; i++) { const y = scrollY; scrollBy(0, Math.max(300, innerHeight - 80)); await new Promise((r) => setTimeout(r, 40)); if (scrollY === y) break }
    scrollTo(0, 0)
  })
  await expect.poll(loaded, { timeout: 3_000 }).toBe(true).catch(() => undefined)
  await settle(page)
}

interface Fault { kind: 'over' | 'past box' | 'past window' | 'broken' | 'cut'; text: string; other?: string; at: string; px: number }
/** What is drawn wrongly on the page as it stands (see the head of this file). */
const measure = (page: Page): Promise<Fault[]> => page.evaluate(() => {
  const out: { kind: 'over' | 'past box' | 'past window' | 'broken' | 'cut'; text: string; other?: string; at: string; px: number }[] = []
  const path = (el: Element | null): string => { const p: string[] = []; for (let e = el; e && e !== document.body && p.length < 4; e = e.parentElement) p.unshift(e.tagName.toLowerCase() + (e.classList.length ? `.${[...e.classList].slice(0, 2).join('.')}` : '')); return p.join('>') }
  const cs = (e: Element) => getComputedStyle(e)
  /** Not drawn: hidden, in a fold that is closed (only its own summary shows), or visually hidden for a screen reader. */
  const hidden = (el: Element): boolean => {
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return true
    for (let e: Element | null = el; e && e !== document.body; e = e.parentElement) {
      if (e.matches('.sr, .sr-only, [aria-hidden="true"], svg, option, script, style, template')) return true
      const st = cs(e)
      if (st.clipPath === 'inset(50%)' || (st.position === 'absolute' && e.getBoundingClientRect().width <= 1)) return true
    }
    for (let d = el.closest('details:not([open])'); d; d = d.parentElement?.closest('details:not([open])') ?? null) {
      const sm = d.querySelector(':scope > summary')
      if (!sm || !sm.contains(el)) return true
    }
    return false
  }
  const pinned = (el: Element): boolean => { for (let e: Element | null = el; e; e = e.parentElement) { const p = cs(e).position; if (p === 'fixed' || p === 'sticky') return true } return false }
  const inScroller = (el: Element): boolean => { for (let e = el.parentElement; e && e !== document.body; e = e.parentElement) { const st = cs(e); if (/(auto|scroll)/.test(st.overflowX) && e.scrollWidth > e.clientWidth + 1) return true } return false }
  /** The part of a line that is drawn: cut by each ancestor (below the body) that clips what overflows it. */
  const drawn = (el: Element, r: DOMRect): { left: number; right: number; top: number; bottom: number } | null => {
    let { left, right, top, bottom } = r
    for (let e: Element | null = el; e && e !== document.body; e = e.parentElement) {
      const st = cs(e), x = st.overflowX !== 'visible', y = st.overflowY !== 'visible'
      if (!x && !y) continue
      const b = e.getBoundingClientRect()
      if (x) { left = Math.max(left, b.left); right = Math.min(right, b.right) }
      if (y) { top = Math.max(top, b.top); bottom = Math.min(bottom, b.bottom) }
    }
    return right - left > 1 && bottom - top > 1 ? { left, right, top, bottom } : null
  }
  /** The box a line is drawn in: the nearest ancestor with a border or a fill. */
  const boxOf = (el: Element): Element | null => {
    for (let e: Element | null = el; e && e !== document.body; e = e.parentElement) {
      const st = cs(e)
      if ((parseFloat(st.borderRightWidth) > 0 && st.borderRightStyle !== 'none') || (st.backgroundColor !== 'rgba(0, 0, 0, 0)' && st.backgroundColor !== 'transparent') || st.backgroundImage !== 'none') return e
    }
    return null
  }
  const lines: { n: Node; p: Element; left: number; right: number; top: number; bottom: number }[] = []
  const walker = document.createTreeWalker(document.querySelector('main') ?? document.body, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n && lines.length < 12_000; n = walker.nextNode()) {
    const p = n.parentElement
    if (!p || !(n.textContent ?? '').trim() || hidden(p) || pinned(p)) continue
    const rg = document.createRange(); rg.selectNodeContents(n)
    for (const r of rg.getClientRects()) {
      if (r.width < 2 || r.height < 4) continue
      const d = drawn(p, r)
      if (d) lines.push({ n, p, ...d })
    }
  }
  // text over text
  const byTop = [...lines].sort((a, b) => a.top - b.top)
  for (let i = 0; i < byTop.length; i++) for (let j = i + 1; j < byTop.length && byTop[j]!.top < byTop[i]!.bottom; j++) {
    const a = byTop[i]!, b = byTop[j]!
    if (a.n === b.n || a.p.contains(b.p) || b.p.contains(a.p)) continue
    const ix = Math.min(a.right, b.right) - Math.max(a.left, b.left), iy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
    if (ix > 2 && iy > Math.min(a.bottom - a.top, b.bottom - b.top) * 0.35) out.push({ kind: 'over', text: (a.n.textContent ?? '').trim().slice(0, 50), other: (b.n.textContent ?? '').trim().slice(0, 50), at: path(a.p), px: Math.round(ix) })
  }
  // past its box, past the window
  for (const ln of lines) {
    if (inScroller(ln.p)) continue
    const t = (ln.n.textContent ?? '').trim().slice(0, 50)
    const past = Math.max(ln.right - document.documentElement.clientWidth, -ln.left)
    if (past > 1) { out.push({ kind: 'past window', text: t, at: path(ln.p), px: Math.round(past) }); continue }
    const box = boxOf(ln.p)
    if (!box) continue
    const b = box.getBoundingClientRect(), over = Math.max(ln.right - b.right, b.left - ln.left)
    if (over > 1) out.push({ kind: 'past box', text: t, other: path(box), at: path(ln.p), px: Math.round(over) })
  }
  // a figure of a row of figures on more than one line
  const FIGS = '.acc-sum dd, .acc-val, .ps-amount, .ps-lines dd, .sv-stats dd, .sv-held-list dd, .rv-term .v, .hm-figs b, .hm-row .val, .pr-st-v, .pr-il-figs .v, .pr-sg-level-v, .ac-e-amt, .er-glance-t .v, .er-ms-amt, .pay-bill-list .amt, .gr-lead'
  for (const el of document.querySelectorAll(FIGS)) {
    if (hidden(el)) continue
    const rg = document.createRange(); rg.selectNodeContents(el)
    const tops: number[] = []
    for (const r of rg.getClientRects()) if (r.width > 0.5 && r.height > 0.5 && !tops.some((y) => Math.abs(y - r.top) < 4)) tops.push(r.top)
    // a figure and the small words of its own line (a unit, "your floor") may stand on two lines; the figure itself may not
    if (tops.length < 2) continue
    const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let n = tw.nextNode(); n; n = tw.nextNode()) {
      // a sum: a sign, a currency (a symbol, or a code and a space: \s takes the no-break space too) and its digits
      const fig = /[−-]?(?:₹|HK\$|US\$|\$|(?:HKD|USD|INR)\s)[−-]?\d[\d,]*(?:\.\d+)?/.exec(n.textContent ?? '')
      if (!fig) continue
      const r2 = document.createRange(); r2.setStart(n, fig.index); r2.setEnd(n, fig.index + fig[0].length)
      const ys: number[] = []
      for (const q of r2.getClientRects()) if (q.width > 0.5 && !ys.some((y) => Math.abs(y - q.top) < 4)) ys.push(q.top)
      if (ys.length > 1) out.push({ kind: 'broken', text: fig[0], at: path(el), px: ys.length })
    }
  }
  // a figure cut by its box (an ellipsis or a clip) is a figure not read whole
  for (const el of document.querySelectorAll('main *')) {
    if (!/\d/.test(el.textContent ?? '') || el.children.length > 3 || hidden(el) || pinned(el)) continue
    const st = cs(el)
    if ((st.overflowX === 'hidden' || st.overflowX === 'clip') && el.scrollWidth > el.clientWidth + 1 && /[\d]{1,3}[,.]\d/.test(el.textContent ?? '')) out.push({ kind: 'cut', text: (el.textContent ?? '').trim().slice(0, 50), at: path(el), px: el.scrollWidth - el.clientWidth })
  }
  return out
})

let found: string[] = []
let read: string[] = []
test.beforeEach(() => { found = []; read = [] })
test.afterEach(async ({}, info) => { await info.attach('what was read', { body: read.join('\n'), contentType: 'text/plain' }); console.log(read.join('\n')) })

async function walk(browser: Browser, c: Home): Promise<void> {
  const page = await open(browser, c)
  for (const w of WIDTHS) {
    await page.setViewportSize({ width: w, height: w === 375 ? 667 : 900 })
    for (const path of SCREENS) {
      await visit(page, path)
      const seen = new Set<string>()
      const faults = (await measure(page)).filter((f) => { const k = `${f.kind}|${f.text}|${f.other ?? ''}`; if (seen.has(k)) return false; seen.add(k); return true })
      read.push(`${c} ${w} px ${path}: ${faults.length ? `${faults.length} faults` : 'nothing drawn over, past its box or the window, or broken'}`)
      for (const f of faults.slice(0, 12)) found.push(`${c} ${w} px ${path}: ${f.kind === 'over' ? `"${f.text}" is drawn over "${f.other}" (${f.px} px, ${f.at})` : f.kind === 'broken' ? `the figure "${f.text}" is broken over ${f.px} lines (${f.at})` : f.kind === 'cut' ? `"${f.text}" is cut by its box (${f.px} px, ${f.at})` : `"${f.text}" runs ${f.px} px ${f.kind} (${f.at}${f.other ? ` in ${f.other}` : ''})`}`)
      if (faults.length > 12) found.push(`${c} ${w} px ${path}: and ${faults.length - 12} more`)
      if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: join(SHOTS, `${c}-${w}-${path.replace(/[^a-z]+/g, '_').replace(/^_|_$/g, '') || 'home'}-text200-dark.jpg`), type: 'jpeg', quality: 70, fullPage: true, animations: 'disabled' }) }
      // the one picture kept: Accounts' three figures at 375 px with the text at 200% ("−HKD 127,950.00" had been drawn over "Net worth")
      if (c === 'HKD' && w === 375 && path === '/accounts') {
        await page.locator('dl.acc-sum').evaluate((el) => { const r = el.getBoundingClientRect(); window.scrollTo(0, window.scrollY + r.top - 90) })
        await settle(page)
        mkdirSync(EVIDENCE, { recursive: true })
        await page.screenshot({ path: join(EVIDENCE, 'W1-375-text200-dark.png'), animations: 'disabled' })
      }
    }
  }
  await page.context().close()
}

// one test for both households, so a fault in the first does not leave the second unread
test('every money screen at 375 and 1280 px with the text at 200%, in a Hong Kong dollar and a rupee household', async ({ browser }) => {
  test.setTimeout(900_000)
  await walk(browser, 'HKD')
  await walk(browser, 'INR')
  expect(found, found.join('\n')).toEqual([])
})

/** The words of the elements `sel` finds that the browser draws on more than one line (a word broken inside). */
const brokenWords = (page: Page, sel: string): Promise<string[]> => page.evaluate((q) => {
  const out: string[] = []
  for (const el of document.querySelectorAll(q)) {
    const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let n = tw.nextNode(); n; n = tw.nextNode()) {
      for (const m of (n.textContent ?? '').matchAll(/\S+/g)) {
        const r = document.createRange(); r.setStart(n, m.index ?? 0); r.setEnd(n, (m.index ?? 0) + m[0].length)
        const tops: number[] = []
        for (const b of r.getClientRects()) if (b.width > 0.5 && !tops.some((y) => Math.abs(y - b.top) < 4)) tops.push(b.top)
        if (tops.length > 1) out.push(m[0])
      }
    }
  }
  return out
}, sel)

// H-TEXT200, round I (15 Dec): Grow's holdings where the page stops growing (it is 1,320 px at most) and the text does not:
// 1,920 px with Chrome's "Very large" text (24 px) and with 200%, and 2,560 px with 200%. The table is drawn only where its
// panel holds it; elsewhere the holdings are cards, which say what the table says (the day's change, the share of the
// total, a simulated price), with each holding's name in whole words. The rupee household's fund is bought as the stack
// starts and is allotted at once before the fund's cut-off (India time); after it, the fund waits for the next NAV day and
// there is nothing to lay out, which the first check says.
test('Grow\'s holdings at 1,920 and 2,560 px with large text: the table only where its panel holds it, the cards saying what it says', async ({ browser }) => {
  test.setTimeout(600_000)
  const at = '/holdings?tab=portfolio'
  // what the table says, at 1,440 px with the browser's own text size
  const base = await open(browser, 'INR', 16)
  await base.setViewportSize({ width: 1440, height: 900 })
  await visit(base, at)
  const row = base.locator('tr.gr-h-row').first()
  await expect(row, 'the rupee household holds its fund (run before the fund\'s cut-off, India time)').toBeVisible()
  const said = {
    name: (await row.locator('.gr-h-name').innerText()).replace(/:\s*details and actions$/, '').trim(),
    today: (await row.locator('td.c-worst').innerText()).trim(),
    share: (await row.locator('td.c-val .sub').innerText()).trim(),
    simulated: (await row.locator('td.c-px .stamp').count()) > 0,
  }
  read.push(`the table at 1440 px, 16 px text: ${JSON.stringify(said)}`)
  await base.context().close()
  // 1,100 px with the default text is where the table has always begun: it still does
  for (const [w, text, table] of [[1100, 16, true], [1920, 16, true], [1920, 24, false], [1920, 32, false], [2560, 32, false], [1280, 32, false], [375, 32, false]] as const) {
    const where = `${w} px, ${text} px text`
    const page = await open(browser, 'INR', text)
    await page.setViewportSize({ width: w, height: 900 })
    await visit(page, at)
    const drawn = (await page.locator('table.gr-hold').count()) > 0
    const room = await page.locator('section.gr-hold-panel').evaluate((el) => { const st = getComputedStyle(el); return (el.clientWidth - parseFloat(st.paddingLeft) - parseFloat(st.paddingRight)) / parseFloat(getComputedStyle(document.documentElement).fontSize) })
    if (drawn !== table) found.push(`${where}: the holdings are ${drawn ? 'a table' : 'cards'}, expected ${table ? 'a table' : 'cards'}`)
    if (drawn) {
      // the Could-fall line (its bar and its share) inside its own cell: at the default text it needed about 162 px in a
      // 144 px cell, ran out of the cell's left and stood 3 px from the Today figure
      const out = await page.locator('table.gr-hold td.c-lim .gr-lim-line').evaluateAll((ls) => ls.map((l) => {
        const td = l.closest('td')!, st = getComputedStyle(td), c = td.getBoundingClientRect()
        const parts = [...l.children].map((ch) => ch.getBoundingClientRect())
        return Math.max(c.left + parseFloat(st.paddingLeft) - Math.min(...parts.map((r) => r.left)), Math.max(...parts.map((r) => r.right)) - (c.right - parseFloat(st.paddingRight)))
      }))
      const worst = Math.max(0, ...out)
      if (worst > 1) found.push(`${where}: the Could-fall line runs ${Math.round(worst)} px out of its cell`)
    } else {
      const card = page.locator('li.gr-card').filter({ hasText: said.name })
      await card.locator('details.gr-card-more > summary').click()
      await settle(page)
      const facts = card.locator('dl.gr-card-facts')
      const today = facts.locator(':scope > div').filter({ has: page.locator('dt', { hasText: /^Today$/ }) }).locator('dd')
      if ((await today.count()) !== 1) found.push(`${where}: the card has no Today line (the table says "${said.today}")`)
      else if ((await today.innerText()).trim() !== said.today) found.push(`${where}: the card's Today says "${(await today.innerText()).trim()}", the table "${said.today}"`)
      if (!(await card.innerText()).includes(`${said.share} of what you hold`)) found.push(`${where}: the card does not say its share of what is held, which the table gives as ${said.share}`)
      if (said.simulated && (await facts.locator('.stamp', { hasText: 'Simulated' }).count()) === 0) found.push(`${where}: the card's price is not marked Simulated, as the table's is`)
      for (const word of await brokenWords(page, 'li.gr-card .gr-card-name')) found.push(`${where}: the name's word "${word}" is broken over two lines`)
      // the limit's words ("illustrative, not calibrated") on two lines: the lines of one text, drawn over each other (the walk's
      // check skips a text over itself), when the button's line height stayed at 16 px while its text grew to 26 px
      const overlap = await card.locator('.gr-limit-words .basis').evaluate((el) => {
        const r = document.createRange(); r.selectNodeContents(el)
        const rows = [...r.getClientRects()].filter((q) => q.width > 0.5).sort((a, b) => a.top - b.top)
        let worst = 0
        for (let i = 1; i < rows.length; i++) if (rows[i]!.top - rows[i - 1]!.top > 2) worst = Math.max(worst, (rows[i - 1]!.bottom - rows[i]!.top) / rows[i]!.height)
        return worst
      })
      if (overlap > 0.25) found.push(`${where}: the limit's words are drawn over their own next line (${Math.round(overlap * 100)}% of a line)`)
    }
    const seen = new Set<string>()
    const faults = (await measure(page)).filter((f) => { const k = `${f.kind}|${f.text}|${f.other ?? ''}`; if (seen.has(k)) return false; seen.add(k); return true })
    read.push(`${where} ${at}: ${drawn ? 'table' : 'cards, one opened'} (the panel holds ${room.toFixed(2)} rem); ${faults.length ? `${faults.length} faults` : 'nothing drawn over, past its box or the window, or broken'}`)
    for (const f of faults.slice(0, 12)) found.push(`${where}: ${f.kind === 'over' ? `"${f.text}" is drawn over "${f.other}" (${f.px} px, ${f.at})` : f.kind === 'broken' ? `the figure "${f.text}" is broken over ${f.px} lines (${f.at})` : `"${f.text}" runs ${f.px} px ${f.kind}${f.other ? ` (${f.other})` : ''} (${f.at})`}`)
    await page.context().close()
  }
  // for a person to read (QED_SHOTS): the holdings panel at 375, 768 and 1,440 px, light and dark, at the default text and at
  // 200%, with the first holding opened
  if (SHOTS) {
    mkdirSync(SHOTS, { recursive: true })
    for (const w of [375, 768, 1440]) for (const text of [16, 32]) for (const theme of ['light', 'dark'] as const) {
      const page = await open(browser, 'INR', text)
      await page.setViewportSize({ width: w, height: 900 })
      await visit(page, at)
      await page.evaluate((t) => { document.documentElement.dataset.theme = t; try { localStorage.setItem('qed-theme', t) } catch { /* private mode */ } }, theme)
      const panel = page.locator('section.gr-hold-panel')
      if (await panel.locator('table.gr-hold').count()) await panel.locator('.gr-h-toggle').first().click()
      else await panel.locator('details.gr-card-more > summary').first().click()
      await settle(page)
      await panel.screenshot({ path: join(SHOTS, `INR-${w}-${text}px-holdings-${theme}.png`), animations: 'disabled' })
      await page.context().close()
    }
  }
  expect(found, found.join('\n')).toEqual([])
})
