/**
 * R17 FIX-V3: the visual review's last faults, each measured at 320 and 375 px on the page where it was seen.
 *   C-13b  /safeguards: the level figure stays inside its panel; /readiness: each figure stays inside its tile; neither is cut,
 *          ellipsised or scrolled (a figure is read whole). Both themes.
 *   L-1    a limit with minor units (2,000.50 a month, 200.50 a run) is written exactly in an instruction's Bound row and "One run"
 *          (rupee household; the Hong Kong dollar case is the unit test's)
 *   L-2    the trade ticket's capacity sentence at 320 px runs the ticket's width in a few lines, whole, and nothing scrolls sideways
 * With QED_WRITE_EVIDENCE=1 (else browser/results/shots) one picture of each is kept at 320 px dark under evidence/design/r17-visual-fixes/.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Locator, type Page, test } from '../support/test.ts'
import { useQedSuggestions } from '../support/compose.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { extraPort, startExtraStack } from '../support/stack.ts'
import { evidenceDir } from '../support/evidence-dir.ts'
import { fillHousehold } from '../support/household.ts' // R17 G-SETUP: every set-up field, typed

const PORT = Number(process.env.QED_FIX_V3_PORT ?? extraPort(183))
const OUT = evidenceDir(['design', 'r17-visual-fixes'])
let s: Awaited<ReturnType<typeof startExtraStack>>
test.describe.configure({ mode: 'serial' })
test.beforeAll(async () => {
  mkdirSync(OUT, { recursive: true })
  s = await startExtraStack(PORT, { QED_PRESENTATION: '1', QED_TEST_STACK: '1' })
})
test.afterAll(async () => { await s?.stop() })
const read: string[] = []
const found: string[] = []
const note = (line: string): void => { read.push(line) }
const fault = (line: string): void => { found.push(line); read.push(`FAULT ${line}`) }
test.afterEach(async ({}, info) => { await info.attach('what was read', { body: read.join('\n'), contentType: 'text/plain' }); console.log(read.join('\n')) })

const settle = async (page: Page): Promise<void> => {
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  await page.waitForTimeout(250)
}
async function narrow(page: Page, width: 320 | 375): Promise<void> {
  await page.setViewportSize({ width, height: width === 375 ? 667 : 568 })
  await settle(page)
}
async function theme(page: Page, t: 'dark' | 'light'): Promise<void> {
  await page.emulateMedia({ colorScheme: t, reducedMotion: 'reduce' })
  await page.evaluate((t) => { document.documentElement.dataset.theme = t; try { localStorage.setItem('qed-theme', t) } catch { /* private mode */ } }, t)
  await settle(page)
}
async function shot(page: Page, id: string, target: string): Promise<void> {
  await narrow(page, 320); await theme(page, 'dark')
  await page.locator(target).first().evaluate((el) => { const r = el.getBoundingClientRect(); window.scrollTo(0, window.scrollY + r.top - 90) })
  await settle(page)
  await page.screenshot({ path: join(OUT, `${id}-320-dark.png`), animations: 'disabled' })
}
async function go(page: Page, path: string, wait: string): Promise<void> {
  await page.goto(`${s.base}${path}`)
  await expect(page.locator(wait).first(), `${path}: ${wait} is drawn`).toBeVisible({ timeout: 30_000 })
  await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => { /* the live event stream keeps one request open */ })
  await settle(page)
}
async function signUp(page: Page, handle: string, name: string): Promise<void> {
  page.setDefaultTimeout(20_000)
  await addAuthenticator(page)
  await page.goto(`${s.base}/`)
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill(name)
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await expect(page.getByRole('list', { name: 'Recovery codes' }).locator('li')).toHaveCount(10)
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.getByRole('heading', { name: 'Open your paper household' })).toBeVisible()
}

