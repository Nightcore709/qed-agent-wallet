/**
 * R17 I-ASK: Ask with no model (an installation without one, or with its model budget spent) still answers the questions a
 * household's records decide, in the owner's standard shape: a conclusion first, what drives it, the alternatives and what
 * would change it, every figure from the records, labelled as QED's own answer. Here in the example household on an extra stack
 * with no model (startExtraStack's default), at 375 and 1440 px, light and dark.
 */
import { AxeBuilder } from '@axe-core/playwright'
import { expect, type Page, test } from '../support/test.ts'
import { extraPort, startExtraStack } from '../support/stack.ts'
import { overflowPx } from '../support/overflow.ts'

const AXE = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
const axeOf = async (page: Page, region: string): Promise<string[]> =>
  (await new AxeBuilder({ page: page as never }).include(region).withTags(AXE).analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((x) => x.target.join(' ')).join(', ')}`)

// one stack for both tests: one worker (server/browser-suite.test.ts), on a port no other journey uses; its wallet-service address is a
// closed port of the suite's own block (offset 2: no journey's stack takes it), so nothing outside the stack is reached
test.describe.configure({ mode: 'serial' })
let s: Awaited<ReturnType<typeof startExtraStack>>
test.beforeAll(async () => { s = await startExtraStack(extraPort(7), { QED_PRESENTATION: '1', QED_RAIL_URL: `http://127.0.0.1:${extraPort(2)}` }) })
test.afterAll(async () => { await s?.stop() })

for (const width of [375, 1440]) {
  test(`with no model, Ask answers "How much should I keep for emergencies?" from the example's records, at ${width} px`, async ({ browser }) => {
    test.setTimeout(150_000)
    const ctx = await browser.newContext({ viewport: { width, height: 900 } })
    const page = await ctx.newPage()
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await page.goto(`${s.base}/`)
    await page.getByRole('button', { name: 'Try QED with an example household' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Your money' })).toBeVisible()
    await page.goto(`${s.base}/ask`)

    // what Ask does without a model, said as what it does; the composer is open, and the starters are questions it answers
    const note = page.getByText('QED answers from your records the questions they decide', { exact: false }).first()
    await expect(note).toBeVisible()
    await expect(page.getByText('No model is connected on this QED installation')).toHaveCount(0)
    await expect(page.getByLabel('Your question')).toBeEnabled()
    // I-JUDGE's findings, through the lead: the example approves with its own one tap (never a passkey), and it is offered a question
    // its own figures answer, not a blockchain wallet's, which it does not have
    await expect(page.locator('.ak-lede')).toContainText("The example approves with one tap, recorded as the example's.")
    expect(await page.locator('.ak').innerText()).not.toMatch(/passkey/i)
    await expect(page.getByText('Your blockchain wallet')).toHaveCount(0)
    if (width >= 1200) await expect(page.getByText('Your own figures')).toBeVisible()
    await page.screenshot({ path: test.info().outputPath(`ask-start-${width}-light.png`), animations: 'disabled' })
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.screenshot({ path: test.info().outputPath(`ask-start-${width}-dark.png`), animations: 'disabled' })
    await page.emulateMedia({ colorScheme: 'light' })
    await page.getByRole('button', { name: 'How much should I keep for emergencies?' }).click()
    await page.getByRole('button', { name: /^Ask$/ }).click()

    // the answer: a conclusion with the household's own figures, labelled as QED's, with what drives it and what would change it
    const reply = page.locator('.ak-turn').last()
    await expect(reply.getByText('Worked out by QED from your records; no model was asked')).toBeVisible({ timeout: 30_000 })
    await expect(reply.locator('.ak-answer')).toContainText(/^Keep ₹3,00,000 to ₹6,00,000 for emergencies: three to six months of your ₹1,00,000 a month of everyday spending and loan instalments\./)
    await expect(reply.getByRole('heading', { name: 'What drives this' })).toBeVisible()
    await expect(reply.getByRole('heading', { name: 'What would change the answer' })).toBeVisible()
    await expect(reply.getByRole('heading', { name: 'Market evidence' })).toHaveCount(0)
    await expect(reply.getByText(/QED checked \d+ rupee figures: \d+ found in your records/)).toBeVisible()
    await expect(reply).not.toContainText('QED removed')
    // R17 I-WORDS (DELTA-I N-I-04): once answered, the records note folds into one line, so the answer has the room
    await expect(page.locator('.ak-foot').getByText('QED answers from your records the questions they decide', { exact: false })).toBeHidden()
    const dock = (await page.locator('.ak-composer').boundingBox())!
    test.info().annotations.push({ type: 'dock', description: `${width} px: the composer takes ${Math.round(dock.height)} px of 900` })
    expect(dock.height).toBeLessThan(0.3 * 900)
    expect(await overflowPx(page)).toBe(0)
    expect(await axeOf(page, '.ak-turn')).toEqual([])
    await reply.scrollIntoViewIfNeeded()
    await page.screenshot({ path: test.info().outputPath(`ask-records-${width}-light.png`), animations: 'disabled' })
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.screenshot({ path: test.info().outputPath(`ask-records-${width}-dark.png`), animations: 'disabled' })
    expect(await axeOf(page, '.ak-turn')).toEqual([])

    // a question the records do not decide is refused in a person's words, and nothing changes
    await page.getByLabel(/Reply, correct a proposal/).fill('What should I do with my savings?')
    await page.getByRole('button', { name: /^Send$/ }).click()
    await expect(page.getByText(/^No model answers questions here, so nothing was sent and nothing changed\./)).toBeVisible()
    await expect(page.getByText(/QED_AI_PROVIDER/)).toHaveCount(0)
    expect(errors).toEqual([])
    await ctx.close()
  })
}
