/**
 * R15 LV2 and the practice chip, read in a browser on two stacks of this spec's own: the order sheet for a GENERATED market (a crypto pair whose book QED generates) says
 *   - on a stack that is not in presentation mode: "a generated order book on this QED installation, on paper", and "as this address may not show the provider's prices";
 *     it never says "presentation mode";
 *   - in presentation mode: "presentation mode", said there and only there.
 * And the practice chip's title reads its price sentence from session.prices (the installation's own statement), not from a fixed phrase.
 *
 * The stack that is not in presentation mode must be one that may not show the providers' prices (that is what makes QED generate a market), which is a public
 * installation. A browser can reach one here only through a public origin that can never exist on the internet (R17: the reserved name qed.localhost, as
 * wallet-first-run.spec.ts does, because a stack with test switches is refused under any other public context, server/mode.ts). It is still public and not
 * presentation: it answers on qed.localhost over http and denies every provider that has no recorded permission. NOT a deployed public address.
 */
import { expect, type Page, test } from '../support/test.ts'
import { usualHow } from '../support/compose.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { extraPort, startExtraStack } from '../support/stack.ts'
import { fillHousehold } from '../support/household.ts' // R17 G-SETUP: every set-up field, typed

const P1 = Number(process.env.QED_WORDS_PORT_A ?? extraPort(158))
const P2 = Number(process.env.QED_WORDS_PORT_B ?? extraPort(162))
const ORIGIN2 = `http://qed.localhost:${P2}`
test.describe.configure({ mode: 'serial' })
let presentation: Awaited<ReturnType<typeof startExtraStack>>
let notPresentation: Awaited<ReturnType<typeof startExtraStack>>
test.beforeAll(async () => {
  presentation = await startExtraStack(P1, { QED_PRESENTATION: '1' })
  notPresentation = await startExtraStack(P2, { QED_PUBLIC_ORIGIN: ORIGIN2, QED_EXTRA_HOSTS: `localhost:${P2}` })
})
test.afterAll(async () => { await presentation?.stop(); await notPresentation?.stop() })

async function signUp(page: Page, base: string, label: string): Promise<void> {
  await addAuthenticator(page)
  await page.goto(`${base}/`)
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(`${label}${Date.now().toString(36)}`)
  await page.getByLabel('Name to sign with').fill('Words Owner')
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
}
/** Opens the order sheet for the Bitcoin pair and returns its text (the sheet's lines, with their notes) and the chip's title. */
async function sheetAndChip(page: Page, base: string, s: { query<T = Record<string, unknown>>(sql: string, ...p: (string | number)[]): T[] }): Promise<{ sheet: string; chip: string; provider: string }> {
  await expect.poll(() => s.query<{ n: number }>(`SELECT COUNT(*) n FROM quotes WHERE instrument_id = 'coindcx:BTCINR'`)[0]!.n, { timeout: 30_000 }).toBeGreaterThan(0)
  const provider = s.query<{ provider: string }>(`SELECT provider FROM quotes WHERE instrument_id = 'coindcx:BTCINR' LIMIT 1`)[0]!.provider
  await page.goto(`${base}/holdings?tab=trade`) // R15: the ticket is under Grow's Trade part
  await page.getByLabel('What', { exact: true }).selectOption('coindcx:BTCINR')
  await page.getByLabel('With how much').fill('2000')
  await usualHow(page)
  await page.getByRole('button', { name: 'See what this would do' }).click()
  const sheet = page.getByRole('dialog', { name: 'Approve this order' })
  await expect(sheet.getByText('Placed with')).toBeVisible({ timeout: 30_000 })
  const text = (await sheet.innerText()).replace(/\s+/g, ' ')
  const chip = (await page.locator('.practice-chip').getAttribute('title')) ?? ''
  return { sheet: text, chip, provider }
}

test('in presentation mode the sheet for a generated book says "presentation mode"', async ({ page }) => {
  test.setTimeout(180_000)
  await signUp(page, presentation.base, 'wp')
  const r = await sheetAndChip(page, presentation.base, presentation)
  expect(r.provider).toBe('synthetic')
  expect(r.sheet).toContain('a generated order book on this QED installation, on paper')
  expect(r.sheet).toContain('generated on this QED installation (presentation mode)')
  expect(r.sheet).not.toContain("as this address may not show the provider's prices")
  expect(r.sheet).not.toContain("CoinDCX's order book")
  expect(r.chip).toBe('Every price and value is synthetic, generated on this QED installation.')
  await page.screenshot({ path: `${process.env.QED_SHOTS ?? process.env.TMPDIR ?? '/tmp'}/generated-words-presentation.png` })
})

test('not in presentation mode, a generated book says why, never "presentation mode", and the chip reads the installation\'s price sentence', async ({ page }) => {
  test.setTimeout(180_000)
  await signUp(page, ORIGIN2, 'wn')
  const r = await sheetAndChip(page, ORIGIN2, notPresentation)
  expect(r.provider).toBe('synthetic')
  expect(r.sheet).toContain('a generated order book on this QED installation, on paper')
  expect(r.sheet).toContain("as this address may not show the provider's prices")
  expect(r.sheet).not.toMatch(/presentation mode/i)
  expect(r.sheet).not.toContain("CoinDCX's order book")
  const session = await (await page.request.get(`${ORIGIN2}/api/session`)).json() as { prices?: { kind: string; words: string } }
  expect(session.prices?.kind).toBe('mixed')
  expect(r.chip).toBe(`The bank account is paper money and the blockchain wallet holds valueless test tokens. Prices: ${session.prices!.words}.`)
  expect(r.chip).not.toMatch(/presentation|live market observations/i)
  await page.screenshot({ path: `${process.env.QED_SHOTS ?? process.env.TMPDIR ?? '/tmp'}/generated-words-not-presentation.png` })
})
