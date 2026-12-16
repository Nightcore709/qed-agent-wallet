/**
 * R15 (UX-A): Save, write a saving instruction, sign it, and back to Save. The draft is kept word for word when the person
 * goes Back to the form, one draft is signed (not two), the instruction page offers the way back to Save, and Back from it
 * leads to Save. Cancel leaves no draft behind. The approval sheet is UX only: the
 * passkey signs. (R16: an instruction is written and kept inside the section its work belongs to, src/lib/flows.ts: a
 * saving instruction is Save's, at /save/auto, chosen among Save's kinds; it was under Protect's instructions.)
 */
import { expect, type Page, test } from '../support/test.ts'
import { fillSchedule, useQedSuggestions } from '../support/compose.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { query } from '../support/stack.ts'
import { fillHousehold } from '../support/household.ts' // R17 G-SETUP: every set-up field, typed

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
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  return handle
}

test('Save to a saving instruction to its approval and back: the draft survives Back, one draft is signed, Back leads to Save', async ({ page }) => {
  await addAuthenticator(page)
  const errors: string[] = []
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${m.text()} ${m.location().url}`) })
  const handle = await newOwner(page)
  const [person] = query<{ id: string }>('SELECT id FROM users WHERE handle = ?', handle)

  // Save, "Start saving automatically", Save's kinds, "Park idle cash": the form, with the way back to Save in its breadcrumb
  await page.goto('/save')
  await page.getByRole('link', { name: 'Start saving automatically' }).first().click()
  await expect(page).toHaveURL(/\/save\/auto\/new$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Save automatically' })).toBeVisible()
  await page.getByRole('link', { name: /^Park idle cash/ }).click()
  await expect(page).toHaveURL(/\/save\/auto\/new\?kind=sweep$/)
  const toSave = page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: 'Save' })
  await expect(toSave).toHaveAttribute('href', '/save')
  // R17 G-FORMS: nothing is chosen for the person: the fund, the figures, the time and the limits are filled in here
  await page.getByLabel('Park spare cash in').selectOption('amfi:118701')
  await page.getByLabel('Always keep in the bank').fill('35000')
  await page.getByLabel('Only move when at least this much is spare').fill('5000')
  await fillSchedule(page, { type: 'daily', at: '12:45' })
  await page.getByRole('radio', { name: /Ask me each time/ }).check()
  await useQedSuggestions(page)
  await page.getByRole('button', { name: 'Review and sign' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  // leave the sheet without signing: the draft is on the instruction's own page in Save, with the way back to Save
  await page.keyboard.press('Escape')
  await page.waitForURL(/\/save\/auto\/prg_[a-z0-9]+$/)
  const id = /\/save\/auto\/(prg_[a-z0-9]+)/.exec(page.url())![1]!
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Keep ₹35,000 in the bank')
  await expect(toSave).toHaveAttribute('href', '/save')
  expect(query('SELECT COUNT(*) n FROM approvals WHERE user_id = ? AND purpose = ? AND confirmed_at IS NOT NULL', person!.id, 'program-version')[0]).toEqual({ n: 0 })

  // Back: the form again, as it was left, word for word
  await page.goBack()
  await expect(page.getByRole('heading', { level: 1, name: 'Save spare cash automatically' })).toBeVisible()
  await expect(page.getByLabel('Always keep in the bank')).toHaveValue('35,000')
  await expect(page.getByLabel('Only move when at least this much is spare')).toHaveValue('5,000')
  await expect(page.getByRole('radio', { name: /Ask me each time/ })).toBeChecked()
  await expect(page.getByText('Your draft is back as you left it')).toBeVisible()

  // sign it: the same draft is signed, not a second one; the instruction page opens with the way back
  await page.getByRole('button', { name: 'Review and sign' }).click()
  await page.getByRole('button', { name: 'Sign and put in force with your passkey' }).click()
  await page.waitForURL(/\/save\/auto\/prg_[a-z0-9]+$/)
  expect(page.url()).toContain(id)
  expect(query('SELECT COUNT(*) n FROM programs WHERE user_id = ?', person!.id)[0]).toEqual({ n: 1 })
  expect(query('SELECT COUNT(*) n FROM programs WHERE user_id = ? AND state = ?', person!.id, 'active')[0]).toEqual({ n: 1 })
  await expect(page.locator('.signature').getByText(/^Signed with your passkey,/)).toBeVisible()
  await expect(toSave).toHaveAttribute('href', '/save')
  // Back from the signed instruction leads to Save, never to a form that could be signed twice
  await page.goBack()
  await expect(page.getByRole('heading', { level: 1, name: 'Save' })).toBeVisible()
  expect(page.url()).toMatch(/\/save$/)
  await expect(page.getByLabel('Always keep in the bank')).toHaveCount(0)

  // Cancel leaves nothing behind: a fresh form opens empty
  await page.goto('/save/auto/new?kind=sweep')
  await page.getByLabel('Always keep in the bank').fill('41000')
  await page.getByRole('link', { name: 'Cancel' }).click()
  await expect(page).toHaveURL(/\/save$/)
  await page.goto('/save/auto/new?kind=sweep')
  await expect(page.getByLabel('Always keep in the bank')).toBeVisible()
  await expect(page.getByLabel('Always keep in the bank')).not.toHaveValue('41,000')
  await expect(page.getByText('Your draft is back as you left it')).toHaveCount(0)
  // a "from" that is not one of the app's own screens is ignored: the form's old address is replaced by Save's, and its
  // way back is Save, never the other site
  await page.goto('/instructions/new?kind=sweep&from=https://example.com/')
  await expect(page).toHaveURL(/\/save\/auto\/new\?kind=sweep/)
  await expect(page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: 'Save' })).toHaveAttribute('href', '/save')
  await expect(page.locator('a[href*="example.com"]')).toHaveCount(0)
  expect(errors).toEqual([])
})

// R16 removed the rows of shortcuts from Save and Spend (src/ui/jump.tsx's JumpNav is drawn on no page) and moved the one
// what-if to Home, beside the balance at worst. What stands in their place: Save's links to the part of another page they
// name, which take focus to that part, and the what-if on Home, which keeps what is typed while the chart around it changes.
test("Save's links take focus to the part they name, Back returns to Save, and the what-if on Home keeps what is typed", async ({ page }) => {
  await addAuthenticator(page)
  await newOwner(page)
  await page.goto('/save')
  await expect(page.getByRole('heading', { level: 1, name: 'Save' })).toBeVisible()
  await page.getByRole('link', { name: 'How low could my balance go?' }).click()
  await expect(page).toHaveURL(/\/#hz-h$/)
  await expect(page.getByRole('heading', { level: 2, name: 'Your bank balance, at worst' })).toBeFocused({ timeout: 10_000 })
  // the what-if: a figure typed in it stays while the days shown change
  await page.getByRole('button', { name: 'What if…?' }).click()
  await page.getByLabel('You spend this today').fill('1234')
  await page.getByRole('group', { name: 'Days shown' }).getByRole('button', { name: '30 days' }).click()
  await expect(page.getByLabel('You spend this today')).toHaveValue('1,234')
  // Back returns to Save, with focus on its heading; its other link lands on Protect's heading
  await page.goBack()
  await expect(page.getByRole('heading', { level: 1, name: 'Save' })).toBeFocused({ timeout: 10_000 })
  expect(page.url()).toMatch(/\/save$/)
  await page.getByRole('link', { name: 'What is kept, and your floor' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Protect' })).toBeFocused({ timeout: 10_000 })
  await page.goBack()
  await expect(page.getByRole('heading', { level: 1, name: 'Save' })).toBeVisible()
})
