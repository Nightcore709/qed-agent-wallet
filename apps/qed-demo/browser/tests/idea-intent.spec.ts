/**
 * The owner's sentence of 28 Nov typed into Grow's "Test an idea" (R15, release-blocking): QED had answered "₹3 into
 * Bitcoin in rupees, once". On its own presentation-mode stack (synthetic prices, no provider contacted), at a computer's
 * width and a phone's: the reading says back INR 10,000 across three securities for one year, high risk, once; the API
 * replies carry those typed fields (POST /api/ideas/read and POST /api/ideas, as the page sends them); the record says, in its
 * parts and in order, what QED understood, what fits and what might happen (since R16 a composed result, 3107a4fc, where R15 had
 * six questions); nothing names Bitcoin or ₹3; nothing is bought, drafted or signed. Screenshots go to QED_INTENT_SHOTS when it
 * is set.
 */
import { expect, type Page, test } from '../support/test.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { extraPort, startExtraStack } from '../support/stack.ts'
import { fillHousehold } from '../support/household.ts' // R17 G-SETUP: every set-up field, typed

const PORT = Number(process.env.QED_INTENT_PORT ?? extraPort(164))
const SHOTS = process.env.QED_INTENT_SHOTS ?? ''
const EXACT = 'I want to invest 10000Rs. Make the best allocation strategy for me across 3 securities. I want to invest for 1yr and my risk appetite is high.'
/** The parts of the record, in order (R16, 3107a4fc): of an allocation, and of a single idea (its decision comes last). */
const SPLIT_PARTS = ['What QED understood', 'The split', 'The most that can go in now', 'What might happen', 'Other ways to split it', 'Next']
const SINGLE_PARTS = ['What QED understood', 'Can QED do it?', 'What it does to your money', 'What might happen', 'Your decision']
/** The record's level-2 headings that are its parts, in their order ("The split: equal shares" is read as "The split"). */
const partsOf = async (page: Page, parts: string[]): Promise<string[]> => (await page.getByRole('heading', { level: 2 }).allInnerTexts()).map((t) => t.trim().replace(/^The split: .*$/, 'The split')).filter((t) => parts.includes(t))

test.describe.configure({ mode: 'serial' })
let s: Awaited<ReturnType<typeof startExtraStack>>
test.beforeAll(async () => { s = await startExtraStack(PORT, { QED_PRESENTATION: '1' }) })
test.afterAll(async () => { await s?.stop() })

async function signUp(page: Page, prefix: string): Promise<string> {
  await page.goto(`${s.base}/`)
  const handle = `${prefix}${Date.now().toString(36)}`
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill('Intent Owner')
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  return s.query<{ id: string }>('SELECT id FROM users WHERE handle = ?', handle)[0]!.id
}

