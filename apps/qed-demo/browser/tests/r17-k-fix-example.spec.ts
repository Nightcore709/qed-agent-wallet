/**
 * R17 K-FIX-EXAMPLE (the final walk of H18, F1 and F9): the example's records of its six months say what moved, at the price of their day,
 * and its instructions say what they have used; its spending is counted from its opening; its rent is next expected on the 2nd.
 */
import { expect, test } from '../support/test.ts'
import { force, query } from '../support/stack.ts'
import { overflowPx } from '../support/overflow.ts'

const TRY = 'Try QED with an example household'
const allowExamples = (): void => { force("DELETE FROM rate_limits WHERE key >= 'example:' AND key < 'example;'") }

test('the example\'s past records and instructions say what moved and what was used, at 1440 and 375 px', async ({ page }) => {
  test.setTimeout(150_000)
  allowExamples()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await page.getByRole('button', { name: TRY }).click()
  await expect(page.getByRole('note', { name: 'Example household' })).toBeVisible()
  const ex = await page.evaluate(async () => ((await (await fetch('/api/session', { headers: { 'x-qed-client': 'web' } })).json()) as { userId?: string; personId?: string; user?: { id?: string } }))
  const id = String(ex.userId ?? ex.personId ?? ex.user?.id ?? query<{ id: string }>(`SELECT id FROM users WHERE kind = 'example' ORDER BY created_at DESC LIMIT 1`)[0]!.id)
  const opened = query<{ t: number }>('SELECT created_at t FROM users WHERE id = ?', id)[0]!.t
  const pastOf = (sql: string) => query<{ id: string }>(`SELECT a.id FROM actions a WHERE a.user_id = ? AND a.state = 'done' AND a.created_at < ? AND ${sql} ORDER BY a.created_at DESC LIMIT 1`, id, opened)[0]!.id
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: 900 })
    // a payment by hand: what was paid, not "₹0.00 was paid"
    await page.goto(`/record/${pastOf(`a.kind = 'payment' AND json_extract(a.params_json, '$.payeeName') = 'Meera Nair'`)}`)
    await expect(page.getByText('₹5,000.00 was paid to Meera Nair by UPI.')).toBeVisible()
    await expect(page.getByText(/₹0\.00 was paid|nothing moved/)).toHaveCount(0)
    // a fund bought by an instruction: its units at the NAV of its day, not "at a NAV of ₹0"
    await page.goto(`/record/${pastOf(`a.kind = 'order' AND json_extract(a.params_json, '$.instrumentId') = 'amfi:122639'`)}`)
    await expect(page.getByText(/^Bought [\d.,]+ units of Parag Parikh Flexi Cap Fund \(Direct, Growth\) at a NAV of ₹[1-9][\d,.]*, with stamp duty of ₹[\d.,]+\. ₹1,500\.00 left your bank account\.$/)).toBeVisible()
    await expect(page.getByText(/NAV of ₹0\b|average of ₹0\b/)).toHaveCount(0)
    // a share bought once: its average is the close of its day
    await page.goto(`/record/${pastOf(`a.kind = 'order' AND json_extract(a.params_json, '$.instrumentId') = 'xchg:RELIANCE'`)}`)
    await expect(page.getByText(/^Bought \d+ shares of Reliance Industries \(paper\) at an average of ₹[1-9][\d,.]*, with a venue fee of ₹[\d.,]+ and stamp duty of ₹[\d.,]+\. ₹[\d,.]+ left your bank account\.$/)).toBeVisible()
    expect(await overflowPx(page)).toBe(0)
    await page.screenshot({ path: test.info().outputPath(`records-${width}.png`), animations: 'disabled' })
  }
  // two instruction pages: what each has used, never "₹0 used" after its runs
  const goal = query<{ id: string }>(`SELECT id FROM programs WHERE user_id = ? AND kind = 'goal'`, id)[0]!.id
  const fund = query<{ id: string }>(`SELECT id FROM programs WHERE user_id = ? AND kind = 'invest' AND state = 'active' ORDER BY created_at LIMIT 1`, id)[0]!.id
  for (const prog of [goal, fund]) {
    await page.goto(`/instructions/${prog}`)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(page.locator('main')).not.toContainText(/₹0 used/)
    await page.screenshot({ path: test.info().outputPath(`instruction-${prog === goal ? 'goal' : 'fund'}.png`), animations: 'disabled', fullPage: true })
  }
  // F9: Spend counts from the opening, with no practice history before it
  await page.goto('/pay')
  await expect(page.getByText(/^Counts QED payments and paper-bank entries from \d+ \w{3}\.$/).first()).toBeVisible()
  await expect(page.getByText(/practice\) history/)).toHaveCount(0)
  await page.getByRole('button', { name: 'End the example' }).click()
  await page.getByRole('button', { name: 'End it', exact: true }).click()
  await expect(page.getByRole('button', { name: TRY })).toBeVisible()
})
