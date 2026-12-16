/**
 * R17 H-DEMO: one tap to a working QED. "Try QED with an example household" on the sign-in page (and on the judges' page) opens an
 * example account already set up, on paper money, labelled on every page; it is an account of its own kind with no password and no
 * passkey; a step outside itself is refused in one sentence; ending it removes it at once and returns to the sign-in page; and "Create your own account"
 * leads to a real account whose household starts empty and required (G-SETUP), filled here with the shared fillHousehold helper.
 * At 320, 375 and 1440 px.
 */
import { randomBytes } from 'node:crypto'
import { AxeBuilder } from '@axe-core/playwright'
import { expect, type Page, test } from '../support/test.ts'
import { allowSignups, force, query } from '../support/stack.ts'
import { overflowPx } from '../support/overflow.ts'
import { fillHousehold } from '../support/household.ts'
import { useQedSuggestions } from '../support/compose.ts'
import { SETUP_LABEL } from '../../shared/setup-fields.ts'

const TRY = 'Try QED with an example household'
// three examples an hour from one address (server/example-account.ts): every journey here comes from the suite's one address
const allowExamples = (): void => { force("DELETE FROM rate_limits WHERE key >= 'example:' AND key < 'example;'") } // every key that starts 'example:'
const AXE = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
const axeOf = async (page: Page, region: string): Promise<string[]> =>
  (await new AxeBuilder({ page: page as never }).include(region).withTags(AXE).analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((x) => x.target.join(' ')).join(', ')}`)
const newest = () => query<{ id: string; kind: string; pw_hash: string; email: string | null; passkeys: number }>(`SELECT u.id, u.kind, u.pw_hash, u.email, (SELECT COUNT(*) FROM webauthn_credentials c WHERE c.person_id = u.id) passkeys FROM users u WHERE u.kind = 'example' ORDER BY u.created_at DESC, u.id DESC LIMIT 1`)[0]!

for (const width of [320, 375, 768, 1440]) {
  test(`one tap opens a working example household, labelled as one, at ${width} px`, async ({ page }) => {
    test.setTimeout(120_000)
    allowExamples()
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/')
    const tap = page.getByRole('button', { name: TRY })
    await expect(tap).toBeVisible()
    expect(await overflowPx(page)).toBe(0)
    expect(await axeOf(page, '[data-example="try"]')).toEqual([])
    await page.screenshot({ path: test.info().outputPath(`welcome-${width}-light.png`), animations: 'disabled' })
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.screenshot({ path: test.info().outputPath(`welcome-${width}-dark.png`), animations: 'disabled' })
    await tap.click()

    // already set up: Home, with the example's money, and the label on the page
    await expect(page.getByRole('heading', { level: 1, name: 'Your money' })).toBeVisible()
    const note = page.getByRole('note', { name: 'Example household' })
    await expect(note).toBeVisible()
    await expect(note).toContainText('paper money')
    await expect(note).toContainText(/closes for good at \d\d:\d\d/)
    expect(await axeOf(page, '[data-example="banner"]')).toEqual([])
    expect(await overflowPx(page)).toBe(0)
    await expect(page.getByText('Free to use').first()).toBeVisible()
    await page.screenshot({ path: test.info().outputPath(`example-home-${width}-dark.png`), animations: 'disabled' })
    await page.emulateMedia({ colorScheme: 'light' })
    await page.screenshot({ path: test.info().outputPath(`example-home-${width}-light.png`), animations: 'disabled' })
    const ex = newest()
    expect(ex).toMatchObject({ kind: 'example', pw_hash: '!', email: null, passkeys: 0 })

    // labelled on every page: Spend too
    await page.goto('/pay')
    await expect(page.getByRole('note', { name: 'Example household' })).toBeVisible()
    expect(await overflowPx(page)).toBe(0)

    // a step outside itself is refused, said in one sentence, and nothing is made (here: a passkey, under Security)
    const refused = await page.evaluate(async () => {
      const s = await (await fetch('/api/session', { headers: { 'x-qed-client': 'web' } })).json() as { csrf: string }
      const r = await fetch('/api/security/passkeys/begin', { method: 'POST', headers: { 'content-type': 'application/json', 'x-qed-client': 'web', 'x-qed-csrf': s.csrf }, body: '{}' })
      return { status: r.status, body: await r.json() as { error: { code: string; message: string } } }
    })
    expect(refused.status).toBe(403)
    expect(refused.body.error.code).toBe('example_only')
    expect(query('SELECT 1 FROM webauthn_credentials WHERE person_id = ?', ex.id)).toHaveLength(0)

    // ending it asks once (R17 H-DEMO5, H-09); "Keep it" keeps it; then it signs this browser out: back on the sign-in page, which
    // says in one line that the example has ended, the way in offered again
    await page.getByRole('button', { name: 'End the example' }).click()
    await expect(note).toContainText('End the example now? It closes for good; nothing in it runs again.')
    await page.getByRole('button', { name: 'Keep it' }).click()
    expect(query('SELECT 1 FROM sessions WHERE user_id = ?', ex.id).length).toBeGreaterThan(0)
    await page.getByRole('button', { name: 'End the example' }).click()
    await page.getByRole('button', { name: 'End it', exact: true }).click()
    await expect(page.getByRole('button', { name: TRY })).toBeVisible()
    await expect(page.locator('[data-example="ended"]')).toHaveText('The example has ended. It closed for good; nothing in it runs again.')
    await page.screenshot({ path: test.info().outputPath(`ended-${width}.png`), animations: 'disabled' })
    expect(query('SELECT 1 FROM sessions WHERE user_id = ?', ex.id)).toHaveLength(0)
    // removed by the engine's next pass once its first payment has settled on paper (never mid-flight), not kept for its two hours
    await expect.poll(() => query('SELECT 1 FROM erasures WHERE person_id = ?', ex.id).length, { timeout: 60_000 }).toBe(1)
  })
}

// R17 H-DEMO3: the judge's three minutes. The example opens lived-in (payees the paper bank knows), a payment is chosen, not typed,
// and approved with the example's own approval (no passkey; refused for every other account kind), and its record says so; a goal
// is previewed ("What signing would allow") and signed the same way. At 375 and 1440 px, light and dark.
for (const width of [375, 1440]) for (const scheme of ['light', 'dark'] as const) {
  test(`the judge's three minutes in the example: a payment approved with its receipt, a goal previewed and signed, at ${width} px, ${scheme}`, async ({ page }) => {
    test.setTimeout(240_000)
    allowExamples()
    await page.setViewportSize({ width, height: 900 })
    await page.emulateMedia({ colorScheme: scheme })
    await page.goto('/')
    await page.getByRole('button', { name: TRY }).click()
    await expect(page.getByRole('note', { name: 'Example household' })).toBeVisible()
    const ex = newest()
    expect(ex).toMatchObject({ kind: 'example', passkeys: 0 })
    const shot = (name: string) => page.screenshot({ path: test.info().outputPath(`judge3-${name}-${width}-${scheme}.png`), animations: 'disabled' })
    // lived-in from the first screen: its first payment (Meera Nair) is paid on paper with its receipt, and a bills rule is in force
    // R17 K-EXAMPLE: today's, among its six months of payments (those were made before the example opened today)
    await expect.poll(() => query<{ state: string }>(`SELECT a.state FROM actions a JOIN users u ON u.id = a.user_id WHERE a.user_id = ? AND a.kind = 'payment' AND a.created_at >= u.created_at`, ex.id)[0]?.state, { timeout: 90_000 }).toBe('done')
    await page.goto('/activity')
    await expect(page.getByText(/Meera Nair/).first()).toBeVisible()
    expect(await overflowPx(page)).toBe(0)
    await shot('activity-first')

    // R17 H-DEMO5: no screen of the example says a passkey is needed (N-01); the top bar's label is clean and whole (H-13b); the
    // account menu is opaque (H-14)
    const PASSKEY_NEEDED = /Nothing can be approved without it|Your passkey signs|sign it with your passkey|approve the estimate with your passkey/
    await page.goto('/')
    await expect(page.getByText("The example approves with one tap, recorded as the example's.").first()).toBeVisible()
    await expect(page.getByText(PASSKEY_NEEDED)).toHaveCount(0)
    if (width >= 1440) {
      const who = page.locator('.account-who')
      await expect(who).toHaveText('Example household')
      expect(await who.evaluate((el) => [...el.children].every((c) => c.scrollWidth <= c.clientWidth))).toBe(true)
    }
    await page.locator('.account-btn').click()
    const menu = page.locator('#account-menu')
    await expect(menu.getByText('On paper money')).toBeVisible()
    await expect(menu.getByText(/~example/)).toHaveCount(0)
    // opaque: the panel's own colour has no transparency (an oklch colour with " / alpha", rgba or transparent would)
    expect(await menu.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toMatch(/\/|rgba|transparent/)
    await shot('menu')
    await page.keyboard.press('Escape')

    // a payment: the example's electricity bill, already on record, paid with nothing typed, approved in the example
    await page.goto('/pay')
    await expect(page.getByText(PASSKEY_NEEDED)).toHaveCount(0)
    await page.getByRole('link', { name: /^Pay it now: BESCOM Electricity/ }).click()
    await page.getByRole('button', { name: 'See what this would do' }).click()
    const sheet = page.getByRole('dialog')
    await expect(sheet.getByText('The example approves without a passkey, on paper money, and its receipt says so.')).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'Approve and send with your passkey' })).toHaveCount(0)
    expect(await overflowPx(page)).toBe(0)
    await shot('pay-sheet')
    await sheet.getByRole('button', { name: 'Approve and send in the example' }).click()
    await expect(sheet).toBeHidden({ timeout: 30_000 })
    const billPaid = () => query<{ id: string; state: string; params_json: string }>(`SELECT a.id, a.state, a.params_json FROM actions a JOIN users u ON u.id = a.user_id WHERE a.user_id = ? AND a.kind = 'payment' AND a.created_at >= u.created_at`, ex.id).find((a) => JSON.parse(a.params_json).payeeName === 'BESCOM Electricity')
    await expect.poll(() => billPaid()?.state, { timeout: 90_000 }).toBe('done')
    expect(query<{ method: string }>(`SELECT DISTINCT method FROM approvals WHERE user_id = ? AND purpose = 'action' AND confirmed_at IS NOT NULL`, ex.id)).toEqual([{ method: 'example' }])
    const pay = billPaid()
    await page.goto(`/record/${pay!.id}`)
    await expect(page.getByText('Receipt kept')).toBeVisible()
    await page.getByText('What was asked, and under what').click()
    await expect(page.getByText(/in the example household, without a passkey: the example's approval, on paper money/).first()).toBeVisible()
    expect(await overflowPx(page)).toBe(0)
    await shot('pay-record')

    // a goal: previewed as it is typed, then signed in the example and put in force. Save opens lived-in (R17 H-DEMO4): its goal
    // list holds the example's own goal, "Holiday in Kerala", with money set aside, so a second goal starts from "New goal"
    await page.goto('/save')
    await expect(page.locator('#goals').getByText('Holiday in Kerala').first()).toBeVisible()
    await page.locator('#goals').getByRole('link', { name: 'New goal', exact: true }).click()
    const today = new Date(Date.now() + 19_800_000)
    const by = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 5, 0)).toISOString().slice(0, 10)
    await page.getByLabel('What it is for').fill('Holiday in March')
    await page.getByLabel('How much').fill('50000')
    await page.getByLabel('By', { exact: true }).fill(by)
    const live = page.locator('aside.pr-cw-live')
    await expect(live.getByRole('heading', { name: 'What signing would allow' })).toBeVisible()
    await expect(live.locator('.pr-cw-says-big')).toContainText(/a month/)
    await useQedSuggestions(page)
    await expect(page.getByText(PASSKEY_NEEDED)).toHaveCount(0)
    await shot('goal-preview')
    await page.getByRole('button', { name: 'Review and sign' }).click()
    const sign = page.getByRole('dialog', { name: 'Sign this instruction' })
    await sign.getByRole('button', { name: 'Sign and put in force in the example' }).click()
    await page.waitForURL(/\/(?:instructions|holdings\/regular|save\/auto|pay\/repeat)\/prg_/)
    expect(query<{ method: string }>(`SELECT DISTINCT method FROM approvals WHERE user_id = ? AND purpose = 'program-version' AND confirmed_at IS NOT NULL`, ex.id)).toEqual([{ method: 'example' }])
    // the bills rule, the goal and the five monthly fund instructions it opened with (R17 K-EXAMPLE: signed six months ago), and the goal just signed
    expect(query<{ kind: string }>(`SELECT kind FROM programs WHERE user_id = ? AND state = 'active' ORDER BY kind`, ex.id)).toEqual([{ kind: 'bills' }, { kind: 'goal' }, { kind: 'goal' }, ...Array(5).fill({ kind: 'invest' })])
    // the instruction page has opened (not its loading line) before it is measured and shot
    await expect(page.getByText('Holiday in March').first()).toBeVisible({ timeout: 30_000 })
    expect(await overflowPx(page)).toBe(0)
    await shot('goal-signed')
    // Protect and Security say what the example is, in one plain line (H-06, H-07)
    await page.goto('/protect')
    await expect(page.getByText('The example approves on paper with one tap, without a passkey. Your own account approves with its passkey.')).toBeVisible()
    await expect(page.getByText(PASSKEY_NEEDED)).toHaveCount(0)
    expect(await overflowPx(page)).toBe(0)
    await shot('protect')
    await page.goto('/security')
    await expect(page.getByText(/It opened with one tap and signs in with nothing else: no passkey, password or Google\./)).toBeVisible()
    await expect(page.getByText(/signs in with Google/)).toHaveCount(0)
    await expect(page.getByText(/You have no unused saved code/)).toHaveCount(0)
    // only what applies to the example (H-07): no saved codes, recovery contact, password change, suspending a passkey, or passkey approval
    for (const offered of ['Save recovery codes', 'Name as recovery contact', 'Change your password', 'Suspend a passkey']) await expect(page.getByText(offered, { exact: true })).toHaveCount(0)
    await expect(page.getByText(/One of your passkeys approves/)).toHaveCount(0)
    await expect(page.locator('#if-wrong').getByRole('button', { name: 'End every session' })).toBeVisible()
    expect(await overflowPx(page)).toBe(0)
    await shot('security')
    await page.getByRole('button', { name: 'End the example' }).click()
    await page.getByRole('button', { name: 'End it', exact: true }).click()
    await expect(page.getByRole('button', { name: TRY })).toBeVisible()
  })
}

