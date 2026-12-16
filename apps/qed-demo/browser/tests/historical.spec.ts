/**
 * The release's recorded evidence is browsable before any wallet is set up, and labelled historical (R7-098): a fresh
 * account with no blockchain wallet opens Activity › Evidence and reads the transactions the QED team recorded on 19 and
 * 20 October, counted exactly as the vendored manifests count them, each linked to the public explorer, nothing
 * presented as made by this build.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Page, test } from '../support/test.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { fillHousehold } from '../support/household.ts' // R17 G-SETUP: every set-up field, typed

const APP = join(import.meta.dirname, '..', '..')
const unique = (p: string) => `${p}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
async function newOwner(page: Page): Promise<void> {
  await page.goto('/')
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(unique('his'))
  await page.getByLabel('Name to sign with').fill('History Reader')
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
}

test('the recorded evidence of the approved release is readable without a wallet, labelled historical, counted as the manifests count it, and linked to the public explorer', async ({ page }) => {
  await addAuthenticator(page)
  await newOwner(page)
  const files = ['manifest.json', 'clearing/manifest.json', 'private/manifest.json', 'execution/manifest.json']
  const steps = files.flatMap((f) => (JSON.parse(readFileSync(join(APP, 'chain', 'vendor', 'evidence', 'ethereum-sepolia', f), 'utf8')) as { steps?: { tx?: { hash: string; status: string } }[] }).steps ?? []).filter((s) => s.tx)
  await page.goto('/evidence')
  // R16: the record is a fold on Evidence (a details element), closed until it is opened
  const section = page.locator('details#hist')
  await expect(section.locator('summary').first()).toContainText('Recorded on Ethereum Sepolia: 19 and 20 October 2026', { timeout: 20_000 })
  await section.locator('summary').first().click()
  await expect(section.getByText('Historical: October 2026, Ethereum Sepolia')).toBeVisible()
  const totals = files.map((f) => (JSON.parse(readFileSync(join(APP, 'chain', 'vendor', 'evidence', 'ethereum-sepolia', f), 'utf8')) as { sepolia: { transactions: number; reverted: number } }).sepolia)
  const total = totals.reduce((a, t) => a + t.transactions, 0), reverted = totals.reduce((a, t) => a + t.reverted, 0)
  expect(total).toBe(196)
  await expect(section.getByText(new RegExp(`^${total} transactions in 4 runs, as the runs' own manifests count them \\(${reverted} reverted\\); ${steps.length} of them are named steps`))).toBeVisible()
  // one run opened: its transactions link to the public explorer by their hash
  await section.locator('summary').nth(1).click()
  const link = section.locator('table a').first()
  await expect(link).toHaveAttribute('href', new RegExp(`^https://sepolia\\.etherscan\\.io/tx/${steps[0]!.tx!.hash}$`))
  await expect(link).toHaveAttribute('rel', /noopener/)
})
