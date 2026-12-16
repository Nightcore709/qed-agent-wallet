/**
 * browser/support/overflow.ts sees what scrollWidth cannot: a box drawn past the right edge of a page whose root clips sideways overflow. It
 * needs no stack (the page is built here); it proves the helper reads 0 for a page that fits, sees an overflowing box that scrollWidth misses,
 * and ignores a box inside a scrolling container that fits.
 */
import { expect, test } from '../support/test.ts'
import { overflowCulprits, overflowPx } from '../support/overflow.ts'

const page = (body: string, rootStyle = '') => `<!doctype html><html style="${rootStyle}"><body style="margin:0">${body}</body></html>`

test('a page that fits reads 0', async ({ page: p }) => {
  await p.setViewportSize({ width: 390, height: 800 })
  await p.setContent(page('<div style="width:300px">fits</div>'))
  expect(await overflowPx(p)).toBe(0)
})

test('a box past the edge of a page whose root clips is seen by its right edge', async ({ page: p }) => {
  await p.setViewportSize({ width: 390, height: 800 })
  await p.setContent(page('<div id="wallet" class="wide" style="width:600px">too wide</div>', 'overflow-x:hidden'))
  expect(await overflowPx(p)).toBeGreaterThan(150)
  const [c] = await overflowCulprits(p)
  expect(c!.selector).toContain('div#wallet')
  expect(c!.width).toBe(600)
  expect(c!.containerWidth).toBeLessThanOrEqual(390)
})

test('a wide table inside its own scrolling box that fits the page is not counted', async ({ page: p }) => {
  await p.setViewportSize({ width: 390, height: 800 })
  await p.setContent(page('<div style="overflow-x:auto;width:360px"><table style="width:900px"><tr><td>wide</td></tr></table></div>'))
  expect(await overflowPx(p)).toBe(0)
})

// the seeded failure: expected to fail, so this file is green only while the helper can fail
test('seeded failure: the check that a page fits fails for an overflowing box', async ({ page: p }) => {
  await p.setViewportSize({ width: 320, height: 800 })
  await p.setContent(page('<div style="width:900px">x</div>'))
  await expect(async () => { expect(await overflowPx(p)).toBe(0) }).rejects.toThrow()
})
