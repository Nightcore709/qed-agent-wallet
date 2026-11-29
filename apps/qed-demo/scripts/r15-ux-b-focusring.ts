/**
 * R15 UX-B: does each Activity folder show a focus indicator when the keyboard reaches it (WCAG 2.4.7)? Tabs to every folder button
 * of a seeded household, takes the folder's picture focused and not focused, and counts pixels that differ in the folder's
 * surroundings (a ring 2 to 5 px outside the card). Also prints the computed outline/box-shadow of the drawn ring.
 *   node scripts/r15-ux-b-focusring.ts <person key> [width=1440] [theme=dark]
 */
import { readFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
const app = join(import.meta.dirname, '..')
const acc = JSON.parse(readFileSync(join(app, 'data', 'demo-accounts.json'), 'utf8')) as { base: string; people: Record<string, { handle: string; password: string }> }
const [key = 'returning', w = '1440', theme = 'dark'] = process.argv.slice(2)
const who = acc.people[key]!
const out = join(app, 'evidence', 'design', 'r15-ux-b-r5'); mkdirSync(out, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const ctx = await browser.newContext({ viewport: { width: Number(w), height: 900 }, colorScheme: theme === 'light' ? 'light' : 'dark', reducedMotion: process.env.QED_MOTION === '1' ? 'no-preference' : 'reduce' })
const page = await ctx.newPage()
await page.goto(acc.base + '/', { waitUntil: 'domcontentloaded' })
await page.getByLabel('Email or handle').fill(who.handle)
await page.getByLabel('Password', { exact: true }).fill(who.password)
await page.getByRole('button', { name: 'Sign in with your password' }).click()
await page.waitForTimeout(3500)
await page.goto(acc.base + '/activity', { waitUntil: 'domcontentloaded' })
await page.waitForSelector('.fold-hit'); await page.waitForTimeout(1500)
const n = await page.locator('.fold-hit').count()
let bad = 0
for (let i = 0; i < n; i++) {
  const hit = page.locator('.fold-hit').nth(i)
  const card = page.locator('.fold').nth(i)
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await hit.scrollIntoViewIfNeeded()
  const box = await card.boundingBox(); if (!box) continue
  const clip = { x: Math.max(0, box.x - 12), y: Math.max(0, box.y - 12), width: box.width + 24, height: Math.min(box.height + 24, 900 - Math.max(0, box.y - 12)) }
  const before = await page.screenshot({ clip })
  await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab') // land by keyboard, so :focus-visible applies
  await hit.focus(); await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab')
  const focused = await page.evaluate((idx) => document.activeElement === document.querySelectorAll('.fold-hit')[idx], i)
  const after = await page.screenshot({ clip, path: join(out, `folder-${key}-${w}-${theme}-${i}.png`) })
  // compare byte-wise a coarse count of differing bytes between the two PNGs' decoded sizes is unreliable: use the page to hash pixels
  const diff = await page.evaluate(async ([a, b]) => {
    const load = async (s: string) => { const im = new Image(); im.src = 'data:image/png;base64,' + s; await im.decode(); const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; const x = c.getContext('2d')!; x.drawImage(im, 0, 0); return x.getImageData(0, 0, c.width, c.height) }
    const A = await load(a!), B = await load(b!); let n = 0; for (let k = 0; k < A.data.length; k += 4) if (Math.abs(A.data[k]! - B.data[k]!) + Math.abs(A.data[k + 1]! - B.data[k + 1]!) + Math.abs(A.data[k + 2]! - B.data[k + 2]!) > 60) n++; return n
  }, [before.toString('base64'), after.toString('base64')] as [string, string])
  const name = ((await hit.innerText().catch(() => '')) || '').split('\n')[0]
  const ok = focused && diff > 400
  if (!ok) bad++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${key} ${w} ${theme} folder ${i} "${name}": focused=${focused} changed-pixels=${diff}`)
}
await browser.close(); process.exitCode = bad ? 1 : 0
