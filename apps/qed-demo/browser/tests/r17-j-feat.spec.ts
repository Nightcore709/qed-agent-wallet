/**
 * R17 round J, J-FEAT (docs/handoff/r17/briefs/rounds-15dec-j.md): what a person expects and did not find, each proved here in the
 * one-tap example household, each failing on 4cd3b851 first.
 *
 *   1. The bank statement prints, or saves as a PDF, from its own button ("Print or save as PDF", beside the CSV): on paper in the
 *      day theme whatever the screen's (dark ink on white), opening with the kind of money and when it was printed (the top bar
 *      that says it on screen is not printed), without the bars, menus, section tabs, the example's banner and the period
 *      chooser; the person's theme comes back after.
 *   2. A receipt prints, or saves as a PDF, the same way, beside "Download this receipt (JSON)".
 *   3. Ask's first questions fit the household (src/screens/ask-starters.ts): the example, which saves for a goal and owes on its
 *      card, is asked about its goals and its card; a household that owes nothing on a card and has no goal is asked about
 *      neither. (Without a model: r17-j-feat-ask.spec.ts.)
 *   4. A search on Spend that finds no payee leads to adding one (src/screens/payee-prefill.ts): "Add “Ravi Kumar” as a payee"
 *      opens the form with the name already in it and the address next to fill, or with the address when one was typed; the
 *      payee is then added through the same checks, and is the one chosen.
 *   5. The tax statement prints, or saves as a PDF, the same way as the bank statement: the chosen financial year in words, its
 *      figures and tables whole, "Modelled, not tax advice", without the year buttons and the downloads.
 *
 * The browser's print dialog cannot be driven, so window.print is replaced by what a browser does around its dialog: it fires
 * beforeprint, draws the page for paper, and fires afterprint. The page for paper is drawn with the print media emulated.
 */
import { expect, type Page, test } from '../support/test.ts'
import { allowSignups, force, query, readState } from '../support/stack.ts'
import { openDb } from '../../server/core.ts'
import { NIFTY, trades } from '../../server/tax-fixture.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { chooseHomeCurrency, fillHousehold } from '../support/household.ts'
import { SETUP_LABEL } from '../../shared/setup-fields.ts'
import { STARTER } from '../../src/screens/ask-starters.ts'

const TRY = 'Try QED with an example household'
// three examples an hour from one address (server/example-account.ts): every journey here comes from the suite's one address
const allowExamples = (): void => { force("DELETE FROM rate_limits WHERE key >= 'example:' AND key < 'example;'") }
const PRINT = 'Print or save as PDF'

async function openExample(page: Page): Promise<void> {
  allowExamples()
  await page.goto('/')
  await page.getByRole('button', { name: TRY }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Your money' })).toBeVisible({ timeout: 30_000 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
}

async function endExample(page: Page): Promise<void> {
  // the example is ended, so the address's open examples do not stay taken for the journeys after this one (three at a time)
  await page.evaluate(async () => {
    const s = await (await fetch('/api/session', { headers: { 'x-qed-client': 'web' } })).json() as { csrf: string }
    await fetch('/api/auth/example/end', { method: 'POST', headers: { 'content-type': 'application/json', 'x-qed-client': 'web', 'x-qed-csrf': s.csrf }, body: '{}' })
  })
}

/**
 * Press the page's print button with the dialog replaced by the events a browser fires around it; returns what was drawn then.
 * R17 J-FIX-D: a browser draws the paper at once after beforeprint, before another frame, so the ink of `ink` (the page's title)
 * is read there, as the paper gets it. Under reduced motion (styles/base.css) every colour change was a transition, and the night
 * theme's light ink was still drawn when the day theme had been set (luminance 0.873, 3 of 3 runs, on d6d75b21).
 */
async function pressPrint(page: Page, ink: string): Promise<{ theme: string | null; note: string; ink: number; after: string | null }> {
  await page.evaluate((selector) => {
    const w = window as unknown as { print: () => void; printed?: { theme: string | null; note: string; ink: number } }
    const luminance = (el: Element): number => {
      const c = document.createElement('canvas').getContext('2d')!
      c.fillStyle = getComputedStyle(el).color; c.fillRect(0, 0, 1, 1)
      const [r, g, b] = Array.from(c.getImageData(0, 0, 1, 1).data).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 })
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
    }
    w.print = () => {
      window.dispatchEvent(new Event('beforeprint'))
      w.printed = { theme: document.documentElement.dataset.theme ?? null, note: document.querySelector('.print-note')?.textContent ?? '', ink: luminance(document.querySelector(selector)!) }
      window.dispatchEvent(new Event('afterprint'))
    }
  }, ink)
  await page.getByRole('button', { name: PRINT }).click()
  // R17 K-EXAMPLE: a statement longer than one page (the example's six months) reads its other lines first, then prints (Passbook.tsx)
  await page.waitForFunction(() => !!(window as unknown as { printed?: unknown }).printed, null, { timeout: 30_000 })
  return page.evaluate(() => ({ ...(window as unknown as { printed: { theme: string | null; note: string; ink: number } }).printed, after: document.documentElement.dataset.theme ?? null }))
}

