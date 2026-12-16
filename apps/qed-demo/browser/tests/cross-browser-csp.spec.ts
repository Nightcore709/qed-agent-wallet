/**
 * R17 FIX-STICKY: a browser's violation reports past the endpoint's limit are dropped quietly (204), not refused (429).
 *
 * WebKit refuses one inline style for every native dropdown it draws (RISK-117) and reports each refusal to /api/csp-report.
 * The endpoint takes 30 reports a minute from one address (REPORTS_PER_IP_MINUTE) and 300 from everyone (REPORTS_ALL_MINUTE);
 * past either it answered 429, which a browser shows as a console error, so a busy Safari user read errors, and once 300 a
 * minute arrived from everyone every Safari user's reports failed. Past the limit a report is now answered 204 and dropped:
 * nothing reaches the log, as before, and both limits are unchanged (server/headers.test.ts holds the server's side).
 *
 * In WebKit, a password account (WebKit has no virtual authenticator) loads a page with dropdowns until more than 30 reports
 * have gone: no console error appears beyond the refusals themselves (RISK-117: counted and attached, as
 * cross-browser-r15.spec.ts does), and every report the page is seen to send is answered 204. Chrome and Firefox draw their
 * dropdowns without a refusal and send no report, so the journey is WebKit's alone.
 */
import { randomBytes } from 'node:crypto'
import { expect, test } from '../support/test.ts'
import { allowSignups } from '../support/stack.ts'
import { fillHousehold } from '../support/household.ts' // R17 G-SETUP: every set-up field, typed

const REFUSAL = /Refused to apply a stylesheet because its hash, its nonce/
/** WebKit's words for a read that the next page load cancelled (docs/handoff/r17/specs/PARITY-results.md); the loads below cause them. */
const CANCELLED = /due to access control checks/
/** A page with several native dropdowns, for a household that has just opened. */
const DROPDOWNS = '/instructions/new?kind=goal'

test('in WebKit, more than 30 violation reports in a minute from one address raise no console error', async ({ page, browserName }) => {
  test.skip(browserName !== 'webkit', 'only WebKit refuses an inline style for each native dropdown it draws (RISK-117), so only it sends these reports')
  test.setTimeout(240_000)
  let refusals = 0, cancelled = 0, watching = false
  const errors: string[] = [], sent: string[] = [], answered: number[] = []
  page.on('pageerror', (e) => { if (CANCELLED.test(e.message)) cancelled++; else if (watching) errors.push(`pageerror: ${e.message}`) })
  page.on('console', (m) => {
    if (m.type() !== 'error') return
    if (REFUSAL.test(m.text())) { refusals++; return }
    if (CANCELLED.test(m.text())) { cancelled++; return }
    if (watching) errors.push(`console: ${m.text()} (${m.location().url})`)
  })
  page.on('request', (r) => { if (new URL(r.url()).pathname === '/api/csp-report') sent.push(r.method()) })
  page.on('response', (r) => { if (new URL(r.url()).pathname === '/api/csp-report') answered.push(r.status()) })

  // a password account, opened as the person would open it
  allowSignups()
  const handle = `csp${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
  await page.goto('/')
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByText('Choose your handle (optional)').click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill('Meera Test')
  await page.getByLabel('Email', { exact: true }).fill(`${handle}@example.in`)
  await page.getByLabel('Password', { exact: true }).fill(`${randomBytes(9).toString('base64url')} phrase`)
  await page.getByRole('button', { name: 'Create account', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Faster, more secure access' })).toBeVisible()
  await page.getByRole('button', { name: 'Not now' }).click()
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)

  // the page with dropdowns, loaded again and again until more than 30 reports have gone (well inside the limit's minute)
  watching = true
  const gone = (): number => Math.max(sent.length, refusals)
  const started = Date.now()
  let loads = 0
  while (gone() <= 30 && loads < 40) {
    await page.goto(DROPDOWNS)
    await expect(page.locator('select').first()).toBeVisible({ timeout: 20_000 })
    await page.waitForTimeout(300)
    loads++
  }
  // the last reports are answered, and anything the browser writes of them is written
  await page.waitForTimeout(2_000)
  watching = false
  test.info().annotations.push({ type: 'csp-style-refusals', description: String(refusals) })
  test.info().annotations.push({ type: 'csp-reports', description: `${sent.length} sent, answered ${[...new Set(answered)].join(', ') || 'unseen'}, ${loads} loads in ${Math.round((Date.now() - started) / 1000)} s` })
  test.info().annotations.push({ type: 'reads-cancelled-by-a-load', description: String(cancelled) })
  console.log(`refusals ${refusals}; reports ${sent.length} sent, answered ${JSON.stringify(answered)}; ${loads} loads in ${Date.now() - started} ms; cancelled reads ${cancelled}; errors ${JSON.stringify(errors)}`)
  expect(gone(), 'more than 30 reports went').toBeGreaterThan(30)
  expect(Date.now() - started, 'inside one minute of the limit').toBeLessThan(60_000)
  expect(errors).toEqual([])
  expect(answered.filter((s) => s !== 204), 'every report is answered 204').toEqual([])
})