for (const width of [1440, 390]) {
  test(`at ${width}: the exact sentence reads as INR 10,000 across three securities and the record says it back, part by part`, async ({ page }) => {
    test.setTimeout(240_000)
    await page.setViewportSize({ width, height: width > 500 ? 900 : 844 })
    await addAuthenticator(page)
    const errors: string[] = []
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`${m.text()} ${m.location().url}`) })
    const userId = await signUp(page, `intent${width}`)
    await expect.poll(() => s.query<{ n: number }>(`SELECT COUNT(*) n FROM quotes WHERE instrument_id = 'amfi:120716'`)[0]!.n, { timeout: 20_000 }).toBeGreaterThan(0)

    await page.goto(`${s.base}/holdings/idea`)
    await page.getByRole('textbox', { name: 'Your idea' }).fill(EXACT)
    const readReply = page.waitForResponse((r) => r.url().endsWith('/api/ideas/read') && r.request().method() === 'POST')
    await page.getByRole('button', { name: 'Read it' }).click()
    const read = await (await readReply).json() as { reading: { plan: Record<string, unknown>; intent: Record<string, { value: unknown; words: string } | null>; questions: unknown[] } }
    expect(read.reading.plan).toEqual({ action: 'allocate', instrumentId: null, amount: 1_000_000, cadence: 'once', count: 3 })
    expect(read.reading.intent.amount).toEqual({ value: 1_000_000, words: '10000Rs' })
    expect(read.reading.intent.count).toEqual({ value: 3, words: '3 securities' })
    expect(read.reading.intent.horizon).toEqual({ value: 12, words: '1yr' })
    expect(read.reading.intent.risk).toEqual({ value: 'high', words: 'risk appetite is high' })
    expect(read.reading.questions).toEqual([])
    // since R16 the reading is five values the person can correct, each a button in the group "What QED understood" (3107a4fc)
    const understood = page.getByRole('group', { name: /^What QED understood/ })
    await expect(understood.locator('.ix-fix span')).toHaveText(['Amount', 'Securities', 'For', 'Risk', 'How often'])
    await expect(understood.locator('.ix-fix b')).toHaveText(['₹10,000', '3', 'one year', 'high', 'one time'])
    await expect(page.getByRole('group', { name: 'Into what?' })).toHaveCount(0)

    const made = page.waitForResponse((r) => r.url().endsWith('/api/ideas') && r.request().method() === 'POST')
    await page.getByRole('button', { name: 'Work out the splits' }).click()
    const reply = await (await made).json() as { id: string; intent: { amount: { value: number }; named: string[] } }
    expect(reply.intent.amount.value).toBe(1_000_000)
    expect(reply.intent.named).toEqual([])
    await page.waitForURL(/\/holdings\/idea\/idea_/)

    await expect(page.getByRole('heading', { level: 1, name: '₹10,000 across three securities for one year, once' })).toBeVisible()
    expect(await partsOf(page, SPLIT_PARTS)).toEqual(SPLIT_PARTS)
    // what was asked, each value under its label (the words each was read from are in the API replies, checked above)
    const asked = page.getByRole('region', { name: 'What QED understood' })
    await expect(asked.locator('.ix-chips dt')).toHaveText(['Amount', 'Securities', 'For', 'Risk', 'How often'])
    await expect(asked.locator('.ix-chips dd')).toHaveText(['₹10,000', '3', 'one year', 'high', 'one time'])
    const main = await page.locator('main').innerText()
    expect(main).not.toMatch(/bitcoin|₹3(?![\d,])|Five questions, answered apart/i)
    // the presentation stack's prices are generated: no outcome figure, the no-forecast sentence, what fits answered in a sentence
    expect(main).not.toMatch(/middle case|lost money in|ended at about/i)
    const might = page.getByRole('region', { name: 'What might happen' })
    await expect(might.getByText('Generated prices: no past figures')).toBeVisible()
    await expect(might.getByText(/QED does not forecast returns, because no forecast we tested was reliably better than the past average\./)).toBeVisible()
    await expect(page.getByRole('region', { name: 'The most that can go in now' }).getByText(/^Yes: ₹10,000 is within what you can invest today/)).toBeVisible()
    const others = page.getByRole('region', { name: 'Other ways to split it' })
    await expect(others.getByRole('heading', { name: 'Do nothing' })).toBeVisible()
    expect(await others.getByRole('listitem').count()).toBeGreaterThan(1)
    // research: nothing was bought, drafted or signed
    for (const t of ['approvals', 'actions', 'programs']) expect([t, s.query<{ n: number }>(`SELECT COUNT(*) n FROM ${t} WHERE user_id = ?`, userId)[0]!.n]).toEqual([t, 0])
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0)
    if (SHOTS) {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      for (const q of SPLIT_PARTS) await page.getByRole('heading', { level: 2, name: q }).scrollIntoViewIfNeeded()
      await page.screenshot({ path: `${SHOTS}/idea-intent-${width}.png`, fullPage: true, animations: 'disabled' })
    }
    expect(errors).toEqual([])
  })
}

for (const width of [1440, 390]) {
  test(`at ${width}: a single fund ("₹50,000 into the Nifty 50 index fund", once) has its record, part by part`, async ({ page }) => {
    test.setTimeout(240_000)
    await page.setViewportSize({ width, height: width > 500 ? 900 : 844 })
    await addAuthenticator(page)
    const errors: string[] = []
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`${m.text()} ${m.location().url}`) })
    await signUp(page, `single${width}`)
    await expect.poll(() => s.query<{ n: number }>(`SELECT COUNT(*) n FROM quotes WHERE instrument_id = 'amfi:120716'`)[0]!.n, { timeout: 20_000 }).toBeGreaterThan(0)
    await page.goto(`${s.base}/holdings/idea`)
    await page.locator('summary', { hasText: 'Or pick an example' }).click() // R16: the examples are drawn once this disclosure is opened (3107a4fc)
    await page.getByRole('button', { name: '₹50,000 into the Nifty 50 index fund' }).click()
    await page.getByRole('group', { name: 'Once, or every month?' }).getByRole('button', { name: 'Once', exact: true }).click()
    await page.getByRole('button', { name: 'Test this idea' }).click()
    await page.waitForURL(/\/holdings\/idea\/idea_/)
    await expect(page.getByRole('heading', { level: 1, name: '₹50,000 into UTI Nifty 50 Index Fund, once' })).toBeVisible()
    expect(await partsOf(page, SINGLE_PARTS)).toEqual(SINGLE_PARTS)
    const main = await page.locator('main').innerText()
    expect(main).not.toMatch(/in every past window the record allows|middle case|In past years/)
    await expect(page.getByRole('region', { name: 'What might happen' }).getByText(/QED does not forecast returns/)).toBeVisible()
    await expect(page.getByRole('region', { name: 'Your decision' }).getByRole('radio', { name: /^Buy ₹50,000 of UTI Nifty 50 Index Fund, once/ })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0)
    if (SHOTS) {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      for (const q of SINGLE_PARTS) await page.getByRole('heading', { level: 2, name: q }).scrollIntoViewIfNeeded()
      await page.screenshot({ path: `${SHOTS}/idea-single-${width}.png`, fullPage: true, animations: 'disabled' })
    }
    expect(errors).toEqual([])
  })
}
