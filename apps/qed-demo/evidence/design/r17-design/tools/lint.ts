// R17 design lane: measured checks of rendered pages on the lane's own seeded stack, for the light-theme and width pass (item 5).
// It opens pages and reads them; the focus check presses Tab only. Every finding is a candidate for a person to look at: the tool
// cannot judge a design, it finds what to look at.
//
//   QED_WALK_BASE=… QED_DEMO_ACCOUNTS=… node evidence/design/r17-design/tools/lint.ts <out.jsonl> <account|signed-out> <route> [<route> …]
//   WIDTHS=1440,768,375,320   THEMES=dark,light   CHECKS=layout,contrast,boundary,focus (default layout)
//
// layout    sideways overflow (browser/support/overflow.ts); text that spills out of its own box (the box is narrower than its words:
//           it is drawn over its neighbour); content cut off by a box that clips; cards in one row whose top edges or heights differ;
//           a last row with one card left alone; a card far taller than what is in it; targets under 24 by 24 CSS px that are not a
//           link in a sentence and have another target within 24 px (WCAG 2.2, 2.5.8)
// contrast  text over the pixels really behind it (the method of scripts/glass-contrast.ts: text hidden, the window photographed,
//           the text's colour composited over each background pixel): 4.5:1, or 3:1 at 24 px and at 18.66 px bold
// boundary  the edge of every field, select, checkbox and radio against what surrounds it, from pixels: 3:1 (WCAG 1.4.11)
// focus     Tab through the page: every stop must draw a ring whose pixels differ from the unfocused picture by 3:1 or more
//           (WCAG 2.4.7; a ring that vanishes on a light surface is found here); also stops the keyboard cannot see (hidden under a bar)
import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { chromium, type Page } from '@playwright/test'
const { enter, WALK_BASE } = await import('../../../../browser/support/r15.ts')
const { overflowCulprits } = await import('../../../../browser/support/overflow.ts')

const [out, account, ...routes] = process.argv.slice(2)
if (!out || !account || !routes.length) { console.error('usage: lint.ts <out.jsonl> <account|signed-out> <route> …'); process.exit(2) }
const widths = (process.env.WIDTHS ?? '1440,768,375,320').split(',').map(Number)
const themes = (process.env.THEMES ?? 'dark').split(',')
const checks = new Set((process.env.CHECKS ?? 'layout').split(','))
const maxStops = Number(process.env.MAX_STOPS ?? 140)
// 4.5:1 is the rule (WCAG 1.4.3). A higher figure is for checking the tool itself: asked for 7:1, it must report the page's quieter text
const MIN_TEXT = Number(process.env.MIN_TEXT ?? 4.5)
mkdirSync(dirname(out), { recursive: true })
const heightOf = (w: number): number => (w < 600 ? 844 : 900)

interface Finding { check: string; what: string; where: string; text?: string; n?: number }

// A style laid over the page for one picture, then taken away. The page's Content-Security-Policy refuses a <style> a script
// adds (page.addStyleTag); a constructed stylesheet is CSSOM, not an inline style, so it is allowed.
async function addCss(page: Page, css: string): Promise<() => Promise<void>> {
  const i = await page.evaluate((css) => { const w = window as unknown as { __r17?: CSSStyleSheet[] }; const sheet = new CSSStyleSheet(); sheet.replaceSync(css); document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]; w.__r17 = [...(w.__r17 ?? []), sheet]; return w.__r17.length - 1 }, css)
  return async () => { await page.evaluate((i) => { const w = window as unknown as { __r17?: CSSStyleSheet[] }; const sheet = w.__r17?.[i]; document.adoptedStyleSheets = document.adoptedStyleSheets.filter((x) => x !== sheet) }, i) }
}

