/**
 * R17 J-NAV, the walk of 15 Dec 2026 (a first-time visitor at / and /judge, a judge in the example household, a person with their own
 * household, at 375, 768 and 1440 px): what it found and what now holds.
 *
 *  1. Every page names itself in the browser's title (it was "QED" everywhere; WCAG 2.2 2.4.2), as its menu names it, or by its
 *     heading where no menu leads to it; a page reached by a link inside QED is titled too, not only one opened fresh. A record
 *     and a receipt name no payee and no amount there (J-FIX-A): "Record", and a receipt by its number.
 *  2. Inside the example, the judge's tour ("QED in three minutes", /judge) is one tap from every page: the example's banner leads
 *     to it (on a computer it was reached only from the foot of Home or from Proof). On the tour itself the banner does not repeat it.
 *  3. /judge signed out on a phone: its two ways in stand one under the other at the full width (they were staggered).
 *  4. The phone's More page lists Help (it was only at the foot of the account menu).
 *  5. A new account: each step of setting up opens at its top, its heading focused (the form opened part-way down on a phone).
 *  6. Inside the example, the blockchain wallet's pages say the example has none, and offer what works (they offered set-up steps
 *     the example refuses).
 *  7. Inside the example, signing out ends the example too (it was left open, unreachable, holding one of the address's three).
 */
import { join } from 'node:path'
import { expect, type Page, test } from '../support/test.ts'
import { overflowPx } from '../support/overflow.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { force, query } from '../support/stack.ts'

// three examples may be open from one address at once, ten opened an hour (server/example-account.ts): each journey clears the hour's
// count, as the suite's other example journeys do, and ends its example when it ends, as a visitor would ("End it" is refused while the
// example's first payments are on their way, so it is asked again for up to 30 s)
const allowExamples = (): void => { force("DELETE FROM rate_limits WHERE key >= 'example:' AND key < 'example;'") }
test.afterEach(async ({ page }) => {
  await page.evaluate(async () => {
    for (let i = 0; i < 30; i++) {
      const s = await (await fetch('/api/session', { headers: { 'x-qed-client': 'web' } })).json() as { example?: unknown; csrf?: string }
      if (!s.example || !s.csrf) return
      const r = await fetch('/api/auth/example/end', { method: 'POST', headers: { 'content-type': 'application/json', 'x-qed-client': 'web', 'x-qed-csrf': s.csrf }, body: '{}' })
      if (r.ok) return
      await new Promise((done) => setTimeout(done, 1000))
    }
  }).catch(() => undefined)
})

const view = async (page: Page, name: string): Promise<void> => {
  if (!process.env.QED_SHOTS) return
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    await page.screenshot({ path: join(process.env.QED_SHOTS, `${name}-${scheme}.png`), animations: 'disabled' })
  }
}
async function openExample(page: Page): Promise<void> {
  allowExamples()
  await page.goto('/')
  await page.getByRole('button', { name: 'Try QED with an example household' }).first().click()
  await expect(page.locator('[data-example="banner"]')).toBeVisible()
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Here is your money')
}

