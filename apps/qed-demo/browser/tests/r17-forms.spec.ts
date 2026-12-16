/**
 * R17 G-FORMS (rounds-14dec-o): every form where a person states their own figure or choice, after the household's setup.
 *
 * The signed-in walk on 535350ea (g-walk/faults.md) found the instruction composers pre-filled (W-07: a fund, ₹5,000 each
 * time, the 5th at 10:00, limits of ₹5,000 and an end date nobody typed), a goal's day chosen, a bills cap and its time, Grow's
 * ticket at ₹1,000, a passkey name's placeholder that read as a value (W-26), and submits that were disabled or refused with
 * no reason by the button and no move of focus (W-20 the floor, W-27 Earn's job, "Review and sign"). Each test fails on
 * 535350ea: the figures were there, the buttons were disabled, and no refusal was said by them.
 *
 * The rule: a field starts empty and is the person's; a safe default stays only where it protects the household ("Ask me each
 * time"); a figure QED suggests is shown beside the field with a button to use it; a submit that cannot go ahead says why
 * beside the field and by the button, and focus moves to the first field that needs attention.
 */
import { expect, type Page, test } from '../support/test.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { fillHousehold } from '../support/household.ts'
import { query } from '../support/stack.ts'
import { useSuggestionsIn } from '../support/compose.ts'

