// Probe (design lane, round 3, item 1): the steps of browser/tests/cross-browser-r15.spec.ts:99 ("a draft") in Firefox against the
// lane's own stack, printing every console error and page error with the step it came in. A fresh password account is made through
// the sign-up page (the stack allows it); nothing is signed or sent.
//   QED_WALK_BASE=http://localhost:<port> node <this file> [firefox|webkit|chrome]
import { randomBytes } from 'node:crypto'
import { chromium, firefox, type Page, webkit } from '@playwright/test'
const base = process.env.QED_WALK_BASE!
const which = process.argv[2] ?? 'firefox'
const b = which === 'webkit' ? await webkit.launch() : which === 'chrome' ? await chromium.launch({ channel: 'chrome' }) : await firefox.launch()
const logs: string[] = []
let step = 'start'
try {
  const ctx = await b.newContext({ baseURL: base, viewport: { width: 1280, height: 860 } })
  const page: Page = await ctx.newPage()
  page.on('console', (m) => { if (m.type() === 'error') logs.push(`[${step}] console: ${m.text().slice(0, 400)}`) })
  page.on('pageerror', (e) => logs.push(`[${step}] pageerror: ${e.name}: ${e.message.slice(0, 300)}`))
  const handle = `ffp${Date.now().toString(36)}`, password = `${randomBytes(9).toString('base64url')} phrase`
  step = 'sign up'
  await page.goto('/')
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByText('Choose your handle (optional)').click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill('Meera Test')
  await page.getByLabel('Email', { exact: true }).fill(`${handle}@example.in`)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Create account', exact: true }).click()
  step = 'passkey offer'
  await page.getByRole('heading', { name: 'Faster, more secure access' }).waitFor({ timeout: 60_000 })
  await page.getByRole('button', { name: 'Not now' }).click()
  step = 'set-up'
  await page.getByRole('button', { name: 'Open the household' }).click()
  await page.getByRole('button', { name: 'Open the household' }).waitFor({ state: 'detached', timeout: 60_000 })
  step = 'composer'
  await page.goto('/instructions/new?kind=goal')
  await page.getByRole('heading', { level: 1 }).first().waitFor()
  await page.getByLabel('What it is for').fill('Holiday in March')
  await page.getByLabel('How much').fill('60000')
  await page.getByLabel('By', { exact: true }).fill(new Date(Date.now() + 200 * 86_400_000).toISOString().slice(0, 10))
  await page.waitForTimeout(800)
  step = 'save draft'
  await page.getByRole('button', { name: 'Save as a draft' }).click()
  // as the spec does: the next page is loaded at once, so a transition the click started meets a document being hidden
  if (process.env.PROBE_WAIT === '1') await page.waitForTimeout(1500)
  step = 'instructions'
  await page.goto('/instructions')
  await page.getByText(/Holiday in March/).first().waitFor({ timeout: 30_000 })
  await page.waitForTimeout(1000)
  await ctx.close()
} catch (e) { logs.push(`[${step}] probe stopped: ${(e as Error).message.slice(0, 300)}`) } finally { await b.close() }
console.log(`${which}: ${logs.length ? `\n${logs.join('\n')}` : 'no errors'}`)
