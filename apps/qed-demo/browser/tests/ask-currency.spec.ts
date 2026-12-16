/**
 * The regression of 28 Nov 2026 in the browser (R15, ASK lane): a US dollar household asks "is this a right time to invest
 * in the market" and the reply says rupees, quotes a modelled 43% rate as fact, cites a record that does not exist and drafts
 * a payment the household cannot make.
 *
 * The reply comes from the suite's SCRIPTED TEST DOUBLE (QED_AI_PROVIDER=scripted on an isolated test stack), the text of the
 * owner's screenshot replayed. It is NOT a model, and nothing here is a genuine model result. What is judged is QED's own
 * code around any reply, on the built interface at 1440 and 390 px.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Page, test } from '../support/test.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { openHouseholdIn } from '../support/household.ts'
import { query, APP } from '../support/stack.ts'
import { evidenceDir } from '../support/evidence-dir.ts'

const SHOTS = evidenceDir(['design', 'r15-ask'])
const unique = (p: string) => `${p}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
async function newDollarOwner(page: Page): Promise<string> {
  const handle = unique('usd')
  await page.goto('/')
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill(`Owner ${handle}`)
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await openHouseholdIn(page, 'USD', (sql, ...p) => query<{ profile_json: string | null }>(sql, ...p), handle) // waits for the figures, opens, and asserts the household is in US dollars
  return handle
}
const noSideways = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1)

test('a dollar household asks whether now is a good time to invest: no rupees as fact, an assumption labelled, the missing citation said, no proposal, the draft offered and explained', async ({ page }) => {
  mkdirSync(SHOTS, { recursive: true })
  await addAuthenticator(page)
  const handle = await newDollarOwner(page)
  const [person] = query<{ id: string }>('SELECT id FROM users WHERE handle = ?', handle)
  expect(query<{ asset_id: string }>(`SELECT asset_id FROM accounts WHERE user_id = ? AND code = 'bank'`, person!.id)[0]).toEqual({ asset_id: 'USD' })

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/ask')
  await page.getByLabel('Your question').fill('is this a right time to invest in the market')
  await page.getByRole('button', { name: 'Ask', exact: true }).click()
  await page.waitForURL(/\/ask\?c=cnv_/)
  const reply = page.locator('.ak-reply').first()
  await expect(reply.getByText('What drives this')).toBeVisible({ timeout: 30_000 })

  // the answer has the fixed shape
  for (const h of ['What drives this', 'Realistic alternatives', 'What would change the answer', 'Market evidence']) await expect(reply.getByRole('heading', { name: h })).toBeVisible()
  // the example household in US dollars at the one recorded set, the ECB's of 9 Dec 2026 (R17 G-RATES, f2df7ae5: USD at ₹92.498621, two
  // significant figures): income USD 1,300 less spending USD 760 and instalments USD 110 and USD 220 leaves USD 210 (USD 230 at the set before)
  await expect(reply.getByText(/You can spare USD 210 a month/)).toBeVisible()
  await expect(reply.getByText(/You owe USD 1,300 on your credit card/)).toBeVisible()
  // the rupee claims of the scripted reply are nowhere shown as fact
  const text = await page.locator('.ak-thread').innerText()
  expect(text).not.toMatch(/₹1,300 owed|₹230 a month|rupee figure/)
  // the line under the reply says what was checked, in dollars, and what was not
  const line = reply.getByText(/QED took out or flagged part of this reply/)
  await expect(line).toBeVisible()
  // R17 I-ASK changed this on purpose (round I, server/ask-answers.ts recordsAnswer): QED's answer from the records now decides
  // ("Not yet: clear the credit card's USD 1,300 first. Then invest a regular amount of up to USD 210 a month ...") instead of
  // saying it cannot say, so its sentences carry 7 dollar figures (6 before), every one of them found
  await expect(reply.getByText(/QED checked 7 dollar figures: 7 found/)).toBeVisible()
  await expect(reply.getByText(/The model's own reply was not shown, because it did not have the required shape\. Of the 2 money figures it wrote, 2 could not be found in your records \(₹1,300, ₹230\)\./)).toBeVisible()
  await expect(reply.getByText(/Not checked: dates, quantities and any other number, and whether the advice suits you\./)).toBeVisible()
  // no rate is on record for a dollar household's card, and the answer says so instead of quoting one
  // R17 I-ASK reworded this on purpose (round I, server/ask-answers.ts, the card's driver): the same fact in one sentence
  await expect(reply.getByText(/You owe USD 1,300 on your credit card; the rate your card charges is not on record\./)).toBeVisible()
  expect(text).not.toMatch(/43%|X5|rate box/)
  // the citation that does not exist is said in the line, and in correct grammar where the records are listed (closed until opened).
  // R17 K-UI changed the words on purpose (the owner, 16 Dec: "cited a record that does not exist" in plain words, src/screens/ask-checked.ts)
  await expect(reply.getByText(/One source it named is not in your records \(not shown\), so treat this reply as partly unsupported/)).toBeVisible()
  await expect(reply.getByText('One other source it named is not in your records, so it is not shown.')).toBeHidden()
  await reply.getByText(/^Rests on 3 records/).click()
  await expect(reply.getByText('One other source it named is not in your records, so it is not shown.')).toBeVisible()
  await expect(reply.getByText(/records? that do not exist/)).toHaveCount(0)
  // a question creates no proposal; the draft is a choice
  await expect(reply.getByText('This was a question, so QED drafted nothing. Asking moves no money.')).toBeVisible()
  await expect(page.getByText(/Not valid/)).toHaveCount(0)
  expect(query<{ n: number }>('SELECT COUNT(*) n FROM proposals WHERE user_id = ?', person!.id)[0]).toEqual({ n: 0 })
  await expect(reply.getByRole('button', { name: /^Draft:/ })).toHaveCount(0) // the only draft the reply had is closed to a dollar household, so none is offered
  // provenance is one interaction away, not in the way
  const details = reply.locator('details.ak-checks')
  await expect(details).toBeVisible()
  // closed by default: the model's own reply (with its rupee claims and "I've proposed it") is not on screen until the owner opens it
  expect(await details.evaluate((d) => (d as HTMLDetailsElement).open)).toBe(false)
  await expect(page.getByText(/I've proposed it as a one-off standing instruction/)).toBeHidden()
  await expect(page.getByText(/₹1,300 owed on your credit card/)).toBeHidden()
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.screenshot({ path: join(SHOTS, 'regression-1440-top.png') })
  await details.locator('summary').click()
  // R17 K-UI: one plain line a figure, the figure said once and the record by what it is (src/screens/ask-checked.ts)
  await expect(details.getByText(/₹1,300: not found, not in your records in INR; what your card owes is USD 1,300, a different currency/)).toBeVisible()
  await expect(details.getByText(/43%: not found/)).toBeVisible()
  // the side panel follows the conversation's real state: nothing open, so no "make it ... instead"
  const rail = page.getByRole('complementary', { name: 'In this conversation' })
  await expect(rail.getByText('No proposals yet.')).toBeVisible()
  await expect(rail.getByText(/Make it/)).toHaveCount(0)
  await noSideways(page)

  // 390 px: the same conversation, nothing sideways, the same shape
  await page.setViewportSize({ width: 390, height: 844 })
  await page.reload()
  await expect(page.locator('.ak-reply').first().getByText('What drives this')).toBeVisible({ timeout: 30_000 })
  await noSideways(page)
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.screenshot({ path: join(SHOTS, 'regression-390-top.png') })

  // the owner asks for it outright: a kind that is closed to this household is explained in plain words, never a bare "Not valid" card
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.reload()
  await page.getByLabel('Reply, correct a proposal, or say “cancel”').fill('Draft it: clear the credit card balance')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  const second = page.locator('.ak-reply').nth(1)
  await expect(second.getByText('Not drafted: A card paydown')).toBeVisible({ timeout: 30_000 })
  await expect(second.getByText(/works in rupees only, and your home currency is US dollar \(USD\)/)).toBeVisible()
  await expect(second.getByText(/QED could not support anything in this reply from your records, so it is not shown/)).toBeVisible()
  await expect(page.getByText(/Not valid/)).toHaveCount(0)
  expect(query<{ n: number }>('SELECT COUNT(*) n FROM proposals WHERE user_id = ?', person!.id)[0]).toEqual({ n: 0 })
  await page.screenshot({ path: join(SHOTS, 'explained-1440.png') })
})