const unique = (p: string) => `${p}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
async function newOwner(page: Page): Promise<string> {
  const handle = unique('frm')
  await page.goto('/')
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill(`Owner ${handle}`)
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  // G-SETUP (S): setup starts empty and every field is required; the spec fills each, as a person does
  await fillHousehold(page)
  await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  return handle
}
const refusal = (page: Page) => page.getByTestId('submit-refusal')
const programs = (handle: string): number => query<{ n: number }>('SELECT COUNT(*) n FROM programs p JOIN users u ON u.id = p.user_id WHERE u.handle = ?', handle)[0]!.n

test('W-07: a new regular investment starts empty; pressing "Review and sign" says what is missing, by the button and beside each field, and moves focus; QED\'s limits are offered, never filled in', async ({ page }) => {
  await addAuthenticator(page)
  const handle = await newOwner(page)
  await page.goto('/instructions/new?kind=invest')
  await expect(page.getByLabel('Buy')).toHaveValue('')
  await expect(page.getByLabel('With this much each time')).toHaveValue('')
  await expect(page.getByLabel('How often')).toHaveValue('')
  await expect(page.getByLabel('Most in one run')).toHaveValue('')
  await expect(page.getByLabel('Most in one month')).toHaveValue('')
  await expect(page.getByLabel('Authority ends on')).toHaveValue('')
  // "Ask me each time" is the one default kept: nothing moves until each run is approved
  await expect(page.getByRole('radio', { name: 'Ask me each time' })).toBeChecked()
  const sign = page.getByRole('button', { name: 'Review and sign' })
  await expect(sign).toBeEnabled()
  await sign.click()
  await expect(refusal(page)).toHaveText('Nothing was sent. Fill in what to buy, how much each time, when it runs, the most in one run, the most in one month and the day its authority ends: each is marked above.')
  await expect(page.getByLabel('Buy')).toBeFocused()
  await expect(page.getByText('Choose what to buy.')).toBeVisible()
  await expect(page.getByText('Enter the most it may move in one run.')).toBeVisible()
  expect(programs(handle)).toBe(0)

  await page.getByLabel('Buy').selectOption('amfi:120716')
  await page.getByLabel('With this much each time').fill('5000')
  await page.getByLabel('How often').selectOption('monthly')
  await expect(page.getByLabel('On day')).toHaveValue('')
  await page.getByLabel('On day').fill('5')
  await page.getByLabel(/^At \(/).fill('10:00')
  // QED's suggestion stands beside the empty field; the field stays empty until the person uses it
  await expect(page.getByRole('button', { name: 'Use it: QED\'s figure for one run' })).toBeVisible()
  await expect(page.getByLabel('Most in one run')).toHaveValue('')
  await sign.click()
  await expect(refusal(page)).toHaveText('Nothing was sent. Fill in the most in one run, the most in one month and the day its authority ends: each is marked above.')
  await expect(page.getByLabel('Most in one run')).toBeFocused()
  await page.getByRole('button', { name: 'Use it: QED\'s figure for one run' }).click()
  await page.getByRole('button', { name: 'Use it: QED\'s figure for one month' }).click()
  await page.getByRole('button', { name: 'Use it: QED\'s end date' }).click()
  await expect(page.getByLabel('Most in one run')).not.toHaveValue('')
  await expect(page.getByLabel('Authority ends on')).not.toHaveValue('')
  await expect(refusal(page)).toHaveCount(0)
  await sign.click()
  await expect(page.getByRole('dialog')).toBeVisible()
  expect(programs(handle)).toBe(1)
})

test('W-07: a sweep, a bills instruction and a goal start empty but for the protective defaults; a goal\'s day is QED\'s suggestion, beside the field', async ({ page }) => {
  await addAuthenticator(page)
  await newOwner(page)
  await page.goto('/save/auto/new?kind=sweep')
  await expect(page.getByLabel('Park spare cash in')).toHaveValue('')
  await expect(page.getByLabel('Always keep in the bank')).toHaveValue('')
  await expect(page.getByLabel('Only move when at least this much is spare')).toHaveValue('')
  await expect(page.getByLabel('How often')).toHaveValue('')
  // the top-up stays ticked: it brings money back to the bank when the bank falls below what the person keeps there
  await expect(page.getByRole('checkbox', { name: /Bring money back from the fund/ })).toBeChecked()

  await page.goto('/pay/repeat/new?kind=bills')
  await expect(page.getByLabel('Never pay a single bill above')).toHaveValue('')
  await expect(page.getByLabel('Pay it')).toHaveValue('')

  await page.goto('/save/auto/new?kind=goal')
  await expect(page.getByLabel('Set aside on day')).toHaveValue('')
  await page.getByLabel('What it is for').fill('Holiday in March')
  await page.getByLabel('How much', { exact: true }).fill('50000')
  const by = new Date(Date.now() + 200 * 86_400_000).toISOString().slice(0, 10)
  await page.getByLabel('By', { exact: true }).fill(by)
  await expect(page.getByRole('button', { name: 'Use it: QED\'s day for setting money aside' })).toBeVisible()
  await expect(page.getByLabel('Set aside on day')).toHaveValue('')
  await page.getByRole('button', { name: 'Review and sign' }).click()
  await expect(refusal(page)).toHaveText('Nothing was sent. Fill in the day to set money aside: it is marked above.')
  await expect(page.getByLabel('Set aside on day')).toBeFocused()
  await page.getByRole('button', { name: 'Use it: QED\'s day for setting money aside' }).click()
  await expect(page.getByLabel('Set aside on day')).not.toHaveValue('')
  await page.getByRole('button', { name: 'Review and sign' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
})

test('W-20: emptying the floor and pressing "Set the floor" says why, beside the field and by the button, and focus moves to the field; nothing changes', async ({ page }) => {
  await addAuthenticator(page)
  const handle = await newOwner(page)
  const line = query<{ profile_json: string }>('SELECT profile_json FROM users WHERE handle = ?', handle)[0]!.profile_json
  await page.goto('/safeguards')
  await page.getByRole('button', { name: 'Change your floor' }).click()
  const field = page.getByLabel('Keep at least this if markets fell to your limits')
  await field.fill('')
  const set = page.getByRole('button', { name: 'Set the floor' })
  await expect(set).toBeEnabled()
  await set.click()
  await expect(page.getByText('Enter the floor you want to keep. Zero is an answer: type 0.')).toBeVisible()
  await expect(refusal(page)).toHaveText('Nothing was changed. Enter the floor you want to keep: the field is marked above.')
  await expect(field).toBeFocused()
  expect(query<{ profile_json: string }>('SELECT profile_json FROM users WHERE handle = ?', handle)[0]!.profile_json).toBe(line)
})

test('W-27: "Open this job" with nothing filled in says so by the button and moves focus to the first field', async ({ page }) => {
  await addAuthenticator(page)
  await newOwner(page)
  await page.goto('/earn')
  await page.getByRole('button', { name: 'Start a job' }).click()
  await page.getByRole('button', { name: 'Open this job' }).click()
  await expect(refusal(page)).toContainText('Nothing was opened.')
  await expect(page.getByLabel('The work', { exact: true })).toBeFocused()
})

test('W-24 and W-26: Grow\'s ticket starts with no amount and says why it cannot go ahead; a passkey\'s name has no placeholder that reads as a value', async ({ page }) => {
  await addAuthenticator(page)
  await newOwner(page)
  await page.goto('/holdings?tab=trade')
  const much = page.getByLabel('With how much')
  await expect(much).toHaveValue('')
  await page.getByRole('button', { name: 'See what this would do' }).click()
  await expect(refusal(page)).toHaveText('Nothing was sent. Enter how much to buy: the field is marked above.')
  await expect(much).toBeFocused()
  await expect(page.getByText('Enter how much to buy.')).toBeVisible()

  await page.goto('/security')
  const name = page.getByLabel('Name it, if you like')
  await expect(name).toBeVisible()
  expect(await name.getAttribute('placeholder')).toBeNull()
})

/** A bill waiting to be paid, put on record through the API as the bill form would (pay-bill.spec.ts). */
async function putBill(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const { csrf } = await (await fetch('/api/session')).json() as { csrf: string }
    const post = async (path: string, body: unknown) => {
      const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-QED-Client': 'web', 'X-QED-CSRF': csrf }, body: JSON.stringify(body) })
      if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`)
      return r.json() as Promise<{ id: string }>
    }
    const payee = await post('/api/payees', { name: 'City Power', handle: 'citypower@paper', category: 'utilities' })
    await post('/api/bills', { payeeId: payee.id, amount: 612_000, dueAt: Date.now() + 3 * 86_400_000, memo: 'Consumer 4471' })
  })
}

