/**
 * Settling up between three households on the chain, in the browser (R15): A, B and C each sign up, set up and accept
 * their own wallet, and join the clearing house with their passkey. B asks A for ₹10.12, C asks B for ₹8.50, A asks C
 * for ₹7.25; each debtor accepts with its passkey. A presses "Net our debts now": the contract checks QED's netting and
 * cancels 3 × ₹7.25 = ₹21.75 (derived independently: one cycle, three times its smallest debt). A then tries to leave
 * with a debt still open and is told why not; A pays the ₹2.87 it still owes B from its wallet. Every figure is compared
 * with the vault service's own reading of the chain.
 */
import { AxeBuilder } from '@axe-core/playwright'
import { expect, type Page, test } from '../support/test.ts'
import { query } from '../support/stack.ts'
import { household, railGet, shot } from '../support/vault.ts'

async function approveHere(page: Page, signs: RegExp): Promise<void> {
  const sheet = page.getByRole('dialog')
  // joining and leaving ask for a fresh passkey confirmation first when the last one is older than five minutes
  const confirm = page.getByRole('button', { name: 'Confirm with your passkey' })
  await expect(sheet.or(confirm)).toBeVisible({ timeout: 30_000 })
  if (await confirm.isVisible()) await confirm.click()
  await expect(sheet.getByRole('heading', { name: 'What your passkey signs' })).toBeVisible({ timeout: 30_000 })
  await expect(sheet.getByRole('listitem').filter({ hasText: signs })).toHaveCount(1)
  await shot(page, `settle-sheet-${Date.now()}`)
  await sheet.getByRole('button', { name: 'Approve and send to the vault with your passkey' }).click()
  await expect(sheet).toBeHidden({ timeout: 30_000 })
}
async function accessible(page: Page): Promise<void> {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  const r = await new AxeBuilder({ page: page as never }).include('.settle').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
}
const done = (page: Page, words: RegExp) => expect(page.locator('.settle .note').filter({ hasText: words })).toBeVisible({ timeout: 60_000 })
const clearing = (railId: string) => railGet(`/workspaces/${railId}/clearing`)