/** R17 J-FIX-D: each print journey runs with reduced motion (the system's setting) and without. */
const MOTION = ['reduce', 'no-preference'] as const

/** The page as a printer draws it: the day theme set by beforeprint, then the print media. Undone by `screenAgain`. */
async function asPaper(page: Page): Promise<void> {
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')))
  await page.emulateMedia({ media: 'print' })
}
async function screenAgain(page: Page): Promise<void> {
  await page.emulateMedia({ media: 'screen' })
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')))
}

/** The relative luminance of an element's text colour, whatever notation the browser computes (oklch here). */
const inkLuminance = (page: Page, selector: string): Promise<number> => page.locator(selector).first().evaluate((el) => {
  const c = document.createElement('canvas').getContext('2d')!
  c.fillStyle = getComputedStyle(el).color; c.fillRect(0, 0, 1, 1)
  const [r, g, b] = Array.from(c.getImageData(0, 0, 1, 1).data).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
})

const PRINTED = /^Paper money · Printed from QED on \d{1,2} [A-Z][a-z]{2} 20\d\d, \d\d:\d\d/

test.describe('J-FEAT: a statement or a receipt to print or keep as a PDF', () => {
  test('the bank statement prints in the day theme, opening with the kind of money and when, without the screen\'s bars, at 375 and 1440 px', async ({ page }) => {
    test.setTimeout(180_000)
    await openExample(page)
    for (const reducedMotion of MOTION) for (const width of [375, 1440]) for (const colorScheme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width, height: 900 }); await page.emulateMedia({ colorScheme, media: 'screen', reducedMotion })
      await page.goto('/passbook')
      const table = page.getByRole('region', { name: /^Passbook table/ })
      await expect(table).toBeVisible({ timeout: 20_000 })
      const button = page.getByRole('button', { name: PRINT })
      await expect(button).toBeEnabled()
      // a target as large as the CSV button beside it, and never under WCAG 2.2's 24 px (2.5.8)
      const csvHeight = (await page.getByRole('button', { name: 'Download it (CSV)' }).boundingBox())!.height
      expect.soft((await button.boundingBox())!.height, `the print button at ${width} px`).toBeGreaterThanOrEqual(Math.max(24, csvHeight))
      await expect(page.locator('.print-note')).toBeHidden() // on screen the line for paper is not drawn
      await page.screenshot({ path: test.info().outputPath(`statement-screen-${width}-${colorScheme}-${reducedMotion}.png`), animations: 'disabled' })

      const printed = await pressPrint(page, '.pb-title h2')
      expect(printed.theme, 'printed in the day theme').toBe('light')
      expect(printed.ink, `dark ink as the paper is drawn (${width} px, ${colorScheme}, motion ${reducedMotion})`).toBeLessThan(0.2)
      expect(printed.note, 'the paper opens with the kind of money and when it was printed').toMatch(PRINTED)
      expect(printed.after, 'the screen follows the system again after printing').toBeNull()

      await asPaper(page)
      for (const [name, part] of [['top bar', page.locator('header.topbar')], ['section tabs', page.locator('nav.secnav')], ['period chooser', page.getByRole('group', { name: 'Period' })],
        ['example banner', page.getByRole('note', { name: 'Example household' })], ['print button', page.getByRole('button', { name: PRINT })], ['CSV button', page.getByRole('button', { name: 'Download it (CSV)' })]] as const) {
        await expect.soft(part.first(), `the ${name} is not printed (${width} px, ${colorScheme})`).toBeHidden()
      }
      await expect(page.locator('.print-note')).toBeVisible()
      await expect(table).toBeVisible()
      await expect(page.getByRole('heading', { name: 'Bank statement' })).toBeVisible()
      expect(await inkLuminance(page, '.pb-title h2'), `dark ink on paper (${width} px, ${colorScheme}, motion ${reducedMotion})`).toBeLessThan(0.2)
      // printed whole: the table is not cut at the edge of a scrolling box
      expect(await table.evaluate((el) => getComputedStyle(el).overflowX)).toBe('visible')
      await page.screenshot({ path: test.info().outputPath(`statement-paper-${width}-${colorScheme}-${reducedMotion}.png`), fullPage: true, animations: 'disabled' })
      await screenAgain(page)
      await expect(page.locator('.print-note')).toBeHidden()
    }
    await endExample(page)
  })

  test('a receipt prints the same way, with its outcome and amount, and the theme the person chose comes back after', async ({ page }) => {
    test.setTimeout(150_000)
    await openExample(page)
    // the example's opening payments finish on the engine's next beats: their receipts follow within seconds
    const receipts = (): Promise<string[]> => page.evaluate(async () => {
      const r = await (await fetch('/api/receipts?limit=5', { headers: { 'x-qed-client': 'web' } })).json() as { receipts?: { id: string }[] }
      return (r.receipts ?? []).map((x) => x.id)
    })
    await expect.poll(async () => (await receipts()).length, { timeout: 60_000 }).toBeGreaterThan(0)
    const id = (await receipts())[0]!
    for (const reducedMotion of MOTION) for (const width of [375, 1440]) for (const colorScheme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width, height: 900 }); await page.emulateMedia({ colorScheme, media: 'screen', reducedMotion })
      await page.goto(`/receipts/${id}`)
      const heading = page.getByRole('heading', { level: 1, name: /^Receipt no\. \d+$/ })
      await expect(heading).toBeVisible({ timeout: 20_000 })
      // in the night, the person chose the night theme in the account menu (the attribute): it comes back after printing
      if (colorScheme === 'dark') await page.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
      const title = (await heading.innerText()).trim()
      const button = page.getByRole('button', { name: PRINT })
      await expect(button).toBeVisible()
      const jsonHeight = (await page.getByRole('button', { name: 'Download this receipt (JSON)' }).boundingBox())!.height
      expect.soft((await button.boundingBox())!.height, `the print button at ${width} px`).toBeGreaterThanOrEqual(Math.max(24, jsonHeight))
      await page.screenshot({ path: test.info().outputPath(`receipt-screen-${width}-${colorScheme}-${reducedMotion}.png`), animations: 'disabled' })
      const chosen = await page.evaluate(() => document.documentElement.dataset.theme ?? null)

      const printed = await pressPrint(page, '.ac-rcp-head h1')
      expect(printed.theme, 'printed in the day theme').toBe('light')
      expect(printed.ink, `dark ink as the paper is drawn (${width} px, ${colorScheme}, motion ${reducedMotion})`).toBeLessThan(0.2)
      expect(printed.note, 'the paper opens with the kind of money and when it was printed').toMatch(PRINTED)
      expect(printed.after, 'the theme the screen had comes back').toBe(chosen)

      await asPaper(page)
      await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
      await expect(page.getByRole('article', { name: /^Receipt number \d+$/ })).toBeVisible()
      await expect(page.getByRole('article', { name: /^Receipt number \d+$/ })).toContainText('Execution was on paper: no real money moved.')
      for (const [name, part] of [['top bar', page.locator('header.topbar')], ['way back', page.locator('nav.crumb')], ['print button', page.getByRole('button', { name: PRINT })],
        ['example banner', page.getByRole('note', { name: 'Example household' })]] as const) {
        await expect.soft(part.first(), `the ${name} is not printed (${width} px, ${colorScheme})`).toBeHidden()
      }
      expect(await inkLuminance(page, '.ac-rcp-head h1'), `dark ink on paper (${width} px, ${colorScheme}, motion ${reducedMotion})`).toBeLessThan(0.2)
      await page.screenshot({ path: test.info().outputPath(`receipt-paper-${width}-${colorScheme}-${reducedMotion}.png`), fullPage: true, animations: 'disabled' })
      await screenAgain(page)
      expect(await page.evaluate(() => document.documentElement.dataset.theme ?? null)).toBe(chosen)
    }
    await endExample(page)
  })
})

