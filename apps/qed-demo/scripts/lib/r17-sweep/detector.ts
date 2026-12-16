/**
 * R17 sweep: the blank-box detector. `detectInPage` runs INSIDE the page (page.evaluate); it must stay self-contained (no imports, no
 * closures over this module). It reports, for the rules the brief names:
 *   empty-box, empty-chart, stuck-loading, placeholder-only, empty-collection, hollow, no-next-step (a lower-severity note)
 * and, as separate lists, horizontal overflow of the document and text clipped by its own box.
 *
 * Decisions, written down so a reader can judge a result (each is a measurement choice, not a fix):
 *   - "visible" = not display:none, visibility:hidden or opacity 0 (itself or an ancestor), on the page, and at least 48 x 32 px
 *     (stuck-loading drops the size floor: a loading line is shorter than 32 px).
 *   - Anything inside aria-hidden="true" or the screen-reader-only class .sr is decorative: not reported as an empty box or hollow
 *     (a skeleton is aria-hidden by design and is caught by stuck-loading instead).
 *   - Visible text means a text node with a painted rectangle in a visible parent with a non-transparent colour; CSS ::before and
 *     ::after content counts as content (icon fonts); an SVG counts only when a mark is drawn (path with length, circle, rect that
 *     is not the frame, text, use, image); a canvas only with a non-transparent pixel; a form control (input, select, textarea,
 *     button, role=button/switch/slider/checkbox, progress, meter) is content.
 *   - empty-box reports the OUTERMOST empty box only. hollow reports the INNERMOST box-like container.
 */

export interface RawFinding { rule: string; severity: 'high' | 'medium' | 'low'; selector: string; box: { x: number; y: number; w: number; h: number }; html: string; note?: string }
export interface DetectResult {
  findings: RawFinding[]
  overflow: { scrollWidth: number; innerWidth: number; px: number }
  clipped: { selector: string; kind: 'clip' | 'ellipsis'; box: { x: number; y: number; w: number; h: number }; text: string; scroll: { w: number; h: number }; client: { w: number; h: number } }[]
  loadingNow: number
  elements: number
}

