import type { Page } from '@playwright/test'
/**
 * Earn folds finished work into one line (R15): a finished job, and finished milestones inside an open job. A journey that
 * asserts on a settled row opens the folds first, as a person would; this does so, and is safe to call when none is closed.
 */
export async function openFolds(page: Page): Promise<void> {
  // wait for what Earn is waiting for, not for a time: a page that is still opening ("Opening your work and earnings…", aria-busy) has no folds yet, and
  // finding none there is not finding none closed (earn-chain.spec.ts:175 failed alone on a quiet machine for exactly this, 29 Nov 2026)
  await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'), undefined, { timeout: 30_000 }).catch(() => undefined)
  for (let i = 0; i < 6; i++) {
    const closed = page.locator('details.er-done:not([open]) > summary, .er-msfold > details:not([open]) > summary')
    if ((await closed.count()) === 0) return
    await closed.first().click()
  }
}
