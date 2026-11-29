/**
 * R15 UX-B round 3: every Activity folder button opens with a real mouse click and with the keyboard (Tab to it, Enter), at 1440 and
 * 390 px, and a focused folder is never wholly hidden by the dock. Reads the design fixture; opens folders only.
 *   node scripts/r15-ux-b-folders.ts
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
const app = join(import.meta.dirname, '..')
const fx = JSON.parse(readFileSync(process.env.QED_FIXTURE_FILE ?? join(app, 'data', 'design-fixture.json'), 'utf8')) as { base: string; cookie: string }
const eq = fx.cookie.indexOf('=')
const browser = await chromium.launch({ channel: 'chrome', headless: true })
let bad = 0
for (const w of [1440, 390]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: w === 390 ? 844 : 900 }, reducedMotion: 'reduce' })
  await ctx.addCookies([{ name: fx.cookie.slice(0, eq), value: fx.cookie.slice(eq + 1), domain: new URL(fx.base).hostname, path: '/', httpOnly: true, sameSite: 'Lax' }])
  const page = await ctx.newPage()
  await page.goto(fx.base + '/activity', { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.fold-hit', { timeout: 20_000 })
  await page.waitForTimeout(1500)
  const n = await page.locator('.fold-hit').count()
  for (let i = 0; i < n; i++) {
    const btn = page.locator('.fold-hit').nth(i)
    const name = ((await btn.innerText()).split('\n')[0] ?? '').trim()
    for (const how of ['click', 'keyboard'] as const) {
      await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForSelector('.fold-hit'); await page.waitForTimeout(900)
      const b = page.locator('.fold-hit').nth(i)
      if (how === 'click') { await b.scrollIntoViewIfNeeded(); await b.click() } else { await b.focus(); await page.keyboard.press('Enter') }
      await page.waitForTimeout(500)
      const opened = (await b.getAttribute('aria-expanded')) === 'true'
      // is the focused folder wholly under the dock? (keyboard: after focus, as the browser scrolls it)
      const hidden = await page.evaluate((idx) => {
        const e = document.querySelectorAll<HTMLElement>('.fold-hit')[idx]!; const r = e.getBoundingClientRect()
        const dock = document.querySelector<HTMLElement>('.dock')?.getBoundingClientRect()
        if (!dock) return false
        return r.top >= dock.top && r.bottom <= dock.bottom
      }, i)
      const ok = opened && !hidden
      if (!ok) bad++
      console.log(`${ok ? 'PASS' : 'FAIL'}  ${w}px ${how.padEnd(8)} folder "${name}": opened=${opened} wholly-under-dock=${hidden}`)
    }
  }
  await ctx.close()
}
await browser.close()
process.exitCode = bad ? 1 : 0