export function detectInPage(opts: { only?: 'loading' } = {}): DetectResult {
  const D = document
  const out: RawFinding[] = []
  const MIN_W = 48, MIN_H = 32
  const sx = window.scrollX, sy = window.scrollY
  const docW = Math.max(D.documentElement.scrollWidth, window.innerWidth)

  const absBox = (r: DOMRect) => ({ x: Math.round(r.left + sx), y: Math.round(r.top + sy), w: Math.round(r.width), h: Math.round(r.height) })
  const cssPath = (el: Element): string => {
    const parts: string[] = []
    let cur: Element | null = el
    while (cur && cur !== D.body && parts.length < 9) {
      let s = cur.tagName.toLowerCase()
      if (cur.id && !/\d{3,}|:/.test(cur.id)) { parts.unshift(`${s}#${cur.id}`); break }
      const cls = Array.from(cur.classList).filter((c) => !/\d{3,}|^css-|^_|[A-Za-z0-9]{14,}/.test(c)).slice(0, 2)
      s += cls.map((c) => `.${c}`).join('')
      const p: Element | null = cur.parentElement
      if (p) { const same = Array.from(p.children).filter((x) => x.tagName === cur!.tagName); if (same.length > 1) s += `:nth-of-type(${same.indexOf(cur) + 1})` }
      parts.unshift(s)
      cur = p
    }
    return parts.join(' > ')
  }
  const html300 = (el: Element) => el.outerHTML.replace(/\s+/g, ' ').slice(0, 300)
  const alphaOf = (c: string): number => { const m = /rgba?\(([^)]+)\)/.exec(c); if (!m) return c === 'transparent' ? 0 : 1; const p = m[1]!.split(/[ ,/]+/).filter(Boolean); return p.length >= 4 ? Number(p[3]) : 1 }
  const isSvgInner = (el: Element) => el instanceof SVGElement && !(el instanceof SVGSVGElement)
  const vis = (el: Element): boolean => {
    const cv = (el as HTMLElement).checkVisibility
    if (typeof cv === 'function') { if (!(el as HTMLElement).checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false }
    else { const cs = getComputedStyle(el); if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false }
    return true
  }
  const onPage = (r: DOMRect): boolean => r.right + sx > 0 && r.bottom + sy > 0 && r.left + sx < docW + 1
  const big = (r: DOMRect) => r.width >= MIN_W && r.height >= MIN_H
  const decor = (el: Element) => !!el.closest('[aria-hidden="true"], .sr, [hidden]')

  // ---- content probes
  const textRects = (n: Text): DOMRect[] => { const r = D.createRange(); r.selectNodeContents(n); return Array.from(r.getClientRects()).filter((q) => q.width > 0 && q.height > 0) }
  const textVisible = (n: Text): boolean => {
    const p = n.parentElement
    if (!p || p.closest('.sr, script, style, noscript, template')) return false
    if (!vis(p)) return false
    const cs = getComputedStyle(p)
    if (alphaOf(cs.color) === 0 || parseFloat(cs.fontSize) === 0) return false
    return textRects(n).length > 0
  }
  const visibleText = (el: Element): string => {
    const w = D.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let s = ''
    for (let n = w.nextNode() as Text | null; n; n = w.nextNode() as Text | null) { if (n.nodeValue && n.nodeValue.trim() && textVisible(n)) s += ` ${n.nodeValue.trim()}` }
    return s.replace(/\s+/g, ' ').trim()
  }
  const pseudo = (el: Element): boolean => {
    for (const ps of ['::before', '::after']) {
      const c = getComputedStyle(el, ps).content
      if (c && c !== 'none' && c !== 'normal' && c !== '""' && c !== "''") { const cs = getComputedStyle(el, ps); if (cs.display !== 'none') return true }
    }
    return false
  }
  const svgMarks = (svg: Element): number => {
    let n = 0
    const sr = svg.getBoundingClientRect()
    for (const m of Array.from(svg.querySelectorAll('path,circle,ellipse,rect,line,polyline,polygon,text,image,use,foreignObject'))) {
      const cs = getComputedStyle(m)
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') continue
      if (m.closest('defs, clipPath, mask, pattern, marker, linearGradient, radialGradient, symbol')) continue
      const hasFill = cs.fill !== 'none' && alphaOf(cs.fill) > 0, hasStroke = cs.stroke !== 'none' && alphaOf(cs.stroke) > 0 && parseFloat(cs.strokeWidth) > 0
      if (m.tagName === 'text') { if ((m.textContent ?? '').trim()) n++; continue }
      if (m.tagName === 'image' || m.tagName === 'use' || m.tagName === 'foreignObject') { n++; continue }
      if (!hasFill && !hasStroke) continue
      try {
        const g = m as unknown as SVGGraphicsElement
        const b = g.getBBox()
        if (m.tagName === 'path') { const len = (m as SVGPathElement).getTotalLength(); if (!(len > 1)) continue }
        else if (m.tagName === 'rect') { if (!(b.width > 0 && b.height > 0)) continue }
        else if (m.tagName === 'circle' || m.tagName === 'ellipse') { if (!(b.width > 0)) continue }
        else if (b.width <= 0 && b.height <= 0) continue
        void sr
      } catch { /* not rendered */ continue }
      n++
    }
    return n
  }
  /** Marks that are data, not the frame: excludes grid, axis and tick elements and a rect that fills the whole svg. */
  const dataMarks = (svg: Element): number => {
    let n = 0
    const sb = svg.getBoundingClientRect()
    for (const m of Array.from(svg.querySelectorAll('path,circle,ellipse,rect,polyline,polygon'))) {
      if (m.closest('defs, clipPath, mask, pattern, marker, linearGradient, radialGradient, symbol')) continue
      const cl = `${(m as Element).getAttribute('class') ?? ''} ${(m.parentElement?.getAttribute('class') ?? '')} ${(m.parentElement?.parentElement?.getAttribute('class') ?? '')}`
      if (/(^|[\s-_])(grid|axis|tick|ticks|vgrid|domain|frame|baseline|backdrop|bg|track|crosshair|hit|zone)([\s-_]|$)|-grid|-axis|-vgrid|-frame|-bg|-track/i.test(cl) && !/series|line|area|bar-fill/i.test((m as Element).getAttribute('class') ?? '')) continue
      const cs = getComputedStyle(m)
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') continue
      const hasFill = cs.fill !== 'none' && alphaOf(cs.fill) > 0, hasStroke = cs.stroke !== 'none' && alphaOf(cs.stroke) > 0 && parseFloat(cs.strokeWidth) > 0
      if (!hasFill && !hasStroke) continue
      try {
        const b = (m as unknown as SVGGraphicsElement).getBBox()
        if (m.tagName === 'path') { if (!((m as SVGPathElement).getTotalLength() > 1)) continue }
        else if (m.tagName === 'rect') { if (!(b.width > 0 && b.height > 0)) continue; if (b.width * b.height >= 0.9 * sb.width * sb.height && sb.width > 0) continue }
        else if (m.tagName === 'circle' || m.tagName === 'ellipse') { if (!(b.width > 0)) continue }
      } catch { continue }
      n++
    }
    return n
  }
  const canvasInk = (c: HTMLCanvasElement): boolean => {
    try {
      const t = D.createElement('canvas'); t.width = 48; t.height = 32
      const x = t.getContext('2d'); if (!x) return true
      x.drawImage(c, 0, 0, 48, 32)
      const d = x.getImageData(0, 0, 48, 32).data
      for (let i = 3; i < d.length; i += 4) if (d[i]! > 0) return true
      return false
    } catch { return true /* tainted or unreadable: not reported */ }
  }
  const CONTROL = 'input:not([type=hidden]),select,textarea,button,[role=button],[role=switch],[role=slider],[role=checkbox],[role=radio],[role=tab],progress,meter,[role=progressbar],iframe,video,audio,object,embed,[contenteditable=true]'
  const hasContent = (el: Element): boolean => {
    if (el.matches(CONTROL)) return true
    if (el instanceof HTMLImageElement) return el.complete && el.naturalWidth > 0
    if (el instanceof SVGSVGElement) return svgMarks(el) > 0
    if (el instanceof HTMLCanvasElement) return canvasInk(el)
    if (visibleText(el)) return true
    if (pseudo(el)) return true
    const q = el.querySelectorAll('*')
    for (let i = 0; i < q.length && i < 800; i++) {
      const c = q[i]!
      if (isSvgInner(c)) continue
      const cs = getComputedStyle(c)
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') continue
      if (c.matches(CONTROL)) { const r = c.getBoundingClientRect(); if (r.width > 0 && r.height > 0) return true }
      if (c instanceof HTMLImageElement && c.complete && c.naturalWidth > 0) return true
      if (c instanceof SVGSVGElement && c.getBoundingClientRect().width > 0 && svgMarks(c) > 0) return true
      if (c instanceof HTMLCanvasElement && canvasInk(c)) return true
      if (/url\(/.test(cs.backgroundImage)) return true
      if (pseudo(c)) return true
    }
    return false
  }
  const boxLike = (el: Element): boolean => {
    const cs = getComputedStyle(el)
    const border = ['Top', 'Right', 'Bottom', 'Left'].some((s) => parseFloat((cs as unknown as Record<string, string>)[`border${s}Width`]!) > 0 && alphaOf((cs as unknown as Record<string, string>)[`border${s}Color`]!) > 0 && (cs as unknown as Record<string, string>)[`border${s}Style`] !== 'none')
    if (border) return true
    if (cs.boxShadow && cs.boxShadow !== 'none') return true
    if (cs.backgroundImage && cs.backgroundImage !== 'none') return true
    if (alphaOf(cs.backgroundColor) > 0) {
      let p = el.parentElement
      while (p && alphaOf(getComputedStyle(p).backgroundColor) === 0) p = p.parentElement
      return !p || getComputedStyle(p).backgroundColor !== cs.backgroundColor
    }
    return false
  }
  const push = (rule: string, severity: RawFinding['severity'], el: Element, note?: string) => {
    const r = el.getBoundingClientRect()
    out.push({ rule, severity, selector: cssPath(el), box: absBox(r), html: html300(el), ...(note ? { note } : {}) })
  }

  // ---- stuck-loading candidates (reported by the driver only if still there after the extra wait)
  const loadingEls: Element[] = []
  const LOAD_SEL = '[aria-busy="true"],[class*="skel" i],[class*="spinner" i],[class*="shimmer" i],[role="progressbar"]:not([aria-valuenow])'
  for (const el of Array.from(D.querySelectorAll(LOAD_SEL))) { const r = el.getBoundingClientRect(); if (vis(el) && r.width > 0 && r.height > 0 && onPage(r) && !el.closest('[data-r17-planted-ok]')) loadingEls.push(el) }
  const all = Array.from(D.body.querySelectorAll('*')).filter((e) => !isSvgInner(e) && !e.closest('script,style,noscript,template,svg > *'))
  for (const el of all) {
    if (loadingEls.includes(el) || el.closest('[aria-busy="true"]') === el) continue
    if (el.children.length > 2) continue
    const own = Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.nodeValue ?? '').join('').trim()
    if (own && /^(loading|opening)\b[^.]{0,40}…?\.{0,3}$/i.test(own) && vis(el)) { const r = el.getBoundingClientRect(); if (r.width > 0 && r.height > 0 && onPage(r)) loadingEls.push(el) }
  }
  const uniqLoad = loadingEls.filter((e, i) => loadingEls.indexOf(e) === i && !loadingEls.some((o) => o !== e && o.contains(e) && o.matches(LOAD_SEL)))
  for (const el of uniqLoad) push('stuck-loading', 'high', el, 'present at the check')
  if (opts.only === 'loading') return { findings: out, overflow: { scrollWidth: D.documentElement.scrollWidth, innerWidth: window.innerWidth, px: 0 }, clipped: [], loadingNow: uniqLoad.length, elements: all.length }

  // ---- 1 empty-box (outermost only) and 2 empty-chart
  const SKIPTAG = /^(HTML|BODY|HEAD|SCRIPT|STYLE|HR|BR|INPUT|SELECT|TEXTAREA|OPTION|BUTTON|IMG|VIDEO|CANVAS|PROGRESS|METER|IFRAME|MAIN)$/
  const emptyBoxes: Element[] = []
  for (const el of all) {
    if (SKIPTAG.test(el.tagName) || el instanceof SVGSVGElement || el.id === 'root') continue
    if (el.matches('[role=progressbar],[role=separator],[role=img]') || el.closest('[role=progressbar],[role=separator]')) continue
    if (decor(el) || uniqLoad.some((l) => l === el || l.contains(el) || el.contains(l))) continue
    const r = el.getBoundingClientRect()
    if (!big(r) || !onPage(r) || !vis(el)) continue
    const cs = getComputedStyle(el)
    if (cs.position === 'fixed' && r.width >= window.innerWidth * 0.9 && r.height >= window.innerHeight * 0.9) continue
    if (!boxLike(el)) continue
    if (hasContent(el)) continue
    emptyBoxes.push(el)
  }
  for (const el of emptyBoxes) if (!emptyBoxes.some((o) => o !== el && o.contains(el))) push('empty-box', 'high', el)

  for (const c of Array.from(D.querySelectorAll('svg, canvas'))) {
    const r = c.getBoundingClientRect()
    if (!big(r) || !onPage(r) || !vis(c)) continue
    if (c.closest('.sr, [hidden]')) continue
    if (c instanceof HTMLCanvasElement) { if (!canvasInk(c)) push('empty-chart', 'high', c, 'a canvas with no drawn pixel'); continue }
    if (c.matches('.logo, [class*="lucide"], [class*="glyph"] > svg') || (r.width < 64 && r.height < 64)) continue
    const frame = c.querySelectorAll('line, [class*="grid" i], [class*="axis" i], [class*="tick" i], [class*="frame" i]').length > 0 || !!c.closest('[class*="chart" i], figure')
    if (!frame) continue
    if (dataMarks(c) === 0) push('empty-chart', 'high', c, 'a frame or axes and no data mark')
  }

  // ---- 4 placeholder-only
  const PLACE = /^(?:[-–—−]+|\.{2,}|…|n\/?a|null|undefined|nan|invalid date|\[object object\]|none yet|tbd)$/i
  const ID = /^[a-z][a-zA-Z0-9]*(?:\.[a-zA-Z][a-zA-Z0-9_]*)+$/
  const NOTID = /\.(com|org|in|io|net|app|dev|ai|co|uk|xyz|eth|json|pdf|csv|png|txt|md|ts|js|html|zip|xlsx|svg|jpg|ico|local|localhost)$/i
  for (const el of all) {
    if (decor(el) || el.matches('script,style,option,title')) continue
    const r = el.getBoundingClientRect()
    if (!big(r) || !onPage(r) || !vis(el)) continue
    if (el.children.length > 0 && Array.from(el.children).some((c) => visibleText(c))) continue
    const t = visibleText(el)
    if (!t) continue
    if (PLACE.test(t) || (ID.test(t) && !NOTID.test(t) && !/\d/.test(t) && t.length < 60)) {
      const cell = /^(TD|TH|DD|LI|SPAN)$/.test(el.tagName)
      push('placeholder-only', cell ? 'low' : 'high', el, `text "${t.slice(0, 40)}"`)
    }
  }

  // ---- 5 empty-collection
  const sentenceNear = (el: Element): boolean => {
    const near = [el.previousElementSibling, el.nextElementSibling, el.parentElement].filter(Boolean) as Element[]
    for (const n of near) {
      if (n === el.parentElement) { if (n.querySelector(':scope > .empty-state, :scope > .es-words, :scope > p')) { const p = Array.from(n.querySelectorAll(':scope > p, :scope > .empty-state')).find((x) => visibleText(x).length >= 12 && !el.contains(x)); if (p) return true } continue }
      if (n.matches('.empty-state, p, .note, .muted') && visibleText(n).length >= 12) return true
      if (n.querySelector('.empty-state') ) return true
    }
    return !!el.closest('.empty-state') || !!el.querySelector('.empty-state, caption')
  }
  for (const t of Array.from(D.querySelectorAll('table, [role=table], [role=grid]'))) {
    const r = t.getBoundingClientRect()
    if (!big(r) || !onPage(r) || !vis(t) || decor(t)) continue
    const heads = t.querySelectorAll('th, [role=columnheader]').length
    const rows = Array.from(t.querySelectorAll('tbody tr, [role=row]')).filter((x) => !x.querySelector('th, [role=columnheader]') && !x.closest('thead'))
    const bodyRows = t.tagName === 'TABLE' ? Array.from(t.querySelectorAll('tr')).filter((x) => !x.closest('thead') && !x.querySelector('th')) : rows
    if (heads > 0 && bodyRows.length === 0 && !sentenceNear(t)) push('empty-collection', 'medium', t, 'a table with headers and no rows')
  }
  for (const l of Array.from(D.querySelectorAll('ul, ol, [role=list]'))) {
    const r = l.getBoundingClientRect()
    if (!big(r) || !onPage(r) || !vis(l) || decor(l)) continue
    const items = l.querySelectorAll(':scope > li, :scope > [role=listitem], li, [role=listitem]').length
    if (items === 0 && !visibleText(l) && !sentenceNear(l)) push('empty-collection', 'medium', l, 'a list with no items')
  }

  // ---- 7 no-next-step (a lower-severity note)
  for (const e of Array.from(D.querySelectorAll('.empty-state, [class*="empty-state" i]'))) {
    const r = e.getBoundingClientRect()
    if (!onPage(r) || !vis(e) || decor(e) || r.width < 20) continue
    if (!visibleText(e)) continue
    const control = e.querySelector('a[href], button, [role=button], input, select, textarea') || e.nextElementSibling?.matches('a[href], button, [role=button]')
    if (!control) push('no-next-step', 'low', e, 'an empty state with a sentence and no control that fills it')
  }

  // ---- 6 hollow: the innermost box-like container taller than 160 px whose content covers under 12% of its area
  const leaves: { x: number; y: number; w: number; h: number }[] = []
  {
    const w = D.createTreeWalker(D.body, NodeFilter.SHOW_TEXT)
    for (let n = w.nextNode() as Text | null; n; n = w.nextNode() as Text | null) {
      if (!n.nodeValue || !n.nodeValue.trim() || !textVisible(n)) continue
      for (const q of textRects(n)) leaves.push({ x: q.left + sx, y: q.top + sy, w: q.width, h: q.height })
    }
    for (const el of Array.from(D.body.querySelectorAll('img, canvas, svg, input:not([type=hidden]), select, textarea, button, [role=button], progress, meter, video'))) {
      if (el.closest('.sr, [hidden]') && !(el instanceof SVGSVGElement)) continue
      if (isSvgInner(el) || !vis(el)) continue
      const q = el.getBoundingClientRect()
      if (q.width <= 0 || q.height <= 0) continue
      if (el instanceof SVGSVGElement && svgMarks(el) === 0) continue
      if (el instanceof HTMLCanvasElement && !canvasInk(el)) continue
      leaves.push({ x: q.left + sx, y: q.top + sy, w: q.width, h: q.height })
    }
  }
  const coverage = (el: Element): number => {
    const r = el.getBoundingClientRect(), X = r.left + sx, Y = r.top + sy, CELL = 8
    const cols = Math.max(1, Math.ceil(r.width / CELL)), rowsN = Math.max(1, Math.ceil(r.height / CELL))
    const g = new Uint8Array(cols * rowsN)
    for (const l of leaves) {
      const x0 = Math.max(0, Math.floor((l.x - X) / CELL)), x1 = Math.min(cols - 1, Math.floor((l.x + l.w - X) / CELL))
      const y0 = Math.max(0, Math.floor((l.y - Y) / CELL)), y1 = Math.min(rowsN - 1, Math.floor((l.y + l.h - Y) / CELL))
      if (x1 < 0 || y1 < 0 || x0 > cols - 1 || y0 > rowsN - 1) continue
      for (let yy = y0; yy <= y1; yy++) for (let xx = x0; xx <= x1; xx++) g[yy * cols + xx] = 1
    }
    let n = 0; for (let i = 0; i < g.length; i++) n += g[i]!
    return n / g.length
  }
  const holl: { el: Element; cov: number }[] = []
  for (const el of all) {
    if (/^(HTML|BODY|MAIN|TABLE|TBODY|THEAD|TR|TD|TH|UL|OL|SVG|CANVAS|IMG|FORM)$/i.test(el.tagName) || el.id === 'root' || el.id === 'content') continue
    if (decor(el) || uniqLoad.some((l) => l === el || l.contains(el) || el.contains(l))) continue
    const r = el.getBoundingClientRect()
    if (r.height <= 160 || r.width < MIN_W || !onPage(r) || !vis(el)) continue
    const cs = getComputedStyle(el)
    if (cs.position === 'fixed') continue
    if (!boxLike(el)) continue
    // innermost: no descendant box-like container of any real size
    let inner = false
    for (const d of Array.from(el.querySelectorAll('*'))) { if (isSvgInner(d)) continue; const q = d.getBoundingClientRect(); if (q.width >= MIN_W && q.height >= MIN_H && vis(d) && boxLike(d)) { inner = true; break } }
    if (inner) continue
    const cov = coverage(el)
    if (cov < 0.12) holl.push({ el, cov })
  }
  for (const h of holl) push('hollow', 'medium', h.el, `content covers ${(h.cov * 100).toFixed(1)}% of ${Math.round(h.el.getBoundingClientRect().width)}x${Math.round(h.el.getBoundingClientRect().height)}`)

  // ---- clipped text and overflow
  const clipped: DetectResult['clipped'] = []
  for (const el of all) {
    if (el.closest('.sr') || decor(el)) continue
    const cs = getComputedStyle(el)
    const clips = /hidden|clip/.test(cs.overflowX) || /hidden|clip/.test(cs.overflowY)
    if (!clips || !vis(el)) continue
    const dx = el.scrollWidth - el.clientWidth, dy = el.scrollHeight - el.clientHeight
    if ((dx > 2 || dy > 2) && el.clientWidth > 0) {
      const text = visibleText(el)
      if (!text) continue
      const r = el.getBoundingClientRect()
      clipped.push({ selector: cssPath(el), kind: cs.textOverflow === 'ellipsis' ? 'ellipsis' : 'clip', box: absBox(r), text: text.slice(0, 80), scroll: { w: el.scrollWidth, h: el.scrollHeight }, client: { w: el.clientWidth, h: el.clientHeight } })
    }
  }
  const px = Math.max(0, D.documentElement.scrollWidth - window.innerWidth)
  return { findings: out, overflow: { scrollWidth: D.documentElement.scrollWidth, innerWidth: window.innerWidth, px }, clipped: clipped.slice(0, 40), loadingNow: uniqLoad.length, elements: all.length }
}
