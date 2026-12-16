/**
 * R17 J-NAV: every page names itself in the browser's title (WCAG 2.2 2.4.2, Page Titled). It was "QED" on every page, so a tab,
 * the history list and a screen reader's page announcement could not tell Spend from Security. A page a menu leads to is named as
 * that menu names it; any other page by the first sentence of its heading.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { pageTitle } from './page-title.ts'

it('names each section and account page as its menu does', () => {
  expect(pageTitle('/', 'Good afternoon, Asha. Here is your money.', 'in')).toBe('Home – QED')
  expect(pageTitle('/pay', 'Spend', 'in')).toBe('Spend – QED')
  expect(pageTitle('/holdings', 'Grow. Your investments, in one place.', 'in')).toBe('Grow – QED')
  expect(pageTitle('/holdings?tab=trade', 'Grow. Your investments, in one place.', 'in')).toBe('Grow – QED')
  expect(pageTitle('/ask', 'Ask QED. What should it work out for you?', 'in')).toBe('Ask QED – QED')
  expect(pageTitle('/evidence', 'Proof', 'in')).toBe('Proof – QED')
  expect(pageTitle('/judge', 'QED in three minutes', 'in')).toBe('How QED decides – QED')
  expect(pageTitle('/more', 'More', 'in')).toBe('More – QED')
  expect(pageTitle('/accounts', 'My accounts', 'in')).toBe('My accounts – QED')
  expect(pageTitle('/vault', 'Blockchain wallet. Paper money, owned by passkey.', 'in')).toBe('Blockchain wallet – QED')
})

it('names any other page by the first sentence of its heading, and waits for one', () => {
  expect(pageTitle('/save/auto/new', 'Save for a goal', 'in')).toBe('Save for a goal – QED')
  expect(pageTitle('/instructions/p9', '  Pay bills\n up to ₹3,000 each.  ', 'in')).toBe('Pay bills up to ₹3,000 each – QED')
  expect(pageTitle('/instructions/p9', null, 'in')).toBe('QED')
  expect(pageTitle('/instructions/p9', '   ', 'in')).toBe('QED')
})

// R17 J-FIX-A (review of round J): a tab, the history list and a saved PDF's file name are seen by others, so a record or a
// receipt never puts a payee or an amount there; and "no." in "Receipt no. 12" ends no sentence (every receipt was "Receipt no")
it('names a record and a receipt without a payee or an amount, a receipt by its number', () => {
  expect(pageTitle('/record/a1', 'Paid BESCOM Electricity ₹2,450.00', 'in')).toBe('Record – QED')
  expect(pageTitle('/record/a1', null, 'in')).toBe('Record – QED')
  expect(pageTitle('/record/a1/pack', 'Dispute pack', 'in')).toBe('Dispute pack – QED')
  expect(pageTitle('/receipts/r9', 'Receipt no. 12', 'in')).toBe('Receipt no. 12 – QED')
  expect(pageTitle('/receipts/r9', null, 'in')).toBe('Receipt – QED')
  expect(pageTitle('/receipts/r9', 'Paid Ravi Kumar ₹500.00', 'in')).toBe('Receipt – QED')
  for (const path of ['/record/a1', '/record/a1/pack', '/receipts/r9']) {
    expect(pageTitle(path, 'Paid BESCOM Electricity ₹2,450.00. To Ravi Kumar.', 'in'), path).not.toMatch(/BESCOM|Ravi|₹|2,450/)
  }
})

it('reads an abbreviation\'s full stop as part of the sentence, not its end', () => {
  expect(pageTitle('/x', 'Receipt no. 12', 'in')).toBe('Receipt no. 12 – QED')
  expect(pageTitle('/x', 'Entry No. 7. Kept by your bank.', 'in')).toBe('Entry No. 7 – QED')
  expect(pageTitle('/x', 'Fees, e.g. a card\'s. Paid by you.', 'in')).toBe('Fees, e.g. a card\'s – QED')
  expect(pageTitle('/x', 'Rs. 500 a month. Paid on the 1st.', 'in')).toBe('Rs. 500 a month – QED')
})

it('names the pages before sign-in and during set-up', () => {
  expect(pageTitle('/', 'Money that moves only with proof.', 'out')).toBe('QED: money that moves only with proof')
  expect(pageTitle('/judge', 'QED in three minutes', 'out')).toBe('How QED decides – QED')
  // during set-up the address is still "/", and the step's own heading names it, never "Home"
  expect(pageTitle('/', 'Open your paper household', 'setup')).toBe('Open your paper household – QED')
  expect(pageTitle('/reset-password', 'Choose a new password', 'out')).toBe('Choose a new password – QED')
})

it('is read by every browser QED supports: no look-behind in the first file loaded (Safari before 16.4 cannot parse one)', () => {
  const src = readFileSync(join(import.meta.dirname, 'page-title.ts'), 'utf8')
  expect(src).not.toMatch(/\(\?<[=!]/)
  expect(pageTitle('/x', 'Can I afford it? It says how.', 'in')).toBe('Can I afford it – QED')
})
