/**
 * R15 final (UX-A): a household the blockchain wallet is closed to (a US dollar one, a Hong Kong dollar one) is never offered it
 * on Home, My accounts or Save: no step in "Finish setting up" (and none counted), no row, no part. A rupee household sees the wallet
 * exactly as before. Pictures at 1440 are kept in evidence/design/r15-ux-a/final/.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Page, test } from '../support/test.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { query } from '../support/stack.ts'
import { openHouseholdIn, fillHousehold } from '../support/household.ts'
import { evidenceDir } from '../support/evidence-dir.ts'

const OUT = evidenceDir(['design', 'r15-ux-a', 'final'])
async function signUp(page: Page, handle: string): Promise<void> {
  await page.goto('/')
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill('Mei Lin Wong')
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
}
const mainText = async (page: Page, path: string): Promise<string> => { await page.goto(path); await page.waitForLoadState('networkidle').catch(() => undefined); await page.waitForTimeout(1200); return (await page.locator('main').first().innerText()) }

for (const code of ['USD', 'HKD'] as const) {
  test(`${code}: the wallet is not offered on Home, My accounts or Save, and the setup steps count only what can be done`, async ({ page }) => {
    test.setTimeout(150_000)
    mkdirSync(OUT, { recursive: true })
    await addAuthenticator(page)
    const handle = `wc${code.toLowerCase()}${Date.now().toString(36)}`
    await signUp(page, handle)
    await openHouseholdIn(page, code, (sql, ...p) => query<{ profile_json: string | null }>(sql, ...p), handle)
    await page.setViewportSize({ width: 1440, height: 900 })
    const home = await mainText(page, '/')
    expect(home, 'Home').not.toMatch(/blockchain wallet/i)
    await expect(page.getByRole('heading', { name: /Finish setting up/ })).toBeVisible()
    expect(home, 'the steps are counted without the wallet').toMatch(/\d of 3 done/)
    await page.screenshot({ path: join(OUT, `wallet-closed-${code}-home-1440.png`), fullPage: true })
    expect(await mainText(page, '/accounts'), 'My accounts').not.toMatch(/blockchain wallet/i)
    await page.screenshot({ path: join(OUT, `wallet-closed-${code}-accounts-1440.png`), fullPage: true })
    expect(await mainText(page, '/save'), 'Save').not.toMatch(/blockchain wallet|on the chain/i)
  })
}

test('a rupee household still sees the wallet: four setup steps, a wallet row on My accounts', async ({ page }) => {
  test.setTimeout(120_000)
  await addAuthenticator(page)
  const handle = `wcinr${Date.now().toString(36)}`
  await signUp(page, handle)
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  expect(await mainText(page, '/')).toMatch(/\d of 4 done/)
  expect(await mainText(page, '/accounts')).toMatch(/Blockchain wallet/)
})
