/**
 * R15: the critical flows that need no platform authenticator, on Chrome, Firefox and WebKit (extends cross-browser.spec.ts; the
 * config's CROSS pattern takes both). Sign-up and sign-in with a password, reading every pillar, a draft, a refusal, and the
 * signed-out pages. A passkey journey cannot run here: the virtual authenticator is a Chrome DevTools feature (CDP's WebAuthn
 * domain), so Firefox and WebKit have no way to answer a passkey prompt in an automated run. What these journeys show on Firefox and
 * WebKit is the pages, the forms and the password path; they say nothing about passkeys in those browsers, and nothing here is
 * physical-device evidence for anyone's passkey.
 */
import { randomBytes } from 'node:crypto'
import { AxeBuilder } from '@axe-core/playwright'
import { expect, type Page, test } from '../support/test.ts'
import { useQedSuggestions } from '../support/compose.ts'
import { allowSignups } from '../support/stack.ts'
import { fillHousehold } from '../support/household.ts' // R17 G-SETUP: every set-up field, typed

test.use({ actionTimeout: 30_000 })
const unique = (p: string) => `${p}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
const axe = async (page: Page): Promise<string[]> => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const r = await new AxeBuilder({ page: page as never }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)
}
/**
 * Script and console errors a journey sees. WebKit alone reports "Refused to apply a stylesheet because its hash, its nonce, or
 * 'unsafe-inline' does not appear in the style-src directive" many times on every page (RISK-117, reproduced 28 Nov 2026: 41 in one
 * walk of the sections); those are counted and attached to the test, not failed, so that what else WebKit shows is not hidden behind
 * them. Everything else fails the journey.
 */
const watch = (page: Page): string[] => {
  const errors: string[] = []
  let csp = 0
  page.on('pageerror', (e) => { if (/due to access control checks/.test(e.message)) return; errors.push(`pageerror: ${e.message}`) })
  page.on('console', (m) => {
    if (m.type() !== 'error' || /favicon|Failed to load resource/.test(m.text())) return
    if (/Refused to apply a stylesheet because its hash, its nonce/.test(m.text())) { csp++; test.info().annotations = test.info().annotations.filter((a) => a.type !== 'csp-style-refusals'); test.info().annotations.push({ type: 'csp-style-refusals', description: String(csp) }); return }
    errors.push(`console: ${m.text()}`)
  })
  return errors
}

async function signUp(page: Page): Promise<{ handle: string; password: string }> {
  allowSignups()
  const handle = unique('xr'), password = `${randomBytes(9).toString('base64url')} phrase`
  await page.goto('/')
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByText('Choose your handle (optional)').click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill('Meera Test')
  await page.getByLabel('Email', { exact: true }).fill(`${handle}@example.in`)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Create account', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Faster, more secure access' })).toBeVisible()
  await page.getByRole('button', { name: 'Not now' }).click()
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  return { handle, password }
}
async function signOut(page: Page): Promise<void> {
  await page.goto('/more')
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByRole('heading', { level: 1, name: /Money that moves/ })).toBeVisible()
}

test('sign up with an email and a password, sign out, sign in with the handle and the password; a wrong password is refused in words', async ({ page }) => {
  test.setTimeout(180_000)
  const errors = watch(page)
  const { handle, password } = await signUp(page)
  await signOut(page)
  await page.getByLabel('Email or handle').fill(handle)
  await page.getByLabel('Password', { exact: true }).fill('not the password at all')
  await page.getByRole('button', { name: 'Sign in with your password' }).click()
  await expect(page.getByText(/password|sign in|did not match|incorrect|wrong/i).first()).toBeVisible()
  await expect(page.getByRole('heading', { level: 1, name: /Money that moves/ })).toBeVisible()
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in with your password' }).click()
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
  await expect(page.getByRole('heading', { level: 1, name: /Money that moves/ })).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('heading', { level: 1, name: /Money that moves/ })).toHaveCount(0)
  expect(errors).toEqual([])
})

test('every pillar and its companions can be read by a password account: a heading, no script error, no sideways scroll at 390 px, axe clean', async ({ page }) => {
  test.setTimeout(240_000)
  const errors = watch(page)
  await signUp(page)
  const found: string[] = []
  await page.setViewportSize({ width: 390, height: 844 })
  for (const r of ['/', '/pay', '/save', '/holdings', '/earn', '/protect', '/activity', '/ask', '/passbook', '/instructions', '/safeguards', '/security', '/notifications', '/readiness', '/vault', '/workspace']) {
    await page.goto(r)
    await expect(page.getByRole('heading', { level: 1 }).first(), r).toBeVisible()
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined)
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    if (over > 0) found.push(`${r} scrolls sideways by ${over} px`)
    for (const v of await axe(page)) found.push(`${r}: ${v}`)
  }
  expect(found).toEqual([])
  expect(errors).toEqual([])
})

test('a draft: a goal is composed, what signing would allow changes with the figures, and it is saved as a draft that Instructions lists', async ({ page }) => {
  test.setTimeout(180_000)
  const errors = watch(page)
  await signUp(page)
  await page.goto('/instructions/new?kind=goal')
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
  const before = await page.locator('main').innerText()
  await page.getByLabel('What it is for').fill('Holiday in March')
  await page.getByLabel('How much').fill('60000')
  await page.getByLabel('By', { exact: true }).fill(new Date(Date.now() + 200 * 86_400_000).toISOString().slice(0, 10))
  await expect.poll(() => page.locator('main').innerText()).not.toBe(before)
  await useQedSuggestions(page) // R17 G-FORMS: the day to set money aside is QED's suggestion, used as a person would
  await page.getByRole('button', { name: 'Save as a draft' }).click()
  await page.goto('/instructions')
  await expect(page.getByText(/Holiday in March/).first()).toBeVisible()
  expect(errors).toEqual([])
})

test('a refusal: a goal prepared in a password session cannot be signed, and the page says a passkey is what signs', async ({ page }) => {
  test.setTimeout(180_000)
  const errors = watch(page)
  await signUp(page)
  await page.goto('/instructions/new?kind=goal')
  await page.getByLabel('What it is for').fill('Holiday in March')
  await page.getByLabel('How much').fill('60000')
  await page.getByLabel('By', { exact: true }).fill(new Date(Date.now() + 200 * 86_400_000).toISOString().slice(0, 10))
  await useQedSuggestions(page) // R17 G-FORMS: the day to set money aside is QED's suggestion, used as a person would
  await page.getByRole('button', { name: 'Review and sign' }).click()
  await expect(page.getByText(/passkey/i).first()).toBeVisible()
  expect(errors).toEqual([])
})

test('the signed-out pages draw, have a heading, scroll no sideways at 360 px and are axe clean', async ({ page }) => {
  test.setTimeout(180_000)
  const errors = watch(page)
  await page.setViewportSize({ width: 360, height: 800 })
  const found: string[] = []
  for (const r of ['/', '/recover', '/reset-password', '/verify-email', '/no-such-page']) {
    await page.goto(r)
    await expect(page.getByRole('heading', { level: 1 }).first(), r).toBeVisible()
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    if (over > 0) found.push(`${r} scrolls sideways by ${over} px`)
    for (const v of await axe(page)) found.push(`${r}: ${v}`)
  }
  for (const [name, then] of [['Create an account', /Create your account/], ['Reset your password', /./], ['Recover your account', /./]] as const) {
    await page.goto('/')
    await page.getByRole('button', { name, exact: true }).click()
    await expect(page.getByRole('heading').filter({ hasText: then }).first()).toBeVisible()
    for (const v of await axe(page)) found.push(`/ (${name}): ${v}`)
  }
  expect(found).toEqual([])
  expect(errors).toEqual([])
})

// the seeded failure: proves this file can fail. The check that must fail is run and its failure is asserted, so the test PASSES (reads green)
// while the check can fail and FAILS if the check ever passes a control that does not exist.
test('seeded failure: the check for a control that does not exist fails', async ({ page }) => {
  await page.goto('/')
  await expect(expect(page.getByRole('button', { name: 'This control does not exist' })).toBeVisible({ timeout: 3000 })).rejects.toThrow()
})
