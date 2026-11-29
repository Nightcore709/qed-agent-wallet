/**
 * R15 (UX-A): Save, write a saving instruction, sign it under Protect, and back to Save. The draft is kept word for word
 * when the person goes Back to the form, one draft is signed (not two), the instruction page offers the way back to
 * Save, and Back from it leads to Save. Cancel leaves no draft behind. The approval sheet is UX only: the passkey signs.
 */
import { expect, type Page, test } from '../support/test.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { query } from '../support/stack.ts'

const unique = (p: string) => `${p}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
async function newOwner(page: Page): Promise<string> {
  const handle = unique('r15')
  await page.goto('/')
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill(`Owner ${handle}`)
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  return handle
}

test('Save to a saving instruction to its approval and back: the draft survives Back, one draft is signed, Back leads to Save', async ({ page }) => {
  await addAuthenticator(page)
  const errors: string[] = []
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${m.text()} ${m.location().url}`) })
  const handle = await newOwner(page)
  const [person] = query<{ id: string }>('SELECT id FROM users WHERE handle = ?', handle)

  await page.goto('/save')
  await page.getByRole('link', { name: /Write a saving instruction/ }).click()
  await expect(page).toHaveURL(/\/instructions\/new\?kind=sweep&from=\/save$/)
  await expect(page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: 'Save' })).toBeVisible()
  await page.getByLabel('Always keep in the bank').fill('35000')
  await page.getByLabel('Only move when at least this much is spare').fill('5000')
  await page.getByRole('radio', { name: /Ask me each time/ }).check()
  await page.getByRole('button', { name: 'Review and sign' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  // leave the sheet without signing: the draft is on the instruction page, with the way back to Save
  await page.keyboard.press('Escape')
  await page.waitForURL(/\/instructions\/prg_[a-z0-9]+\?from=%2Fsave$/)
  const id = /\/instructions\/(prg_[a-z0-9]+)/.exec(page.url())![1]!
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Keep ₹35,000 in the bank')
  await expect(page.getByRole('link', { name: 'Back to Save' })).toBeVisible()
  expect(query('SELECT COUNT(*) n FROM approvals WHERE user_id = ? AND purpose = ? AND confirmed_at IS NOT NULL', person!.id, 'program-version')[0]).toEqual({ n: 0 })

  // Back: the form again, as it was left, word for word
  await page.goBack()
  await expect(page.getByRole('heading', { level: 1, name: 'Write an instruction' })).toBeVisible()
  await expect(page.getByLabel('Always keep in the bank')).toHaveValue('35,000')
  await expect(page.getByLabel('Only move when at least this much is spare')).toHaveValue('5,000')
  await expect(page.getByRole('radio', { name: /Ask me each time/ })).toBeChecked()
  await expect(page.getByText('Your draft is back as you left it')).toBeVisible()

  // sign it: the same draft is signed, not a second one; the instruction page opens with the way back
  await page.getByRole('button', { name: 'Review and sign' }).click()
  await page.getByRole('button', { name: 'Sign and put in force with your passkey' }).click()
  await page.waitForURL(/\/instructions\/prg_[a-z0-9]+\?from=%2Fsave$/)
  expect(page.url()).toContain(id)
  expect(query('SELECT COUNT(*) n FROM programs WHERE user_id = ?', person!.id)[0]).toEqual({ n: 1 })
  expect(query('SELECT COUNT(*) n FROM programs WHERE user_id = ? AND state = ?', person!.id, 'active')[0]).toEqual({ n: 1 })
  await expect(page.locator('.signature').getByText(/^Signed with your passkey,/)).toBeVisible()
  // Back from the signed instruction leads to Save (the form was replaced, so no empty form can be signed twice)
  await page.goBack()
  await expect(page.getByRole('heading', { level: 1, name: 'Save' })).toBeVisible()
  expect(page.url()).toMatch(/\/save$/)

  // Cancel leaves nothing behind: a fresh form opens with the usual figures
  await page.goto('/instructions/new?kind=sweep&from=/save')
  await page.getByLabel('Always keep in the bank').fill('41000')
  await page.getByRole('link', { name: 'Cancel' }).click()
  await expect(page).toHaveURL(/\/save$/)
  await page.goto('/instructions/new?kind=sweep&from=/save')
  await expect(page.getByLabel('Always keep in the bank')).not.toHaveValue('41,000')
  await expect(page.getByText('Your draft is back as you left it')).toHaveCount(0)
  // a "from" that is not one of the app's own screens is ignored
  await page.goto('/instructions/new?kind=sweep&from=https://example.com/')
  await expect(page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: 'Your rules' })).toBeVisible()
  expect(errors).toEqual([])
})

test('the shortcuts on Save and Spend take focus to the part, add no history entry and keep a typed what-if', async ({ page }) => {
  await addAuthenticator(page)
  await newOwner(page)
  await page.goto('/save')
  const nav = page.getByRole('navigation', { name: 'Parts of this page' })
  await expect(nav.getByRole('link', { name: 'Overview' })).toBeVisible()
  const before = await page.evaluate(() => history.length)
  await page.getByLabel('You spend this today').fill('1234')
  await nav.getByRole('link', { name: 'Goals' }).click()
  await expect(page.getByRole('heading', { level: 2, name: 'Saving for goals' })).toBeFocused()
  expect(page.url()).not.toContain('#')
  expect(await page.evaluate(() => history.length)).toBe(before)
  await nav.getByRole('link', { name: 'What if…?' }).click()
  await expect(page.getByLabel('You spend this today')).toHaveValue('1,234')
  await page.goto('/pay')
  const spend = page.getByRole('navigation', { name: 'Parts of this page' })
  for (const [name, heading] of [['Bills', 'Bills'], ['Subscriptions', 'Subscriptions']] as const) {
    await spend.getByRole('link', { name }).click()
    await expect(page.getByRole('heading', { level: 2, name: heading })).toBeFocused()
  }
  await page.goBack()
  await expect(page.getByRole('heading', { level: 1, name: 'Save' })).toBeVisible()
})
