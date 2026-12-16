/**
 * R15 AUTHFIX round 3 (D-225, R3A-5): one real suspension through the screens, with a saved code, on the browser suite's own
 * stack. A standing instruction signed with the laptop's passkey; a second passkey added; the laptop's passkey suspended from
 * the second, after the confirmation lists what will stop; then the notice, the history line, Home's item, the stopped
 * instruction, and the one-step "Sign it again" completed with the virtual authenticator, ending "In force". Each screen is
 * read at 1440 and 390 and photographed into data/r15-logs/shots-real/ (git-ignored).
 */
import { join } from 'node:path'
import { expect, type Page, test } from '../support/test.ts'
import { fillSchedule, useQedSuggestions } from '../support/compose.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { query } from '../support/stack.ts'
import { DEVICE_SIGN_IN } from '../../shared/access-operations.ts'
import { fillHousehold } from '../support/household.ts' // R17 G-SETUP: every set-up field, typed

const SHOTS = join(import.meta.dirname, '..', '..', 'data', 'r15-logs', 'shots-real')
const unique = (p: string) => `${p}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
async function both(page: Page, name: string): Promise<void> {
  for (const [w, h] of [[1440, 1000], [390, 844]] as const) {
    await page.setViewportSize({ width: w, height: h }); await page.waitForTimeout(300)
    await page.screenshot({ path: join(SHOTS, `${name}-${w}.png`), fullPage: w === 390 ? false : true })
  }
  await page.setViewportSize({ width: 1440, height: 1000 })
}

test('a real suspension with a saved code: told first, stopped, said on Home and in the history, and signed again in one step', async ({ browser }) => {
  test.setTimeout(480_000)
  const owner = await (await browser.newContext({ viewport: { width: 1440, height: 1000 } })).newPage()
  const laptop = await addAuthenticator(owner)
  const handle = unique('rs')
  await owner.goto('/')
  await owner.getByRole('button', { name: 'Create an account' }).click()
  await owner.getByRole('button', { name: 'Use a passkey instead' }).click()
  await owner.getByLabel('Handle').fill(handle)
  await owner.getByLabel('Name to sign with').fill(`Test ${handle}`)
  await owner.getByRole('button', { name: 'Create account with a passkey' }).click()
  await expect(owner.getByRole('list', { name: 'Recovery codes' }).locator('li')).toHaveCount(10)
  const codes = await owner.getByRole('list', { name: 'Recovery codes' }).locator('li').allInnerTexts()
  await owner.getByRole('button', { name: 'Continue' }).click()
  await fillHousehold(owner); await owner.getByRole('button', { name: 'Open the household' }).click()
  await expect(owner.getByRole('button', { name: 'Open the household' })).toHaveCount(0)

  // a standing instruction signed with the laptop's passkey
  await owner.goto('/save')
  // R17: Save offers "Start saving automatically" (/save/auto/new), at its head and again in its empty "Automatic saving" part
  await owner.getByRole('link', { name: 'Start saving automatically' }).first().click()
  // the page asks which kind first: "Park idle cash" keeps a buffer in the bank and moves the rest (/save/auto/new?kind=sweep)
  await owner.getByRole('link', { name: /^Park idle cash/ }).click()
  // R17 G-FORMS: nothing is chosen for the person: the fund, the figures, the time and the limits are filled in here
  await owner.getByLabel('Park spare cash in').selectOption('amfi:118701')
  await owner.getByLabel('Always keep in the bank').fill('35000')
  await owner.getByLabel('Only move when at least this much is spare').fill('5000')
  await fillSchedule(owner, { type: 'daily', at: '12:45' })
  await useQedSuggestions(owner)
  await owner.getByRole('button', { name: 'Review and sign' }).click()
  await owner.getByRole('button', { name: 'Sign and put in force with your passkey' }).click()
  await owner.waitForURL(/\/(?:instructions|holdings\/regular|save\/auto|pay\/repeat)\/prg_[a-z0-9]+/)
  const id = /\/(?:instructions|holdings\/regular|save\/auto|pay\/repeat)\/(prg_[a-z0-9]+)/.exec(owner.url())![1]!
  await expect(owner.getByText('In force').first()).toBeVisible()

  // a second passkey (another device); the laptop's key is kept aside, so the owner now holds only the second
  const laptopKeys = await laptop.credentials()
  await laptop.remove()
  await addAuthenticator(owner)
  await owner.goto('/security')
  await owner.getByRole('button', { name: 'Add a passkey', exact: true }).click()
  await expect(owner.getByRole('button', { name: /^Remove/ })).toHaveCount(2)
  void laptopKeys
  await owner.getByRole('button', { name: /account menu$/ }).click()
  await owner.getByRole('button', { name: 'Sign out' }).click()
  await owner.getByRole('button', { name: DEVICE_SIGN_IN }).click()
  await expect(owner.getByRole('heading', { level: 1, name: 'Your money' })).toBeVisible()

  // suspend the laptop's passkey: the confirmation lists what will stop, before anything happens
  await owner.goto('/security')
  await owner.getByRole('textbox', { name: 'A saved recovery code, to suspend' }).fill(codes[0]!)
  await owner.getByRole('button', { name: /^Suspend now/ }).click()
  const confirm = owner.getByRole('alert').filter({ hasText: /now\?/ })
  await expect(confirm).toContainText('What it signed stops at once')
  await expect(confirm).toContainText('Keep ₹35,000 in the bank')
  await confirm.scrollIntoViewIfNeeded(); await both(owner, '1-confirm')
  console.log(`CONFIRM: ${(await confirm.innerText()).replace(/\s+/g, ' ')}`)
  await confirm.getByRole('button', { name: 'Suspend it' }).click()
  await expect(owner.getByText(/Suspended .*: it cannot sign in, confirm or approve/)).toBeVisible()
  await expect(owner.getByText('These have stopped')).toBeVisible()
  const [u] = query<{ id: string }>('SELECT id FROM users WHERE handle = ?', handle)
  expect(query<{ n: number }>(`SELECT COUNT(*) n FROM security_events WHERE person_id = ? AND kind = 'signatures-stopped'`, u!.id)[0]).toEqual({ n: 1 })

  // the notice
  await owner.goto('/notifications'); await owner.waitForLoadState('networkidle')
  const notice = owner.getByText('What a passkey that was suspended signed has stopped').first()
  await expect(notice).toBeVisible(); await both(owner, '2-notice')
  console.log(`NOTICE: ${(await owner.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 500)}`)
  // the history line under Security
  await owner.goto('/security'); await owner.waitForLoadState('networkidle')
  const hist = (await owner.locator('main').innerText()).replace(/\s+/g, ' ')
  const line = /Stopped because the passkey that signed it was suspended, until signed again: Keep ₹35,000[^\n]*?Fund/.exec(hist)
  expect(line, 'the history line').not.toBeNull()
  console.log(`HISTORY: ${line![0]}`)
  await both(owner, '3-security')
  // Home's item (R17: "Needs you" shows its first three and keeps the rest behind "N more" when it holds more than four, Home.tsx)
  await owner.goto('/'); await owner.waitForLoadState('networkidle')
  const needs = owner.getByRole('region', { name: 'Needs you' })
  const more = needs.getByRole('button', { name: /^\d+ more$/ })
  const showAll = async (): Promise<void> => {
    await expect(async () => {
      await expect(needs.locator('article.need').first()).toBeVisible({ timeout: 2_000 })
      if (await more.isVisible()) await more.click()
      await expect(more).toHaveCount(0)
    }).toPass({ timeout: 30_000 })
  }
  await showAll()
  const item = owner.locator('article.need').filter({ hasText: 'sign it again' }).first()
  await expect(item).toBeVisible(); await item.scrollIntoViewIfNeeded(); await both(owner, '4-home')
  console.log(`HOME: ${(await item.innerText()).replace(/\s+/g, ' ')}`)
  // the stopped instruction, and the one-step re-sign
  await item.getByRole('link', { name: 'Sign it again' }).click()
  await owner.waitForURL(new RegExp(`/(?:instructions|holdings/regular|save/auto|pay/repeat)/${id}`))
  await expect(owner.getByText(/Stopped on .*: the passkey that signed it was suspended/).first()).toBeVisible()
  await both(owner, '5-stopped')
  await owner.getByRole('button', { name: 'Sign it again' }).first().click()
  await expect(owner.getByRole('dialog')).toBeVisible()
  await both(owner, '6-sheet')
  await owner.getByRole('button', { name: 'Sign and put in force with your passkey' }).click()
  await expect(owner.getByRole('dialog')).toHaveCount(0)
  await expect(owner.getByText('In force').first()).toBeVisible()
  await expect(owner.getByText(/Stopped on/)).toHaveCount(0)
  await both(owner, '7-in-force')
  const versions = query<{ version: number; state: string; params_json: string }>('SELECT version, state, params_json FROM program_versions WHERE program_id = ? ORDER BY version', id)
  expect(versions.map((v) => v.state)).toEqual(['superseded', 'live'])
  expect(versions[1]!.params_json).toBe(versions[0]!.params_json)
  // Home's list is empty of it now (every item shown first)
  await owner.goto('/'); await owner.waitForLoadState('networkidle')
  await showAll()
  await expect(owner.locator('article.need').filter({ hasText: 'sign it again' })).toHaveCount(0)
})