// R17 I-GROW: Grow opens with holdings. The example buys them as it opens, through QED's own paper order path and its own approval,
// only those its desks complete at once (server/example-account.ts investIn), so which ones depends on the hour: the Nifty 50 ETF while
// the exchange is open, a liquid fund when its NAV day's NAV is on record, and nothing at an hour when neither completes (the lead,
// 15 Dec: no crypto as a household's only holding); then Grow opens empty and invites the first order. Each is carried out by the engine within
// seconds with its receipt; Grow, Home's figures and Activity show it; nothing is left waiting. At 375 and 1440 px, light and dark.
for (const width of [375, 1440]) for (const scheme of ['light', 'dark'] as const) {
  test(`Grow opens with the example's holdings, each with its receipt, counted on Home and listed in Activity, at ${width} px, ${scheme}`, async ({ page }) => {
    test.setTimeout(180_000)
    allowExamples()
    await page.setViewportSize({ width, height: 900 })
    await page.emulateMedia({ colorScheme: scheme })
    await page.goto('/')
    await page.getByRole('button', { name: TRY }).click()
    await expect(page.getByRole('note', { name: 'Example household' })).toBeVisible()
    const ex = newest()
    const shot = (name: string) => page.screenshot({ path: test.info().outputPath(`grow-${name}-${width}-${scheme}.png`), animations: 'disabled' })
    // what the example bought as it opened, from its own audit (server/example-account.ts investIn); at an hour when no desk
    // completes a purchase at once, nothing: Grow opens empty, nothing waits at a desk, and the page fits
    await expect.poll(() => query<{ n: number }>(`SELECT COUNT(*) n FROM audit WHERE user_id = ? AND action = 'example.invest'`, ex.id)[0]!.n, { timeout: 30_000 }).toBe(1)
    const said = JSON.parse(query<{ detail_json: string }>(`SELECT detail_json FROM audit WHERE user_id = ? AND action = 'example.invest'`, ex.id)[0]!.detail_json) as { bought: string[] }
    if (said.bought.length === 0) {
      // R17 K-EXAMPLE: Grow still holds what its six months bought (its fund instructions' and its shares'); nothing was placed today
      await page.goto('/holdings')
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
      await expect(page.getByText(/Parag Parikh Flexi Cap Fund/).first()).toBeVisible()
      expect(await overflowPx(page)).toBe(0)
      expect(query(`SELECT 1 FROM pv_orders o JOIN users u ON u.id = o.user_id WHERE o.user_id = ? AND o.created_at >= u.created_at`, ex.id)).toHaveLength(0)
      await shot('holdings-empty')
      // R17 J-POLISH: ended here too (after the exchange's hours this is the path every run takes): left open, three of these filled the
      // address's three open examples and the journeys after them were refused
      await page.getByRole('button', { name: 'End the example' }).click()
      await page.getByRole('button', { name: 'End it', exact: true }).click()
      await expect(page.getByRole('button', { name: TRY })).toBeVisible()
      return
    }
    const nameOf = (instrumentId: string): string => query<{ name: string }>('SELECT name FROM instruments WHERE id = ?', instrumentId)[0]!.name
    // the orders placed as it opened today (its months' orders are older)
    const orders = () => query<{ id: string; state: string; receipt_id: string | null; params_json: string }>(`SELECT a.id, a.state, a.receipt_id, a.params_json FROM actions a JOIN users u ON u.id = a.user_id WHERE a.user_id = ? AND a.kind = 'order' AND a.created_at >= u.created_at ORDER BY a.created_at`, ex.id)
      .map((a) => ({ ...a, name: nameOf(String((JSON.parse(a.params_json) as { instrumentId: string }).instrumentId)) }))
    // bought as it opened and carried out by the engine within seconds: every order done with its receipt, none left at a desk
    await expect.poll(() => { const o = orders(); return o.length > 0 && o.every((x) => x.state === 'done' && x.receipt_id !== null) }, { timeout: 90_000 }).toBe(true)
    expect(query(`SELECT 1 FROM pv_orders WHERE user_id = ? AND state IN ('new', 'accepted', 'funded')`, ex.id)).toHaveLength(0)
    expect(query<{ method: string }>(`SELECT DISTINCT p.method FROM approvals p JOIN actions a ON a.approval_id = p.id WHERE a.user_id = ? AND a.kind = 'order'`, ex.id)).toEqual([{ method: 'example' }])
    const bought = orders()
    // Grow: each holding, by its name
    await page.goto('/holdings')
    for (const o of bought) await expect(page.getByText(o.name).first()).toBeVisible()
    expect(await overflowPx(page)).toBe(0)
    await shot('holdings')
    // Home: its investments counted beside its net worth
    await page.goto('/')
    await expect(page.getByRole('list', { name: 'Your bank, net worth and investments' }).locator('li', { hasText: 'Investments' }).locator('b')).toHaveText(/₹\s?[1-9]/)
    await shot('home')
    // Activity: each order, and its record with the receipt kept
    await page.goto('/activity')
    for (const o of bought) await expect(page.getByText(o.name).first()).toBeVisible()
    expect(await overflowPx(page)).toBe(0)
    await shot('activity')
    for (const o of bought) {
      await page.goto(`/record/${o.id}`)
      await expect(page.getByText('Receipt kept')).toBeVisible()
    }
    await shot('record')
    // ended, as every journey here ends its example: three may be open from one address at once (server/example-account.ts)
    await page.getByRole('button', { name: 'End the example' }).click()
    await page.getByRole('button', { name: 'End it', exact: true }).click()
    await expect(page.getByRole('button', { name: TRY })).toBeVisible()
  })
}