// ---------------------------------------------------------------------------------------------- layout (in the page)
const LAYOUT = `(() => {
  const vw = document.documentElement.clientWidth
  const out = []
  const sel = (el) => { const parts = []; for (let n = el; n && n !== document.body && parts.length < 4; n = n.parentElement) { let s = n.tagName.toLowerCase(); if (n.id && !/^[:_]|\\d{3,}|^r\\d|«/.test(n.id)) s += '#' + n.id; else if (n.classList.length) s += '.' + Array.from(n.classList).slice(0, 2).join('.'); parts.unshift(s) } return parts.join(' > ') }
  const txt = (el) => (el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 60)
  const shown = (el) => { const r = el.getBoundingClientRect(); if (r.width < 2 || r.height < 2) return false; const cs = getComputedStyle(el); return cs.visibility === 'visible' && cs.display !== 'none' && Number(cs.opacity) > 0.05 }
  const inClosed = (el) => { const d = el.closest('details:not([open])'); return !!d && !el.closest('summary') }
  const srOnly = (el) => !!el.closest('.sr, .sr-only') || getComputedStyle(el).clipPath.includes('inset(50%')
  const all = Array.from(document.querySelectorAll('main *, .topbar *, .dock *, .solo *, .access-solo *, dialog[open] *'))
  // text that spills out of its own box, and content a clipping box cuts off
  for (const el of all) {
    if (!shown(el) || inClosed(el) || srOnly(el) || el.closest('.atmos, svg, [aria-hidden="true"]')) continue
    const cs = getComputedStyle(el)
    if (cs.display === 'inline' || cs.display === 'contents') continue
    const hasText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim().length > 1)
    const dx = el.scrollWidth - el.clientWidth, dy = el.scrollHeight - el.clientHeight
    const scrollsX = cs.overflowX === 'auto' || cs.overflowX === 'scroll', scrollsY = cs.overflowY === 'auto' || cs.overflowY === 'scroll'
    if (cs.overflowX === 'visible' && dx > 2 && hasText && el.clientWidth > 0) {
      // the words are wider than the box that holds them: measure the words themselves
      const range = document.createRange(); range.selectNodeContents(el)
      const rr = range.getBoundingClientRect(), r = el.getBoundingClientRect()
      const past = Math.round(Math.max(rr.right - r.right, r.left - rr.left))
      if (past > 2) out.push({ check: 'spill', what: 'text ' + past + 'px wider than its box (' + Math.round(r.width) + 'px)', where: sel(el), text: txt(el), n: past })
    }
    if ((cs.overflowX === 'hidden' || cs.overflowX === 'clip') && dx > 2 && cs.textOverflow !== 'ellipsis' && !scrollsX && el.clientWidth > 8) out.push({ check: 'clip', what: 'cut off sideways by ' + dx + 'px', where: sel(el), text: txt(el), n: dx })
    if ((cs.overflowY === 'hidden' || cs.overflowY === 'clip') && dy > 3 && !scrollsY && el.clientHeight > 8 && !cs.webkitLineClamp?.match(/\\d/) && hasText) out.push({ check: 'clip', what: 'cut off below by ' + dy + 'px', where: sel(el), text: txt(el), n: dy })
  }
  // an ellipsis that hides words (reported apart: sometimes meant, never for a figure)
  for (const el of all) {
    if (!shown(el) || inClosed(el) || srOnly(el)) continue
    const cs = getComputedStyle(el)
    if (cs.textOverflow === 'ellipsis' && el.scrollWidth - el.clientWidth > 2) out.push({ check: 'ellipsis', what: 'ends in an ellipsis, ' + (el.scrollWidth - el.clientWidth) + 'px hidden', where: sel(el), text: txt(el), n: el.scrollWidth - el.clientWidth })
  }
  // cards in a row
  const surface = (el) => { const cs = getComputedStyle(el); const rad = parseFloat(cs.borderTopLeftRadius) || 0; const has = cs.backgroundImage !== 'none' || !/rgba\\(0, 0, 0, 0\\)|transparent/.test(cs.backgroundColor) || parseFloat(cs.borderTopWidth) > 0 || cs.boxShadow !== 'none'; const r = el.getBoundingClientRect(); return rad >= 10 && has && r.height >= 44 && r.width >= 110 }
  const containers = Array.from(document.querySelectorAll('main *')).filter((p) => { const d = getComputedStyle(p).display; return (d === 'grid' || d === 'flex' || d === 'inline-grid' || d === 'inline-flex') && !p.classList.contains('board') && !p.classList.contains('cols') && !p.closest('[aria-hidden="true"]') })
  for (const p of containers) {
    if (!shown(p) || inClosed(p)) continue
    const kids = Array.from(p.children).filter((k) => shown(k) && surface(k) && getComputedStyle(k).position !== 'absolute')
    if (kids.length < 2) continue
    const rects = kids.map((k) => ({ k, r: k.getBoundingClientRect() })).sort((a, b) => a.r.top - b.r.top || a.r.left - b.r.left)
    const rows = []
    for (const x of rects) {
      const row = rows.find((row) => row.some((y) => Math.min(y.r.bottom, x.r.bottom) - Math.max(y.r.top, x.r.top) > 0.5 * Math.min(y.r.height, x.r.height) && (x.r.left >= y.r.right - 1 || x.r.right <= y.r.left + 1)))
      if (row) row.push(x); else rows.push([x])
    }
    for (const row of rows) {
      if (row.length < 2) continue
      const tops = row.map((x) => x.r.top), bottoms = row.map((x) => x.r.bottom)
      const dt = Math.round(Math.max(...tops) - Math.min(...tops)), db = Math.round(Math.max(...bottoms) - Math.min(...bottoms))
      if (dt > 2) out.push({ check: 'row-top', what: row.length + ' cards in a row, top edges ' + dt + 'px apart', where: sel(p), text: row.map((x) => txt(x.k).slice(0, 24)).join(' | '), n: dt })
      else if (db > 2) out.push({ check: 'row-height', what: row.length + ' cards in a row, heights ' + db + 'px apart', where: sel(p), text: row.map((x) => txt(x.k).slice(0, 24) + ' ' + Math.round(x.r.height)).join(' | '), n: db })
    }
    if (rows.length >= 2) {
      const last = rows[rows.length - 1], prev = rows[rows.length - 2]
      const pw = p.getBoundingClientRect().width
      if (last.length === 1 && prev.length >= 2 && last[0].r.width < 0.9 * pw) out.push({ check: 'orphan', what: 'one card alone on the last row (' + Math.round(last[0].r.width) + 'px of ' + Math.round(pw) + 'px) under a row of ' + prev.length, where: sel(p), text: txt(last[0].k) })
    }
    // a card far taller than what is in it (stretched by its row or its grid)
    for (const x of rects) {
      const inner = Array.from(x.k.children).filter(shown)
      if (!inner.length) continue
      const cs = getComputedStyle(x.k)
      const bottom = Math.max(...inner.map((c) => c.getBoundingClientRect().bottom))
      const empty = Math.round(x.r.bottom - parseFloat(cs.paddingBottom) - bottom)
      if (empty > 72 && empty > 0.35 * x.r.height) out.push({ check: 'stretched', what: 'card with ' + empty + 'px of empty space under its content (' + Math.round(x.r.height) + 'px tall)', where: sel(x.k), text: txt(x.k), n: empty })
    }
  }
  // siblings drawn over each other
  for (const p of containers) {
    if (!shown(p) || inClosed(p)) continue
    const kids = Array.from(p.children).filter((k) => shown(k) && getComputedStyle(k).position !== 'absolute' && getComputedStyle(k).position !== 'fixed' && getComputedStyle(k).position !== 'sticky')
    for (let i = 0; i < kids.length; i++) for (let j = i + 1; j < kids.length; j++) {
      const a = kids[i].getBoundingClientRect(), b = kids[j].getBoundingClientRect()
      const w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
      if (w > 3 && h > 3 && getComputedStyle(kids[i]).gridArea === 'auto' && getComputedStyle(kids[j]).gridArea === 'auto') out.push({ check: 'overlap', what: 'two parts of one row overlap by ' + Math.round(w) + ' by ' + Math.round(h) + 'px', where: sel(p), text: txt(kids[i]).slice(0, 28) + ' | ' + txt(kids[j]).slice(0, 28), n: Math.round(w) })
    }
  }
  // targets (WCAG 2.2, 2.5.8)
  const targets = Array.from(document.querySelectorAll('a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="tab"], [role="switch"], [tabindex]:not([tabindex="-1"])')).filter((el) => shown(el) && !inClosed(el) && !srOnly(el) && !el.disabled)
  const boxes = targets.map((el) => { let r = el.getBoundingClientRect(); const lab = (el.matches('input[type="checkbox"], input[type="radio"]') && (el.closest('label') || (el.id && document.querySelector('label[for="' + CSS.escape(el.id) + '"]')))) || null; if (lab) r = lab.getBoundingClientRect(); return { el, r } })
  for (const { el, r } of boxes) {
    if (r.width >= 24 && r.height >= 24) continue
    if (r.right < 0 || r.left > vw) continue
    const cs = getComputedStyle(el)
    // a link or control inside a line of text is exempt: its size is set by the line
    const inline = cs.display === 'inline' && Array.from(el.parentElement?.childNodes ?? []).some((n) => n.nodeType === 3 && n.textContent.trim().length > 2)
    if (inline) continue
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2
    const near = boxes.filter((o) => o.el !== el && !o.el.contains(el) && !el.contains(o.el)).map((o) => { const dx = Math.max(o.r.left - cx, 0, cx - o.r.right), dy = Math.max(o.r.top - cy, 0, cy - o.r.bottom); return { d: Math.hypot(dx, dy), o } }).sort((a, b) => a.d - b.d)[0]
    if (near && near.d < 12) out.push({ check: 'target', what: 'target ' + Math.round(r.width) + ' by ' + Math.round(r.height) + 'px with another target ' + Math.round(near.d) + 'px from its centre', where: sel(el), text: (el.getAttribute('aria-label') || txt(el) || el.getAttribute('name') || el.type || '').slice(0, 50) })
    else out.push({ check: 'target-small', what: 'target ' + Math.round(r.width) + ' by ' + Math.round(r.height) + 'px (spaced: passes 2.5.8 by its spacing)', where: sel(el), text: (el.getAttribute('aria-label') || txt(el) || el.type || '').slice(0, 50) })
  }
  return out
})()`

