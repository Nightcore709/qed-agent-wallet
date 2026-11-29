/**
 * R15 lane UX-B: evaluates one expression in the page of a route of the running design fixture and prints the result.
 *   QED_FIXTURE_FILE=data/design-fixture.json node scripts/r15-ux-b-eval.ts <route> <width> "<js expression>"
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
const app = join(import.meta.dirname, '..')
const fx = JSON.parse(readFileSync(process.env.QED_FIXTURE_FILE ?? join(app, 'data', 'design-fixture.json'), 'utf8')) as { base: string; cookie: string }
const [route = '/', w = '1440', expr = 'document.title'] = process.argv.slice(2)
const eq = fx.cookie.indexOf('=')
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const ctx = await browser.newContext({ viewport: { width: Number(w), height: 900 }, reducedMotion: 'reduce', colorScheme: process.env.QED_SCHEME === 'dark' ? 'dark' : 'light' })
if (process.env.QED_ANON !== '1') await ctx.addCookies([{ name: fx.cookie.slice(0, eq), value: fx.cookie.slice(eq + 1), domain: new URL(fx.base).hostname, path: '/', httpOnly: true, sameSite: 'Lax' }])
const page = await ctx.newPage()
await page.goto(fx.base + route, { waitUntil: 'domcontentloaded' })
await page.waitForLoadState('networkidle').catch(() => {})
await page.waitForTimeout(1200)
console.log(JSON.stringify(await page.evaluate(expr), null, 1))
await browser.close()