test('every page names itself in the browser title, signed out and in the example', async ({ page }) => {
  test.setTimeout(180_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page).toHaveTitle('QED: money that moves only with proof')
  await page.goto('/judge')
  await expect(page).toHaveTitle('How QED decides – QED')
  await openExample(page)
  await expect(page).toHaveTitle('Home – QED')
  // reached by the dock and the section tabs, as a person moves: the title follows each page
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Spend' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Spend' })).toBeVisible()
  await expect(page).toHaveTitle('Spend – QED')
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Activity' }).click()
  await page.getByRole('navigation', { name: 'Activity pages' }).getByRole('link', { name: 'Statement', exact: true }).click()
  await expect(page).toHaveTitle('Statement – QED')
  await page.goBack()
  await expect(page).toHaveTitle('Activity – QED')
  // opened by address: each named as the menu that leads to it names it
  for (const [path, title] of [
    ['/save', 'Save – QED'], ['/holdings', 'Grow – QED'], ['/holdings?tab=trade', 'Grow – QED'], ['/earn', 'Earn – QED'], ['/protect', 'Protect – QED'],
    ['/instructions', 'Your rules – QED'], ['/security', 'Security and recovery – QED'], ['/your-data', 'Your data – QED'], ['/vault', 'Blockchain wallet – QED'],
    ['/safeguards', 'Safeguards – QED'], ['/notifications', 'Notifications – QED'], ['/tax', 'Tax statement – QED'], ['/evidence', 'Proof – QED'],
    ['/judge', 'How QED decides – QED'], ['/ask', 'Ask QED – QED'], ['/more', 'More – QED'], ['/accounts', 'My accounts – QED'],
    ['/business', 'Business and advanced – QED'], ['/workspace', 'Members and signing – QED'], ['/workspace/desk', 'Institutional desk – QED'],
    ['/business/services', 'Services QED can buy – QED'], ['/help', 'Help – QED'], ['/about', 'About this version – QED'],
    ['/readiness', 'The path to real money – QED'],
  ] as const) {
    await page.goto(path)
    await expect(page, path).toHaveTitle(title)
  }
  // R17 J-FIX-B: inside the example, Settle up opens the blockchain wallet's page (test 6), and is named as that page is
  await page.goto('/settle')
  await expect(page).toHaveURL(/\/vault$/)
  await expect(page, '/settle').toHaveTitle('Blockchain wallet – QED')
  // a page no menu leads to is named by its heading, once drawn
  await page.goto('/save/auto/new?kind=goal')
  await expect(page.getByRole('heading', { level: 1, name: 'Save for a goal' })).toBeVisible()
  await expect(page).toHaveTitle('Save for a goal – QED')
  // R17 J-FIX-A: a receipt and its record are named without the payee or the amount their headings carry (a tab, the history list
  // and a page kept as a PDF are seen by others), a receipt by its number ("no." ends no sentence: every receipt was "Receipt no")
  // one of the example's receipts for an action (its first payments are on their way for a few seconds after it opens)
  let kept = ''
  await expect.poll(async () => {
    const list = await page.evaluate(async () => (await (await fetch('/api/receipts?limit=60', { headers: { 'x-qed-client': 'web' } })).json()) as { receipts: { id: string; subject: string }[] })
    kept = list.receipts.find((x) => x.subject.startsWith('act_'))?.id ?? ''
    return kept
  }, { timeout: 30_000 }).not.toBe('')
  await page.goto(`/receipts/${kept}`)
  const receipt = page.getByRole('heading', { level: 1, name: /^Receipt no\. \d+$/ })
  await expect(receipt).toBeVisible()
  await expect(page).toHaveTitle(`${(await receipt.textContent())!.trim()} – QED`)
  await page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: 'The full record of this action' }).click()
  await expect(page).toHaveURL(/\/record\/[^/]+$/)
  const record = (await page.getByRole('heading', { level: 1 }).textContent())!.trim()
  expect(record, 'the record\'s heading names what was done').not.toBe('')
  await expect(page).toHaveTitle('Record – QED')
  await page.goto('/nowhere')
  await expect(page).toHaveTitle('Nothing at this address – QED')
})

for (const [label, size] of [['computer', { width: 1440, height: 900 }], ['tablet', { width: 768, height: 1024 }], ['phone', { width: 375, height: 812 }], ['narrow phone', { width: 320, height: 640 }]] as const) {
  test(`the tour is one tap from every page of the example, on a ${label}`, async ({ page }) => {
    test.setTimeout(150_000)
    await page.setViewportSize(size)
    await openExample(page)
    const banner = page.locator('[data-example="banner"]')
    const tour = banner.getByRole('link', { name: 'QED in three minutes' })
    for (const path of ['/', '/holdings', '/protect', '/passbook']) {
      if (path !== '/') await page.goto(path)
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
      await expect(tour, `the banner leads to the tour on ${path}`).toBeVisible()
      // the banner's three ways stay inside the page at this width
      expect(await overflowPx(page), `nothing past the right edge on ${path}`).toBe(0)
    }
    // drawn as the banner's other two ways are (a banner's links are otherwise ink and bold), in both themes
    const look = (l: ReturnType<typeof page.locator>) => l.evaluate((e) => { const s = getComputedStyle(e); return `${s.color} ${s.fontWeight}` })
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme })
      expect(await look(tour), `the tour's link looks like its neighbours, ${scheme}`).toBe(await look(banner.getByRole('button', { name: 'Create your own account' })))
    }
    await view(page, `jnav-${label.replace(' ', '-')}-banner-tour`)
    await tour.click()
    await expect(page).toHaveURL(/\/judge$/)
    await expect(page.getByRole('heading', { level: 1, name: 'QED in three minutes' })).toBeFocused()
    // on the tour itself the banner does not lead to it again; its own two ways stay
    await expect(tour).toHaveCount(0)
    await expect(banner.getByRole('button', { name: 'Create your own account' })).toBeVisible()
    await expect(banner.getByRole('button', { name: 'End the example' })).toBeVisible()
    await view(page, `jnav-${label.replace(' ', '-')}-tour`)
    // Back returns to the page the judge left
    await page.goBack()
    await expect(page).toHaveURL(/\/passbook$/)
    await expect(page.getByRole('heading', { level: 1, name: 'Statement' })).toBeVisible()
  })
}