// R17 G-FORMS2 (rounds-14dec-s): the forms G-FORMS left. Each test fails on S (4483acea): Repay chose "My credit card" for the
// person, the Bill tile chose the first bill, "See what this would do" and "Get a quote" were disabled with no reason by them, and
// a new payee's kind was "Other" before anyone chose it.
test('G-FORMS2 1 (Major): Repay starts with nothing chosen and the choice is required; "See what this would do" says why by the button and moves focus to the choice; the Bill tile chooses no bill', async ({ page }) => {
  await addAuthenticator(page)
  await newOwner(page)
  await putBill(page)
  await page.goto('/pay')
  const kinds = page.getByRole('group', { name: 'What do you want to do?' })
  const to = page.getByRole('radiogroup', { name: 'To' })
  const review = page.locator('#pay-review')
  const go = review.getByRole('button', { name: 'See what this would do' })
  const said = review.getByTestId('submit-refusal')

  await kinds.getByRole('button', { name: /^Repay/ }).click()
  await expect(page.locator('#pay-h')).toHaveText('Repay a loan or card')
  await expect(to.getByRole('radio')).toHaveCount(3)
  await expect(to.getByRole('radio', { checked: true })).toHaveCount(0)
  await expect(to).toHaveAttribute('aria-required', 'true')
  await expect(review.locator('.ps-to')).toHaveText('Choose what to repay')
  await expect(go).toBeEnabled()
  await go.click()
  await expect(said).toHaveText('Nothing was sent. Choose what to repay: it is marked above.')
  await expect(page.locator('#pay-to-need')).toHaveText('Choose your card or a loan.')
  await expect(to.getByRole('radio', { name: 'My credit card' })).toBeFocused()
  // the radio is drawn as its row: a person presses the row (support/payee.ts choosePayeeOnSpend)
  await to.locator('label').filter({ has: page.getByRole('radio', { name: 'My personal loan' }) }).getByText('My personal loan', { exact: true }).click()
  await expect(to.getByRole('radio', { name: 'My personal loan' })).toBeChecked()
  await expect(said).toHaveCount(0)
  await expect(page.locator('#pay-to-need')).toHaveCount(0)
  await expect(review.locator('.ps-to')).toContainText('My personal loan')

  // the Bill tile lists the bill waiting and chooses none: the person does
  await kinds.getByRole('button', { name: /^Bill/ }).click()
  await expect(page.locator('#pay-h')).toHaveText('Pay a bill')
  const city = to.getByRole('radio', { name: /^Bill from City Power/ })
  await expect(city).toBeVisible()
  await expect(city).not.toBeChecked()
  await go.click()
  await expect(said).toHaveText('Nothing was sent. Choose the bill to pay: it is marked above.')
  await expect(city).toBeFocused()
  await to.locator('label').filter({ has: page.getByRole('radio', { name: /^Bill from City Power/ }) }).getByText('City Power', { exact: true }).click()
  await expect(city).toBeChecked()
  await expect(said).toHaveCount(0)
  await expect(review.locator('.ps-amount')).toHaveText('₹6,120.00')

  // a payee: nobody is chosen, and the button says so the same way
  await kinds.getByRole('button', { name: /^Pay/ }).click()
  await go.click()
  await expect(said).toHaveText('Nothing was sent. Choose who to pay: it is marked above.')
  await expect(to.getByRole('radio').first()).toBeFocused()
})

