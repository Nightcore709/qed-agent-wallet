/**
 * The checks every account's walk repeats (R15): the five layouts, 200% zoom (measured as 640 CSS px at device scale 2: the layout
 * equivalent of 200% at 1280), both themes, keyboard-only reading, Back and reload, and a seeded failure that proves the file can
 * fail. `commonWalk(key, routes)` registers them as tests of the file that calls it.
 */
import { expect, test } from './test.ts'
import { walkPage } from './keys.ts'
import { mainText, axeLines, enter, layoutPass, LAYOUTS, overflowX, ready, shot, ZOOM_200 } from './r15.ts'

export function commonWalk(key: string, routes: string[], o: { keyboardRoutes?: string[]; label?: string } = {}): void {
  const label = o.label ?? key.replace(/\./g, '-')
  test(`${label}: every page opens at 1440, 1024, 768, 390 and 320 px with no sideways scroll and no axe violation`, async ({ browser }) => {
    test.setTimeout(900_000)
    const e = await enter(browser, key)
    const found = await layoutPass(e, label, routes, LAYOUTS)
    await e.context.close()
    expect(found, found.join('\n')).toEqual([])
  })

  for (const theme of ['light', 'dark'] as const) {
    test(`${label}: 200% zoom (640 CSS px at scale 2, the layout equivalent of 200% at 1280) in the ${theme} theme: no sideways scroll, axe clean`, async ({ browser }) => {
      test.setTimeout(600_000)
      const e = await enter(browser, key, { width: ZOOM_200.width, height: ZOOM_200.height, scale: ZOOM_200.scale, theme })
      const found: string[] = []
      for (const r of routes) {
        await e.page.goto(r); await ready(e.page)
        const over = await overflowX(e.page)
        if (over > 0) found.push(`${label} ${r} at 200% (${theme}) scrolls sideways by ${over} px (${await shot(e.page, `${label}-${r.replace(/[/:]/g, '_') || 'home'}-zoom200-${theme}`)})`)
        for (const v of await axeLines(e.page)) found.push(`${label} ${r} at 200% (${theme}): axe ${v}`)
      }
      await e.context.close()
      expect(found, found.join('\n')).toEqual([])
    })
  }

  test(`${label}: a keyboard alone walks the pages: every stop shows focus, in order, with no trap`, async ({ browser }) => {
    test.setTimeout(600_000)
    const e = await enter(browser, key)
    for (const r of o.keyboardRoutes ?? routes.slice(0, 4)) { await e.page.goto(r); await ready(e.page); await walkPage(e.page) }
    await e.context.close()
  })

  test(`${label}: Back and reload keep the place`, async ({ browser }) => {
    test.setTimeout(240_000)
    const e = await enter(browser, key)
    const [a, b, c] = [routes[0]!, routes[1] ?? '/', routes[2] ?? '/']
    await e.page.goto(a); await ready(e.page)
    await e.page.goto(b); await ready(e.page)
    await e.page.goto(c); await ready(e.page)
    await e.page.goBack(); await ready(e.page)
    expect(new URL(e.page.url()).pathname).toBe(b)
    await e.page.goBack(); await ready(e.page)
    expect(new URL(e.page.url()).pathname).toBe(a)
    await e.page.goForward(); await e.page.reload(); await ready(e.page)
    expect(new URL(e.page.url()).pathname).toBe(b)
    await expect(e.page.getByRole('heading', { level: 1 }).first()).toBeVisible()
    await e.context.close()
  })

  test(`${label}: every page reads as a person would: no escape, "undefined", NaN, [object or bare null in what is shown, and a sum the page states adds up`, async ({ browser }) => {
    test.setTimeout(300_000)
    const e = await enter(browser, key)
    const found: string[] = []
    const money = (t: string): number => Math.round(Number(t.replace(/[^\d.]/g, '')) * 100)
    for (const r of routes) {
      await e.page.goto(r); await ready(e.page)
      const text = await e.page.locator('body').innerText()
      for (const [name, re] of [['a backslash escape', /\\[nrtu"'’]/], ['"undefined"', /\bundefined\b/], ['NaN', /\bNaN\b/], ['[object', /\[object /], ['a bare null', /\bnull\b/], ['an HTML entity', /&(#\d+|[a-z]+);/]] as const) {
        const m = re.exec(text)
        if (m) found.push(`${label} ${r}: shows ${name}: "${text.slice(Math.max(0, m.index - 40), m.index + 40).replace(/\s+/g, ' ')}" (${await shot(e.page, `${label}-${r.replace(/[/:]/g, '_') || 'home'}-text`)})`)
      }
      // "X free + Y kept = Z in your bank" (and with "+ W held"): the sum a reader does
      const t = await mainText(e.page)
      for (const m of t.matchAll(/([^\s]*[\d,]+\.\d\d) free \+ ([^\s]*[\d,]+\.\d\d) kept(?: \+ ([^\s]*[\d,]+\.\d\d) held)? = ([^\s]*[\d,]+\.\d\d)/g)) {
        const sum = money(m[1]!) + money(m[2]!) + (m[3] ? money(m[3]) : 0)
        if (sum !== money(m[4]!)) found.push(`${label} ${r}: "${m[0]}" does not add up (${sum / 100} against ${money(m[4]!) / 100})`)
      }
    }
    await e.context.close()
    expect(found, found.join('\n')).toEqual([])
  })

  // a second seeded failure: the layout check sees a page that scrolls sideways (a 2,000 px box is put into the page), so it is expected to fail
  test(`${label}: seeded failure, the layout check sees a page that scrolls sideways`, async ({ browser }) => {
    const e = await enter(browser, key, { width: 390, height: 844 })
    await e.page.goto(routes[0]!); await ready(e.page)
    await e.page.evaluate(() => { const d = document.createElement('div'); d.style.cssText = 'width:2000px;height:10px'; document.body.appendChild(d) })
    // the check that must fail is run and its failure asserted: this test reads green only while the layout check can see the box
    expect(await overflowX(e.page), 'an injected 2,000 px box is seen').toBeGreaterThan(1000)
    await e.context.close()
  })

  // the seeded failures: each runs a check that must fail and asserts that it does (they read green while the checks can fail)
  test(`${label}: seeded failure, a control that does not exist is not found`, async ({ browser }) => {
    const e = await enter(browser, key)
    await e.page.goto(routes[0]!)
    await expect(expect(e.page.getByRole('button', { name: 'This control does not exist' })).toBeVisible({ timeout: 3000 })).rejects.toThrow()
    await e.context.close()
  })
}