// ---------------------------------------------------------------------------------------------- contrast (scripts/glass-contrast.ts's method)
interface Run { id: number; text: string; where: string; x: number; y: number; w: number; h: number; rgba: [number, number, number, number]; size: number; weight: number }
const HIDE_TEXT = '*{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important;caret-color:transparent!important;text-decoration-color:transparent!important}::placeholder{color:transparent!important}svg text{fill:transparent!important}'
async function runs(page: Page, chrome: boolean): Promise<Run[]> {
  return page.evaluate(({ chrome }) => {
    const out: Run[] = []
    const vw = innerWidth, vh = innerHeight
    const inChrome = (el: Element) => !!el.closest('.topbar, .dock, .ak-foot')
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    let n: Node | null, id = 0
    const parse = (c: string): [number, number, number, number] => {
      const m = c.match(/rgba?\(([^)]+)\)/)
      if (m) { const p = m[1]!.split(/[ ,/]+/).filter(Boolean).map(Number); return [p[0]!, p[1]!, p[2]!, p[3] ?? 1] }
      const cv = document.createElement('canvas'); cv.width = cv.height = 1; const x = cv.getContext('2d')!; x.fillStyle = c; x.fillRect(0, 0, 1, 1)
      const d = x.getImageData(0, 0, 1, 1).data; return [d[0]!, d[1]!, d[2]!, d[3]! / 255]
    }
    while ((n = walker.nextNode())) {
      id++
      const t = (n.textContent ?? '').trim()
      if (!t) continue
      const el = n.parentElement
      if (!el || el.closest('.atmos, [aria-hidden="true"] svg, script, style, noscript, .sr, .sr-only')) continue
      if (el.closest('details:not([open])') && !el.closest('summary')) continue
      let clipped = false; for (let a: Element | null = el; a; a = a.parentElement) { const cp = getComputedStyle(a).clipPath; if (cp && cp.includes('inset(50%')) { clipped = true; break } }
      if (clipped) continue
      if (chrome !== inChrome(el)) continue
      const cs = getComputedStyle(el)
      if (cs.visibility !== 'visible') continue
      let op = 1; for (let a: Element | null = el; a; a = a.parentElement) op *= Number(getComputedStyle(a).opacity)
      if (op < 0.05) continue
      const range = document.createRange(); range.selectNodeContents(n)
      const isSvg = el instanceof SVGElement
      const color = parse(isSvg ? cs.fill : cs.color)
      color[3] *= op
      const clips: DOMRect[] = []
      for (let a: Element | null = el; a && a !== document.body; a = a.parentElement) { const o = getComputedStyle(a); if (o.overflowX !== 'visible' || o.overflowY !== 'visible') clips.push(a.getBoundingClientRect()) }
      // a disabled control's words are exempt from the contrast minimum (WCAG 1.4.3): marked, and reported apart
      const off = !!el.closest('[disabled], [aria-disabled="true"]')
      for (const r of Array.from(range.getClientRects())) {
        if (r.width < 2 || r.height < 4) continue
        if (r.top < 0 || r.bottom > vh || r.left < 0 || r.right > vw) continue
        const cy = r.top + r.height / 2
        if (clips.some((c) => cy < c.top || cy > c.bottom || r.right <= c.left || r.left >= c.right)) continue
        const tag = el.tagName.toLowerCase(), cls = (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean).slice(0, 2).join('.')
        let where = `${tag}${cls ? `.${cls}` : ''}`
        const up = el.parentElement; if (up) where = `${up.tagName.toLowerCase()}${(up.getAttribute('class') ?? '').split(/\s+/).filter(Boolean).slice(0, 1).map((c) => `.${c}`).join('')} > ${where}`
        out.push({ id, text: `${off ? '[disabled] ' : ''}${t.slice(0, 60)}`, where, x: r.left, y: r.top, w: r.width, h: r.height, rgba: color, size: parseFloat(cs.fontSize), weight: Number(cs.fontWeight) || 400 })
      }
    }
    return out
  }, { chrome }) as Promise<Run[]>
}
async function measure(page: Page, shot: Buffer, list: Run[]): Promise<number[]> {
  const b64 = shot.toString('base64')
  return page.evaluate(async ({ b64, list }) => {
    const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode()
    const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height
    const cx = cv.getContext('2d', { willReadFrequently: true })!; cx.drawImage(img, 0, 0)
    const lin = (c: number) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }
    const lum = (r: number, g: number, b: number) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
    const sx = img.width / innerWidth, sy = img.height / innerHeight
    return list.map((r) => {
      let worst = 99
      const cols = Math.max(3, Math.min(14, Math.round(r.w / 12))), rows = 3
      for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
        const px = Math.floor((r.x + (r.w * (i + 0.5)) / cols) * sx), py = Math.floor((r.y + (r.h * (j + 0.5)) / rows) * sy)
        const d = cx.getImageData(Math.min(px, img.width - 1), Math.min(py, img.height - 1), 1, 1).data
        const [fr, fg, fb, fa] = r.rgba
        const tr = fr * fa + d[0]! * (1 - fa), tg = fg * fa + d[1]! * (1 - fa), tb = fb * fa + d[2]! * (1 - fa)
        const L1 = lum(tr, tg, tb), L2 = lum(d[0]!, d[1]!, d[2]!)
        const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05)
        if (ratio < worst) worst = ratio
      }
      return worst
    })
  }, { b64, list })
}
async function contrast(page: Page, h: number): Promise<{ findings: Finding[]; checked: number }> {
  const findings: Finding[] = []
  let checked = 0, scrollY0 = 0
  const seen = new Set<string>()
  const pass = async (chrome: boolean) => {
    const list = (await runs(page, chrome)).filter((r) => { const k = `${r.id}:${Math.round(r.y + scrollY0)}`; if (seen.has(k)) return false; seen.add(k); return true })
    if (!list.length) return
    const unhide = await addCss(page, HIDE_TEXT)
    await page.waitForTimeout(60)
    const shot = await page.screenshot()
    await unhide()
    const ratios = await measure(page, shot, list)
    list.forEach((r, i) => {
      checked++
      const large = r.size >= 24 || (r.size >= 18.66 && r.weight >= 700)
      const threshold = large ? 3 : MIN_TEXT
      if (ratios[i]! < threshold) findings.push({ check: r.text.startsWith('[disabled] ') ? 'contrast-disabled' : 'contrast', what: `${ratios[i]!.toFixed(2)} < ${threshold} (${r.size}px${r.weight >= 600 ? ` ${r.weight}` : ''})`, where: r.where, text: r.text, n: Math.round(ratios[i]! * 100) / 100 })
    })
  }
  await page.evaluate(() => window.scrollTo(0, 0)); await page.waitForTimeout(80)
  await pass(true)
  const chromeOn = await addCss(page, '.topbar,.dock,.ak-foot,.app::before,.app::after{visibility:hidden!important}')
  const height = await page.evaluate(() => document.documentElement.scrollHeight)
  const step = h - 120
  for (let y = 0; y < height; y += step) {
    await page.evaluate((y) => window.scrollTo(0, y), y)
    await page.waitForTimeout(100)
    scrollY0 = await page.evaluate(() => scrollY)
    await pass(false)
  }
  await chromeOn()
  await page.evaluate(() => window.scrollTo(0, 0))
  return { findings, checked }
}