test('G-FORMS2 2: a new payee\'s kind starts unchosen and is required; adding without it says why beside it and by the button, and moves focus to it', async ({ page }) => {
  await addAuthenticator(page)
  await newOwner(page)
  await page.goto('/pay')
  const form = page.locator('form.pay-add-form')
  const open = page.getByRole('button', { name: 'Add a payee' })
  // the form is open where there is no payee yet; otherwise "Add a payee" opens it
  await expect(form.or(open)).toBeVisible()
  if (!(await form.isVisible())) await open.click()
  const kind = form.getByLabel('Kind')
  await expect(kind).toHaveValue('')
  await expect(kind).toHaveAttribute('aria-required', 'true')
  await form.getByLabel('Name').fill('Asha Rao')
  await form.getByLabel('Payment address').fill('asha.rao@okbank')
  await form.getByRole('button', { name: 'Add this payee' }).click()
  await expect(form.getByTestId('submit-refusal')).toHaveText('Nothing was saved. Choose what kind of payee this is: it is marked above.')
  await expect(form.locator('.err')).toHaveText('Choose what kind of payee this is.')
  await expect(kind).toBeFocused()
  await expect(page.getByRole('radio', { name: /^Asha Rao/ })).toHaveCount(0)
  await kind.selectOption('family')
  await expect(form.getByTestId('submit-refusal')).toHaveCount(0)
  await expect(form.locator('.err')).toHaveCount(0)
})

test('G-FORMS2 3: "Get a quote" with no amount is never disabled: it says why by the button and beside the field, and moves focus to the field', async ({ page }) => {
  await addAuthenticator(page)
  await newOwner(page)
  await page.goto('/accounts')
  await page.getByRole('button', { name: 'Change money between currencies' }).click()
  const desk = page.locator('section.fx-desk')
  const get = desk.getByRole('button', { name: 'Get a quote' })
  await expect(get).toBeEnabled()
  await get.click()
  const field = desk.getByLabel(/^Amount in /)
  await expect(desk.getByTestId('submit-refusal')).toHaveText(/^No quote was asked for\. Enter the amount in [A-Z]{3}: the field is marked above\.$/)
  await expect(desk.locator('.err')).toHaveText('Enter the amount to change.')
  await expect(field).toBeFocused()
  await field.fill('10')
  await expect(desk.getByTestId('submit-refusal')).toHaveCount(0)
})

/**
 * The touched screens, read by a person (R17 lane rules: 1440, 768, 375 and 320 px, light and dark): with QED_FORMS_SHOTS set to a
 * folder, each state is photographed there, full page, and checked for sideways scroll. Skipped otherwise.
 */
