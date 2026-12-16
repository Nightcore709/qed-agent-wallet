/**
 * R17 SPECS-W fault 3, in Chrome, Firefox and WebKit (the config's CROSS pattern takes this file): leaving Earn before its chain
 * and directory modules have come is not an error on the page. Earn fetched them ahead without catching
 * (src/screens/Earn.tsx), so when the next page load cancelled those fetches, Firefox raised "error loading dynamically imported
 * module" and WebKit "TypeError: Importing a module script failed." as uncaught errors (cross-browser.spec, 11 Dec). Those chunks
 * were cancelled, never refused: files are served before every request limit (server/api.ts, serveStatic). Here the two chunks
 * are held back until Earn has been left, so the cancellation happens on every run rather than by chance.
 *
 * The service worker is blocked so that page.route sees the chunk requests (public/sw.js answers no /assets/ request itself).
 */
import { randomBytes } from 'node:crypto'
import type { Route } from '@playwright/test'
import { expect, type Page, test } from '../support/test.ts'
import { allowSignups } from '../support/stack.ts'
import { fillHousehold } from '../support/household.ts' // R17 G-SETUP: every set-up field, typed

test.use({ actionTimeout: 30_000, serviceWorkers: 'block' })

async function passwordAccount(page: Page): Promise<void> {
  allowSignups()
  const handle = `pf${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
  await page.goto('/')
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByText('Choose your handle (optional)').click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill('Meera Test')
  await page.getByLabel('Email', { exact: true }).fill(`${handle}@example.in`)
  await page.getByLabel('Password', { exact: true }).fill(`${randomBytes(9).toString('base64url')} phrase`)
  await page.getByRole('button', { name: 'Create account', exact: true }).click()
  await page.getByRole('button', { name: 'Not now' }).click()
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
}

test('leaving Earn before its chain and directory modules have come raises no error on the page', async ({ page }) => {
  test.setTimeout(120_000)
  await passwordAccount(page)
  const errors: string[] = []
  // WebKit also reports a data read that the next page load cancelled as an error naming its address ("…/api/spending due to access
  // control checks.", seen on 11 Dec with no failed request reported for it), though the interface catches that failure
  // (src/lib/core.ts api, then useData). cross-browser-r15.spec sets every such message aside; here only one about an /api/ read is,
  // never one about a module.
  page.on('pageerror', (e) => errors.push(e.message))
  const cancelledRead = (m: string): boolean => /\/api\/\S* due to access control checks\.?$/.test(m)
  const held: Route[] = []
  // A fetch of either module asked for once Earn is being left is ended at once, as the navigation would end it, never held: on
  // 14 Dec (block 1 on f39ebccc, Firefox; its trace) a second fetch of earn-chain began 18 ms after the next page's request, after the
  // held ones had been ended; held for good, it kept the next page's load from firing (a two-minute time-out).
  let left = false
  await page.route(/\/assets\/earn-(chain|directory)-[\w-]+\.js$/, (route) => { if (left) void route.abort('aborted').catch(() => undefined); else held.push(route) })
  await page.goto('/earn')
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
  // both modules were asked for ahead of their use, and neither has come
  await expect.poll(() => held.map((r) => /^\/assets\/(earn-(?:chain|directory))-/.exec(new URL(r.request().url()).pathname)?.[1]).sort()).toEqual(['earn-chain', 'earn-directory'])
  // Earn is left, and its two fetches end as a navigation ends them: cancelled, before they came. They are ended here rather
  // than left to the browser because Firefox does not end a request paused by page.route when the page moves on, and the next
  // page's load then never fires (seen on 11 Dec, a two-minute time-out).
  left = true
  const leaving = page.goto('/protect')
  await Promise.all(held.map((r) => r.abort('aborted').catch(() => undefined)))
  await leaving
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
  // The instrument and the barrier: a rejection left uncaught on purpose IS reported as an error on the page. Events come in
  // order, so once it is seen, any error the cancelled fetches raised on leaving Earn has been seen before it.
  const control = page.waitForEvent('pageerror')
  await page.evaluate('void Promise.reject(new Error("the control, left uncaught on purpose"))')
  const seen = (await control).message
  expect(seen).toContain('the control, left uncaught on purpose')
  expect(errors.filter((m) => m !== seen && !cancelledRead(m))).toEqual([])
})