// ---------------------------------------------------------------------------------------------- boundaries of controls (pixels)
async function boundaries(page: Page, h: number): Promise<{ findings: Finding[]; checked: number }> {
  const findings: Finding[] = []
  let checked = 0
  const height = await page.evaluate(() => document.documentElement.scrollHeight)
  const chromeOn = await addCss(page, '.topbar,.dock,.ak-foot,.app::before,.app::after{visibility:hidden!important}')
  const seen = new Set<string>()
  for (let y = 0; y < height; y += h - 120) {
    await page.evaluate((y) => window.scrollTo(0, y), y)
    await page.waitForTimeout(100)
    const list = await page.evaluate(() => {
      const vh = innerHeight, vw = innerWidth
      const sel = (el: Element) => { const parts: string[] = []; for (let n: Element | null = el; n && n !== document.body && parts.length < 3; n = n.parentElement) { let s = n.tagName.toLowerCase(); if (n.classList.length) s += '.' + Array.from(n.classList).slice(0, 2).join('.'); parts.unshift(s) } return parts.join(' > ') }
      return Array.from(document.querySelectorAll('main input:not([type="hidden"]):not([type="range"]), main select, main textarea, dialog[open] input, dialog[open] select, dialog[open] textarea, .solo input, .access-solo input')).map((el) => {
        const e = el as HTMLInputElement
        // a field drawn inside a wrapper that carries the boundary (the search box, a money field): measure the visible box
        let box: Element = e
        const cs = getComputedStyle(e)
        // (not a checkbox or a radio: the browser draws those itself, with no border of the page's, and their own edge is what is measured)
        if (e.type !== 'checkbox' && e.type !== 'radio' && parseFloat(cs.borderTopWidth) === 0 && cs.boxShadow === 'none' && e.parentElement) box = e.parentElement
        const r = box.getBoundingClientRect()
        if (r.width < 8 || r.height < 8 || r.top < 4 || r.bottom > vh - 4 || r.left < 4 || r.right > vw - 4) return null
        if (getComputedStyle(e).visibility !== 'visible' || e.closest('details:not([open])') || e.disabled) return null
        const lab = e.getAttribute('aria-label') || (e.id && document.querySelector(`label[for="${CSS.escape(e.id)}"]`)?.textContent) || e.closest('label')?.textContent || e.name || e.type
        return { key: `${sel(e)}|${Math.round(r.top + scrollY)}`, where: sel(e), text: String(lab ?? '').replace(/\s+/g, ' ').trim().slice(0, 50), x: r.left, y: r.top, w: r.width, h: r.height, type: e.type }
      }).filter(Boolean) as { key: string; where: string; text: string; x: number; y: number; w: number; h: number; type: string }[]
    })
    const fresh = list.filter((c) => !seen.has(c.key))
    fresh.forEach((c) => seen.add(c.key))
    if (!fresh.length) continue
    const shot = (await page.screenshot()).toString('base64')
    const ratios = await page.evaluate(async ({ b64, list }) => {
      const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode()
      const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height
      const cx = cv.getContext('2d', { willReadFrequently: true })!; cx.drawImage(img, 0, 0)
      const lin = (c: number) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }
      const lumAt = (x: number, y: number) => { const d = cx.getImageData(Math.max(0, Math.min(img.width - 1, Math.round(x))), Math.max(0, Math.min(img.height - 1, Math.round(y))), 1, 1).data; return 0.2126 * lin(d[0]!) + 0.7152 * lin(d[1]!) + 0.0722 * lin(d[2]!) }
      const ratio = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
      // along a line crossing the left and the bottom edge at its middle: the best contrast between what is outside the control
      // and any pixel of its edge or its fill just inside (a control is found by its edge OR by its fill against the surround)
      return list.map((c) => {
        const best = (ox: number, oy: number, dx: number, dy: number): number => {
          const outside = lumAt(ox - dx * 4, oy - dy * 4)
          let b = 1
          for (let k = -1; k <= 4; k++) b = Math.max(b, ratio(outside, lumAt(ox + dx * k, oy + dy * k)))
          return b
        }
        const left = best(c.x, c.y + c.h / 2, 1, 0), bottom = best(c.x + c.w / 2, c.y + c.h - 1, 0, -1)
        return Math.min(left, bottom)
      })
    }, { b64: shot, list: fresh })
    fresh.forEach((c, i) => { checked++; if (ratios[i]! < 3) findings.push({ check: 'boundary', what: `${ratios[i]!.toFixed(2)} < 3 (the edge of a ${c.type === 'select-one' ? 'select' : c.type} against its surround)`, where: c.where, text: c.text, n: Math.round(ratios[i]! * 100) / 100 }) })
  }
  await chromeOn()
  await page.evaluate(() => window.scrollTo(0, 0))
  return { findings, checked }
}

