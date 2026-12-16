/**
 * R17 K-UI (the owner, 16 Dec 00:05 IST: "misalignment ... text jargon"; the lead's four items from the H15 walks): each fix measured
 * by the boxes the browser draws, inside the example household, at 375, 768 and 1440 px, light and dark.
 *
 *   A1  Home: the figures of one row share a baseline ("Held for orders and payments on hold" takes two lines; its figure fell a line
 *       below its neighbours'), and a swatch stands beside the first line of its name
 *   A2  Grow: a live price sits on its row's baseline (its direction mark, an svg drawn as a block, broke the line: 8 px low at 1440 px)
 *   A3  Protect: the titles of one row of tiles start on one line, each icon beside its title's first line
 *   A4  Spend: the titles of one row of kinds ("Pay", "Bill") start on one line, each centred on its icon
 *   A5  a composer's quiet button ("Choose another kind") draws its words on the edge of the text around it, not 13 px inside it
 *   A6  Activity: the search bar's controls centred on one line (the Ledger and Records switch stood 4 px above the rest)
 *   K1  Ask: "What QED checked" is one plain line a figure: no internal record path, unit note or bookkeeping word
 *   K2  Ask: a timing answer QED wrote from the records has one writer (the lead's item 3)
 *   K3  Ask at 375 px: the empty reply box is as tall as its placeholder (the lead's item 1); a question at the box's limit says so (item 2)
 *   K4  Spend at 375 px: the refusal under "How much" stands above the pinned "This payment … Review" bar (the lead's item 4)
 *   J1  plain words where a visitor met a technical word: Grow's footnote ("on-chain") and the first page's line ("a chain on this QED installation")
 *   W1  no word left alone on a last line at 375 px: Home's "on its way" note and the judge's folds ("Certified clearing of an agent / economy")
 */
import { expect, type Page, test } from '../support/test.ts'
import { force } from '../support/stack.ts'

const WIDTHS = [375, 768, 1440] as const
const SCHEMES = ['light', 'dark'] as const
// at most three examples from one address at once and ten an hour (server/example-account.ts): the count is cleared, and each test
// ends its example as a visitor would
const allowExamples = (): void => { force("DELETE FROM rate_limits WHERE key >= 'example:' AND key < 'example;'") }
test.afterEach(async ({ page }) => {
  await page.evaluate(async () => {
    for (let i = 0; i < 30; i++) {
      const s = await (await fetch('/api/session', { headers: { 'x-qed-client': 'web' } })).json() as { example?: unknown; csrf?: string }
      if (!s.example || !s.csrf) return
      const r = await fetch('/api/auth/example/end', { method: 'POST', headers: { 'content-type': 'application/json', 'x-qed-client': 'web', 'x-qed-csrf': s.csrf }, body: '{}' })
      if (r.ok) return
      await new Promise((done) => setTimeout(done, 1000))
    }
  }).catch(() => undefined)
})
async function openExample(page: Page): Promise<void> {
  allowExamples()
  await page.goto('/')
  await page.getByRole('button', { name: 'Try QED with an example household' }).first().click()
  await expect(page.locator('[data-example="banner"]')).toBeVisible({ timeout: 30_000 })
  await page.locator('main h1').first().waitFor({ timeout: 15_000 })
}
async function at(page: Page, width: number, scheme: 'light' | 'dark', path: string | null, ready: string): Promise<void> {
  await page.setViewportSize({ width, height: width === 375 ? 812 : width === 768 ? 1024 : 900 })
  await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
  if (path !== null) await page.goto(path)
  await page.locator(ready).first().waitFor({ timeout: 30_000 })
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
}

