/**
 * R15 UX-B: measures a SEEDED household (scripts/demo-stack.ts + scripts/demo-seed.ts) by element right edges, with the shared helper
 * browser/support/overflow.ts, and controls under 24 px. It signs in with the seeded password at run time (read from
 * data/demo-accounts.json, never printed) and opens pages only.
 *
 *   node scripts/r15-ux-b-seeded.ts <person key e.g. business.owner> <routes,comma> [widths=320,360,390,768] [themes=dark,light]
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, firefox, webkit } from '@playwright/test'
import { overflowCulprits } from '../browser/support/overflow.ts'
const app = join(import.meta.dirname, '..')
const acc = JSON.parse(readFileSync(join(app, 'data', 'demo-accounts.json'), 'utf8')) as { base: string; people: Record<string, { handle: string; password: string }> }
const [key = 'business.owner', routesArg = '/workspace/desk', widthsArg = '320,360,390,768', themesArg = 'dark,light'] = process.argv.slice(2)
const who = acc.people[key]; if (!who) throw new Error(`no ${key}`)
// QED_ENGINE=webkit|firefox measures in that engine (default: the system Chrome)
const browser = process.env.QED_ENGINE === 'webkit' ? await webkit.launch() : process.env.QED_ENGINE === 'firefox' ? await firefox.launch() : await chromium.launch({ channel: 'chrome', headless: true })
let bad = 0
for (const theme of themesArg.split(',')) for (const w of widthsArg.split(',').map(Number)) {
  const ctx = await browser.newContext({ viewport: { width: w, height: 900 }, colorScheme: theme === 'light' ? 'light' : 'dark', reducedMotion: 'reduce' })
  const page = await ctx.newPage()
  await page.goto(acc.base + '/', { waitUntil: 'domcontentloaded' })
  await page.getByLabel('Email or handle').fill(who.handle)
  await page.getByLabel('Password', { exact: true }).fill(who.password)
  await page.getByRole('button', { name: 'Sign in with your password' }).click()
  await page.waitForTimeout(3500)
  for (const route of routesArg.split(',')) {
    // '/holdings#limit' opens Grow and sets the ticket's "How" to a limit order (a form field only: nothing is submitted)
    await page.goto(acc.base + route.replace('#limit', ''), { waitUntil: 'domcontentloaded' })
    await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {})
    await page.waitForTimeout(1800)
    if (route.endsWith('#limit')) { await page.getByLabel('How').first().selectOption('limit').catch(() => console.log('  (no How select found)')); await page.waitForTimeout(800) }
    if (process.env.QED_EVAL) console.log(JSON.stringify(await page.evaluate(process.env.QED_EVAL)))
    const c = await overflowCulprits(page)
    const small = await page.evaluate(() => Array.from(document.querySelectorAll('a,button,input,select,summary')).filter((e) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 1 && r.height > 0 && r.height < 24 && !(e.tagName === 'A' && cs.display === 'inline') && !e.closest('.sr') }).map((e) => `${e.tagName.toLowerCase()}.${String(e.className).slice(0, 20)} ${Math.round(e.getBoundingClientRect().width)}x${Math.round(e.getBoundingClientRect().height)}`).slice(0, 4))
    const ok = c.length === 0 && small.length === 0
    if (!ok) bad++
    console.log(`${ok ? 'PASS' : 'FAIL'} ${key} ${route} ${w} ${theme}: past-edge ${c.length}${c.length ? ' ' + JSON.stringify(c.slice(0, 3).map((x) => `${x.selector} +${x.past}`)) : ''} under24 ${small.length}${small.length ? ' ' + JSON.stringify(small) : ''}`)
  }
  await ctx.close()
}
await browser.close()
process.exitCode = bad ? 1 : 0
