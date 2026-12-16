/**
 * The shell's navigation after R15: "This build" is not in the navigation (the account menu ends with a small "About
 * this version" link to /readiness, which keeps its address), the account menu has My accounts, and Business and
 * advanced holds the workspace, the institutional desk and Settle up, each at its old address. The same pages are read
 * at 1440 and 390 px with nothing past the right edge.
 */
import { expect, type Page, test } from '../support/test.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { extraPort, startExtraStack } from '../support/stack.ts'
import { shot } from '../support/vault.ts'
import { fillHousehold } from '../support/household.ts' // R17 G-SETUP: every set-up field, typed

const PORT = Number(process.env.QED_NAV_PORT ?? extraPort(173))
test.describe.configure({ mode: 'serial' })
let s: Awaited<ReturnType<typeof startExtraStack>>
test.beforeAll(async () => { s = await startExtraStack(PORT, {}) })
test.afterAll(async () => { await s?.stop() })

async function newOwner(page: Page): Promise<void> {
  const handle = `nv${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
  await page.goto(`${s.base}/`)
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill(`Owner ${handle}`)
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
}
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)

for (const [label, size] of [['wide', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844 }]] as const) {
  test(`the menus and the Business area at ${label} width`, async ({ page }) => {
    test.setTimeout(150_000)
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.setViewportSize(size)
    await addAuthenticator(page)
    await newOwner(page)

    // the account menu: My accounts, Business and advanced, a small technical link, and nothing called "This build"
    await page.getByRole('button', { name: /account menu$/ }).click()
    const menu = page.locator('#account-menu')
    await expect(menu.getByRole('link', { name: 'My accounts' })).toBeVisible()
    await expect(menu.getByRole('link', { name: 'Business and advanced' })).toBeVisible()
    await expect(menu.getByRole('link', { name: 'About this version' })).toBeVisible()
    await expect(menu.getByText(/This build|What this build/)).toHaveCount(0)
    await shot(page, `nav-${label}-account-menu`)
    await menu.getByRole('link', { name: 'Business and advanced' }).click()
    await expect(page).toHaveURL(/\/business$/)
    await expect(page.getByRole('heading', { level: 1, name: 'Business and advanced' })).toBeFocused()
    await shot(page, `nav-${label}-business`)

    // each page keeps its address, and Back returns to the one before
    for (const [path, h1] of [['/workspace', 'Workspace'], ['/workspace/desk', 'Institutional desk'], ['/business/services', 'Services QED can buy'], ['/settle', 'Settle up with other households']] as const) {
      await page.goto(`${s.base}${path}`)
      await expect(page.getByRole('heading', { level: 1, name: h1 })).toBeVisible()
      await shot(page, `nav-${label}-${path.replace(/\W+/g, '-').slice(1)}`)
      expect(await noOverflow(page), `${path} fits at ${label}`).toBe(true)
    }
    await page.goBack()
    await expect(page.getByRole('heading', { level: 1, name: 'Services QED can buy' })).toBeVisible()

    // the More page (R16): the sections the phone's bar has no room for and the account's own pages, and no "This build";
    // Business and advanced is not repeated there, it is the account menu's (src/app/App.tsx, MORE), as read above
    await page.goto(`${s.base}/more`)
    await expect(page.getByRole('heading', { level: 1, name: 'More' })).toBeVisible()
    await expect(page.getByRole('heading', { level: 2, name: 'Sections' })).toBeVisible()
    await expect(page.getByRole('heading', { level: 2, name: 'Your account' })).toBeVisible()
    await expect(page.getByRole('link', { name: /^My accounts/ })).toBeVisible()
    await expect(page.getByText(/This build/)).toHaveCount(0)
    await shot(page, `nav-${label}-more`)
    expect(await noOverflow(page)).toBe(true)

    // /accounts renders (the Accounts screen once it is merged, a plain page before) and /readiness is still there
    await page.goto(`${s.base}/settle`)
    await expect(page.getByText('Set up the blockchain wallet first')).toBeVisible()
    await shot(page, `nav-${label}-settle-nowallet`)
    await page.goto(`${s.base}/accounts`)
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
    await shot(page, `nav-${label}-accounts`)
    await page.goto(`${s.base}/about`)
    await expect(page.getByRole('heading', { level: 1, name: 'About this version' })).toBeVisible()
    await shot(page, `nav-${label}-about`)
    expect(await noOverflow(page)).toBe(true)
    await page.goto(`${s.base}/readiness`)
    await expect(page.getByRole('heading', { level: 1, name: 'The path to real money' })).toBeVisible() // R17 H-CLEAR
    await page.goto(`${s.base}/protect`)
    await expect(page.getByRole('heading', { level: 1, name: 'Protect' })).toBeVisible()
    await expect(page.getByRole('link', { name: /This build/ })).toHaveCount(0)
    await shot(page, `nav-${label}-protect`)
    expect(await noOverflow(page)).toBe(true)
  })
}

// the set-up form's rate note: one plain sentence, the source's name and method behind Details, for every offered currency
test('the set-up rate note reads the same for every currency and carries no address or research code', async ({ page }) => {
  test.setTimeout(120_000)
  await page.emulateMedia({ colorScheme: 'dark' })
  await addAuthenticator(page)
  const handle = `nv${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
  await page.goto(`${s.base}/`)
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill(`Owner ${handle}`)
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  const codes = await page.getByLabel('Home currency').locator('option').evaluateAll((o) => (o as HTMLOptionElement[]).map((x) => x.value).filter((v) => v !== '' && v !== 'INR')) // R17 G-SETUP: not the empty "Choose a currency"
  expect(codes.length).toBeGreaterThan(3)
  for (const code of codes) {
    await page.getByLabel('Home currency').selectOption(code)
    const note = page.locator('.setup-basis')
    await expect(note).toContainText(/converted at [\d.]+ rupees to one /)
    await expect(note.getByText(/^An? (reference|illustrative) rate for these example figures, not a rate anyone can trade at, as of \d+ \w+ 2026\.$/)).toBeVisible()
    await expect(note).not.toContainText(/https?:|E44|research|NOT VERIFIED/)
    if (['HKD', 'USD'].includes(code)) await shot(page, `nav-setup-${code}`)
  }
  await page.locator('.setup-basis summary').click()
  await expect(page.locator('.setup-basis')).toContainText('Source:')
})
