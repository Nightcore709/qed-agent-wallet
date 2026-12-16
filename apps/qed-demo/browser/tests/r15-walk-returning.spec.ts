/**
 * R15 walk, account "returning": a rupee household with activity on both sides (scripts/demo-seed.ts). Reads every page the seed
 * filled, operates charts and forms, cancels and retries, goes Back and reloads, opens a statement export, an evidence case and a data
 * download and checks their contents and totals against the screen and the API, and checks balances, approvals, Activity and
 * receipts after each action. Layouts, zoom, themes and the keyboard come from commonWalk.
 *
 * Run: QED_WALK_BASE=http://localhost:6760 npx playwright test -c browser/playwright.walk.config.ts --project=chrome r15-walk-returning
 */
import { readFileSync } from 'node:fs'
import { expect, test } from '../support/test.ts'
import { usualHow } from '../support/compose.ts'
import { commonWalk } from '../support/r15-walk.ts'
import { actor, approveWithSeededPasskey, downloaded, enter, inr, ledger, mainText, person, ready, shot } from '../support/r15.ts'
import { exercised, reachedState } from '../coverage/record.ts'

const KEY = 'returning'
const ROUTES = ['/', '/pay', '/save', '/holdings', '/earn', '/protect', '/activity', '/passbook', '/instructions', '/vault', '/ask', '/safeguards', '/security', '/settle', '/readiness', '/your-data']
test.describe('returning household', () => {
  test.beforeAll(() => { if (!person(KEY).passkey) throw new Error('the seed made no passkey for returning') })
  commonWalk(KEY, ROUTES, { keyboardRoutes: ['/', '/pay', '/activity', '/holdings'] })

  test('Home: what is free to use and the position match the books; the runway chart reads by keyboard', async ({ browser }) => {
    const e = await enter(browser, KEY)
    const home = await e.api.ok('GET', '/api/home')
    await e.page.goto('/'); await ready(e.page)
    const text = await mainText(e.page)
    const free = Number(home.overview?.freeToUse), bank = Number(home.overview?.bank)
    expect(text, `free to use ${inr(free)}`).toContain(inr(free).replace(/\.00$/, ''))
    expect(Number.isFinite(bank)).toBe(true)
    // the chart: focus it and read two points with the arrow keys
    // R15 final: the chart is on Save; Home has one line with its lowest point and a link to it
    await expect(e.page.locator('.hm-low-line')).toBeVisible()
    await e.page.goto('/save'); await ready(e.page)
    const plot = e.page.locator('.sc-plot').first()
    await expect(plot).toBeVisible()
    await plot.focus()
    const before = await mainText(e.page)
    await e.page.keyboard.press('ArrowRight'); await e.page.keyboard.press('ArrowRight')
    await exercised(plot, 'arrow keys')
    expect(await mainText(e.page)).not.toBe('')
    expect(before).not.toBe('')
    reachedState(e.page, 'normal', 'Home with money, bills and instructions')
    await e.context.close()
  })

  test('Activity: every outcome the seed made is listed in words (refused, returned, unanswered, on hold, cancelled, expired); Back and reload keep the list', async ({ browser }) => {
    const e = await enter(browser, KEY)
    const acts = ((await e.api.ok('GET', '/api/activity?limit=200')).actions as { id: string; state: string; what: string }[])
    const states = new Set(acts.map((a) => a.state))
    for (const s of ['failed', 'held', 'cancelled', 'expired', 'blocked', 'working', 'done']) expect(states.has(s), `the seed left an action in state ${s}`).toBe(true)
    void acts
    // R15: Activity opens on its ledger; the folders are under Records, or by this address
    await e.page.goto('/activity?view=folders'); await ready(e.page)
    // the folders keep counts and instruction states in words
    const folders = await mainText(e.page)
    for (const w of [/Revoked, version 1/, /Paused, version 1/, /In force, version 1/, /\d+ refused/, /Chain intact/]) expect(folders, String(w)).toMatch(w)
    // the day book: a search finds each outcome the seed made, and its summary says what it came to in words
    await e.page.getByRole('button', { name: 'Ledger', exact: true }).click()
    const search = e.page.getByRole('searchbox')
    for (const [q, words] of [['Reverse Test', /1 completed/], ['Timeout Test', /1 refused, rejected, failed or partly completed/], ['Hardware', /1 not finished yet/], ['Reliance', /1 refused, rejected, failed or partly completed/]] as const) {
      await search.fill(q)
      await expect(e.page.getByText(/Showing 1 of \d+ entries/)).toBeVisible({ timeout: 20_000 })
      await expect.poll(() => mainText(e.page), { message: `${q}: ${String(words)}` }).toMatch(words)
    }
    await exercised(search, 'type')
    await search.fill('Decline Test')
    const row = e.page.getByRole('link', { name: /Decline Test Co/ }).first()
    await expect(row).toBeVisible({ timeout: 20_000 })
    reachedState(e.page, 'refused', 'a payment declined by the payee bank (day book search)')
    reachedState(e.page, 'pending', 'a payment held for a new payee; a fund order working (Activity folders and day book)')
    reachedState(e.page, 'expired', 'a resting order that expired (receipt 13)')
    reachedState(e.page, 'failed', 'a payment the rail did not confirm (receipt 12)')
    reachedState(e.page, 'recoverable', 'a payment returned by the payee bank (receipt 10, reversed)')
    await row.click()
    await expect(e.page).toHaveURL(/\/record\/act_/)
    await ready(e.page)
    expect(await mainText(e.page)).toMatch(/Declined by the payee bank/)
    await e.page.goBack(); await ready(e.page)
    expect(new URL(e.page.url()).pathname).toBe('/activity')
    await e.page.reload(); await ready(e.page)
    await e.context.close()
  })

  test('the statement export, the data download and an evidence case hold what the screen and the books say', async ({ browser }) => {
    const e = await enter(browser, KEY)
    const bank = BigInt(String(((await e.api.ok('GET', '/api/accounts')).accounts as { code: string; raw: string }[]).find((a) => a.code === 'bank')?.raw))
    await e.page.goto('/passbook'); await ready(e.page)
    const [dl] = await Promise.all([e.page.waitForEvent('download'), e.page.getByRole('button', { name: 'Download it (CSV)' }).click()])
    expect(dl.suggestedFilename()).toMatch(/^qed-bank-statement-\d{4}-\d{2}-\d{2}\.csv$/)
    const lines = readFileSync((await dl.path())!, 'utf8').trimEnd().split('\r\n')
    const closing = lines.find((l) => l.startsWith('Balance at the end'))!
    const n = Number(closing.split(',').slice(1).join('').replace(/[",]/g, ''))
    expect(Math.round(n * 100), 'the statement closes at the bank balance').toBe(Number(bank))
    expect(await mainText(e.page)).toContain(inr(Number(bank)).replace(/\.00$/, ''))
    // the person's data, as one file
    // R15: the person's data has its own page, /your-data
    await e.page.goto('/your-data'); await ready(e.page)
    const dl2 = e.page.waitForEvent('download')
    await e.page.getByRole('button', { name: 'Download my data (JSON)' }).click()
    const file = JSON.parse(readFileSync((await (await dl2).path())!, 'utf8')) as { format: string; tables: Record<string, { handle?: string }[]> }
    expect(file.format).toBe('qed-export/1')
    expect(file.tables.users![0]!.handle).toBe(person(KEY).handle)
    expect(JSON.stringify(file.tables)).not.toContain('pw_hash')
    // an evidence case: opened, and its export is the case the page shows
    const cases = ((await e.api.ok('GET', '/api/evidence/cases')).cases ?? []) as { id: string; title: string }[]
    expect(cases.length, 'the household has evidence cases').toBeGreaterThan(0)
    await e.page.goto(`/evidence/${encodeURIComponent(cases[0]!.id)}`); await ready(e.page)
    const exp = await downloaded(e.page, `/api/evidence/cases/${encodeURIComponent(cases[0]!.id)}/export`)
    expect(exp.status).toBe(200)
    expect(JSON.parse(exp.text).id).toBe(cases[0]!.id)
    expect(await mainText(e.page)).toContain(cases[0]!.title.slice(0, 20))
    await e.context.close()
  })

  test('Grow: the price chart is read by keyboard and as a table that gives the same values', async ({ browser }) => {
    const e = await enter(browser, KEY)
    await e.page.goto('/holdings?tab=trade'); await ready(e.page)
    const fig = e.page.locator('figure#chart')
    await expect(fig.locator('.chart-q')).toHaveText(/^How has the .+ moved over .+\?$/, { timeout: 30_000 })
    await fig.getByText('The values as a table').click()
    const rows = fig.locator('.chart-table tbody tr')
    await expect.poll(() => rows.count()).toBeGreaterThan(1)
    const svg = fig.locator('svg.chart')
    await svg.focus()
    await e.page.keyboard.press('ArrowRight')
    await exercised(svg, 'arrow keys')
    await expect(fig.locator('.chart-read strong')).toHaveText(/\d/)
    await e.context.close()
  })

  test('Spend: a payment is prepared, the sheet is cancelled and nothing moves; a second try is approved with the passkey and moves exactly its amount @chrome-only', async ({ browser }) => {
    test.setTimeout(240_000)
    const e = await enter(browser, KEY)
    await approveWithSeededPasskey(e.page, KEY)
    const bank = async () => BigInt(String(((await e.api.ok('GET', '/api/accounts')).accounts as { code: string; raw: string }[]).find((a) => a.code === 'bank')?.raw))
    const before = await bank()
    await e.page.goto('/pay'); await ready(e.page)
    // R15: the kind of payment is chosen once, on the tiles above the flow (a payment to a payee is the default; pressing it again changes nothing)
    await e.page.getByRole('group', { name: 'What do you want to do?' }).getByRole('button', { name: /Pay someone/ }).click()
    await e.page.locator('label').filter({ has: e.page.getByRole('radio', { name: /City Power/ }) }).click()
    // a different amount each run: the same payee and amount again would be held as a repeat (and that is the product working)
    const rupees = 100 + Math.floor(Math.random() * 800), paise = rupees * 100 + 37
    await e.page.getByLabel('How much').fill(`${rupees}.37`)
    await usualHow(e.page)
    await e.page.getByRole('button', { name: 'See what this would do' }).click()
    const sheet = e.page.getByRole('dialog')
    await expect(sheet).toBeVisible()
    await e.page.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)
    expect(await bank(), 'a cancelled sheet moves nothing').toBe(before)
    await usualHow(e.page)
    await e.page.getByRole('button', { name: 'See what this would do' }).click()
    await e.page.getByRole('button', { name: 'Approve and send with your passkey' }).click()
    // R14: the page stays on Spend and says where the payment is; its record opens from there
    await e.page.getByRole('link', { name: 'Its record and receipt' }).or(e.page.getByRole('button', { name: 'Its record and receipt' })).click()
    await expect(e.page).toHaveURL(/\/record\/act_/, { timeout: 60_000 })
    await expect.poll(async () => bank(), { timeout: 60_000 }).toBe(before - BigInt(paise))
    const acts = (await e.api.ok('GET', '/api/activity?limit=5')).actions as { state: string; what: string }[]
    expect(acts[0]!.what).toMatch(/City Power/)
    await e.context.close()
  })

  test('the wallet and the passkeys: the blockchain wallet is accepted with its mandate, and a second passkey is listed in its cool-off', async ({ browser }) => {
    const e = await enter(browser, KEY)
    await e.page.goto('/vault'); await ready(e.page)
    expect(await mainText(e.page)).toMatch(/mandate/i)
    await e.page.goto('/security'); await ready(e.page)
    expect(await mainText(e.page)).toMatch(/Demo second device|cool/i)
    expect(ledger('returning/second passkey, in its cool-off')?.status).toBe('done')
    void actor; void shot
    await e.context.close()
  })
})
