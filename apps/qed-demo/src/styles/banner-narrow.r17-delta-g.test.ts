/**
 * R17 DELTA-G D-09: a banner keeps its shape at narrow widths. Its fully rounded ends (--r-pill) turned the device-zone notice,
 * four lines at 320 and 375 px, into an oval that crowded its first and last lines; at 640 px and below it is a rounded box.
 */
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const css = readFileSync(new URL('./components.css', import.meta.url), 'utf8')

it('D-09: a banner is a rounded box, not a pill, at 640 px and below', () => {
  const at = css.indexOf('R17 DELTA-G D-09')
  expect(at).toBeGreaterThan(-1)
  expect(css.slice(at)).toMatch(/@media \(max-width: 640px\)\s*\{\s*\.banner\s*\{[^}]*border-radius:\s*var\(--r-md\)/)
})
