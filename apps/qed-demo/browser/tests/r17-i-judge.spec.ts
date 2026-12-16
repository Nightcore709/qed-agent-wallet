/**
 * R17 I-JUDGE: /judge is a judge's three-minute tour. At the top, in order, the five things worth seeing (src/screens/judge-view.ts
 * TOUR), each one tap into the example household at the page that shows it, each with one short sentence; the demonstration and the
 * evidence below it as they were. Every tap is driven here, where it works: signed out (the tap opens the example, then its page)
 * and inside the example (each a link), at 375 and 1440 px, light and dark. In the example, /judge draws no step on a blockchain
 * wallet (the example has none).
 */
import { AxeBuilder } from '@axe-core/playwright'
import { expect, type Page, test } from '../support/test.ts'
import { force, query } from '../support/stack.ts'
import { overflowPx } from '../support/overflow.ts'
import { useQedSuggestions } from '../support/compose.ts'

const STOPS = ['Open the example', 'Pay the electricity bill', 'Set a goal and sign it', 'Follow one decision end to end', 'Ask QED a question']
const TOUR_H = 'QED in three minutes'
// ten examples an hour from one address (server/example-account.ts): every journey here comes from the suite's one address
const allowExamples = (): void => { force("DELETE FROM rate_limits WHERE key >= 'example:' AND key < 'example;'") }
const AXE = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
const axeOf = async (page: Page, region: string): Promise<string[]> =>
  (await new AxeBuilder({ page: page as never }).include(region).withTags(AXE).analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((x) => x.target.join(' ')).join(', ')}`)
const stop = (page: Page, i: number) => page.getByRole('list', { name: 'The tour, in order' }).getByRole('link', { name: new RegExp(`^${STOPS[i]}`) })
const newest = () => query<{ id: string }>(`SELECT id FROM users WHERE kind = 'example' ORDER BY created_at DESC, id DESC LIMIT 1`)[0]!
const banner = (page: Page) => page.getByRole('note', { name: 'Example household' })
// a journey that stops half way still ends its example, as the visitor would (three may be open from one address at once)
test.afterEach(async ({ page }) => {
  await page.evaluate(async () => {
    const s = await (await fetch('/api/session', { headers: { 'x-qed-client': 'web' } })).json() as { example?: unknown; csrf?: string }
    if (s.example && s.csrf) await fetch('/api/auth/example/end', { method: 'POST', headers: { 'content-type': 'application/json', 'x-qed-client': 'web', 'x-qed-csrf': s.csrf }, body: '{}' })
  }).catch(() => undefined)
})
async function endExample(page: Page): Promise<void> {
  // an example is ended once nothing of it is on its way (server/records.ts moneyInFlight): its first payments, made as it opens, are
  // carried out and settle on paper within seconds; until then "End it" is refused, and says so
  const ex = newest()
  const inFlight = (): number => query<{ n: number }>(`SELECT (SELECT COUNT(*) FROM actions WHERE user_id = ? AND kind = 'payment' AND state <> 'done')
    + (SELECT COUNT(*) FROM pv_payments WHERE user_id = ? AND state IN ('pending', 'unknown'))
    + (SELECT COUNT(*) FROM holds WHERE user_id = ? AND released_at IS NULL)
    + (SELECT COUNT(*) FROM balances b JOIN accounts a ON a.id = b.account_id WHERE a.user_id = ? AND a.code = 'clear:pay' AND b.amount_text <> '0') n`, ex.id, ex.id, ex.id, ex.id)[0]!.n
  await expect.poll(inFlight, { timeout: 90_000 }).toBe(0)
  await banner(page).getByRole('button', { name: 'End the example' }).click()
  await page.getByRole('button', { name: 'End it', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Try QED with an example household' })).toBeVisible()
}

for (const width of [375, 1440]) for (const scheme of ['light', 'dark'] as const) {
  test(`the tour leads /judge and every tap works in the example, at ${width} px, ${scheme}`, async ({ page }) => {
    test.setTimeout(300_000)
    allowExamples()
    await page.setViewportSize({ width, height: 900 })
    await page.emulateMedia({ colorScheme: scheme })
    const shot = (name: string) => page.screenshot({ path: test.info().outputPath(`${name}-${width}-${scheme}.png`), animations: 'disabled' })

    // signed out: the page's first heading is the tour, on the first screen, its five steps in order, each with its one line
    await page.goto('/judge')
    const head = page.getByRole('heading', { level: 1, name: TOUR_H })
    await expect(head).toBeVisible()
    expect((await head.boundingBox())!.y, 'the tour starts on the first screen').toBeLessThan(900)
    const rows = page.getByRole('list', { name: 'The tour, in order' }).locator(':scope > li')
    await expect(rows).toHaveCount(5)
    for (const [i, s] of STOPS.entries()) await expect(rows.nth(i)).toContainText(s)
    if (width >= 1440) expect((await rows.nth(4).boundingBox())!.y + (await rows.nth(4).boundingBox())!.height, 'all five steps on the first screen').toBeLessThanOrEqual(900)
    // the demonstration and the evidence follow, as they were
    await expect(page.getByRole('heading', { level: 2, name: 'How QED decides' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Other evidence, kept apart from the demonstration' })).toBeVisible()
    expect(await overflowPx(page)).toBe(0)
    expect(await axeOf(page, 'section.jg-tour')).toEqual([])
    await shot('tour-signed-out')

    // step 2, signed out: one tap opens the example at its electricity bill's payment, filled in; approved with one tap; its receipt
    await stop(page, 1).click()
    await page.waitForURL(/\/pay\?bill=[^#]+#pay-review$/, { timeout: 30_000 })
    await expect(banner(page)).toBeVisible()
    const ex = newest()
    const see = page.getByRole('button', { name: 'See what this would do' })
    await expect(see).toBeVisible()
    await expect(page.getByText('BESCOM Electricity').first()).toBeVisible()
    expect(await overflowPx(page)).toBe(0)
    await shot('pay-review')
    await see.click()
    const sheet = page.getByRole('dialog')
    await sheet.getByRole('button', { name: 'Approve and send in the example' }).click()
    await expect(sheet).toBeHidden({ timeout: 30_000 })
    const receipt = page.getByRole('link', { name: 'Its record and receipt' })
    await expect(receipt).toBeVisible({ timeout: 90_000 })
    await receipt.click()
    await expect(page.getByText('Receipt kept')).toBeVisible({ timeout: 30_000 })
    expect(query<{ method: string }>(`SELECT DISTINCT method FROM approvals WHERE user_id = ? AND purpose = 'action' AND confirmed_at IS NOT NULL`, ex.id)).toEqual([{ method: 'example' }])
    await shot('pay-receipt')

    // back at /judge, inside the example: the tour first again, every step a link; no step on a wallet it has not got
    await page.goto('/judge')
    await expect(page.getByRole('heading', { level: 1, name: TOUR_H })).toBeVisible()
    expect((await page.getByRole('heading', { level: 1, name: TOUR_H }).boundingBox())!.y, 'the tour starts on the first screen').toBeLessThan(900)
    await expect(rows).toHaveCount(5)
    await expect(stop(page, 1), 'the bill, paid, leads to its record and receipt').toHaveAttribute('href', /^\/record\/[^/]+$/)
    await expect(page.getByText(/Set up the blockchain wallet|Sign the example mandate|One decision for your blockchain wallet/)).toHaveCount(0)
    await expect(page.locator('ol.jg-flow'), 'the demonstration\'s six steps only').toHaveCount(1)
    expect(await overflowPx(page)).toBe(0)
    expect(await axeOf(page, 'section.jg-tour')).toEqual([])
    await shot('tour-example')

    // step 3: the goal composer, previewed as it is typed, signed in the example and put in force (the whole of it at 1440, light)
    await stop(page, 2).click()
    await page.waitForURL(/\/save\/auto\/new\?kind=goal$/, { timeout: 30_000 })
    await expect(page.getByLabel('What it is for')).toBeVisible()
    if (width >= 1440 && scheme === 'light') {
      const today = new Date(Date.now() + 19_800_000)
      await page.getByLabel('What it is for').fill('Holiday in March')
      await page.getByLabel('How much').fill('50000')
      await page.getByLabel('By', { exact: true }).fill(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 5, 0)).toISOString().slice(0, 10))
      await expect(page.locator('aside.pr-cw-live').getByRole('heading', { name: 'What signing would allow' })).toBeVisible()
      await useQedSuggestions(page)
      await shot('goal-preview')
      await page.getByRole('button', { name: 'Review and sign' }).click()
      await page.getByRole('dialog', { name: 'Sign this instruction' }).getByRole('button', { name: 'Sign and put in force in the example' }).click()
      await page.waitForURL(/\/(?:instructions|holdings\/regular|save\/auto|pay\/repeat)\/prg_/, { timeout: 30_000 })
      await expect(page.getByText(/Opening this page/)).toHaveCount(0)
      expect(query<{ n: number }>(`SELECT COUNT(*) n FROM programs WHERE user_id = ? AND kind = 'goal' AND state = 'active'`, ex.id)[0]!.n).toBe(2)
    }
    expect(await overflowPx(page)).toBe(0)
    await shot('goal')

    // step 4: the decision followed end to end, under Proof: the demonstration, its first case checked in this browser
    await page.goto('/judge')
    await stop(page, 3).click()
    await page.waitForURL(/\/judge#jgd-h$/, { timeout: 30_000 })
    const demoHead = page.getByRole('heading', { name: 'How QED decides' })
    await expect(demoHead).toBeInViewport()
    await expect(page.getByRole('link', { name: 'Proof', exact: true }).first()).toHaveAttribute('aria-current', 'page')
    const steps = page.getByRole('list', { name: 'The decision, in six steps' }).locator(':scope > li')
    await expect(steps).toHaveCount(6)
    await steps.first().getByText('Details of this step').click()
    await steps.first().getByRole('button', { name: /check the evidence/i }).click()
    await expect(steps.first().getByText(/Every hash matches, recomputed in this browser/)).toBeVisible()
    await demoHead.scrollIntoViewIfNeeded()
    await shot('follow')

    // step 5: Ask, a question asked and answered (on this test stack by the scripted test double, browser/support/ask-script.json)
    await page.goto('/judge')
    await stop(page, 4).click()
    await page.waitForURL(/\/ask$/, { timeout: 30_000 })
    await page.getByLabel('Your question').fill('Is now the right time to invest in the market?')
    await page.getByRole('button', { name: 'Ask', exact: true }).click()
    await page.waitForURL(/\/ask\?c=cnv_/, { timeout: 30_000 })
    await expect(page.locator('.ak-answer').first()).toBeVisible({ timeout: 30_000 })
    expect(await overflowPx(page)).toBe(0)
    await shot('ask')

    // step 1, inside the example: Home
    await page.goto('/judge')
    await stop(page, 0).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Your money' })).toBeVisible()
    await endExample(page)
  })
}

test('signed out, each other step opens the example at its own page in one tap, and Back returns to the tour', async ({ page }) => {
  test.setTimeout(240_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  const landed: Record<number, (p: Page) => Promise<void>> = {
    0: async (p) => { await p.waitForURL(/\/$/, { timeout: 30_000 }); await expect(p.getByRole('heading', { level: 1, name: 'Your money' })).toBeVisible() },
    2: async (p) => { await p.waitForURL(/\/save\/auto\/new\?kind=goal$/, { timeout: 30_000 }); await expect(p.getByLabel('What it is for')).toBeVisible() },
    3: async (p) => { await p.waitForURL(/\/judge#jgd-h$/, { timeout: 30_000 }); await expect(p.getByRole('heading', { name: 'How QED decides' })).toBeInViewport() },
    4: async (p) => { await p.waitForURL(/\/ask$/, { timeout: 30_000 }); await expect(p.getByLabel('Your question')).toBeVisible() },
  }
  for (const [i, check] of Object.entries(landed)) {
    allowExamples()
    await page.goto('/judge')
    await stop(page, Number(i)).click()
    await check(page)
    await expect(banner(page)).toBeVisible()
    expect(await overflowPx(page)).toBe(0)
    await page.screenshot({ path: test.info().outputPath(`signed-out-step-${Number(i) + 1}-1440.png`), animations: 'disabled' })
    if (i === '4') {
      // the step's page was added to the history: Back is the tour again, now inside the example
      await page.goBack()
      await expect(page.getByRole('heading', { level: 1, name: TOUR_H })).toBeVisible()
    }
    await endExample(page)
  }
})