/** Each figure against its container: inside it, whole (no scroll beyond its own box), never ellipsised. */
const figures = (page: Page, figSel: string, boxSel: string) => page.evaluate(({ figSel, boxSel }) => [...document.querySelectorAll<HTMLElement>(figSel)].map((el) => {
  const box = (el.closest(boxSel) ?? el.parentElement) as HTMLElement
  const r = el.getBoundingClientRect(), b = box.getBoundingClientRect()
  // the text's own width, as a range measures it, so a figure that overflows its (shrunk) box is seen
  const range = document.createRange(); range.selectNodeContents(el)
  const t = range.getBoundingClientRect()
  return { text: (el.textContent ?? '').trim(), over: Math.round(Math.max(t.right, r.right) - b.right), left: Math.round(b.left - Math.min(t.left, r.left)), cut: el.scrollWidth - el.clientWidth, ellipsis: getComputedStyle(el).textOverflow === 'ellipsis' }
}), { figSel, boxSel })

async function checkFigures(page: Page, where: string, figSel: string, boxSel: string): Promise<void> {
  for (const t of ['dark', 'light'] as const) {
    await theme(page, t)
    for (const w of [320, 375] as const) {
      await narrow(page, w)
      const rows = await figures(page, figSel, boxSel)
      if (!rows.length) fault(`C-13b ${where}: no ${figSel} on the page`)
      for (const r of rows) {
        note(`C-13b ${where} ${w} px ${t}: "${r.text}" over ${r.over}, left ${r.left}, cut ${r.cut}`)
        if (r.over > 0 || r.left > 0) fault(`C-13b ${where} at ${w} px ${t}: the figure "${r.text}" runs ${Math.max(r.over, r.left)} px past its panel`)
        if (r.cut > 0 || r.ellipsis) fault(`C-13b ${where} at ${w} px ${t}: the figure "${r.text}" is cut (${r.cut} px) or ellipsised`)
      }
      const x = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      if (x > 0) fault(`C-13b ${where} at ${w} px ${t}: the page scrolls sideways by ${x} px`)
    }
  }
}

/** An instruction with a limit that has minor units: 200.50 a run, 2,000.50 a month, signed with the passkey. Returns its page's path. */
async function sign(page: Page, ids: { buy: string }): Promise<string> {
  await page.goto(`${s.base}/instructions/new?kind=invest`)
  const buy = page.getByLabel('Buy')
  await expect(buy).toBeVisible()
  const opts = await buy.locator('option').evaluateAll((o) => (o as HTMLOptionElement[]).map((x) => x.value).filter(Boolean))
  await buy.selectOption(opts.includes(ids.buy) ? ids.buy : opts[0]!)
  await page.getByLabel('With this much each time').fill('200.50')
  await page.getByLabel('How often').selectOption('every')
  await page.getByLabel('Minutes between runs').fill('60')
  await page.getByLabel('Most in one month').fill('2000.50')
  await page.getByRole('radio', { name: /On its own/ }).check()
  await useQedSuggestions(page) // R17 G-FORMS: the most in one run and the end date are offered, never filled in
  await page.getByRole('button', { name: 'Review and sign' }).click()
  const box = page.getByRole('checkbox', { name: /^I accept:/ })
  const signBtn = page.getByRole('button', { name: 'Sign and put in force with your passkey' })
  await box.first().or(signBtn).first().waitFor({ timeout: 30_000 })
  if (await box.count()) { await box.first().check(); await page.getByRole('button', { name: 'Accept and continue to signing' }).click() }
  await signBtn.click()
  await page.waitForURL(/\/(?:instructions|holdings\/regular|save\/auto|pay\/repeat)\/prg_/)
  return new URL(page.url()).pathname
}