/** Page-side helpers, installed once per page: an element's baseline (a zero-size mark set on its first text) and its first line's box. */
const HELPERS = `
window.__k = {
  firstText(el) { const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let n = w.nextNode(); while (n && !n.textContent.trim()) n = w.nextNode(); return n },
  baseline(el) { const n = this.firstText(el); if (!n) return NaN; const m = document.createElement('span'); m.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline'; n.parentNode.insertBefore(m, n); const y = m.getBoundingClientRect().top; m.remove(); return y },
  firstLine(el) { const n = this.firstText(el); if (!n) return null; const i = n.textContent.search(/\\S/); const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 1); const b = r.getClientRects()[0]; return b ? { top: b.top, bottom: b.bottom, mid: b.top + b.height / 2 } : null },
  textBox(el) { const n = this.firstText(el); const r = document.createRange(); r.selectNodeContents(n); const b = r.getBoundingClientRect(); return { left: b.left, right: b.right } },
  rows(els) { const rows = []; for (const el of els) { const t = Math.round(el.getBoundingClientRect().top); const row = rows.find((r) => Math.abs(r.top - t) <= 2); if (row) row.els.push(el); else rows.push({ top: t, els: [el] }) } return rows.filter((r) => r.els.length > 1).map((r) => r.els) },
}`
const install = (page: Page) => page.evaluate(HELPERS)
/** The helpers' shape, for the measures below (they run in the page). */
interface K { baseline(el: Element | null): number; firstLine(el: Element | null): { top: number; bottom: number; mid: number } | null; textBox(el: Element | null): { left: number; right: number }; rows(els: Element[]): Element[][] }
const spread = (xs: number[]) => Math.max(...xs) - Math.min(...xs)

test('A1: Home: the figures of one row share a baseline; a swatch stands beside its name\'s first line', async ({ page }) => {
  await openExample(page)
  for (const scheme of SCHEMES) for (const width of WIDTHS) {
    await at(page, width, scheme, '/', '.hm-figs')
    await install(page)
    const m = await page.evaluate(() => {
      const k = (window as unknown as { __k: K }).__k
      const items = [...document.querySelectorAll('.hm-figs > li:not(.go)')].filter((li) => li.querySelector(':scope > b'))
      const rows = (k.rows(items) as Element[][]).map((row) => row.map((li) => ({ name: (li.querySelector('.k')?.textContent ?? '').trim(), base: k.baseline(li.querySelector(':scope > b')) as number })))
      const swatches = [...document.querySelectorAll('.hm-figs .k .mbar-sw')].map((sw) => { const r = sw.getBoundingClientRect(); const line = k.firstLine(sw.parentElement) as { mid: number }; return { off: r.top + r.height / 2 - line.mid } })
      return { rows, swatches }
    })
    expect(m.rows.length, `${width} ${scheme}: rows of figures`).toBeGreaterThan(0)
    for (const row of m.rows) expect(spread(row.map((x) => x.base)), `${width} ${scheme}: ${row.map((x) => x.name).join(' | ')}`).toBeLessThanOrEqual(1)
    expect(m.swatches.length).toBe(2)
    for (const s of m.swatches) expect(Math.abs(s.off), `${width} ${scheme}: a swatch beside its name's first line`).toBeLessThanOrEqual(2)
  }
})

test('A2: Grow: a live price sits on its row\'s baseline', async ({ page }) => {
  await openExample(page)
  let measured = 0
  for (const scheme of SCHEMES) for (const width of WIDTHS) {
    await at(page, width, scheme, '/holdings', 'main h1')
    await page.locator('.gr-hold, .gr-cards').first().waitFor({ timeout: 30_000 })
    await install(page)
    const rows = await page.evaluate(() => {
      const k = (window as unknown as { __k: K }).__k
      return [...document.querySelectorAll('.gr-hold tbody tr')].filter((tr) => tr.querySelector('td.c-px .px-v') && (tr as HTMLElement).offsetParent).map((tr) => {
        const px = k.baseline(tr.querySelector('td.c-px .px-v')) as number
        const others = [...tr.querySelectorAll('td.num .gr-n:not(.gr-val)')].filter((n) => !n.closest('td.c-px') && n.textContent!.trim()).map((n) => k.baseline(n) as number)
        return { px, others }
      })
    })
    for (const r of rows) {
      measured++
      expect(r.others.length).toBeGreaterThan(0)
      // within 1.5 px: the fault was 8 px; with the example's six months of holdings one row differs by 1.09 px, under a device pixel
      for (const o of r.others) expect(Math.abs(r.px - o), `${width} ${scheme}: the price and the row's other figures on one baseline`).toBeLessThanOrEqual(1.5)
    }
  }
  expect(measured, 'the holdings table was drawn at one width at least').toBeGreaterThan(0)
})

