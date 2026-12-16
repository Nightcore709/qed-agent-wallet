/**
 * The clipped-overflow measure (R15). `document.documentElement.scrollWidth - clientWidth`, which the suite's layout checks use, reads 0 when the
 * root or body clips sideways overflow (overflow-x hidden or clip): content is then cut off at the right edge with no scrollbar and nothing
 * fails. These helpers measure every visible element's right edge against the viewport instead, ignoring what a scrolling or clipping box that
 * itself fits inside the viewport contains (a table with its own horizontal scroll) and fixed-position elements.
 *
 *   overflowPx(page)       the largest distance in CSS pixels that any element is drawn past the right edge (0 when the page fits)
 *   overflowCulprits(page) the elements that do it: selector, their width and right edge, and the nearest container's width
 *
 * Specs whose layout checks should use overflowPx instead of scrollWidth are listed in docs/research/qed-qa-reliability/20261128-r15-walk-defects.md.
 */
import type { Page } from '@playwright/test'

export interface Culprit { selector: string; text: string; width: number; right: number; past: number; container: string; containerWidth: number }

const MEASURE = `(() => {
  const vw = document.documentElement.clientWidth
  const out = []
  const sel = (el) => { const parts = []; for (let n = el; n && n !== document.body && parts.length < 4; n = n.parentElement) { let s = n.tagName.toLowerCase(); if (n.id) s += '#' + n.id; else if (n.classList.length) s += '.' + Array.from(n.classList).slice(0, 2).join('.'); parts.unshift(s) } return parts.join(' > ') }
  for (const el of Array.from(document.body.querySelectorAll('*'))) {
    const r = el.getBoundingClientRect()
    if (!r.width || !r.height || r.right <= vw + 1) continue
    const cs = getComputedStyle(el)
    if (cs.position === 'fixed' || cs.visibility === 'hidden' || cs.display === 'none' || cs.opacity === '0') continue
    let boxed = false
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const o = getComputedStyle(p).overflowX
      if ((o === 'auto' || o === 'scroll' || o === 'hidden' || o === 'clip') && p.getBoundingClientRect().right <= vw + 1) { boxed = true; break }
      if (getComputedStyle(p).position === 'fixed') { boxed = true; break }
    }
    if (boxed) continue
    const c = el.parentElement
    out.push({ selector: sel(el), text: (el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 50), width: Math.round(r.width), right: Math.round(r.right), past: Math.round(r.right - vw), container: c ? sel(c) : '', containerWidth: c ? Math.round(c.getBoundingClientRect().width) : 0 })
  }
  const doc = document.documentElement.scrollWidth - vw
  return { doc, out }
})()`

export async function overflowCulprits(page: Page): Promise<Culprit[]> {
  const r = (await page.evaluate(MEASURE)) as { doc: number; out: Culprit[] }
  // the outermost offenders first: an element's children past the edge are listed with it, so keep the widest "past" per selector prefix
  return r.out.sort((a, b) => b.past - a.past)
}

export async function overflowPx(page: Page): Promise<number> {
  const r = (await page.evaluate(MEASURE)) as { doc: number; out: Culprit[] }
  return Math.max(r.doc, ...r.out.map((c) => c.past), 0)
}