test.describe('J-FEAT: Ask\'s first questions fit the household', () => {
  test('the example is asked about its goals and its card; a household with neither is asked about neither, at 375 and 1440 px', async ({ page }) => {
    test.setTimeout(180_000)
    await openExample(page)
    const owed = await page.evaluate(async () => (await (await fetch('/api/home', { headers: { 'x-qed-client': 'web' } })).json() as { overview: { card: number } }).overview.card)
    expect(owed, 'the example owes on its card (server/example-account.ts)').toBeGreaterThan(0)
    for (const width of [375, 1440]) for (const colorScheme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width, height: 900 }); await page.emulateMedia({ colorScheme })
      await page.goto('/ask')
      const start = page.getByRole('region', { name: 'Start with' })
      await expect(start).toBeVisible({ timeout: 20_000 })
      expect(await start.getByRole('button').allInnerTexts(), `the example's first questions at ${width} px`).toEqual([STARTER.cash, STARTER.goal, STARTER.cardModel, STARTER.invest])
      await start.screenshot({ path: test.info().outputPath(`ask-start-example-${width}-${colorScheme}.png`), animations: 'disabled' })
    }
    // a question is filled in, not sent: asking moves no money
    await page.getByRole('region', { name: 'Start with' }).getByRole('button', { name: STARTER.goal }).click()
    await expect(page.getByLabel('Your question')).toHaveValue(STARTER.goal)
    await endExample(page)

    // a household of its own that owes nothing on a card and has set no goal
    await page.context().clearCookies()
    allowSignups()
    await addAuthenticator(page)
    await page.setViewportSize({ width: 1440, height: 900 }); await page.emulateMedia({ colorScheme: 'light' })
    await page.goto('/')
    await page.getByRole('button', { name: 'Create an account' }).click()
    await page.getByRole('button', { name: 'Use a passkey instead' }).click()
    await page.getByLabel('Handle').fill(`jfeat${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`)
    await page.getByLabel('Name to sign with').fill('Feat Owner')
    await page.getByRole('button', { name: 'Create account with a passkey' }).click()
    await page.getByRole('button', { name: 'Continue' }).click()
    await chooseHomeCurrency(page, 'INR')
    await page.getByLabel(SETUP_LABEL.card, { exact: true }).fill('0')
    await fillHousehold(page)
    await page.getByRole('button', { name: 'Open the household' }).click()
    await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
    await page.goto('/ask')
    const start = page.getByRole('region', { name: 'Start with' })
    await expect(start).toBeVisible({ timeout: 20_000 })
    expect(await start.getByRole('button').allInnerTexts()).toEqual([STARTER.cash, STARTER.invest, STARTER.emergency])
    await start.screenshot({ path: test.info().outputPath('ask-start-own-1440-light.png'), animations: 'disabled' })
  })
})

