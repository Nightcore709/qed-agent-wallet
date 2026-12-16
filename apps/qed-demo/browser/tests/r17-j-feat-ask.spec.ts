/**
 * R17 round J, J-FEAT: Ask's first questions fit the household with no model too (an installation without one, or with its model
 * budget spent): the example, which saves for one goal and owes on its card, is offered its goal and its card among the questions
 * QED answers from its records, and "Is my goal on track?" is answered from them, naming the goal, labelled as QED's own answer,
 * with nothing removed by the claim check. In the example household on an extra stack with no model (startExtraStack's default),
 * at 375 and 1440 px, light and dark. Fails on 4cd3b851 first: the starters there were the same for every household.
 */
import { expect, test } from '../support/test.ts'
import { extraPort, startExtraStack } from '../support/stack.ts'
import { STARTER } from '../../src/screens/ask-starters.ts'

// its own stack, on a port no other journey uses; its wallet-service address is the stack's own next port, closed (the stack
// starts no wallet service), so nothing outside the stack is reached
const PORT = extraPort(330)
let s: Awaited<ReturnType<typeof startExtraStack>>
test.beforeAll(async () => { s = await startExtraStack(PORT, { QED_PRESENTATION: '1', QED_RAIL_URL: `http://127.0.0.1:${PORT + 1}` }) })
test.afterAll(async () => { await s?.stop() })

test('without a model, the example is offered its goal and its card, and "Is my goal on track?" is answered from its records, at 375 and 1440 px', async ({ browser }) => {
  test.setTimeout(240_000)
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await ctx.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto(`${s.base}/`)
  await page.getByRole('button', { name: 'Try QED with an example household' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Your money' })).toBeVisible({ timeout: 30_000 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  for (const width of [375, 1440]) for (const colorScheme of ['light', 'dark'] as const) {
    await page.setViewportSize({ width, height: 900 }); await page.emulateMedia({ colorScheme })
    await page.goto(`${s.base}/ask`)
    await expect(page.getByText('QED answers from your records the questions they decide', { exact: false }).first()).toBeVisible({ timeout: 20_000 })
    const start = page.getByRole('region', { name: 'Start with' })
    await expect(start).toBeVisible()
    expect(await start.getByRole('button').allInnerTexts(), `the example's first questions without a model at ${width} px`)
      .toEqual([STARTER.timing, STARTER.goal, STARTER.cardRecords, STARTER.emergency, STARTER.due])
    await page.screenshot({ path: test.info().outputPath(`ask-records-start-${width}-${colorScheme}.png`), fullPage: true, animations: 'disabled' })
  }

  await page.setViewportSize({ width: 1440, height: 900 }); await page.emulateMedia({ colorScheme: 'light' })
  await page.goto(`${s.base}/ask`)
  await page.getByRole('region', { name: 'Start with' }).getByRole('button', { name: STARTER.goal }).click()
  await expect(page.getByLabel('Your question')).toHaveValue(STARTER.goal)
  await page.getByRole('button', { name: /^Ask$/ }).click()
  const reply = page.locator('.ak-turn').last()
  await expect(reply.getByText('Worked out by QED from your records; no model was asked')).toBeVisible({ timeout: 30_000 })
  // the example's one goal, by its name, with its own figures
  await expect(reply.locator('.ak-answer')).toContainText(/^(Yes: Holiday in Kerala is on track\.|Not yet: Holiday in Kerala is ₹[\d,]+(\.\d\d)? short)/)
  await expect(reply).not.toContainText('QED removed')
  await reply.scrollIntoViewIfNeeded()
  await page.screenshot({ path: test.info().outputPath('ask-records-goal-1440-light.png'), animations: 'disabled' })
  expect(errors).toEqual([])
  await ctx.close()
})
