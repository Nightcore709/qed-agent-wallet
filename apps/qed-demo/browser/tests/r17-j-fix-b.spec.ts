/**
 * R17 J-FIX-B: the pages the review of round J changed, in the example household, at 1440 and 375 px (screenshots light and dark when
 * QED_SHOTS is set).
 *  1. The money on its way between the bank and the investments (overview.inTransit): words true of all of it on Home and My accounts,
 *     each opening Grow. Nothing is on its way in the example on the test stack, so its words are read where a fund order waits
 *     (fund-states.spec.ts) and the sale's-money case in src/screens/in-transit.r17-j-fix.test.ts; here no page says "with the fund
 *     house" when nothing is with it.
 *  3. Ask's starting questions (src/screens/ask-starters.ts), drawn at both widths.
 *  4. The blockchain wallet's page inside the example says where a wallet is set up, and Settle up opens it (nav-wayfinding.r17-j.spec.ts
 *     walks the other ways in).
 */
import { join } from 'node:path'
import { expect, type Page, test } from '../support/test.ts'
import { overflowPx } from '../support/overflow.ts'
import { force } from '../support/stack.ts'

const allowExamples = (): void => { force("DELETE FROM rate_limits WHERE key >= 'example:' AND key < 'example;'") }
test.afterEach(async ({ page }) => {
  await page.evaluate(async () => {
    for (let i = 0; i < 30; i++) {
      const s = await (await fetch('/api/session', { headers: { 'x-qed-client': 'web' } })).json() as { example?: unknown; csrf?: string }
      if (!s.example || !s.csrf) return
      const r = await fetch('/api/auth/example/end', { method: 'POST', headers: { 'content-type': 'application/json', 'x-qed-client': 'web', 'x-qed-csrf': s.csrf }, body: '{}' })
      if (r.ok) return
      await new Promise((done) => setTimeout(done, 1000))
    }
  }).catch(() => undefined)
})

const view = async (page: Page, name: string): Promise<void> => {
  if (!process.env.QED_SHOTS) return
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    await page.screenshot({ path: join(process.env.QED_SHOTS, `${name}-${scheme}.png`), animations: 'disabled' })
  }
  await page.emulateMedia({ colorScheme: 'light' })
}

for (const [label, size] of [['computer', { width: 1440, height: 900 }], ['phone', { width: 375, height: 812 }]] as const) {
  test(`the example's money on its way, its Ask starters and its wallet page, on a ${label}`, async ({ page }) => {
    test.setTimeout(150_000)
    await page.setViewportSize(size)
    allowExamples()
    await page.goto('/')
    await page.getByRole('button', { name: 'Try QED with an example household' }).first().click()
    await expect(page.locator('[data-example="banner"]')).toBeVisible()
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Here is your money')
    const main = page.locator('main')
    const inTransit = () => page.evaluate(async () => ((await (await fetch('/api/home', { headers: { 'x-qed-client': 'web' } })).json()) as { overview: { inTransit: number } }).overview.inTransit)
    // R17 K-EXAMPLE: the example opens later in its stack's first seconds (its six months are written first), so a liquid fund whose NAV
    // is on record by then is bought as it opens and is on its way to the fund house until the fund desk's next pass (a few seconds)
    await expect.poll(inTransit, { message: 'nothing on its way in the example once the fund desk has passed (fund-states.spec.ts reads the words where a fund order waits)', timeout: 30_000 }).toBe(0)
    await page.reload()
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Here is your money')
    await expect(main.getByText(/with the fund house|on its way to or from your investments/i)).toHaveCount(0)
    for (const path of ['/accounts', '/holdings']) {
      await page.goto(path)
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      await expect(main.getByText(/with the fund house|on its way to or from your investments/i), path).toHaveCount(0)
    }

    // Ask's first questions (this stack has a model, so the records' list, with "What do I owe in the next 30 days?", is read on the
    // stack without one: r17-j-feat-ask.spec.ts)
    await page.goto('/ask')
    const start = page.getByRole('region', { name: 'Start with' })
    await expect(start).toBeVisible({ timeout: 20_000 })
    expect(await overflowPx(page)).toBe(0)
    await start.scrollIntoViewIfNeeded()
    await view(page, `jfixb-${label}-ask`)

    await page.goto('/settle')
    await expect(page).toHaveURL(/\/vault$/)
    await expect(main.getByText('Blockchain wallets are set up in your own account', { exact: true })).toBeVisible()
    await expect(main.getByRole('button', { name: 'Create your own account' })).toBeVisible()
    await expect(main.getByRole('link', { name: 'Back to Protect' })).toBeVisible()
    expect(await overflowPx(page)).toBe(0)
    await view(page, `jfixb-${label}-wallet`)
  })
}