test('A3: Protect: the titles of one row of tiles start on one line, each icon beside its title\'s first line', async ({ page }) => {
  await openExample(page)
  for (const scheme of SCHEMES) for (const width of WIDTHS) {
    await at(page, width, scheme, '/protect', '.pr-links a')
    await install(page)
    const m = await page.evaluate(() => {
      const k = (window as unknown as { __k: K }).__k
      const tiles = [...document.querySelectorAll('.pr-links li > a')]
      const rows = (k.rows(tiles) as Element[][]).map((row) => row.map((a) => (k.firstLine(a.querySelector('strong')) as { top: number }).top))
      const icons = tiles.map((a) => { const r = a.querySelector(':scope > svg:first-child')!.getBoundingClientRect(); return r.top + r.height / 2 - (k.firstLine(a.querySelector('strong')) as { mid: number }).mid })
      return { rows, icons }
    })
    for (const row of m.rows) expect(spread(row), `${width} ${scheme}: titles of one row`).toBeLessThanOrEqual(1)
    for (const d of m.icons) expect(Math.abs(d), `${width} ${scheme}: an icon beside its title's first line`).toBeLessThanOrEqual(2)
    if (width >= 768) expect(m.rows.length, `${width}: tiles side by side`).toBeGreaterThan(0)
  }
})

test('A4: Spend: the titles of one row of kinds start on one line, each centred on its icon', async ({ page }) => {
  await openExample(page)
  for (const scheme of SCHEMES) for (const width of WIDTHS) {
    await at(page, width, scheme, '/pay', '.pay-kinds > button')
    await install(page)
    const m = await page.evaluate(() => {
      const k = (window as unknown as { __k: K }).__k
      const kinds = [...document.querySelectorAll('.pay-kinds > button')]
      const rows = (k.rows(kinds) as Element[][]).map((row) => row.map((b) => (k.firstLine(b.querySelector('b')) as { top: number }).top))
      const icons = kinds.map((b) => { const r = b.querySelector(':scope > i')!.getBoundingClientRect(); return r.top + r.height / 2 - (k.firstLine(b.querySelector('b')) as { mid: number }).mid })
      return { rows, icons }
    })
    expect(m.rows.length, `${width}: kinds side by side`).toBeGreaterThan(0)
    for (const row of m.rows) expect(spread(row), `${width} ${scheme}: titles of one row of kinds`).toBeLessThanOrEqual(1)
    for (const d of m.icons) expect(Math.abs(d), `${width} ${scheme}: a title centred on its icon`).toBeLessThanOrEqual(2)
  }
})

test('A5: a composer\'s quiet button draws its words on the edge of the text around it', async ({ page }) => {
  await openExample(page)
  for (const scheme of SCHEMES) for (const width of WIDTHS) {
    await at(page, width, scheme, '/save/auto/new?kind=goal', '.page-head > .btn.quiet')
    await install(page)
    const m = await page.evaluate(() => {
      const k = (window as unknown as { __k: K }).__k
      const head = document.querySelector('.page-head')!, btn = head.querySelector(':scope > .btn.quiet')!
      const words = k.textBox(btn) as { left: number; right: number }, h1 = k.textBox(head.querySelector('h1')) as { left: number }
      const hb = head.getBoundingClientRect(), bb = btn.getBoundingClientRect()
      return { stacked: bb.left < hb.left + hb.width / 2, left: words.left - h1.left, right: hb.right - words.right }
    })
    // under the heading (a phone, a tablet): its words start where the heading's do; beside it (a computer): they end at the head's edge
    if (m.stacked) expect(Math.abs(m.left), `${width} ${scheme}: "Choose another kind" starts on the heading's edge`).toBeLessThanOrEqual(1)
    else expect(Math.abs(m.right), `${width} ${scheme}: "Choose another kind" ends on the head's edge`).toBeLessThanOrEqual(1)
  }
})