async function exactLimits(page: Page, sign$: string, id: string, buy: string): Promise<void> {
  const where = await sign(page, { buy })
  await page.goto(`${s.base}/instructions`)
  await page.getByRole('link', { name: /./ }).first().waitFor().catch(() => {})
  const row = page.locator('.bnd-text').first()
  await expect(row, 'the Bound row is drawn').toBeVisible({ timeout: 30_000 })
  const text = (await row.innerText()).replace(/ /g, ' ')
  note(`L-1 ${id}: Bound reads "${text}"`)
  const want = `of ${sign$}2,000.50`
  if (!text.includes(want)) fault(`L-1 ${id}: the Bound row reads "${text}", not "${want}"`)
  await go(page, where.replace(/^\/(?:holdings\/regular|save\/auto|pay\/repeat)\//, '/instructions/'), '.pr-ix-fig')
  const one = page.locator('.pr-ix-fig', { has: page.locator('.k', { hasText: /^One run$/ }) }).locator('.v')
  if (await one.count()) {
    const v = (await one.first().innerText()).replace(/ /g, ' ').trim()
    note(`L-1 ${id}: "One run" reads "${v}"`)
    if (v !== `${sign$}200.50`) fault(`L-1 ${id}: "One run" reads "${v}", not "${sign$}200.50"`)
    await shot(page, id === 'INR' ? 'L-1' : 'L-1-hkd', '.pr-ix-fig')
  } else fault(`L-1 ${id}: the instruction's page has no "One run" figure`)
}

test('a rupee household at 320 and 375 px: the safeguards and readiness figures fit, limits are exact, the ticket sentence reads in a few lines', async ({ page }) => {
  test.setTimeout(420_000)
  const handle = `v3inr${Date.now().toString(36)}`
  await signUp(page, handle, 'Asha Rao')
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  await expect.poll(() => s.query<{ n: number }>(`SELECT COUNT(*) n FROM quotes WHERE instrument_id = 'coindcx:BTCINR'`)[0]!.n, { timeout: 30_000 }).toBeGreaterThan(0)

  // ---- C-13b
  await go(page, '/safeguards', '.pr-sg-level-v')
  await checkFigures(page, '/safeguards', '.pr-sg-level-v', '.pr-sg-level')
  await shot(page, 'C-13b', '.pr-sg-levels')
  await go(page, '/readiness', '.pr-rd-t') // R17 H-CLEAR: the path to real money has no tiles; each step's name stays inside its panel
  await checkFigures(page, '/readiness', '.pr-rd-t', '.panel')

  // ---- L-2: the capacity sentence at 320 px
  await go(page, '/holdings?tab=trade', '#ticket')
  await page.getByLabel('What', { exact: true }).selectOption('amfi:120716')
  const cap: Locator = page.getByTestId('capacity')
  await expect(cap).toBeVisible({ timeout: 30_000 })
  for (const t of ['dark', 'light'] as const) {
    await theme(page, t); await narrow(page, 320)
    const m = await cap.evaluate((el) => {
      const lh = parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.5
      const row = el.closest('.tk-terms > div') as HTMLElement
      const dt = row.querySelector('dt')!.getBoundingClientRect(), b = el.getBoundingClientRect(), terms = (el.closest('.tk-terms') as HTMLElement).getBoundingClientRect()
      return { lines: Math.round(b.height / lh), text: (el.textContent ?? '').replace(/\s+/g, ' ').trim(), width: Math.round(b.width), terms: Math.round(terms.width), belowLabel: b.top >= dt.bottom - 1, clipped: el.scrollHeight > el.clientHeight + 1, sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth }
    })
    note(`L-2 ${t}: ${m.lines} lines, ${m.width} px of ${m.terms}, below the label ${m.belowLabel}: "${m.text}"`)
    if (m.lines > 10) fault(`L-2 ${t}: the capacity sentence takes ${m.lines} lines at 320 px (${m.width} px wide of the ticket's ${m.terms} px)`)
    if (!m.belowLabel) fault(`L-2 ${t}: the sentence is not below its label`)
    if (m.width < m.terms - 2) fault(`L-2 ${t}: the sentence is ${m.width} px wide, the ticket's terms ${m.terms} px`)
    if (m.clipped) fault(`L-2 ${t}: the sentence is clipped`)
    if (m.sideways > 0) fault(`L-2 ${t}: the page scrolls sideways by ${m.sideways} px`)
  }
  await shot(page, 'L-2', '.tk-terms')

  // ---- L-1 (rupee)
  await exactLimits(page, '₹', 'INR', 'coindcx:BTCINR')
  expect(found, found.join('\n')).toEqual([])
})
// L-1 in a Hong Kong dollar household: invest-regularly is rupee-only and a goal's limits are whole units, so no browser path gives
// that household a limit with minor units; src/ui/limits-exact.r17-fix-v3.test.ts covers HKD (and INR) with 5,000.50.