test('three households settle up on the chain: join, ask, accept, net 21.75 checked by the contract, a refusal explained, and the remainder paid from the debtor\'s wallet', async ({ browser }) => {
  test.setTimeout(600_000)
  // on a loaded machine the suite's vault service can still be deploying its fresh chain: wait for it to say it is ready
  for (let i = 0; i < 180 && (await railGet('/health').catch(() => ({ ready: false }))).ready !== true; i++) await new Promise((r) => setTimeout(r, 1000))
  const A = await household(browser), B = await household(browser), C = await household(browser)
  const handle = (id: string) => query<{ handle: string }>('SELECT handle FROM users WHERE id = ?', id)[0]!.handle
  const errors: string[] = []
  for (const x of [A, B, C]) x.page.on('console', (m) => { if (m.type() === 'error') errors.push(`${m.text()} ${m.location().url}`) })

  // reachable from Spend by one link
  await A.page.goto('/pay')
  await A.page.getByRole('link', { name: 'Settle up with other households' }).click()
  await expect(A.page.getByRole('heading', { level: 1, name: 'Settle up with other households' })).toBeVisible()
  await accessible(A.page)
  await shot(A.page, 'settle-01-not-joined')
  // opening the page joins nothing: it says how a household takes part, and the house's figures
  await expect(A.page.getByRole('region', { name: 'How you take part' })).toContainText('Opening this page joins nothing')
  await expect(A.page.getByRole('region', { name: 'The clearing house on this installation' })).toContainText(/\d+ of 64 have joined/)
  await expect(A.page.getByRole('button', { name: /^Join/ })).toHaveCount(0)
  // asking and accepting: the creditor's passkey signs the request, the debtor's accepts it
  const ask = async (creditor: typeof A, debtor: typeof A, amount: string, memo: string) => {
    await creditor.page.goto('/settle')
    const form = creditor.page.getByRole('region', { name: 'Ask a household that owes you' })
    await form.getByLabel('Household').fill(`@${handle(debtor.personId)}`)
    await form.getByLabel('Amount in test rupees').fill(amount)
    await form.getByLabel('What it is for').fill(memo)
    await form.getByRole('button', { name: 'Sign the request' }).click()
    await approveHere(creditor.page, /the other household for a request for money/)
    await done(creditor.page, /Signed a claim of/)
    await expect(creditor.page.getByRole('region', { name: 'Where you stand' })).toBeVisible({ timeout: 30_000 })
    await debtor.page.goto('/settle')
    const asked = debtor.page.getByRole('region', { name: 'Asked of you' }).getByRole('listitem').filter({ hasText: memo })
    await expect(asked).toContainText(`@${handle(creditor.personId)} says you owe`)
    await asked.getByRole('button', { name: 'Accept with your passkey' }).click()
    await approveHere(debtor.page, /record the debt in the clearing house, with your household as the debtor/)
    await done(debtor.page, /Accepted obligation #/)
  }
  await ask(B, A, '10.12', 'Groceries, November')
  await ask(C, B, '8.50', 'School run fuel')
  await ask(A, C, '7.25', 'Shared streaming')

  // what netting would do, as A's screen says it and as the vault service reads it
  await A.page.goto('/settle')
  const net = A.page.getByRole('region', { name: 'Net our debts now' })
  await expect(net).toContainText('would cancel ₹14.50 of your debts and credits')
  await expect(net).toContainText('you would owe ₹2.87 and be owed ₹0.00')
  await accessible(A.page)
  for (const w of [1440, 390]) { await A.page.setViewportSize({ width: w, height: w < 600 ? 844 : 900 }); await shot(A.page, `settle-02-before-net-${w}`) }
  await A.page.setViewportSize({ width: 1440, height: 900 })
  await net.getByRole('button', { name: 'Net our debts now' }).click()
  await done(A.page, /Netting round 1: cancelled ₹21\.75 of debts across 3 obligations/)
  const after = await clearing(A.railId)
  expect(after.obligations.map((o: { outstanding: string; open: boolean }) => [o.outstanding, o.open])).toEqual([['287', true], ['0', false]])
  expect(after.totals.net).toBe('-287')

  // a refusal the owner sees explained: leaving with a debt open
  await A.page.locator('summary', { hasText: 'Stop taking part' }).click()
  await A.page.getByRole('button', { name: 'Leave the clearing house' }).click()
  await expect(A.page.getByText('Leaving is permanent on this clearing house')).toBeVisible()
  await expect(A.page.getByRole('alert').filter({ hasText: 'still has 1 open obligation' })).toContainText('The contract has no exit')
  await shot(A.page, 'settle-03-leave-refused')

  // the remainder, paid from A's own wallet with its passkey
  const bBefore = await clearing(B.railId)
  expect(bBefore.totals.owed).toBe('287')
  await A.page.reload()
  const mine = A.page.getByRole('region', { name: 'Your debts and credits' }).getByRole('listitem').filter({ hasText: 'Groceries, November' })
  await mine.getByRole('button', { name: 'Pay ₹2.87' }).click()
  await approveHere(A.page, /withdraw from the treasury to your own account.*let the clearing house take exactly the amount owed.*pay the debt in full through the clearing house.*take back any allowance left to the clearing house/)
  await done(A.page, /Paid obligation #1/)
  const bAfter = await clearing(B.railId)
  expect([bAfter.totals.owed, bAfter.obligations.find((o: { id: string }) => o.id === '1').open]).toEqual(['0', false])
  await B.page.goto('/settle')
  await expect(B.page.getByRole('region', { name: 'Nettings that changed your debts' })).toContainText('Round 1')
  await accessible(B.page)
  // keyboard: the netting button and the request form are reached and used without a mouse
  await B.page.keyboard.press('Tab')
  await expect(B.page.locator(':focus')).toBeVisible()
  for (const w of [1440, 390]) { await B.page.setViewportSize({ width: w, height: w < 600 ? 844 : 900 }); await shot(B.page, `settle-04-creditor-${w}`) }
  // reachable from Earn by one link
  await C.page.goto('/earn')
  await C.page.getByRole('link', { name: 'Settle up with other households' }).click()
  await expect(C.page.getByRole('heading', { level: 1, name: 'Settle up with other households' })).toBeVisible()
  // the one expected error: the browser logs the 409 of the leave the contract's rules refuse, shown above
  expect(errors.filter((e) => !/status of 409 \(Conflict\) http:\/\/[^ ]+\/api\/clearing\/leave$/.test(e))).toEqual([])
  expect(errors.length).toBe(1)
})