for (const width of [320, 375] as const) test(`/judge signed out: on a phone (${width} px) its two ways in stand one under the other, at the full width`, async ({ page }) => {
  await page.setViewportSize({ width, height: 812 })
  await page.goto('/judge')
  const header = page.locator('header.jg-public-top')
  const tryIt = header.getByRole('button', { name: 'Try QED with an example household' })
  const signIn = header.getByRole('link', { name: 'Sign in to run it yourself' })
  await expect(tryIt).toBeVisible()
  await expect(signIn).toBeVisible()
  const a = (await tryIt.boundingBox())!, b = (await signIn.boundingBox())!
  expect(Math.abs(a.x - b.x), 'the two start at the same left edge').toBeLessThanOrEqual(1)
  expect(Math.abs(a.width - b.width), 'the two are as wide as each other').toBeLessThanOrEqual(1)
  expect(a.y + a.height, 'the example first, signing in under it').toBeLessThanOrEqual(b.y)
  expect(a.width, 'each spans the header').toBeGreaterThan(width - 60)
  expect(await overflowPx(page)).toBe(0)
  await view(page, `jnav-${width}-judge-public`)
  // on a computer they keep their place at the end of the header's one row
  await page.setViewportSize({ width: 1440, height: 900 })
  const c = (await tryIt.boundingBox())!, d = (await signIn.boundingBox())!
  expect(Math.abs(c.y - d.y), 'one row on a computer').toBeLessThanOrEqual(2)
  expect(c.x + c.width, 'the example before signing in').toBeLessThan(d.x)
  await view(page, `jnav-computer-judge-public-after-${width}`)
})

test("the phone's More page lists Help", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await openExample(page)
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'More' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'More' })).toBeVisible()
  const about = page.locator('section.more-group', { has: page.getByRole('heading', { level: 2, name: 'About QED' }) })
  await expect(about.getByRole('link')).toHaveCount(3)
  const help = about.getByRole('link', { name: /^Help/ })
  await help.scrollIntoViewIfNeeded()
  await view(page, 'jnav-phone-more-help')
  await help.click()
  await expect(page).toHaveURL(/\/help$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Help' })).toBeVisible()
})