test('A6: Activity: the controls of the search bar are centred on one line', async ({ page }) => {
  await openExample(page)
  for (const scheme of SCHEMES) for (const width of WIDTHS) {
    await at(page, width, scheme, '/activity', '.ac-bar')
    const lines = await page.evaluate(() => {
      const kids = [...document.querySelector('.ac-bar')!.children].map((c) => ({ name: (c.textContent ?? '').trim().slice(0, 20) || c.className, r: c.getBoundingClientRect() })).filter((c) => c.r.width > 0 && c.r.height > 0)
      const out: { name: string; mid: number }[][] = []
      for (const c of kids) { const line = out.find((l) => l.some((x) => Math.abs(x.mid - (c.r.top + c.r.height / 2)) < c.r.height / 2)); const it = { name: c.name, mid: c.r.top + c.r.height / 2 }; if (line) line.push(it); else out.push([it]) }
      return out.filter((l) => l.length > 1)
    })
    if (width >= 768) expect(lines.length, `${width}: controls side by side`).toBeGreaterThan(0)
    for (const l of lines) expect(spread(l.map((x) => x.mid)), `${width} ${scheme}: ${l.map((x) => x.name).join(' | ')}`).toBeLessThanOrEqual(1)
  }
})

test('K1 to K3: Ask: one plain line a figure; one writer; the reply box shows its whole placeholder and says when a question is full', async ({ page }) => {
  await openExample(page)
  await at(page, 375, 'light', '/ask', 'main')
  await page.getByLabel('Your question').fill('Is now the right time to invest in the market?')
  await page.getByRole('button', { name: 'Ask', exact: true }).click()
  await page.waitForURL(/\/ask\?c=cnv_/, { timeout: 30_000 })
  const reply = page.locator('.ak-reply').first()
  const details = reply.locator('details.ak-checks')
  await details.waitFor({ timeout: 60_000 })
  // K2: QED wrote this answer from the records (the double's reply did not have the required shape): it is credited once, to QED
  await expect(reply.locator('.ak-by')).toHaveText('Written by QED from your records: the scripted test double\'s reply did not have the required shape')
  await expect(reply.getByText(/written by QED\./)).toHaveCount(0)
  // K1: each checked figure one plain line; nothing internal anywhere in the details
  for (const scheme of SCHEMES) for (const width of WIDTHS) {
    await at(page, width, scheme, null, 'details.ak-checks')
    if (!(await details.evaluate((d) => (d as HTMLDetailsElement).open))) await details.locator('> summary').click()
    const text = await details.innerText()
    expect(text).not.toMatch(/Record\b|whole units|Indian rupee\)|ledger|qedCalculations|position\.|cashFlow\.|instruments\[|rates\.|source:/)
    const lines = await details.locator('ul.ak-check-list').first().locator('li').allInnerTexts()
    expect(lines.length).toBeGreaterThan(3)
    for (const l of lines) expect(l).toMatch(/^[^\s:]+: (found|not found)/)
    // the example's own figures changed with its six months (round K, K-EXAMPLE): each line is pinned by its words, not by the amounts
    expect(lines.some((l) => /^₹[\d,.]+: found, what your card owes$/.test(l)), lines.join(' | ')).toBe(true)
    expect(lines.some((l) => /^₹[\d,.]+: found, QED's own calculation from your balances$/.test(l)), lines.join(' | ')).toBe(true)
  }
  // K3: at 375 px the empty reply box is as tall as its placeholder (a copy of the box, the placeholder typed into it, is the measure)
  await at(page, 375, 'light', null, '#ask-q')
  const fit = await page.locator('#ask-q').evaluate((t) => {
    const box = t as HTMLTextAreaElement
    const copy = box.cloneNode() as HTMLTextAreaElement
    copy.style.height = 'auto'; copy.style.width = `${box.getBoundingClientRect().width}px`; copy.style.position = 'absolute'; copy.style.visibility = 'hidden'
    box.parentElement!.appendChild(copy)
    copy.value = box.placeholder
    const need = copy.scrollHeight
    copy.remove()
    return { placeholder: box.placeholder, need, has: box.clientHeight }
  })
  expect(fit.placeholder).toMatch(/cancel/)
  expect(fit.need, 'the placeholder takes two lines at 375 px').toBeGreaterThan(60)
  expect(fit.has, 'the box shows the whole placeholder').toBeGreaterThanOrEqual(fit.need)
  // K3: a question at the box's limit says so by the box
  await expect(page.locator('#ask-q-full')).toHaveCount(0)
  await page.locator('#ask-q').fill('a'.repeat(2100))
  expect(await page.locator('#ask-q').inputValue()).toHaveLength(2000)
  await expect(page.locator('#ask-q-full')).toHaveText('A question holds up to 2,000 characters. This one has reached it: anything typed or pasted beyond that was not added.')
  await expect(page.locator('#ask-q')).toHaveAttribute('aria-describedby', 'ask-q-hint ask-q-full')
  await page.locator('#ask-q').fill('')
  await expect(page.locator('#ask-q-full')).toHaveCount(0)
})

test('K4: Spend at 375 px: the refusal under "How much" stands above the pinned "This payment … Review" bar', async ({ page }) => {
  await openExample(page)
  for (const scheme of SCHEMES) {
    await at(page, 375, scheme, '/pay', '.pay-kinds > button')
    await page.locator('label.pay-rcpt').first().click()
    const amount = page.getByLabel('How much')
    // the field just above the bar, as a person who has scrolled to it sees it, then an amount more than the bank has
    await amount.scrollIntoViewIfNeeded()
    const bar = page.locator('.pay-strip > a')
    await page.evaluate(() => { const f = document.querySelector('#pay-amount input')!.getBoundingClientRect(); const s = document.querySelector('.pay-strip > a')!.getBoundingClientRect(); window.scrollBy(0, f.bottom - (s.top - 8)) })
    await amount.fill('5000000')
    const err = page.locator('#pay-amount .pay-err')
    await expect(err).toBeVisible()
    await page.waitForTimeout(300)
    await expect(page.locator('.pay-strip')).toHaveAttribute('data-away', 'true')
    const e = (await err.boundingBox())!, b = (await bar.boundingBox())!
    expect(e.y + e.height, `${scheme}: the refusal's foot is above the bar's top`).toBeLessThanOrEqual(b.y)
    expect(e.y).toBeGreaterThanOrEqual(0)
    await amount.fill('')
  }
})

test('J1: plain words: Grow\'s footnote and the first page\'s line say "blockchain", not "on-chain" or "a chain on this QED installation"', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByText(/^Examples\. QED here uses paper money: paper balances, test tokens of no value on a blockchain this QED site runs itself, and /)).toBeVisible({ timeout: 30_000 })
  await openExample(page)
  await page.goto('/holdings')
  await expect(page.locator('.gr-elsewhere')).toHaveText('Your card, loans and deposits are on My accounts; the dollar reserve on the blockchain is under Invest regularly.')
})