// ---------------------------------------------------------------------------------------------- focus rings (Tab only)
async function focusRings(page: Page): Promise<{ findings: Finding[]; checked: number }> {
  const findings: Finding[] = []
  let checked = 0
  await page.evaluate(() => { window.scrollTo(0, 0); (document.activeElement as HTMLElement | null)?.blur() })
  const seen = new Set<string>()
  for (let i = 0; i < maxStops; i++) {
    await page.keyboard.press('Tab')
    await page.waitForTimeout(40)
    const info = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null
      if (!el || el === document.body) return null
      const sel = (e: Element) => { const parts: string[] = []; for (let n: Element | null = e; n && n !== document.body && parts.length < 3; n = n.parentElement) { let s = n.tagName.toLowerCase(); if (n.classList.length) s += '.' + Array.from(n.classList).slice(0, 2).join('.'); parts.unshift(s) } return parts.join(' > ') }
      const r = el.getBoundingClientRect()
      const top = document.querySelector('.topbar')?.getBoundingClientRect().bottom ?? 0
      const dockEl = document.querySelector('.dock'); const dock = dockEl && getComputedStyle(dockEl).display !== 'none' ? dockEl.getBoundingClientRect().top : innerHeight
      const inBar = !!el.closest('.topbar, .dock, .skip-link')
      const hidden = !inBar && (r.bottom <= top + 1 || r.top >= dock - 1 || r.bottom < 0 || r.top > innerHeight)
      const partly = !inBar && !hidden && (r.top < top - 1 || r.bottom > dock + 1) && r.height < innerHeight - top - (innerHeight - dock)
      return { key: `${sel(el)}|${Math.round(r.left)}|${Math.round(r.top + scrollY)}`, where: sel(el), text: (el.getAttribute('aria-label') || el.textContent || (el as HTMLInputElement).name || el.tagName).replace(/\s+/g, ' ').trim().slice(0, 50), x: r.left, y: r.top, w: r.width, h: r.height, hidden, partly, visible: el.matches(':focus-visible') }
    })
    if (!info) continue
    if (seen.has(info.key)) break // the walk has come round
    seen.add(info.key)
    checked++
    if (info.hidden) { findings.push({ check: 'focus-hidden', what: 'takes focus where it cannot be seen (under a bar or off the screen)', where: info.where, text: info.text }); continue }
    if (info.partly) findings.push({ check: 'focus-partly', what: 'takes focus partly under a pinned bar', where: info.where, text: info.text })
    const pad = 10
    const clip = { x: Math.max(0, info.x - pad), y: Math.max(0, info.y - pad), width: 0, height: 0 }
    const vp = page.viewportSize()!
    clip.width = Math.min(vp.width, info.x + info.w + pad) - clip.x; clip.height = Math.min(vp.height, info.y + info.h + pad) - clip.y
    if (clip.width < 4 || clip.height < 4) continue
    const on = (await page.screenshot({ clip })).toString('base64')
    // the same control without its ring: the rule that draws rings is switched off for one picture (focus stays where it is)
    const ringOn = await addCss(page, '*:focus, *:focus-visible, *:focus-within, *:has(:focus-visible) { outline-color: transparent !important; } *:focus, *:focus-visible { box-shadow: none !important; border-color: transparent !important; }')
    await page.waitForTimeout(30)
    const offShot = (await page.screenshot({ clip })).toString('base64')
    await ringOn()
    const ring = await page.evaluate(async ({ a, b }) => {
      const load = async (s: string) => { const img = new Image(); img.src = `data:image/png;base64,${s}`; await img.decode(); const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height; const cx = cv.getContext('2d', { willReadFrequently: true })!; cx.drawImage(img, 0, 0); return cx.getImageData(0, 0, img.width, img.height) }
      const A = await load(a), B = await load(b)
      const lin = (c: number) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }
      const lum = (d: Uint8ClampedArray, i: number) => 0.2126 * lin(d[i]!) + 0.7152 * lin(d[i + 1]!) + 0.0722 * lin(d[i + 2]!)
      let strong = 0, any = 0, best = 1
      for (let i = 0; i < A.data.length; i += 4) {
        if (A.data[i] === B.data[i] && A.data[i + 1] === B.data[i + 1] && A.data[i + 2] === B.data[i + 2]) continue
        any++
        const la = lum(A.data, i), lb = lum(B.data, i), r = (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
        if (r > best) best = r
        if (r >= 3) strong++
      }
      return { strong, any, best: Math.round(best * 100) / 100, perimeter: 2 * (A.width + A.height) }
    }, { a: on, b: offShot })
    // a ring worth the name: pixels at 3:1 against the same place without it, at least as many as a 1 px line round half the control
    const need = Math.max(24, Math.round(0.5 * (2 * (info.w + info.h))))
    if (ring.strong < need) findings.push({ check: ring.any < 12 ? 'focus-none' : 'focus-weak', what: ring.any < 12 ? 'no ring is drawn when it takes focus' : `ring too faint: ${ring.strong} pixels at 3:1 (needs ${need}); strongest change ${ring.best}:1`, where: info.where, text: info.text, n: ring.best })
  }
  return { findings, checked }
}