// 5. A new account: the steps of setting up open at their top with their heading focused, as a page reached by a link does. The
//    set-up form opened part-way down on a phone (the step before it ends with its button at the foot of a long page), its heading
//    and first sentence out of view, and focus was left on nothing.
test('a new account: each step of setting up opens at its top, its heading in view and focused', async ({ page }) => {
  test.setTimeout(150_000)
  await page.setViewportSize({ width: 375, height: 812 })
  await addAuthenticator(page)
  const handle = `jn${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
  await page.goto('/')
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill(`Walker ${handle}`)
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Device sign-in is set up' })).toBeVisible()
  await expect(page).toHaveTitle('Device sign-in is set up – QED')
  // the person scrolls to the step's button at the foot of the page and presses it
  const go = page.getByRole('button', { name: 'Continue' })
  await go.scrollIntoViewIfNeeded()
  expect(await page.evaluate(() => window.scrollY), 'the step is longer than the phone').toBeGreaterThan(0)
  await go.click()
  const h1 = page.getByRole('heading', { level: 1, name: 'Open your paper household' })
  await expect(h1).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.scrollY), { message: 'the form opens at its top' }).toBe(0)
  await expect(h1).toBeInViewport()
  await expect(h1).toBeFocused()
  await expect(page).toHaveTitle('Open your paper household – QED')
  await view(page, 'jnav-phone-setup-top')
})

// 6. Inside the example, the blockchain wallet's pages (Protect's "Blockchain wallet", Settle up's "Set up the blockchain wallet")
//    offered set-up steps the example refuses one by one (it has no wallet: server/example-account.ts): a dead end. As for every
//    other step an example cannot take (src/ui/example-exit.tsx), the page offers the step that works, and a way back. R17 J-FIX-B
//    (review item 4): it says what a person can do and where, not what the example lacks, and Settle up opens it directly.
for (const [label, size] of [['computer', { width: 1440, height: 900 }], ['phone', { width: 375, height: 812 }]] as const) {
  test(`inside the example, the blockchain wallet's page says where a wallet is set up and offers what works, on a ${label}`, async ({ page }) => {
    test.setTimeout(150_000)
    await page.setViewportSize(size)
    await openExample(page)
    await page.goto('/protect')
    await page.getByRole('navigation', { name: 'Protect pages' }).getByRole('button', { name: 'More' }).click()
    await page.getByRole('navigation', { name: 'Protect pages, more' }).getByRole('link', { name: 'Blockchain wallet' }).click()
    await expect(page).toHaveURL(/\/vault$/)
    const main = page.locator('main')
    await expect(main.getByRole('heading', { level: 1, name: 'Blockchain wallet' })).toBeFocused()
    await expect(main.getByText('Blockchain wallets are set up in your own account', { exact: true })).toBeVisible()
    await expect(main.getByText('The example household has no blockchain wallet')).toHaveCount(0)
    await expect(main.getByRole('button', { name: 'Create your own account' })).toBeVisible()
    // the Protect tabs still mark where the page sits; nothing past the right edge
    await expect(page.getByRole('navigation', { name: 'Protect pages, more' }).getByRole('link', { name: 'Blockchain wallet' })).toHaveAttribute('aria-current', 'page')
    expect(await overflowPx(page)).toBe(0)
    await view(page, `jnav-${label}-example-wallet`)
    // Settle up opens the same page (it offered "Set up the blockchain wallet", a step the example refuses), and a wallet page's own
    // address says the same
    await page.goto('/settle')
    await expect(page).toHaveURL(/\/vault$/)
    await expect(main.getByRole('heading', { level: 1, name: 'Blockchain wallet' })).toBeVisible()
    await expect(main.getByText('Blockchain wallets are set up in your own account', { exact: true })).toBeVisible()
    await expect(main.getByRole('link', { name: /Set up the blockchain wallet/ })).toHaveCount(0)
    await page.goto('/vault/mandate')
    await expect(main.getByText('Blockchain wallets are set up in your own account', { exact: true })).toBeVisible()
    // and the way back
    await main.getByRole('link', { name: 'Back to Protect' }).click()
    await expect(page).toHaveURL(/\/protect$/)
    await expect(page.getByRole('heading', { level: 1, name: 'Protect' })).toBeVisible()
  })
}

// 7. Inside the example, signing out (the account menu; the More page on a phone) ends the example too. Signing out of one left it
//    open for the rest of its two hours, unreachable (it has no password or passkey) and holding one of the three an address may have
//    open at once (server/example-account.ts): a judge who signed out and tried the example again three times was refused.
for (const [label, size] of [['computer', { width: 1440, height: 900 }], ['phone', { width: 375, height: 812 }]] as const) {
  test(`inside the example, signing out ends the example, on a ${label}`, async ({ page }) => {
    test.setTimeout(150_000)
    await page.setViewportSize(size)
    await openExample(page)
    const me = await page.evaluate(async () => ((await (await fetch('/api/session', { headers: { 'x-qed-client': 'web' } })).json()) as { user: { id: string } }).user.id)
    const out = page.getByRole('button', { name: 'Sign out and end the example' })
    if (label === 'computer') {
      await page.getByRole('button', { name: /account menu$/ }).click()
      await expect(page.locator('#account-menu').getByRole('button', { name: 'Sign out', exact: true })).toHaveCount(0)
    } else {
      await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'More' }).click()
      await expect(page.getByRole('heading', { level: 1, name: 'More' })).toBeVisible()
      await out.scrollIntoViewIfNeeded({ timeout: 10_000 })
    }
    await view(page, `jnav-${label}-example-sign-out`)
    await out.click()
    // back at the first screen, told the example has ended, the way in offered again
    await expect(page.getByText('The example has ended. It closed for good; nothing in it runs again.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Try QED with an example household' })).toBeVisible()
    // the example is ended, not left open: it no longer holds one of the address's three
    expect(query<{ stop_at: number | null }>('SELECT stop_at FROM users WHERE id = ?', me)[0]?.stop_at ?? null, 'the example is stopped').not.toBeNull()
    // an own account's sign-out is unchanged (nav-shell.spec.ts, cross-browser-r15.spec.ts)
  })
}
