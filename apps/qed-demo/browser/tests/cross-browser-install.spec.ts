/**
 * R17 SPECS-W fault 5, in Chrome, Firefox and WebKit (the config's CROSS pattern takes this file): a first visit installs the
 * service worker and offers no update. src/main.tsx raised "A new version of QED is ready" (src/ui/update-line.tsx) whenever a
 * worker was waiting, and on a first install the new worker waits while it is 'installed', before it activates, with nothing
 * controlling the page; a fresh browser was offered an update, and its "Not now" took a click meant for the device step's
 * (password-prepared.spec, 11 Dec). Now a version is offered only when one waits and a worker already controls the page
 * (src/app/sw-register.ts updateWaiting; a real update is covered by its unit test).
 */
import { expect, test } from '../support/test.ts'

test('a first visit installs the service worker and offers no new version', async ({ page }) => {
  test.setTimeout(90_000)
  // every update event and every update line, counted from before the interface's own code runs
  await page.addInitScript(() => {
    const w = window as unknown as { __updates: number; __lines: number }
    w.__updates = 0
    w.__lines = 0
    window.addEventListener('qed:update-ready', () => { w.__updates++ })
    new MutationObserver(() => { if (document.querySelector('[data-testid="update-ready"]')) w.__lines++ }).observe(document, { childList: true, subtree: true })
  })
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
  // the worker installed and activated on this visit: the moment it waited as 'installed' has passed
  await expect.poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.active?.state ?? 'none'), { timeout: 30_000 }).toBe('activated')
  // nothing controlled this page (a first visit), so nothing was offered
  expect(await page.evaluate(() => navigator.serviceWorker.controller === null)).toBe(true)
  expect(await page.evaluate(() => (window as unknown as { __updates: number; __lines: number }).__updates)).toBe(0)
  expect(await page.evaluate(() => (window as unknown as { __updates: number; __lines: number }).__lines)).toBe(0)
  await expect(page.getByTestId('update-ready')).toHaveCount(0)
})
