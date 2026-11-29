/**
 * Photographs routes as a SEEDED household sees them (scripts/demo-stack.ts + demo-seed.ts), whole page, at the widths given.
 *   node scripts/r15-ux-a-look.ts <base> <who> <routes,comma> <widths,comma> <label> [dark|light] [accounts file]
 * Writes evidence/design/r15-ux-a/<label>/<who>-<route>-<width>.png. The password is read from the accounts file when this runs.
 */
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from '@playwright/test'

const [base = 'http://localhost:9640', who = 'returning', routesArg = '/', widthsArg = '1440,390', label = 'final', scheme = 'dark', file = 'data/r15-demo-accounts.json'] = process.argv.slice(2)
const a = (JSON.parse(readFileSync(file, 'utf8')) as { people: Record<string, { handle: string; password: string }> }).people[who]!
const out = join(import.meta.dirname, '..', 'evidence', 'design', 'r15-ux-a', label)
mkdirSync(out, { recursive: true })
const b = await chromium.launch({ channel: 'chrome', headless: true })
for (const w of widthsArg.split(',').map(Number)) {
  const ctx = await b.newContext({ viewport: { width: w, height: w < 600 ? 844 : 900 }, reducedMotion: 'reduce', colorScheme: scheme as 'dark' | 'light', locale: 'en-IN', timezoneId: 'Asia/Kolkata' })
  const p = await ctx.newPage()
  const errors: string[] = []
  p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 140)) })
  await p.goto(base + '/')
  await p.getByLabel('Email or handle').fill(a.handle)
  await p.getByLabel('Password', { exact: true }).fill(a.password)
  await p.getByRole('button', { name: 'Sign in with your password' }).click()
  await p.waitForTimeout(3500)
  for (const r of routesArg.split(',')) {
    await p.goto(base + r)
    await p.waitForLoadState('networkidle').catch(() => undefined)
    await p.waitForFunction(() => !document.querySelector('[aria-busy="true"]') && document.fonts.status === 'loaded', undefined, { timeout: 20_000 }).catch(() => undefined)
    await p.waitForTimeout(1500)
    await p.evaluate(() => document.querySelectorAll<HTMLElement>('.dock, .topbar').forEach((e) => { e.style.visibility = 'hidden' }))
    const f = `${who}-${r === '/' ? 'home' : r.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '')}-${w}${scheme === 'light' ? '-light' : ''}.png`
    if (process.env.SEL) { await p.locator(process.env.SEL).first().screenshot({ path: join(out, f.replace('.png', `-${process.env.SELNAME ?? 'part'}.png`)) }); console.log(f, 'part'); continue }
    const clip = process.env.CLIP ? process.env.CLIP.split(',').map(Number) : null
    await p.screenshot({ path: join(out, clip ? f.replace('.png', `-y${clip[0]}.png`) : f), fullPage: true, ...(clip ? { clip: { x: 0, y: clip[0]!, width: w, height: clip[1]! - clip[0]! } } : {}) })
    const over = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    console.log(f, over > 0 ? `OVERFLOW ${over}px` : 'ok', errors.length ? `errors: ${errors.slice(0, 2).join(' | ')}` : '')
  }
  await ctx.close()
}
await b.close()