test.describe('J-FEAT: a search that finds no payee leads to adding one', () => {
  test('"Add “Ravi Kumar” as a payee" opens the form with the name in it, and the payee added is the one chosen, at 375 and 1440 px', async ({ page }) => {
    test.setTimeout(180_000)
    await openExample(page)
    const to = page.locator('#pay-to')
    const search = to.getByLabel('Search payees')
    for (const width of [375, 1440]) for (const colorScheme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width, height: 900 }); await page.emulateMedia({ colorScheme })
      await page.goto('/pay')
      await page.getByRole('group', { name: 'What do you want to do?' }).getByRole('button', { name: /^Pay/ }).first().click()
      await search.fill('Ravi Kumar')
      await expect(page.getByText('No payee matches “Ravi Kumar”.')).toBeVisible()
      const offer = page.getByRole('button', { name: 'Add “Ravi Kumar” as a payee' })
      await expect(offer).toBeVisible()
      await expect(page.getByRole('button', { name: 'Add a payee', exact: true })).toHaveCount(0)
      await to.screenshot({ path: test.info().outputPath(`payee-none-${width}-${colorScheme}.png`), animations: 'disabled' })
      await offer.click()
      const form = page.locator('form.pay-add-form')
      await expect(form.getByLabel('Name', { exact: true })).toHaveValue('Ravi Kumar')
      await expect(form.getByLabel('Payment address')).toBeFocused() // the first field still empty
      await to.screenshot({ path: test.info().outputPath(`payee-form-${width}-${colorScheme}.png`), animations: 'disabled' })
      // closed and the search cleared, the button is the plain one again
      await page.getByRole('button', { name: 'Close adding a payee' }).click()
      await search.fill('')
      await expect(page.getByRole('button', { name: 'Add a payee', exact: true })).toBeVisible()
    }

    // an address typed in the search goes to the address, and the name, still empty, takes focus
    await page.setViewportSize({ width: 1440, height: 900 }); await page.emulateMedia({ colorScheme: 'light' })
    await search.fill('ravi.kumar@okaxis')
    await page.getByRole('button', { name: 'Add “ravi.kumar@okaxis” as a payee' }).click()
    const form = page.locator('form.pay-add-form')
    await expect(form.getByLabel('Payment address')).toHaveValue('ravi.kumar@okaxis')
    await expect(form.getByLabel('Name', { exact: true })).toHaveValue('')
    await expect(form.getByLabel('Name', { exact: true })).toBeFocused()
    await page.getByRole('button', { name: 'Close adding a payee' }).click()

    // added through the same checks as any payee, and chosen, under the search that found none
    await search.fill('Ravi Kumar')
    await page.getByRole('button', { name: 'Add “Ravi Kumar” as a payee' }).click()
    await form.getByLabel('Payment address').fill('ravi.kumar@okaxis')
    await form.getByLabel('Kind', { exact: true }).selectOption('other')
    await page.getByRole('button', { name: 'Add this payee', exact: true }).click()
    const added = page.getByRole('radiogroup', { name: 'To' }).getByRole('radio', { name: /\(ravi\.kumar@okaxis\)$/ })
    const asks = page.getByLabel('I checked this address with the payee myself, not from a message or a call')
    await expect(added.or(asks)).toBeVisible()
    if (await asks.isVisible()) {
      await asks.check()
      await page.getByRole('button', { name: /^Add it (anyway|with the name I gave)$/ }).click()
    }
    await expect(added).toBeChecked()
    await expect(page.getByText('No payee matches “Ravi Kumar”.')).toHaveCount(0)
    await to.screenshot({ path: test.info().outputPath('payee-added-1440-light.png'), animations: 'disabled' })
    await endExample(page)
  })
})

