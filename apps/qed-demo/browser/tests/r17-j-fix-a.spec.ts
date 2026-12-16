/**
 * R17 J-FIX-A, the review of round J's printing (15 Dec 2026): what it found and what now holds.
 *
 *  1. A printed tax statement keeps its own line of India's rules ("This is not a statement for tax anywhere else"): paper left
 *     out every `.india-rules`, so a household in dollars lost it. Only the shell's time-zone line under a page is left out.
 *  2. The bank statement's "Print or save as PDF" prints every line of the period: it printed only the lines read on screen (the
 *     latest 10 since opening, or 40), and on paper there is no "Show earlier entries". Printed with the browser's own Print while
 *     only the latest lines are read, the paper says how many of how many it shows and that the button prints them all.
 *
 * As in r17-j-feat.spec.ts, the print dialog cannot be driven: window.print is replaced by what a browser does around its dialog
 * (beforeprint, the page drawn for paper, afterprint), and the page for paper is drawn with the print media emulated.
 */
import { join } from 'node:path'
import { expect, type Page, test } from '../support/test.ts'
import { allowSignups, query, readState } from '../support/stack.ts'
import { openDb } from '../../server/core.ts'
import { NIFTY, trades } from '../../server/tax-fixture.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { fillHousehold } from '../support/household.ts'

const PRINT = 'Print or save as PDF'
const VIEWS = [[375, 'light'], [375, 'dark'], [1440, 'light'], [1440, 'dark']] as const

/** A screenshot for the lane's own reading, when QED_SHOTS names a folder. */
async function shot(page: Page, name: string): Promise<void> {
  if (process.env.QED_SHOTS) await page.screenshot({ path: join(process.env.QED_SHOTS, `${name}.png`), fullPage: true, animations: 'disabled' })
}
/** The page as a printer draws it: the day theme set by beforeprint, then the print media. Undone by `screenAgain`. */
async function asPaper(page: Page): Promise<void> {
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')))
  await page.emulateMedia({ media: 'print' })
}
async function screenAgain(page: Page): Promise<void> {
  await page.emulateMedia({ media: 'screen' })
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')))
}

/** A household of its own in `currency`, its books then given the trades `books` writes (server/tax-fixture.ts, rupee trades only). */
async function ownHousehold(page: Page, currency: string, books?: (t: ReturnType<typeof trades>) => void): Promise<void> {
  allowSignups()
  await addAuthenticator(page)
  const handle = `jfixa${currency.toLowerCase()}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  await page.goto('/')
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill('Tax Owner')
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await fillHousehold(page, { currency }); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  if (!books) return
  const [person] = query<{ id: string }>('SELECT id FROM users WHERE handle = ?', handle)
  const db = openDb(readState().db)
  try { books(trades(db, person!.id, 'jx')) } finally { db.close() }
}
/** A sale in this financial year: ₹2,00,000 of an index fund bought and sold for ₹4,00,000. A dollar household's tax statement has none. */
const SALE = { INR: (t: ReturnType<typeof trades>) => { t.buyFund(NIFTY, '2025-01-10', 1_000_000n, 20_000_000n); t.sellFund(NIFTY, '2026-08-01', 1_000_000n, 40_000_000n) }, USD: undefined } as const

const NOT_ELSEWHERE = /These are India’s rules: India’s tax year \(1 April to 31 March\), India’s rates on capital gains and India’s clock, whatever your home currency\. This is not a statement for tax anywhere else\./

for (const currency of ['INR', 'USD'] as const) {
  test(`a printed tax statement keeps its own disclaimer, for a household in ${currency}, at 375 and 1440 px, light and dark`, async ({ page }) => {
    test.setTimeout(180_000)
    await ownHousehold(page, currency, SALE[currency])
    for (const [width, colorScheme] of VIEWS) {
      await page.setViewportSize({ width, height: 900 }); await page.emulateMedia({ colorScheme, media: 'screen' })
      await page.goto('/tax')
      await expect(page.getByRole('heading', { level: 1, name: 'Tax statement' })).toBeVisible({ timeout: 20_000 })
      await expect(page.getByRole('button', { name: PRINT })).toBeVisible()
      const rules = page.getByTestId('india-rules')
      // a rupee household reads nothing new (src/ui/india-rules.tsx); any other is told once that these are India's rules
      if (currency === 'INR') await expect(rules).toHaveCount(0)
      else await expect(rules).toHaveText(NOT_ELSEWHERE)
      await asPaper(page)
      await expect(page.locator('.print-note')).toBeVisible()
      await expect(page.getByText(/^Modelled, not tax advice\./), `the tax statement's own note is printed (${width} px, ${colorScheme})`).toBeVisible()
      await expect(page.getByText(/^These are paper trades, so these are the tax figures of simulated trades\./)).toBeVisible()
      if (currency === 'INR') await expect(rules).toHaveCount(0)
      else await expect(rules, `the line of India's rules is printed (${width} px, ${colorScheme})`).toBeVisible()
      await shot(page, `tax-paper-${currency}-${width}-${colorScheme}`)
      await screenAgain(page)
    }
    if (currency === 'USD') {
      // the shell's time-zone line under a page is still left out on paper: the bank statement names its period and its times
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.goto('/passbook')
      await expect(page.getByRole('region', { name: /^Passbook table/ })).toBeVisible({ timeout: 20_000 })
      const zone = page.getByTestId('zone-line')
      await expect(zone).toBeVisible()
      await asPaper(page)
      await expect(zone).toBeHidden()
      await expect(page.locator('.print-note')).toBeVisible()
      await screenAgain(page)
      await expect(zone).toBeVisible()
    }
  })
}

