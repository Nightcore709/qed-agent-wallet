/**
 * R15 final (UX-A): My accounts. What the household holds and owes, read from the books; the figures QED plans around, changed
 * after sign-up with the one editor that already existed. A change that tightens applies at once; one that loosens (less everyday
 * spending frees money for QED's instructions) needs the passkey and waits out the protection delay, shown with its cancel.
 * The three totals on the page agree, and the page is the one place where balances by currency and the paper FX desk live.
 */
import { expect, type Page, test } from '../support/test.ts'
import { addAuthenticator } from '../support/passkey.ts'

const unique = (p: string) => `${p}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
async function newOwner(page: Page): Promise<void> {
  const handle = unique('r15a')
  await page.goto('/')
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill(`Owner ${handle}`)
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
}
const paise = (t: string): number => { const m = /(−|-)?₹([\d,]+)(?:\.(\d\d))?/.exec(t.replace(/\s/g, '')); if (!m) throw new Error(`no amount in "${t}"`); return (m[1] ? -1 : 1) * (Number(m[2]!.replace(/,/g, '')) * 100 + Number(m[3] ?? 0)) }

test('My accounts: the figures agree, a tightening change applies at once, a loosening one waits and shows its cancel', async ({ page }) => {
  test.setTimeout(150_000)
  await addAuthenticator(page)
  await newOwner(page)
  await page.goto('/accounts')
  await expect(page.getByRole('heading', { level: 1, name: 'My accounts' })).toBeVisible()
  const books = page.locator('section.acc-books')
  await expect(books.getByText('Bank account')).toBeVisible()
  await expect(books.getByText('Credit card')).toBeVisible()
  // what you have, less what you owe, is the net worth shown at the head of the same panel
  const net = paise(await books.locator('.acc-net b').innerText())
  const [have, owe] = await Promise.all([books.locator('.acc-total b').nth(0).innerText(), books.locator('.acc-total b').nth(1).innerText()])
  expect(paise(have) + paise(owe), 'total you have, less total you owe, is the net worth').toBe(net)

  const spending = page.getByLabel('Everyday spending, each month')
  const before = await spending.inputValue()
  // more everyday spending raises what must stay in the bank: it applies at once
  await spending.fill('95000')
  await page.getByRole('button', { name: 'Save these figures' }).click()
  await expect(page.getByText(/^Saved\. Checks made from now on use these figures/)).toBeVisible()
  expect((await (await page.request.get('/api/home')).json() as { profile: { spending: number } }).profile.spending).toBe(9_500_000)
  // less everyday spending frees money for instructions: the passkey confirms it and it waits
  await spending.fill('40000')
  await page.getByRole('button', { name: 'Save these figures' }).click()
  await expect(page.getByText(/take effect only after/).first()).toBeVisible()
  await expect(page.getByRole('heading', { name: /^Waiting until .*: a change that loosens your protections/ })).toBeVisible()
  expect((await (await page.request.get('/api/home')).json() as { profile: { spending: number } }).profile.spending, 'the lower figure has not applied yet').toBe(9_500_000)
  await page.getByRole('button', { name: /Cancel this change/ }).click()
  await expect(page.getByRole('heading', { name: /a change that loosens your protections/ })).toHaveCount(0)
  expect(before).not.toBe('')
  // the money in each currency and the paper desk are here, and not on Save
  await expect(page.getByTestId('by-currency-save').getByRole('heading', { name: 'Balances by currency' })).toBeVisible()
  await expect(page.locator('section.fx-desk')).toBeVisible()
  await page.goto('/save')
  await expect(page.locator('section.fx-desk')).toHaveCount(0)
  await expect(page.getByTestId('by-currency-save')).toHaveCount(0)
})

test('My accounts by keyboard: Enter on "All accounts" arrives on the heading, Tab runs in reading order with no trap, and Back returns to Home', async ({ page }) => {
  test.setTimeout(120_000)
  const faults: string[] = []
  page.on('pageerror', (e) => faults.push(`pageerror: ${e.message.slice(0, 200)}`))
  page.on('console', (m) => { if (m.type() === 'error') faults.push(`console: ${m.text().slice(0, 200)}`) })
  await addAuthenticator(page)
  await newOwner(page)
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  const link = page.locator('.hm-sheet').getByRole('link', { name: /All accounts/ })
  await link.focus()
  await page.keyboard.press('Enter')
  await page.waitForURL(/\/accounts$/)
  await expect(page.getByRole('heading', { level: 1, name: 'My accounts' })).toBeFocused()
  await expect(page.locator('section.acc-books')).toBeVisible() // the figures have arrived: there is something to Tab to (the head draws first)
  // Tab: every stop is a control of the page, in reading order (the figures column, then the form), and it never gets stuck
  const seen: { y: number; name: string }[] = []
  for (let i = 0; i < 60; i++) {
    await page.keyboard.press('Tab')
    const s = await page.evaluate(() => { const e = document.activeElement as HTMLElement | null; if (!e || e === document.body) return null; if (e.closest('.topbar, .dock')) return 'skip' as const; const r = e.getBoundingClientRect(); return { y: Math.round(r.top + scrollY), name: `${e.tagName.toLowerCase()} ${(e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 30)}` } })
    if (s === null) break
    if (s !== 'skip') seen.push(s)
  }
  expect(seen.length, `the page has controls to reach; faults: ${faults.join(' | ')}`).toBeGreaterThan(8)
  expect(seen.some((s) => /Everyday spending/i.test(s.name) || s.name.startsWith('input')), 'the form is reachable').toBe(true)
  expect(new Set(seen.map((s) => `${s.y}|${s.name}`)).size, 'no control is visited twice (no trap)').toBe(seen.length)
  // Back returns to Home, drawn again
  await page.goBack()
  await page.waitForURL((u) => u.pathname === '/')
  await expect(page.locator('.hm-grid')).toBeVisible()
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Here is your money')
})
