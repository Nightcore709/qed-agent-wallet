/**
 * R15 UX-A: Home (and optionally other routes) against the right edge in Chrome, Firefox and WebKit, with the QA lane's own
 * measure (browser/support/overflow.ts: every element's right edge, not scrollWidth), at 320, 360 and 390 px, dark and light,
 * for the seeded returning household, the seeded business owner and a household made new here (made in Chrome with a virtual
 * passkey; its session cookie is carried to the other engines). Passwords are read from the seed's file when this runs and
 * are never printed.
 *
 *   node scripts/r15-ux-a-edge.ts <base> <accounts file> [route,route] [chrome,firefox,webkit]
 */
import { readFileSync } from 'node:fs'
import { chromium, firefox, webkit, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { overflowCulprits, overflowPx } from '../browser/support/overflow.ts'

const [base = 'http://localhost:6674', file = 'data/r15-demo-accounts.json', routesArg = '/', enginesArg = 'chrome,firefox,webkit'] = process.argv.slice(2)
const people = (JSON.parse(readFileSync(file, 'utf8')) as { people: Record<string, { handle: string; password: string }> }).people
const routes = routesArg.split(',')
const engines: Record<string, () => Promise<Browser>> = { chrome: () => chromium.launch({ channel: 'chrome', headless: true }), firefox: () => firefox.launch({ headless: true }), webkit: () => webkit.launch({ headless: true }) }

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle').catch(() => undefined)
  await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]') && document.fonts.status === 'loaded', undefined, { timeout: 25_000 }).catch(() => undefined)
  await page.waitForTimeout(1500)
}
async function password(ctx: BrowserContext, who: string): Promise<void> {
  const page = await ctx.newPage()
  await page.goto(base + '/')
  await page.getByLabel('Email or handle').fill(people[who]!.handle)
  await page.getByLabel('Password', { exact: true }).fill(people[who]!.password)
  await page.getByRole('button', { name: 'Sign in with your password' }).click()
  await page.waitForTimeout(3500)
  await page.close()
}

// a household made new, in Chrome, with a virtual passkey
const chrome = await engines.chrome!()
const cctx = await chrome.newContext({ viewport: { width: 1280, height: 800 }, locale: 'en-IN' })
const cp = await cctx.newPage()
await cp.addInitScript(() => { (window as unknown as { qedTestAutofill: boolean }).qedTestAutofill = false })
const cdp = await cctx.newCDPSession(cp)
await cdp.send('WebAuthn.enable', { enableUI: false })
await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
const handle = `edge${Date.now().toString(36)}`
await cp.goto(base + '/')
await cp.getByRole('button', { name: 'Create an account' }).click()
await cp.getByRole('button', { name: 'Use a passkey instead' }).click()
await cp.getByLabel('Handle').fill(handle)
await cp.getByLabel('Name to sign with').fill(`Edge ${handle}`)
await cp.getByRole('button', { name: 'Create account with a passkey' }).click()
await cp.getByRole('button', { name: 'Continue' }).click()
await cp.getByRole('button', { name: 'Open the household' }).click()
await cp.waitForTimeout(2500)
const fresh = await cctx.storageState()
await chrome.close()

const households: [string, (ctx: BrowserContext) => Promise<void>][] = [['returning', (c) => password(c, 'returning')], ['business.owner', (c) => password(c, 'business.owner')], ['new', async () => undefined]]
let worst = 0
for (const eng of enginesArg.split(',')) {
  const b = await engines[eng]!()
  for (const [who, login] of households) for (const scheme of ['dark', 'light'] as const) {
    let ctx = await b.newContext({ viewport: { width: 390, height: 800 }, colorScheme: scheme, reducedMotion: 'reduce', locale: 'en-IN', timezoneId: 'Asia/Kolkata', ...(who === 'new' ? { storageState: fresh } : {}) })
    await login(ctx)
    let page = await ctx.newPage()
    for (const spec of (process.env.QED_WIDTHS ?? '320,360,390').split(',')) {
      const [w, scale] = spec.split('@').map(Number) as [number, number | undefined]
      // "720@2": 720 CSS px at two device pixels each, the layout equivalent of 200% browser zoom at 1440 px
      if (scale && scale !== 1) { await ctx.close(); ctx = await b.newContext({ viewport: { width: w, height: 800 }, deviceScaleFactor: scale, colorScheme: scheme, reducedMotion: 'reduce', locale: 'en-IN', timezoneId: 'Asia/Kolkata', ...(who === 'new' ? { storageState: fresh } : {}) }); await login(ctx); page = await ctx.newPage() }
      await page.setViewportSize({ width: w, height: 800 })
      for (const route of routes) {
        await page.goto(base + route); await settle(page)
        const px = await overflowPx(page)
        worst = Math.max(worst, px)
        const line = `${eng} ${who} ${scheme} ${spec} ${route}: ${px} px`
        if (px > 0) { const c = await overflowCulprits(page); console.log(line, JSON.stringify(c.slice(0, 4))) } else console.log(line)
      }
    }
    await ctx.close()
  }
  await b.close()
}
console.log(`worst: ${worst} px`)
process.exit(worst > 0 ? 1 : 0)