type Book = { count: number; lines: { memo: string }[] }
/** Every line since opening, newest first, as the server reads them. */
const readBook = (page: Page): Promise<Book> => page.evaluate(async () => (await fetch('/api/passbook?period=all&limit=100000', { headers: { 'x-qed-client': 'web' } })).json()) as Promise<Book>

/** A rupee household whose account has more lines since opening than the screen reads at first (the latest 10). */
async function longAccount(page: Page): Promise<void> {
  // fourteen purchases of ₹1,000 of an index fund, one a day from 1 December: each a line in the bank account
  await ownHousehold(page, 'INR', (t) => { for (let d = 1; d <= 14; d++) t.buyFund(NIFTY, `2026-12-${String(d).padStart(2, '0')}`, 1_000n, 100_000n) })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  expect((await readBook(page)).count).toBeGreaterThan(10)
}
async function openStatement(page: Page, width: number, colorScheme: 'light' | 'dark'): Promise<void> {
  await page.setViewportSize({ width, height: 900 }); await page.emulateMedia({ colorScheme, media: 'screen' })
  await page.goto('/passbook')
  await expect(page.getByRole('region', { name: /^Passbook table/ })).toBeVisible({ timeout: 20_000 })
  await expect(page.getByRole('button', { name: 'Show earlier entries' })).toBeVisible()
  await expect(page.locator('.pb-line')).toHaveCount(10)
}

test('the bank statement\'s button prints every line since opening, from the first to the latest, at 375 and 1440 px, light and dark', async ({ page }) => {
  test.setTimeout(240_000)
  await longAccount(page)
  for (const [width, colorScheme] of VIEWS) {
    await openStatement(page, width, colorScheme)
    // the dialog replaced: what is drawn when it would open
    await page.evaluate(() => {
      const w = window as unknown as { print: () => void; printed?: { rows: number; first: string; last: string; earlier: number } }
      delete w.printed
      w.print = () => {
        window.dispatchEvent(new Event('beforeprint'))
        const memos = Array.from(document.querySelectorAll('.pb-line .pb-memo'), (e) => (e.textContent ?? '').replace(/ /g, ' ').trim()) // keepFigure holds "USD 5" together
        w.printed = { rows: memos.length, first: memos[0] ?? '', last: memos[memos.length - 1] ?? '', earlier: document.querySelectorAll('.pb-earlier').length }
        window.dispatchEvent(new Event('afterprint'))
      }
    })
    await page.getByRole('button', { name: PRINT }).click()
    await expect.poll(() => page.evaluate(() => !!(window as unknown as { printed?: unknown }).printed), { timeout: 20_000 }).toBe(true)
    const printed = await page.evaluate(() => (window as unknown as { printed: { rows: number; first: string; last: string; earlier: number } }).printed)
    const book = await readBook(page)
    expect(printed.rows, `every line since opening is on the paper (${width} px, ${colorScheme})`).toBe(book.count)
    expect(printed.earlier, 'nothing left to show earlier').toBe(0)
    // from the account's first line (after its opening balance) to its latest (the balance now): the server's come newest first
    expect(printed.first).toBe(book.lines[book.lines.length - 1]!.memo.trim())
    expect(printed.last).toBe(book.lines[0]!.memo.trim())
    await asPaper(page)
    await expect(page.locator('.pb-line')).toHaveCount(book.count)
    await expect(page.locator('.pb-part')).toHaveCount(0)
    await shot(page, `statement-button-print-${width}-${colorScheme}`)
    await screenAgain(page)
  }
})

test('the bank statement printed with the browser\'s own Print says how many lines are on the paper and which button prints them all, at 375 and 1440 px, light and dark', async ({ page }) => {
  test.setTimeout(240_000)
  await longAccount(page)
  for (const [width, colorScheme] of VIEWS) {
    await openStatement(page, width, colorScheme)
    const part = page.locator('.pb-part')
    await expect(part).toBeHidden() // on screen, "Show earlier entries" says it
    const book = await readBook(page)
    await asPaper(page)
    await expect(part, `the paper says how many lines it shows (${width} px, ${colorScheme})`).toBeVisible()
    await expect(part).toHaveText(`This paper shows the 10 latest of the ${book.count} lines since the account was opened. The statement’s “${PRINT}” button prints every one.`)
    await expect(page.locator('.pb-line')).toHaveCount(10)
    await shot(page, `statement-own-print-${width}-${colorScheme}`)
    await screenAgain(page)
    await expect(part).toBeHidden()
  }
})
