/**
 * R15 lane UX-B: photographs routes of a running design fixture as tiles one window high (so each can be read
 * at full size) and measures what a screenshot cannot show.
 *
 *   QED_FIXTURE_FILE=data/design-fixture.json node scripts/r15-ux-b-walk.ts <label> <routes comma list> [widths] [themes] [zoom2]
 *
 * widths default 1440,1024,768,390,320. `zoom2` measures real 200% zoom the way a 640 px CSS viewport with a device
 * scale factor of 2 does (the layout equivalent of 200% at 1280 px). Writes evidence/design/<label>/<route>-<w>-<theme>-<n>.png
 * QED_ANON=1 opens the routes signed out (the sign-in and sign-up screens). It prints, per route and width: page height, sideways overflow, controls under 24 px and under 44 px, and
 * controls whose own text is clipped. The session cookie is read from the fixture file at run time and never printed.
 */
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
import { overflowPx } from '../browser/support/overflow.ts'

const app = join(import.meta.dirname, '..')
const fx = JSON.parse(readFileSync(process.env.QED_FIXTURE_FILE ?? join(app, 'data', 'design-fixture.json'), 'utf8')) as { base: string; cookie: string }
const [label = 'walk', routesArg = '/earn', widthsArg = '1440,1024,768,390,320', themesArg = 'dark', zoom = ''] = process.argv.slice(2)
// The stack canonicalises 127.0.0.1 to localhost (server/api.ts, passkeys need a domain). Each context here is a fresh,
// isolated headless profile, so its localhost cookie cannot reach any other browser or the review build.
import { fixtureBase } from './lib/target.ts'
// D-268: never the review build, whatever QED_UI or the fixture file says
const base = fixtureBase(process.env.QED_UI ?? fx.base)
const out = join(app, 'evidence', 'design', label)
mkdirSync(out, { recursive: true })
const eq = fx.cookie.indexOf('=')
const [name, value] = [fx.cookie.slice(0, eq), fx.cookie.slice(eq + 1)]
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const tile = Number(process.env.QED_TILE ?? 900)
const noTiles = process.env.QED_NOTILES === '1'

for (const route of routesArg.split(',')) {
  for (const theme of themesArg.split(',')) {
    for (const w of widthsArg.split(',').map(Number)) {
      const dsf = zoom === 'zoom2' ? 2 : 1
      const ctx = await browser.newContext({ viewport: { width: w, height: 900 }, colorScheme: theme === 'light' ? 'light' : 'dark', deviceScaleFactor: dsf, reducedMotion: 'reduce' })
      if (process.env.QED_ANON !== '1') await ctx.addCookies([{ name, value, domain: new URL(base).hostname, path: '/', httpOnly: true, sameSite: 'Lax' }])
      const page = await ctx.newPage()
      const errors: string[] = []
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 160)) })
      page.on('pageerror', (e) => errors.push(`pageerror ${String(e).slice(0, 200)}`))
      await page.goto(base + route, { waitUntil: 'domcontentloaded' })
      await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {})
      await page.waitForTimeout(Number(process.env.QED_WAIT ?? 1500))
      // QED_CLICK="Create an account" presses that button (by its name) before the page is read and photographed
      if (process.env.QED_CLICK) { await page.getByRole('button', { name: process.env.QED_CLICK, exact: true }).first().click(); await page.waitForTimeout(700) }
      const m = await page.evaluate(() => {
        const de = document.documentElement
        const vis = (e: Element) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' }
        const sel = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=tab],[role=link]'
        const small24: string[] = []; const small44: string[] = []; const clipped: string[] = []
        for (const e of Array.from(document.querySelectorAll(sel))) {
          if (!vis(e)) continue
          const r = e.getBoundingClientRect()
          const t = ((e as HTMLElement).innerText || e.getAttribute('aria-label') || e.id || e.tagName).trim().replace(/\s+/g, ' ').slice(0, 36)
          const inline = getComputedStyle(e).display === 'inline' && e.tagName === 'A'
          if (!inline && (r.width < 24 || r.height < 24)) small24.push(`${e.tagName.toLowerCase()}#${e.id}"${t}" ${Math.round(r.width)}x${Math.round(r.height)}`)
          else if (!inline && (r.width < 44 || r.height < 44)) small44.push(`${t} ${Math.round(r.width)}x${Math.round(r.height)}`)
          const el = e as HTMLElement
          if (el.scrollWidth > el.clientWidth + 2 && getComputedStyle(el).overflowX !== 'visible' && el.clientWidth > 0) clipped.push(`${t} sw${el.scrollWidth}>cw${el.clientWidth}`)
        }
        return { h: de.scrollHeight, over: de.scrollWidth - de.clientWidth, small24, small44: small44.length, small44Sample: small44.slice(0, 6), clipped: clipped.slice(0, 6), title: document.querySelector('h1')?.textContent ?? '', junk: Array.from(new Set((document.body.innerText.match(/\\'|\bundefined\b|\bNaN\b|\[object|\{\{|\bnull\b/g) ?? []))).join(',') }
      })
      const past = await overflowPx(page) // element right edges: scrollWidth cannot see content clipped by an overflow-hidden ancestor (R15)
      const slug = (route.replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '') || 'home') + (process.env.QED_CLICK ? '-' + process.env.QED_CLICK.toLowerCase().replace(/[^a-z0-9]+/g, '_') : '')
      let n = 0
      if (!noTiles) {
        for (let y = 0; y < m.h && n < Number(process.env.QED_MAXTILES ?? 12); y += tile) {
          await page.screenshot({ path: join(out, `${slug}-${w}${dsf === 2 ? 'z2' : ''}-${theme}-${n}.png`), clip: { x: 0, y, width: w, height: Math.min(tile, m.h - y) }, fullPage: true })
          n++
        }
      }
      console.log(`${route} ${w}${dsf === 2 ? '@2x' : ''} ${theme}: h=${m.h} overflowX=${m.over} pastEdge=${past} tiles=${n} <24:${m.small24.length}${m.small24.length ? ' ' + JSON.stringify(m.small24.slice(0, 4)) : ''} <44:${m.small44} ${m.clipped.length ? 'clipped ' + JSON.stringify(m.clipped) : ''}${m.junk ? ' JUNK[' + m.junk + ']' : ''}${errors.length ? ' ERR ' + errors.join('|') : ''}`)
      await ctx.close()
    }
  }
}
await browser.close()