test('the touched screens at 1440, 768, 375 and 320 px, light and dark', async ({ page }) => {
  const dir = process.env.QED_FORMS_SHOTS
  test.skip(!dir, 'set QED_FORMS_SHOTS to a folder to photograph the screens')
  test.setTimeout(600_000)
  await addAuthenticator(page)
  await newOwner(page)
  const states: [string, string, (p: Page) => Promise<void>][] = [
    ['invest-refused', '/instructions/new?kind=invest', async (p) => { await p.getByRole('button', { name: 'Review and sign' }).click(); await expect(refusal(p)).toBeVisible() }],
    ['invest-suggested', '/instructions/new?kind=invest', async (p) => { await p.getByLabel('Buy').selectOption('amfi:120716'); await p.getByLabel('With this much each time').fill('5000'); await p.getByLabel('How often').selectOption('monthly'); await p.getByLabel('On day').fill('5'); await p.getByLabel(/^At \(/).fill('10:00'); await expect(p.getByRole('button', { name: 'Use it: QED\'s figure for one run' })).toBeVisible() }],
    ['goal-day', '/save/auto/new?kind=goal', async (p) => { await p.getByLabel('What it is for').fill('Holiday in March'); await p.getByLabel('How much', { exact: true }).fill('50000'); await p.getByLabel('By', { exact: true }).fill(new Date(Date.now() + 200 * 86_400_000).toISOString().slice(0, 10)); await p.getByRole('button', { name: 'Review and sign' }).click(); await expect(refusal(p)).toBeVisible() }],
    ['floor-refused', '/safeguards', async (p) => { await p.getByRole('button', { name: 'Change your floor' }).click(); await p.getByLabel('Keep at least this if markets fell to your limits').fill(''); await p.getByRole('button', { name: 'Set the floor' }).click(); await expect(refusal(p)).toBeVisible() }],
    ['earn-refused', '/earn', async (p) => { await p.getByRole('button', { name: 'Start a job' }).click(); await p.getByRole('button', { name: 'Open this job' }).click(); await expect(refusal(p)).toBeVisible() }],
    ['ticket-refused', '/holdings?tab=trade', async (p) => { await p.getByRole('button', { name: 'See what this would do' }).click(); await expect(refusal(p)).toBeVisible() }],
    ['security-name', '/security', async (p) => { await expect(p.getByLabel('Name it, if you like')).toBeVisible() }],
  ]
  const wide: string[] = []
  for (const theme of ['light', 'dark'] as const) for (const width of [1440, 768, 375, 320]) for (const [name, path, act] of states) {
    await page.setViewportSize({ width, height: 900 })
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
    await page.goto(path)
    await page.locator('h1').first().waitFor()
    await act(page)
    const past = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    if (past > 0) wide.push(`${name} ${width} ${theme}: ${past}px`)
    // the refusal and the field it names, in view: the photograph is of what a person sees after pressing
    await page.screenshot({ path: `${dir}/${name}-${width}-${theme}.png`, fullPage: false })
  }
  expect(wide).toEqual([])
})

/** G-FORMS2's screens, photographed as above (QED_FORMS_SHOTS): Repay refused, a payee's kind refused, a quote refused. */
test('G-FORMS2: the touched screens at 1440, 768, 375 and 320 px, light and dark', async ({ page }) => {
  const dir = process.env.QED_FORMS_SHOTS
  test.skip(!dir, 'set QED_FORMS_SHOTS to a folder to photograph the screens')
  test.setTimeout(600_000)
  await addAuthenticator(page)
  await newOwner(page)
  const states: [string, string, (p: Page) => Promise<void>][] = [
    ['repay-refused', '/pay', async (p) => { await p.getByRole('group', { name: 'What do you want to do?' }).getByRole('button', { name: /^Repay/ }).click(); await p.locator('#pay-review').getByRole('button', { name: 'See what this would do' }).click(); await expect(p.locator('#pay-review').getByTestId('submit-refusal')).toBeVisible() }],
    ['payee-kind-refused', '/pay', async (p) => { const form = p.locator('form.pay-add-form'), open = p.getByRole('button', { name: 'Add a payee' }); await expect(form.or(open)).toBeVisible(); if (!(await form.isVisible())) await open.click(); await form.getByLabel('Name').fill('Asha Rao'); await form.getByLabel('Payment address').fill('asha.rao@okbank'); await form.getByRole('button', { name: 'Add this payee' }).click(); await expect(form.getByTestId('submit-refusal')).toBeVisible() }],
    ['quote-refused', '/accounts', async (p) => { await p.getByRole('button', { name: 'Change money between currencies' }).click(); await p.locator('section.fx-desk').getByRole('button', { name: 'Get a quote' }).click(); await expect(p.locator('section.fx-desk').getByTestId('submit-refusal')).toBeVisible() }],
  ]
  const wide: string[] = []
  for (const theme of ['light', 'dark'] as const) for (const width of [1440, 768, 375, 320]) for (const [name, path, act] of states) {
    await page.setViewportSize({ width, height: 900 })
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
    await page.goto(path)
    await page.locator('h1').first().waitFor()
    await act(page)
    const past = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    if (past > 0) wide.push(`${name} ${width} ${theme}: ${past}px`)
    await page.screenshot({ path: `${dir}/${name}-${width}-${theme}.png`, fullPage: false })
  }
  expect(wide).toEqual([])
})

// R17 H-FIX (rounds-14dec-y): the leftovers of G-FORMS2 item 4, and two refusals. Each test fails on eff1d17d: Earn's review periods
// and outcomes were chosen (7, 3, 3, 5 days), Grow's "How" was "Now" and "How long it stands" was "Until I cancel it" before anyone
// chose, "See the quote and the route" was disabled with no reason, and no payee matching left focus nowhere.
test('H-FIX 1: Earn\'s work terms start empty with QED\'s usual beside each; pressing "Open this job" says which choices are missing and moves focus; "Use it" fills them', async ({ page }) => {
  await addAuthenticator(page)
  const handle = await newOwner(page)
  await page.goto('/earn')
  await page.getByRole('button', { name: 'Start a job' }).click()
  const form = page.getByRole('form', { name: 'Open a job on paper' })
  await form.getByLabel('The work', { exact: true }).fill('Annual report layout')
  await form.getByLabel('The client', { exact: true }).fill('Lakeview Studio')
  await form.getByLabel('Milestone 1').fill('Layout and type')
  await form.getByLabel('Paid on acceptance').fill('15000')
  const review = form.getByRole('group', { name: 'The client\'s review of submitted work' })
  await expect(review.getByLabel('How long')).toHaveValue('')
  await expect(review.getByLabel('If the client neither accepts nor disputes by then')).toHaveValue('')
  await expect(review.getByTestId('suggest').first()).toContainText('QED suggests 7 days.')
  await form.getByRole('button', { name: 'Open this job' }).click()
  await expect(refusal(page)).toHaveText('Nothing was sent. Choose 4 review periods and 4 outcomes in the terms: each is marked above.')
  await expect(review.getByLabel('How long')).toBeFocused()
  expect(query('SELECT COUNT(*) n FROM earn_jobs j JOIN users u ON u.id = j.user_id WHERE u.handle = ?', handle)[0]).toEqual({ n: 0 })
  await useSuggestionsIn(form)
  await expect(review.getByLabel('How long').locator('option:checked')).toHaveText('7 days, the usual')
  await expect(form.locator('.er-terms-read')).toContainText('7 days, from each submission of the work.')
  await expect(refusal(page)).toHaveCount(0)
})

test('H-FIX 2: Grow\'s ticket starts with how to place the order and how long it stands empty; pressing "See what this would do" says which and moves focus; QED\'s usual is beside each', async ({ page }) => {
  await addAuthenticator(page)
  await newOwner(page)
  await page.goto('/holdings?tab=trade')
  await page.getByLabel('What', { exact: true }).selectOption('coindcx:BTCINR')
  await page.getByLabel('With how much').fill('1000')
  const ticket = page.locator('form.ticket')
  const how = ticket.getByLabel('How', { exact: true })
  await expect(how).toHaveValue('')
  await expect(ticket.getByTestId('suggest')).toContainText('QED suggests now, at the prices on the book.')
  await ticket.getByRole('button', { name: 'See what this would do' }).click()
  await expect(refusal(page)).toHaveText('Nothing was sent. Choose how to place the order: the field is marked above.')
  await expect(how).toBeFocused()
  await how.selectOption('limit')
  await ticket.getByLabel('My price, in rupees').fill('1000')
  const stands = ticket.getByLabel('How long it stands')
  await expect(stands).toHaveValue('')
  await ticket.getByRole('button', { name: 'See what this would do' }).click()
  await expect(refusal(page)).toHaveText('Nothing was sent. Choose how long it stands: the field is marked above.')
  await expect(stands).toBeFocused()
  await ticket.getByRole('button', { name: 'Use it: QED\'s usual time an order stands' }).click()
  await expect(stands).toHaveValue('gtc')
  await stands.selectOption('until')
  await ticket.getByLabel('At this time, India time').fill('')
  await ticket.getByLabel('Stands until this date, India time').fill('')
  await ticket.getByRole('button', { name: 'See what this would do' }).click()
  await expect(refusal(page)).toHaveText('Nothing was sent. Enter the date it stands until: the field is marked above.')
  await expect(ticket.getByLabel('Stands until this date, India time')).toBeFocused()
})

test('H-FIX 3: "See the quote and the route" is never disabled without a reason; with no amount it says why by the button and moves focus to the amount', async ({ page }) => {
  await addAuthenticator(page)
  await newOwner(page)
  await page.goto('/pay')
  await page.getByRole('button', { name: 'Abroad', exact: true }).click()
  const ab = page.locator('section#abroad')
  const form = ab.getByRole('form', { name: 'Add a payee abroad' })
  const opener = ab.getByRole('button', { name: 'Add a payee abroad' })
  await expect(form.or(opener)).toBeVisible()
  if (!(await form.isVisible())) await opener.click()
  await form.getByLabel('Payee\'s name').fill('Anita Rao')
  await form.getByLabel('Country').selectOption({ label: 'United States' })
  await form.getByLabel('Currency they receive').selectOption('USD')
  await form.getByLabel('Routing number').fill('021000021')
  await form.getByLabel('Account number').fill('123456789')
  await form.getByRole('button', { name: 'Add this payee abroad' }).click()
  await expect(ab.getByRole('radio', { name: /^Anita Rao/ })).toBeChecked()
  const go = ab.getByRole('button', { name: 'See the quote and the route' })
  await expect(go).toBeEnabled()
  await go.click()
  await expect(ab.getByTestId('submit-refusal')).toHaveText('No quote was asked for. Enter the amount in USD: the field is marked above.')
  await expect(ab.getByLabel('Amount they receive, in USD')).toBeFocused()
  await expect(ab.getByText('Enter the amount to change.')).toBeVisible()
})

test('H-FIX 4: when no payee matches the search, pressing "See what this would do" still leaves focus in the list, on its own sentence', async ({ page }) => {
  await addAuthenticator(page)
  await newOwner(page)
  await putBill(page)
  await page.goto('/pay')
  await page.getByRole('group', { name: 'What do you want to do?' }).getByRole('button', { name: /^Pay/ }).first().click()
  await page.getByLabel('Search payees').fill('zzzz')
  const none = page.getByText('No payee matches “zzzz”.')
  await expect(none).toBeVisible()
  await page.locator('#pay-review').getByRole('button', { name: 'See what this would do' }).click()
  await expect(none).toBeFocused()
})

test('I-MINOR: the payee-abroad form starts empty, with QED\'s suggestion beside country and currency', async ({ page }) => {
  await addAuthenticator(page)
  await newOwner(page)
  await page.goto('/pay')
  await page.getByRole('button', { name: 'Abroad', exact: true }).click()
  const ab = page.locator('section#abroad')
  const form = ab.getByRole('form', { name: 'Add a payee abroad' })
  const opener = ab.getByRole('button', { name: 'Add a payee abroad' })
  await expect(form.or(opener)).toBeVisible()
  if (!(await form.isVisible())) await opener.click()
  await expect(form.getByLabel('Country')).toHaveValue('')
  await expect(form.getByLabel('Currency they receive')).toHaveValue('')
  await expect(form.getByText('QED suggests the United States.')).toBeVisible()
  await form.getByRole('button', { name: "Use it: QED's suggested place, the United States" }).click()
  await expect(form.getByLabel('Country')).toHaveValue('US')
  await form.getByRole('button', { name: "Use it: QED's suggested money, US dollars" }).click()
  await expect(form.getByLabel('Currency they receive')).toHaveValue('USD')
})