/** The words on the last line of each element, when it takes more than one line (a word alone there is what W1 refuses). */
async function lastLines(page: Page, sel: string): Promise<{ text: string; words: number }[]> {
  return page.locator(sel).evaluateAll((els) => els.filter((el) => (el as HTMLElement).offsetParent).map((el) => {
    const range = document.createRange(), w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), tops: { word: string; top: number }[] = []
    for (let n = w.nextNode(); n; n = w.nextNode()) for (const m of n.textContent!.matchAll(/\S+/g)) { range.setStart(n, m.index!); range.setEnd(n, m.index! + m[0].length); const r = range.getClientRects()[0]; if (r) tops.push({ word: m[0], top: r.top }) }
    const last = Math.max(...tops.map((t) => t.top)), first = Math.min(...tops.map((t) => t.top))
    return { text: (el.textContent ?? '').trim(), words: last - first > 4 ? tops.filter((t) => t.top > last - 4).length : 99 }
  }))
}
test('W1: at 375 px no word is left alone on a last line: Home\'s "on its way" note and the judge\'s folds', async ({ page }) => {
  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
    await page.setViewportSize({ width: 375, height: 812 })
    await page.goto('/judge')
    await page.locator('main summary').first().waitFor({ timeout: 30_000 })
    const folds = (await lastLines(page, 'main summary')).filter((f) => f.text.split(/\s+/).length >= 3)
    expect(folds.length).toBeGreaterThan(3)
    for (const f of folds) expect(f.words, `${scheme}: "${f.text}"`).toBeGreaterThan(1)
  }
  await openExample(page)
  for (const scheme of SCHEMES) {
    await at(page, 375, scheme, '/', '.hm-figs')
    const notes = await lastLines(page, '.hm-figs .hm-fig-note')
    expect(notes.length).toBe(1)
    for (const n of notes) expect(n.words, `${scheme}: "${n.text}"`).toBeGreaterThan(1)
  }
})
