/**
 * R17 round J, J-FEAT: a statement or a receipt to print or keep as a PDF (src/ui/print.tsx). Paper is light: while a page
 * prints it is drawn in the day theme whatever the screen's, and the person's own choice comes back after. The printed page
 * opens, above its own heading, with the kind of money in the server's words and when it was printed.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { enterPrint, printNoteWords, type ThemeRoot } from './print.tsx'

const root = (theme?: string): ThemeRoot => ({ dataset: theme === undefined ? {} : { theme } })

describe('printing in the day theme', () => {
  it('draws a page in the night theme in the day theme while it prints, and puts the night theme back after', () => {
    const r = root('dark')
    const restore = enterPrint(r)
    expect(r.dataset.theme).toBe('light')
    restore()
    expect(r.dataset.theme).toBe('dark')
  })

  it('follows the system again after printing when the person chose no theme (no attribute is left behind)', () => {
    const r = root()
    const restore = enterPrint(r)
    expect(r.dataset.theme).toBe('light')
    restore()
    expect('theme' in r.dataset).toBe(false)
  })

  it('leaves the day theme as it was', () => {
    const r = root('light')
    const restore = enterPrint(r)
    expect(r.dataset.theme).toBe('light')
    restore()
    expect(r.dataset.theme).toBe('light')
  })
})

describe('R17 J-FIX-D: the paper gets the day theme at once, with reduced motion too', () => {
  // styles/base.css makes every change a .01 ms transition under reduced motion, so the night theme's light ink was still drawn when
  // the browser drew the paper, at once after beforeprint (r17-j-feat.spec.ts read luminance 0.873, 3 of 3 runs)
  it('marks the page as printing while it prints, and clears the mark after', () => {
    for (const theme of ['dark', 'light', undefined]) {
      const r = root(theme)
      const restore = enterPrint(r)
      expect(r.dataset.printing).toBe('')
      restore()
      expect('printing' in r.dataset).toBe(false)
    }
  })

  it('while a page is marked as printing, nothing on it transitions or animates (styles/screens/print.css)', () => {
    const css = readFileSync(new URL('../styles/screens/print.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const rule = /([^{}]+)\{([^{}]*)\}/g
    const found = [...css.matchAll(rule)].find((m) => m[1]!.includes('[data-printing]'))
    expect(found, 'a rule for the page while it prints').toBeTruthy()
    const selectors = found![1]!.split(',').map((x) => x.trim())
    expect(selectors).toEqual(expect.arrayContaining([':root[data-printing]', '[data-printing] *', '[data-printing] *::before', '[data-printing] *::after']))
    expect(found![2]).toMatch(/transition: none !important/)
    expect(found![2]).toMatch(/animation: none !important/)
  })
})

describe('the line a printed page opens with', () => {
  it('says the kind of money in the server\'s words, and when it was printed', () => {
    expect(printNoteWords('Paper money', '15 Dec 2026, 16:10 IST')).toBe('Paper money · Printed from QED on 15 Dec 2026, 16:10 IST')
    expect(printNoteWords('Test money', '15 Dec 2026, 16:10 IST')).toBe('Test money · Printed from QED on 15 Dec 2026, 16:10 IST')
  })

  it('names no kind of money where the server gives none (live)', () => {
    expect(printNoteWords(null, '15 Dec 2026, 16:10 IST')).toBe('Printed from QED on 15 Dec 2026, 16:10 IST')
  })
})