test('the judges\' page opens the same example in one tap', async ({ page }) => {
  test.setTimeout(90_000)
  allowExamples()
  await page.setViewportSize({ width: 320, height: 900 })
  await page.goto('/judge')
  await expect(page.getByRole('button', { name: TRY })).toBeVisible()
  expect(await overflowPx(page)).toBe(0)
  await page.screenshot({ path: test.info().outputPath('judge-320.png'), animations: 'disabled' })
  await page.setViewportSize({ width: 1440, height: 900 })
  expect(await overflowPx(page)).toBe(0)
  await page.screenshot({ path: test.info().outputPath('judge-1440.png'), animations: 'disabled' })
  await page.setViewportSize({ width: 320, height: 900 })
  await page.getByRole('button', { name: TRY }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Your money' })).toBeVisible()
  await expect(page.getByRole('note', { name: 'Example household' })).toBeVisible()
  await page.getByRole('button', { name: 'End the example' }).click()
  await page.getByRole('button', { name: 'End it', exact: true }).click()
  await expect(page.getByRole('button', { name: TRY })).toBeVisible()
})

test('"Create your own account" from an example leads to a real account whose household starts empty and required', async ({ page }) => {
  test.setTimeout(120_000)
  allowExamples(); allowSignups()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await page.getByRole('button', { name: TRY }).click()
  await expect(page.getByRole('note', { name: 'Example household' })).toBeVisible()
  // the banner's (Home's "Make it yours" card offers the same step)
  await page.getByRole('note', { name: 'Example household' }).getByRole('button', { name: 'Create your own account' }).click()
  // the form to create an account, at once
  await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible()
  const handle = `own${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
  await page.getByLabel('Name to sign with').fill('Own Household')
  await page.getByLabel('Email', { exact: true }).fill(`${handle}@example.in`)
  await page.getByLabel('Password', { exact: true }).fill(`${randomBytes(9).toString('base64url')} phrase`) // made here, never kept
  await page.getByRole('button', { name: 'Create account', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Faster, more secure access' })).toBeVisible()
  await page.getByRole('button', { name: 'Not now' }).click()
  // the real household starts empty: nothing is filled in for the person, and the example's label is gone
  await expect(page.getByLabel(SETUP_LABEL.bank, { exact: true })).toHaveValue('')
  await expect(page.getByLabel(SETUP_LABEL.spending, { exact: true })).toHaveValue('')
  await expect(page.getByRole('note', { name: 'Example household' })).toHaveCount(0)
  await fillHousehold(page)
  await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  const [own] = query<{ kind: string }>(`SELECT u.kind FROM users u WHERE u.email = ?`, `${handle}@example.in`)
  expect(own!.kind).toBe('person')
})
