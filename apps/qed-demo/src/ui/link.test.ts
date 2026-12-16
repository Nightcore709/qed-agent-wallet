/**
 * R17 SPECS-W fault 2: the interface's Link (src/ui/kit.tsx) passes the aria-* attributes its call sites give it. It took
 * only `to`, `className` and `current`, so Home's "Not you?" link (src/screens/Home.tsx), given aria-label="Not you? Open
 * Security", was named only "Not you?" (browser/tests/notifications.spec.ts). Each accessible name still contains the link's
 * visible text (WCAG 2.5.3, label in name).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Link } from './kit.tsx'

const draw = (props: Record<string, unknown>, text: string): string => renderToStaticMarkup(createElement(Link, props as never, text))

describe('Link passes the aria-* attributes it is given', () => {
  it('names the link with its aria-label', () => {
    const html = draw({ to: '/security', className: 'btn sm quiet', 'aria-label': 'Not you? Open Security' }, 'Not you?')
    expect(html).toBe('<a href="/security" class="btn sm quiet" aria-label="Not you? Open Security">Not you?</a>')
  })

  it('passes every other aria-* attribute too', () => {
    const html = draw({ to: '/pay', 'aria-describedby': 'pay-why', 'aria-controls': 'pay-list', 'aria-expanded': false, 'aria-keyshortcuts': 'g p' }, 'Spend')
    expect(html).toContain('aria-describedby="pay-why"')
    expect(html).toContain('aria-controls="pay-list"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('aria-keyshortcuts="g p"')
  })

  it('marks the current page as before, and a page that is not current has no aria-current', () => {
    expect(draw({ to: '/', current: true }, 'Home')).toBe('<a href="/" aria-current="page">Home</a>')
    expect(draw({ to: '/', current: false }, 'Home')).toBe('<a href="/">Home</a>')
  })

  it('every Link given an aria-label in the interface has a name that contains its visible text (WCAG 2.5.3)', () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : p.endsWith('.tsx') ? [p] : [] })
    const found: string[] = []
    for (const file of walk(join(import.meta.dirname, '..'))) {
      for (const m of readFileSync(file, 'utf8').matchAll(/<Link\b[^>]*?\saria-label="([^"]+)"[^>]*>([^<{]+)<\/Link>/g)) {
        found.push(m[1]!)
        expect(m[1]!.toLowerCase(), `${file}: "${m[1]}" names a link that shows "${m[2]}"`).toContain(m[2]!.trim().toLowerCase())
      }
    }
    expect(found).toContain('Not you? Open Security')
  })
})