test.describe('J-FEAT: the tax statement to print or keep as a PDF', () => {
  test('the tax statement prints in the day theme with its year in words and its tables whole, without the year buttons and the downloads, at 375 and 1440 px', async ({ page }) => {
    test.setTimeout(180_000)
    // a household of its own with a sale in this financial year (the books given the trades server/tax-fixture.ts writes)
    allowSignups()
    await addAuthenticator(page)
    const handle = `jfeattax${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
    await page.goto('/')
    await page.getByRole('button', { name: 'Create an account' }).click()
    await page.getByRole('button', { name: 'Use a passkey instead' }).click()
    await page.getByLabel('Handle').fill(handle)
    await page.getByLabel('Name to sign with').fill('Tax Owner')
    await page.getByRole('button', { name: 'Create account with a passkey' }).click()
    await page.getByRole('button', { name: 'Continue' }).click()
    await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
    await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
    const [person] = query<{ id: string }>('SELECT id FROM users WHERE handle = ?', handle)
    const db = openDb(readState().db)
    try {
      const t = trades(db, person!.id, 'jf')
      t.buyFund(NIFTY, '2025-01-10', 1_000_000n, 20_000_000n)
      t.sellFund(NIFTY, '2026-08-01', 1_000_000n, 40_000_000n)
    } finally { db.close() }

    for (const reducedMotion of MOTION) for (const width of [375, 1440]) for (const colorScheme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width, height: 900 }); await page.emulateMedia({ colorScheme, media: 'screen', reducedMotion })
      await page.goto('/tax')
      await expect(page.getByRole('heading', { level: 1, name: 'Tax statement' })).toBeVisible({ timeout: 20_000 })
      const years = page.getByRole('group', { name: 'Financial year' })
      await expect(years).toBeVisible()
      const button = page.getByRole('button', { name: PRINT })
      await expect(button).toBeVisible()
      const csvHeight = (await page.getByRole('button', { name: 'Download CSV' }).boundingBox())!.height
      expect.soft((await button.boundingBox())!.height, `the print button at ${width} px`).toBeGreaterThanOrEqual(Math.max(24, csvHeight))
      await page.screenshot({ path: test.info().outputPath(`tax-screen-${width}-${colorScheme}-${reducedMotion}.png`), animations: 'disabled' })

      const printed = await pressPrint(page, '.tx h1')
      expect(printed.theme, 'printed in the day theme').toBe('light')
      expect(printed.ink, `dark ink as the paper is drawn (${width} px, ${colorScheme}, motion ${reducedMotion})`).toBeLessThan(0.2)
      expect(printed.note, 'the paper opens with the kind of money and when it was printed').toMatch(PRINTED)
      expect(printed.after).toBeNull()

      await asPaper(page)
      for (const [name, part] of [['top bar', page.locator('header.topbar')], ['section tabs', page.locator('nav.secnav')], ['year buttons', years.getByRole('button').first()],
        ['CSV button', page.getByRole('button', { name: 'Download CSV' })], ['JSON button', page.getByRole('button', { name: 'Download JSON' })], ['print button', page.getByRole('button', { name: PRINT })]] as const) {
        await expect.soft(part.first(), `the ${name} is not printed (${width} px, ${colorScheme})`).toBeHidden()
      }
      await expect(page.locator('.print-note')).toBeVisible()
      await expect(page.getByText(/^Financial year 2026-27, assessment year 2027-28\.$/)).toBeVisible()
      await expect(page.getByText(/^Modelled, not tax advice\./)).toBeVisible()
      const table = page.getByRole('region', { name: /^Realised gains table/ })
      await expect(table).toBeVisible()
      expect(await table.evaluate((el) => getComputedStyle(el).overflowX)).toBe('visible')
      expect(await inkLuminance(page, '.tx h1'), `dark ink on paper (${width} px, ${colorScheme}, motion ${reducedMotion})`).toBeLessThan(0.2)
      await page.screenshot({ path: test.info().outputPath(`tax-paper-${width}-${colorScheme}-${reducedMotion}.png`), fullPage: true, animations: 'disabled' })
      await screenAgain(page)
    }
  })
})

