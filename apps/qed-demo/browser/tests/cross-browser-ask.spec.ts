/**
 * R17 round K (the cross-browser walk's N1, diagnosed by the lead on 16 Dec): on a phone-wide screen in WebKit, the engine of Safari,
 * pressing Ask after typing a question sent nothing. WebKit does not focus a button that is pressed, so focus left the question box;
 * the composer, which sits lower while it holds focus (it stands on the keyboard), moved back up between the press and the release,
 * and the release landed beside the button: no click, no question. The button now keeps focus in the box when pressed, so the
 * composer stays where it is. Here in the example household on an extra stack with no model, at 375 px, in Chrome, Firefox and WebKit.
 */
import { expect, test } from '../support/test.ts'
import { extraPort, startExtraStack } from '../support/stack.ts'

let s: Awaited<ReturnType<typeof startExtraStack>>
test.beforeAll(async () => { s = await startExtraStack(extraPort(88), { QED_PRESENTATION: '1', QED_RAIL_URL: `http://127.0.0.1:${extraPort(90)}` }) })
test.afterAll(async () => { await s?.stop() })

test('at 375 px, a question typed into Ask and sent with its button is asked and answered from the records', async ({ browser }) => {
  test.setTimeout(150_000)
  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 } })
  const page = await ctx.newPage()
  let asked = 0
  page.on('request', (r) => { if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/ask') asked++ })
  await page.goto(`${s.base}/`)
  await page.getByRole('button', { name: 'Try QED with an example household' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Your money' })).toBeVisible({ timeout: 30_000 })
  await page.goto(`${s.base}/ask`)
  const box = page.getByLabel('Your question')
  await box.fill('Is my goal on track?')
  await page.getByRole('button', { name: /^Ask$/ }).click()
  await expect.poll(() => asked, { message: 'pressing Ask sends the question', timeout: 15_000 }).toBe(1)
  await expect(page.locator('.ak-turn').last().getByText('Worked out by QED from your records', { exact: false })).toBeVisible({ timeout: 45_000 })
  await expect(page.locator('#ask-q')).toHaveValue('')
  await ctx.close()
})