// ---------------------------------------------------------------------------------------------- the run
const b = await chromium.launch({ channel: 'chrome' })
let page: Page
let close: () => Promise<void>
if (account === 'signed-out') {
  const context = await b.newContext({ baseURL: WALK_BASE, viewport: { width: widths[0]!, height: heightOf(widths[0]!) }, reducedMotion: 'reduce' })
  page = await context.newPage(); close = () => context.close()
} else {
  const e = await enter(b as never, account, { width: widths[0]!, height: heightOf(widths[0]!) })
  page = e.page as unknown as Page; close = () => e.context.close()
}
for (const theme of themes) {
  await page.emulateMedia({ colorScheme: theme === 'light' ? 'light' : 'dark', reducedMotion: 'reduce' })
  for (const w of widths) {
    const h = heightOf(w)
    await page.setViewportSize({ width: w, height: h })
    for (const route of routes) {
      try {
        await page.goto(route); await page.waitForLoadState('networkidle').catch(() => undefined); await page.waitForTimeout(900)
        const found: Finding[] = []
        const counts: Record<string, number> = {}
        if (checks.has('layout')) {
          for (const c of (await overflowCulprits(page)).slice(0, 4)) found.push({ check: 'overflow', what: `${c.past}px past the right edge`, where: c.selector, text: c.text, n: c.past })
          found.push(...((await page.evaluate(LAYOUT)) as Finding[]))
        }
        if (checks.has('contrast')) { const c = await contrast(page, h); found.push(...c.findings); counts.textRuns = c.checked }
        if (checks.has('boundary')) { const c = await boundaries(page, h); found.push(...c.findings); counts.controls = c.checked }
        if (checks.has('focus')) { const c = await focusRings(page); found.push(...c.findings); counts.stops = c.checked }
        appendFileSync(out, JSON.stringify({ account, route, width: w, theme, counts, findings: found }) + '\n')
        const by: Record<string, number> = {}
        for (const f of found) by[f.check] = (by[f.check] ?? 0) + 1
        console.log(`${account} ${route} @${w} ${theme}: ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ') || 'layout'} | ${Object.entries(by).map(([k, v]) => `${k} ${v}`).join(', ') || 'nothing found'}`)
      } catch (x) { console.log(`${account} ${route} @${w} ${theme}: FAILED ${(x as Error).message.slice(0, 200)}`) }
    }
  }
}
await close(); await b.close()
