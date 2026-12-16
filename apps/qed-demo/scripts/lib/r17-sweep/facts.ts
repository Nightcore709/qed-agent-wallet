/** R17 sweep: in-page measurements that are not findings. Each function runs inside the page and is self-contained. */

/** Words in `main`, counted as scripts/uiux-shots.ts counts them (so the figures compare with the R16 ones), and a named panel's. */
export function wordsInPage(panelSelectors: string[]): { words: number; panel: { selector: string; words: number } | null } {
  const count = (el: HTMLElement | null): number => ((el?.innerText ?? '').trim().split(/\s+/).filter(Boolean).length)
  const main = document.querySelector('main') as HTMLElement | null
  let panel: { selector: string; words: number } | null = null
  for (const s of panelSelectors) { const el = document.querySelector(s) as HTMLElement | null; if (el) { panel = { selector: s, words: count(el) }; break } }
  // uiux-shots counts ''.split(/\s+/).length (1 for an empty page); this keeps that method exactly
  return { words: ((main?.innerText ?? '').trim().split(/\s+/).length), panel: panel ?? (void count, null) }
}

/** Every visible text node with a not-real-money word. Not findings: the list that drives those labels from a money mode. */
export function modeWordsInPage(): { text: string; selector: string; words: string[] }[] {
  const RE = /\b(paper|practice|simulated|simulation|synthetic|generated|test token|valueless|demo|not real|sandbox)\b/gi
  const cssPath = (el: Element): string => {
    const parts: string[] = []
    let cur: Element | null = el
    while (cur && cur !== document.body && parts.length < 9) {
      let s = cur.tagName.toLowerCase()
      if (cur.id && !/\d{3,}|:/.test(cur.id)) { parts.unshift(`${s}#${cur.id}`); break }
      const cls = Array.from(cur.classList).filter((c) => !/\d{3,}|^css-|^_|[A-Za-z0-9]{14,}/.test(c)).slice(0, 2)
      s += cls.map((c) => `.${c}`).join('')
      const p: Element | null = cur.parentElement
      if (p) { const same = Array.from(p.children).filter((x) => x.tagName === cur!.tagName); if (same.length > 1) s += `:nth-of-type(${same.indexOf(cur) + 1})` }
      parts.unshift(s); cur = p
    }
    return parts.join(' > ')
  }
  const out: { text: string; selector: string; words: string[] }[] = []
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let n = w.nextNode() as Text | null; n; n = w.nextNode() as Text | null) {
    const t = (n.nodeValue ?? '').replace(/\s+/g, ' ').trim()
    if (!t) continue
    const found = t.match(RE)
    if (!found) continue
    const p = n.parentElement
    if (!p || p.closest('script,style,noscript,template')) continue
    const cv = (p as HTMLElement).checkVisibility
    if (typeof cv === 'function' && !p.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue
    const r = document.createRange(); r.selectNodeContents(n)
    if (!Array.from(r.getClientRects()).some((q) => q.width > 0 && q.height > 0)) continue
    out.push({ text: t.slice(0, 140), selector: cssPath(p), words: found.map((x) => x.toLowerCase()) })
  }
  return out
}

/** Tabs of the page: role=tab buttons, in order, with which one is selected. */
export function tabsInPage(): { label: string; selected: boolean }[] {
  return Array.from(document.querySelectorAll('main [role=tab]')).filter((e) => (e as HTMLElement).checkVisibility?.() !== false).map((e) => ({ label: (e.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40), selected: e.getAttribute('aria-selected') === 'true' }))
}

/** Internal links in main, the section tabs and the bar, for the route crawl. */
export function linksInPage(): string[] {
  const hrefs = new Set<string>()
  for (const a of Array.from(document.querySelectorAll('a[href]'))) {
    const h = a.getAttribute('href') ?? ''
    if (!h.startsWith('/') || h.startsWith('//') || h.startsWith('/api')) continue
    hrefs.add(h)
  }
  return [...hrefs]
}

/** The closed notice the app draws for a closed page, and any inline "closed to you" sentence. */
export function noticeInPage(): { closedPage: boolean; text: string; inline: string[] } {
  const c = document.querySelector('[data-testid="closed-page"]') as HTMLElement | null
  const note = c?.querySelector('p')?.textContent?.trim() ?? ''
  const inline: string[] = []
  const w = document.createTreeWalker(document.querySelector('main') ?? document.body, NodeFilter.SHOW_TEXT)
  for (let n = w.nextNode() as Text | null; n; n = w.nextNode() as Text | null) {
    const t = (n.nodeValue ?? '').replace(/\s+/g, ' ').trim()
    if (/not offered for your home currency|your home currency is|closed to you rather than/i.test(t) && !c?.contains(n)) inline.push(t.slice(0, 200))
  }
  return { closedPage: !!c, text: note, inline: inline.slice(0, 6) }
}
