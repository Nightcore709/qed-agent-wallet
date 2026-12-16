/**
 * R17 FIX-V2: the layout and wording faults the visual review of 12 Dec found at 320 and 375 px (docs/handoff/r17/briefs/
 * rounds-12dec-a.md, C-4 to C-13), each measured on the page where it was seen, in the household it was seen in. The stack is the
 * review's own: generated prices (presentation mode), the scripted Ask double, the China and Hong Kong calendar open.
 *
 * A rupee household:
 *   C-5   /workspace: the roles table's "Signs" row is as wide as its other rows (it was 64 px: "Signs" a letter a line)
 *   C-4   China and Hong Kong: no status that wraps is drawn as a pill ("Cannot buy: …" had an oval border through its words)
 *   C-6   Home's balance chart: no month's name is drawn over the axis or past the plot ("1 Apr" over "₹5.5 lakh")
 *   C-10  the hold button says "Hold to sign and put in force" on one line; the wallet's set-up button takes two lines at most
 *         (it took five); the Portfolio lab's figures stand apart ("−10.7%−4.9%")
 *   C-11  a row of the approval steps starts with a step's number, never a connector alone; Spend's floating strip shows the
 *         payee's whole name ("Ravi Ku…")
 *   C-13  Spend's "Settle up…" and "All activity" targets do not overlap; at 768 px Ask's hint fits its field
 * A Hong Kong dollar household:
 *   C-12  /judge follows an example rupee household: said once at the top, never "your bank" or "your blockchain wallet", and
 *         no step that asks for a wallet this household is not offered; Proof's link says "an example"
 *   C-13  Home's two actions have room inside their pills; the exchange's chosen currency fits its field
 * Each reading is attached to the test ("what was read") and printed. With QED_WRITE_EVIDENCE=1 one picture of each fixed state
 * is kept at 320 px in the dark theme under evidence/design/r17-visual-fixes/.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DEMO_EXAMPLE_NOTE } from '../../shared/judge.ts'
import { expect, type Locator, type Page, test } from '../support/test.ts'
import { useQedSuggestions, usualHow } from '../support/compose.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { APP, extraPort, startExtraStack } from '../support/stack.ts'
import { openHouseholdIn, fillHousehold } from '../support/household.ts'
import { evidenceDir } from '../support/evidence-dir.ts'

const PORT = Number(process.env.QED_FIX_V2_PORT ?? extraPort(136))
const OUT = evidenceDir(['design', 'r17-visual-fixes'])
let s: Awaited<ReturnType<typeof startExtraStack>>
test.describe.configure({ mode: 'serial' })
test.beforeAll(async () => {
  mkdirSync(OUT, { recursive: true })
  s = await startExtraStack(PORT, { QED_PRESENTATION: '1', QED_TEST_STACK: '1', QED_TEST_CNHK_CALENDAR_OPEN: '1', QED_AI_PROVIDER: 'scripted', QED_AI_SCRIPT: join(APP, 'browser', 'support', 'ask-script.json') }, { rail: true })
})
test.afterAll(async () => { await s?.stop() })
// what was read is kept whether the test passed or stopped part-way
test.afterEach(async ({}, info) => { await info.attach('what was read', { body: read.join('\n'), contentType: 'text/plain' }); console.log(read.join('\n')) })

const found: string[] = []
const read: string[] = []
const note = (line: string): void => { read.push(line) }
const fault = (line: string): void => { found.push(line); read.push(`FAULT ${line}`) }

const settle = async (page: Page): Promise<void> => {
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  await page.waitForTimeout(250)
}
async function narrow(page: Page, width: 320 | 375 | 768 = 320): Promise<void> {
  await page.setViewportSize({ width, height: width === 768 ? 1024 : width === 375 ? 667 : 568 })
  await settle(page)
}
async function theme(page: Page, t: 'dark' | 'light'): Promise<void> {
  await page.emulateMedia({ colorScheme: t, reducedMotion: 'reduce' })
  await page.evaluate((t) => { document.documentElement.dataset.theme = t; try { localStorage.setItem('qed-theme', t) } catch { /* private mode */ } }, t)
  await settle(page)
}
/** One picture of a fixed state: 320 px, dark (C-12's too: the fault was seen at 375 px light, and is words). */
async function shot(page: Page, id: string, target?: string): Promise<void> {
  await theme(page, 'dark')
  if (target) await page.locator(target).first().evaluate((el) => { const r = el.getBoundingClientRect(); window.scrollTo(0, window.scrollY + r.top - 90) })
  await settle(page)
  await page.screenshot({ path: join(OUT, `${id}-320-dark.png`), animations: 'disabled' })
}
/** For the person fixing: the same state at 1440 and 768 px in the light theme, kept only when QED_FIX_V2_LOOK names a folder. */
async function look(page: Page, name: string, target?: string): Promise<void> {
  const dir = process.env.QED_FIX_V2_LOOK
  if (!dir) return
  for (const [width, height] of [[1440, 900], [768, 1024]] as const) {
    await page.setViewportSize({ width, height })
    await settle(page)
    if (target) await page.locator(target).first().evaluate((el) => { const r = el.getBoundingClientRect(); window.scrollTo(0, window.scrollY + r.top - 200) })
    await settle(page)
    await page.screenshot({ path: join(dir, `${name}-${width}-light.png`), animations: 'disabled' })
  }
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

/** How many lines the words of an element take (its text nodes' own boxes; an icon beside them is not a line). */
const textLines = (at: Locator) => at.first().evaluate((el) => {
  const rects: DOMRect[] = []
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (!(n.textContent ?? '').trim()) continue
    const r = document.createRange(); r.selectNodeContents(n)
    rects.push(...[...r.getClientRects()].filter((x) => x.width > 1 && x.height > 1))
  }
  rects.sort((a, b) => a.top - b.top)
  let lines = 0, bottom = -Infinity
  for (const r of rects) { if (r.top >= bottom - 2) lines++; bottom = Math.max(bottom, r.bottom) }
  const all = rects.length ? { left: Math.min(...rects.map((r) => r.left)), right: Math.max(...rects.map((r) => r.right)) } : { left: 0, right: 0 }
  const box = el.getBoundingClientRect()
  return { lines, text: (el.textContent ?? '').replace(/\s+/g, ' ').trim(), roomLeft: Math.round(all.left - box.left), roomRight: Math.round(box.right - all.right), width: Math.round(box.width) }
})

test('a rupee household at 320 and 375 px: the roles table, the desk\'s refusals, the chart\'s months, the hold and set-up buttons, the lab\'s figures, the approval steps, Spend\'s strip and links, Ask\'s hint', async ({ page }) => {
  test.setTimeout(480_000)
  const handle = `v2inr${Date.now().toString(36)}`
  await signUp(page, handle, 'Asha Rao')
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
  const [u] = s.query<{ id: string }>('SELECT id FROM users WHERE handle = ?', handle)

  // two holdings, so that the Portfolio lab has strategies to compare (as browser/tests/lab.spec.ts does)
  await expect.poll(() => s.query<{ n: number }>(`SELECT COUNT(*) n FROM quotes WHERE instrument_id IN ('coindcx:BTCINR', 'coindcx:ETHINR')`)[0]!.n, { timeout: 30_000 }).toBeGreaterThan(1)
  for (const [id, rupees] of [['coindcx:BTCINR', '2000'], ['coindcx:ETHINR', '4000']] as const) {
    const before = s.query<{ n: number }>(`SELECT COUNT(*) n FROM actions WHERE user_id = ? AND kind = 'order' AND state = 'done'`, u!.id)[0]!.n
    await page.goto(`${s.base}/holdings?tab=trade`)
    await page.getByLabel('What', { exact: true }).selectOption(id)
    await page.getByLabel('With how much').fill(rupees)
    await usualHow(page)
    await page.getByRole('button', { name: 'See what this would do' }).click()
    await page.getByRole('dialog', { name: 'Approve this order' }).getByRole('button', { name: 'Approve and send with your passkey' }).click()
    await expect.poll(() => s.query<{ n: number }>(`SELECT COUNT(*) n FROM actions WHERE user_id = ? AND kind = 'order' AND state = 'done'`, u!.id)[0]!.n, { timeout: 30_000 }).toBe(before + 1)
  }

  // ---- C-5: /workspace, the roles table stacked: each "Signs" row is as wide as the row above it, on one line
  await go(page, '/workspace', 'table.wk-roles')
  for (const width of [320, 375] as const) {
    await narrow(page, width)
    const rows = await page.locator('table.wk-roles tbody tr').evaluateAll((trs) => trs.map((tr) => {
      const may = tr.querySelector('td:not(.c)')!.getBoundingClientRect(), signs = tr.querySelector('td.c')!.getBoundingClientRect()
      return { who: tr.querySelector('th')!.textContent, may: Math.round(may.width), signs: Math.round(signs.width), tall: Math.round(signs.height) }
    }))
    expect(rows.length, 'the roles table has its rows').toBeGreaterThan(3)
    for (const r of rows) {
      note(`C-5 ${width}: ${r.who}: "May do" ${r.may} px wide, "Signs" ${r.signs} px wide and ${r.tall} px tall`)
      if (Math.abs(r.signs - r.may) > 1 || r.tall > 40) fault(`C-5 at ${width} px: the "Signs" row of ${r.who} is ${r.signs} px wide and ${r.tall} px tall (the row above it is ${r.may} px wide)`)
    }
  }
  await narrow(page)
  await shot(page, 'C-5', 'table.wk-roles')
  await theme(page, 'light')

  // ---- C-4: China and Hong Kong: a status that takes more than one line is not a pill
  await go(page, '/holdings?market=china-hk', '.cnhk-row')
  for (const width of [320, 375] as const) {
    await narrow(page, width)
    const chips = await page.locator('.cnhk-chips > li').evaluateAll((lis) => lis.map((li) => {
      const cs = getComputedStyle(li), r = document.createRange(); r.selectNodeContents(li)
      const tops = [...new Set([...r.getClientRects()].filter((x) => x.width > 1).map((x) => Math.round(x.top)))]
      const row = li.closest('.cnhk-row')!.getBoundingClientRect(), box = li.getBoundingClientRect()
      return { text: (li.textContent ?? '').slice(0, 60), lines: tops.length, radius: parseFloat(cs.borderTopLeftRadius) || 0, ringed: parseFloat(cs.borderTopWidth) > 0 && parseFloat(cs.borderRightWidth) > 0, past: Math.round(box.right - row.right) }
    }))
    const refusals = chips.filter((c) => c.text.startsWith('Cannot buy:'))
    note(`C-4 ${width}: ${chips.length} statuses, ${refusals.length} "Cannot buy" sentences, ${chips.filter((c) => c.lines > 1).length} on more than one line`)
    expect(refusals.length, 'the desk shows a listing that cannot be bought (the mainland route is closed to every household)').toBeGreaterThan(0)
    for (const c of chips) {
      if (c.lines > 1 && c.ringed && c.radius > 20) fault(`C-4 at ${width} px: "${c.text}" wraps to ${c.lines} lines inside a pill (border radius ${c.radius} px)`)
      if (c.past > 0) fault(`C-4 at ${width} px: "${c.text}" runs ${c.past} px past its row`)
    }
    for (const c of refusals) if (c.ringed) fault(`C-4 at ${width} px: the sentence "${c.text}" is drawn inside a border all round, as a pill`)
  }
  await look(page, 'cnhk', '.cnhk-chips li:has-text("Cannot buy")')
  await narrow(page)
  await shot(page, 'C-4', '.cnhk-chips li:has-text("Cannot buy")')
  await theme(page, 'light')

  // ---- C-6: Home's chart: at each range, no month's name over an axis label, none past the plot
  await go(page, '/', '.hz-svg')
  for (const width of [320, 375] as const) {
    await narrow(page, width)
    for (const range of await page.locator('.hz-tools .seg').first().getByRole('button').all()) {
      await range.click()
      await settle(page)
      const r = await page.locator('.hz-frame').first().evaluate((frame) => {
        const box = (e: Element) => { const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, text: (e.textContent ?? '').trim() } }
        const plot = box(frame.querySelector('.hz-plot')!)
        const months = [...frame.querySelectorAll('.hz-month-text')].map(box), today = [...frame.querySelectorAll('.hz-today')].map(box)
        const axis = [...frame.querySelectorAll('.hz-axis span')].map(box)
        const hit = (a: { l: number; r: number; t: number; b: number }, b: { l: number; r: number; t: number; b: number }) => Math.min(a.r, b.r) - Math.max(a.l, b.l) > 0.5 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 0.5
        const bad: string[] = []
        for (const m of months) {
          if (m.r > plot.r + 0.5) bad.push(`"${m.text}" runs ${Math.round(m.r - plot.r)} px past the plot`)
          for (const a of axis) if (hit(m, a)) bad.push(`"${m.text}" is drawn over the axis label "${a.text}"`)
          for (const o of [...months, ...today]) if (o !== m && hit(m, o) && o.l <= m.l) bad.push(`"${m.text}" is drawn over "${o.text}"`)
        }
        return { months: months.map((m) => m.text), lines: frame.querySelectorAll('.hz-month').length, bad }
      })
      const name = (await range.innerText()).trim()
      note(`C-6 ${width}, ${name}: ${r.lines} month lines, named ${r.months.join(', ') || 'none'}${r.bad.length ? `; ${r.bad.join('; ')}` : ''}`)
      for (const b of r.bad) fault(`C-6 at ${width} px, ${name}: ${b}`)
    }
  }
  await look(page, 'home-chart', '.hz-frame')
  await narrow(page)
  await page.locator('.hz-tools .seg').first().getByRole('button').last().click()
  await shot(page, 'C-6', '.hz-frame')
  await theme(page, 'light')

  // ---- C-10 and C-11: the goal's signing sheet: the hold on one line, and each row of the steps starting with a number
  const today = new Date(Date.now() + 19_800_000)
  const by = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 5, 0)).toISOString().slice(0, 10)
  await page.setViewportSize({ width: 1280, height: 860 })
  await go(page, '/save/auto/new?kind=goal', 'form')
  await page.getByLabel('What it is for').fill('Holiday in March')
  await page.getByLabel('How much').fill('50000.50')
  await page.getByLabel('By', { exact: true }).fill(by)
  await useQedSuggestions(page) // R17 G-FORMS: the day to set money aside is QED's suggestion, used as a person would
  await page.getByRole('button', { name: 'Review and sign' }).click()
  const sheet = page.getByRole('dialog', { name: 'Sign this instruction' })
  await expect(sheet.locator('button.hold')).toBeVisible({ timeout: 30_000 })
  for (const width of [320, 375] as const) {
    await narrow(page, width)
    const hold = await textLines(sheet.locator('button.hold .hold-label'))
    note(`C-10 ${width}: "${hold.text}" on ${hold.lines} line(s) in a ${hold.width} px label`)
    if (hold.lines !== 1) fault(`C-10 at ${width} px: the hold button's "${hold.text}" takes ${hold.lines} lines`)
    const steps = await sheet.locator('ol.phases > li').evaluateAll((lis) => lis.map((li, k) => {
      const box = li.getBoundingClientRect(), n = li.querySelector('i')!.getBoundingClientRect()
      const prev = k ? lis[k - 1]!.getBoundingClientRect() : null
      return { text: (li.textContent ?? '').trim(), first: !prev || box.top > prev.bottom - 4, lead: Math.round(n.left - box.left) }
    }))
    note(`C-11 ${width}: the steps in ${steps.filter((x) => x.first).length} row(s): ${steps.map((x) => `${x.first ? '| ' : ''}${x.text} (number ${x.lead} px in)`).join(' ')}`)
    for (const st of steps) if (st.first && st.lead > 1) fault(`C-11 at ${width} px: the row that starts with "${st.text}" starts ${st.lead} px in, behind a connector`)
  }
  await narrow(page)
  await theme(page, 'dark')
  await page.screenshot({ path: join(OUT, 'C-10-320-dark.png'), animations: 'disabled' })
  await theme(page, 'light')
  await look(page, 'sheet')
  await sheet.getByRole('button', { name: 'Not now' }).click()
  await expect(sheet).toHaveCount(0)

  // ---- C-10: the wallet's set-up: its button takes two lines at most
  await page.setViewportSize({ width: 1280, height: 860 })
  await go(page, '/vault', '.vt-step-act')
  const setUp = '.vt-step-act button.btn.lg'
  await expect(page.locator(setUp).first()).toContainText('Confirm with your passkey')
  for (const width of [320, 375] as const) {
    await narrow(page, width)
    const b = await textLines(page.locator(setUp))
    note(`C-10 ${width}: the wallet's "${b.text}" on ${b.lines} line(s), button ${b.width} px wide`)
    if (b.lines > 2) fault(`C-10 at ${width} px: the wallet's "${b.text}" takes ${b.lines} lines`)
    const past = await page.locator('.vt-step-act').first().evaluate((el) => { const a = el.getBoundingClientRect(), p = el.closest('.vt-step')!.getBoundingClientRect(); return { left: Math.round(p.left - a.left), right: Math.round(a.right - p.right) } })
    if (past.left > 0 || past.right > 0) fault(`C-10 at ${width} px: the wallet step's action runs ${Math.max(past.left, past.right)} px outside its step`)
  }
  if (process.env.QED_FIX_V2_LOOK) { await narrow(page); await page.locator(setUp).first().scrollIntoViewIfNeeded(); await theme(page, 'dark'); await page.screenshot({ path: join(process.env.QED_FIX_V2_LOOK, 'vault-320-dark.png'), fullPage: true }); await theme(page, 'light') }

  // ---- C-10: the Portfolio lab: figures side by side stand at least 8 px apart
  await page.setViewportSize({ width: 1280, height: 860 })
  await go(page, '/holdings/lab', 'li.lb-card .lb-card-f')
  for (const width of [320, 375] as const) {
    await narrow(page, width)
    const gaps = await page.locator('li.lb-card .lb-card-f').evaluateAll((dls) => dls.flatMap((dl) => {
      const figs = [...dl.querySelectorAll('dd')].map((dd) => { const r = document.createRange(); r.selectNodeContents(dd); const b = r.getBoundingClientRect(); return { text: (dd.textContent ?? '').trim(), l: b.left, r: b.right, t: b.top, b: b.bottom } })
      const out: { a: string; b: string; gap: number }[] = []
      for (const a of figs) for (const b of figs) if (a !== b && a.l < b.l && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 2) { const between = figs.some((c) => c !== a && c !== b && c.l > a.l && c.l < b.l && Math.min(a.b, c.b) - Math.max(a.t, c.t) > 2); if (!between) out.push({ a: a.text, b: b.text, gap: Math.round(b.l - a.r) }) }
      return out
    }))
    const least = gaps.length ? gaps.reduce((m, g) => (g.gap < m.gap ? g : m)) : null
    note(`C-10 ${width}: the lab's figures: ${gaps.length} side by side, the closest pair ${least ? `"${least.a}" and "${least.b}", ${least.gap} px apart` : 'none'}`)
    expect(gaps.length, 'the lab draws figures side by side').toBeGreaterThan(0)
    for (const g of gaps) if (g.gap < 8) fault(`C-10 at ${width} px: the lab's figures "${g.a}" and "${g.b}" are ${g.gap} px apart`)
  }
  if (process.env.QED_FIX_V2_LOOK) { await narrow(page); await theme(page, 'dark'); await page.locator('li.lb-card .lb-card-f').first().evaluate((el) => { const r = el.getBoundingClientRect(); window.scrollTo(0, window.scrollY + r.top - 300) }); await page.screenshot({ path: join(process.env.QED_FIX_V2_LOOK, 'lab-320-dark.png') }); await theme(page, 'light') }

  // ---- C-11 and C-13: Spend: the strip's payee whole; "Settle up…" and "All activity" apart
  await page.setViewportSize({ width: 1280, height: 860 })
  await go(page, '/pay', '#pay-review')
  const open = page.getByRole('button', { name: 'Add a payee', exact: true }), field = page.getByLabel('Name', { exact: true })
  await expect(open.or(field).first()).toBeVisible()
  if (await open.isVisible()) await open.click()
  await page.getByLabel('Name', { exact: true }).fill('Ravi Kumar')
  await page.getByLabel('Payment address').fill('ravi.kumar@upi')
  await page.locator('form.pay-add-form').getByLabel('Kind', { exact: true }).selectOption('family') // R17 G-FORMS2: a payee's kind is the person's to choose
  await page.getByRole('button', { name: 'Add this payee', exact: true }).click()
  const asks = page.getByLabel('I checked this address with the payee myself, not from a message or a call')
  const added = page.getByRole('radiogroup', { name: 'To' }).getByRole('radio', { name: /\(ravi\.kumar@upi\)$/ })
  await expect(added.or(asks).first()).toBeVisible()
  if (await asks.isVisible()) { await asks.check(); await page.getByRole('button', { name: /^Add it (anyway|with the name I gave)$/ }).click() }
  await expect(added).toBeChecked()
  await page.getByLabel('How much').fill('500')
  for (const width of [320, 375] as const) {
    await narrow(page, width)
    await page.evaluate(() => window.scrollTo(0, 0))
    await expect(page.locator('.pay-strip[data-away="true"] > a')).toBeVisible()
    await settle(page)
    const who = await page.locator('.pay-strip-who b').evaluate((b) => {
      const strip = b.closest('a')!.getBoundingClientRect(), box = b.getBoundingClientRect()
      return { text: b.textContent ?? '', cutAcross: b.scrollWidth - b.clientWidth, cutDown: b.scrollHeight - b.clientHeight, nowrap: getComputedStyle(b).whiteSpace === 'nowrap', inside: box.left >= strip.left && box.right <= strip.right + 0.5, past: Math.round(strip.right - document.documentElement.clientWidth) }
    })
    note(`C-11 ${width}: the strip's payee "${who.text}": cut across ${who.cutAcross} px, cut down ${who.cutDown} px${who.nowrap ? ', on one line only' : ''}`)
    if (who.text !== 'Ravi Kumar') fault(`C-11 at ${width} px: the strip names "${who.text}", not the payee`)
    if (who.cutAcross > 1 || who.cutDown > 1) fault(`C-11 at ${width} px: the strip cuts the payee's name "${who.text}" (${who.cutAcross} px across, ${who.cutDown} px down)`)
    if (!who.inside || who.past > 0) fault(`C-11 at ${width} px: the strip's payee is drawn outside the strip`)
    const links = await page.locator('.pay-all-links a').evaluateAll((as) => as.map((a) => { const b = a.getBoundingClientRect(); return { text: (a.textContent ?? '').trim(), l: b.left, r: b.right, t: b.top, b: b.bottom } }))
    expect(links.length, 'Spend links to Settle up and to All activity').toBe(2)
    const [a, b] = links as [typeof links[number], typeof links[number]]
    const ix = Math.round(Math.min(a.r, b.r) - Math.max(a.l, b.l)), iy = Math.round(Math.min(a.b, b.b) - Math.max(a.t, b.t))
    note(`C-13 ${width}: "${a.text}" and "${b.text}": ${ix > 0 && iy > 0 ? `overlap ${ix} by ${iy} px` : 'apart'}; heights ${Math.round(a.b - a.t)} and ${Math.round(b.b - b.t)} px`)
    if (ix > 0 && iy > 0) fault(`C-13 at ${width} px: the targets of "${a.text}" and "${b.text}" overlap by ${ix} by ${iy} px`)
  }
  await narrow(page)
  await page.evaluate(() => window.scrollTo(0, 0))
  await theme(page, 'dark')
  await expect(page.locator('.pay-strip[data-away="true"] > a')).toBeVisible()
  await page.screenshot({ path: join(OUT, 'C-11-320-dark.png'), animations: 'disabled' })
  await theme(page, 'light')

  // ---- C-13: at 768 px Ask's hint fits its field
  await narrow(page, 768)
  await go(page, '/', '.topbar #ask-q')
  await narrow(page, 768)
  const hint = await page.locator('.topbar #ask-q').evaluate((el) => {
    const input = el as HTMLInputElement, cs = getComputedStyle(input)
    const ctx = document.createElement('canvas').getContext('2d')!
    ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
    return { text: input.placeholder, needs: Math.ceil(ctx.measureText(input.placeholder).width), room: Math.floor(input.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)) }
  })
  note(`C-13 768: Ask's hint "${hint.text}" needs ${hint.needs} px and has ${hint.room}`)
  if (hint.needs > hint.room) fault(`C-13 at 768 px: Ask's hint "${hint.text}" needs ${hint.needs} px and has ${hint.room}`)
  await page.setViewportSize({ width: 1440, height: 900 })
  await settle(page)
  await expect(page.locator('.topbar #ask-q'), 'a wide field keeps the whole hint').toHaveAttribute('placeholder', 'Ask QED to pay, explain, plan or change something')

  // ---- C-12, the other half: a rupee household reads the demonstration and the wallet's steps as before
  await go(page, '/judge', '.jg-demo-lead')
  const own = await page.locator('main').first().innerText()
  expect(own, 'a rupee household is not told the page is an example').not.toContain(DEMO_EXAMPLE_NOTE)
  expect(own).toMatch(/now in your bank/)
  expect(own).toMatch(/One decision for your blockchain wallet/)
  await expect(page.locator('ol.jg-flow'), 'the demonstration and the wallet\'s own six steps').toHaveCount(2)
  await go(page, '/evidence', 'main')
  await expect(page.getByRole('link', { name: 'Follow one decision, end to end' })).toBeVisible()

  expect(found).toEqual([])
})

test('a Hong Kong dollar household: the walk-through is an example\'s and says so once; Home\'s two actions and the exchange\'s currency fit at 320 px', async ({ page }) => {
  test.setTimeout(300_000)
  found.length = 0; read.length = 0
  const handle = `v2hkd${Date.now().toString(36)}`
  await signUp(page, handle, 'Mei Lin Wong')
  await openHouseholdIn(page, 'HKD', (sql, ...p) => s.query<{ profile_json: string | null }>(sql, ...p), handle)

  // ---- C-12: /judge
  await go(page, '/judge', '.jg-demo-lead')
  for (const width of [375, 320] as const) {
    await narrow(page, width)
    const main = page.locator('main').first()
    const seen = await main.innerText()
    const times = seen.split(DEMO_EXAMPLE_NOTE).length - 1
    note(`C-12 ${width}: the example is named ${times} time(s); the page begins "${seen.replace(/\s+/g, ' ').slice(0, 160)}"`)
    if (times !== 1) fault(`C-12 at ${width} px: "${DEMO_EXAMPLE_NOTE}" is said ${times} times, not once`)
    const top = await page.evaluate((text) => { const el = [...document.querySelectorAll('main .note')].find((n) => (n.textContent ?? '').includes(text)); const demo = document.querySelector('.jg-demo'); return el && demo ? el.getBoundingClientRect().bottom <= demo.getBoundingClientRect().top + 1 : false }, DEMO_EXAMPLE_NOTE)
    if (!top) fault(`C-12 at ${width} px: the sentence that names the example is not above the demonstration`)
    for (const m of seen.match(/[^.\n]*\byour (bank|blockchain wallet|wallet|vault|books|worst case|passkey|minimum|floor|mandate)\b[^.\n]*/gi) ?? []) fault(`C-12 at ${width} px: the page says "${m.trim().slice(0, 140)}"`)
    for (const m of seen.match(/[^.\n]*\b(Set up the blockchain wallet|Set up your wallet|Accept your wallet)\b[^.\n]*/g) ?? []) fault(`C-12 at ${width} px: the page offers "${m.trim().slice(0, 100)}", which this household is not offered`)
    // every word of the demonstration, folded parts too: nothing outside quotation marks says "you" or "your" (a screen's own label, quoted, stays)
    const demo = (await page.locator('.jg-demo-wrap').evaluate((el) => el.textContent ?? '')).replace(/“[^”]*”/g, ' ').replace(/"[^"]*"/g, ' ')
    for (const m of demo.match(/.{0,50}\b(you|your|yours)\b.{0,50}/gi) ?? []) fault(`C-12 at ${width} px: the demonstration says "${m.trim()}"`)
    if (!/now in the household's bank/.test(seen)) fault(`C-12 at ${width} px: the demonstration's first sentence does not say "the household's bank"`)
    if (!/₹1,08,000/.test(seen)) fault(`C-12 at ${width} px: the example's rupee figures are gone (₹1,08,000 is not on the page)`)
  }
  const flows = await page.locator('ol.jg-flow').evaluateAll((ols) => ols.map((ol) => ol.children.length))
  note(`C-12: the page's step lists: ${flows.join(' and ')} steps`)
  if (flows.length !== 1 || flows[0] !== 6) fault(`C-12: the page draws ${flows.length} step lists (${flows.join(' and ')} steps), not the demonstration's six alone`)
  await expect(page.getByRole('heading', { name: 'How QED decides' })).toBeVisible()
  await look(page, 'judge-hkd')
  await narrow(page)
  await shot(page, 'C-12', 'main .note')
  await theme(page, 'light')

  // Proof's link to it, and Earn's "Find work" (demo jobs in test rupees): read for the same wording
  await page.setViewportSize({ width: 375, height: 667 })
  await go(page, '/evidence', 'main')
  const follow = await page.getByRole('link', { name: /^Follow .* decision, end to end$/ }).allInnerTexts()
  note(`C-12: Proof's link reads ${follow.map((t) => `"${t.trim()}"`).join(', ') || 'nothing'}`)
  if (follow.length !== 1 || follow[0]!.trim() !== 'Follow an example decision, end to end') fault(`C-12: Proof's link to the walk-through reads ${follow.map((t) => `"${t.trim()}"`).join(', ') || 'nothing'}`)
  const proof = await page.locator('main').first().innerText()
  if (/blockchain wallet/i.test(proof.split('Historical')[0] ?? proof)) note(`C-12: Proof still names the blockchain wallet above its historical record: "${(/[^.\n]*blockchain wallet[^.\n]*/i.exec(proof) ?? [''])[0].trim().slice(0, 140)}"`)
  await go(page, '/earn#find', 'main')
  await settle(page)
  // the directory's own section: the page's summary above it speaks of this household's own bank, which is its own
  await expect(page.locator('section.er-dir')).toBeVisible()
  const earn = await page.locator('section.er-dir').innerText()
  const yours = earn.match(/[^.\n]*\b(your|my) (bank|blockchain wallet|wallet|money|rupees|tINR|budget|price)\b[^.\n]*/gi) ?? []
  note(`C-12: Earn, Find work, for this household: ${/tINR/.test(earn) ? 'shows test tINR jobs' : 'shows no tINR job'}; sentences calling the example's money the reader's: ${yours.length ? yours.map((y) => `"${y.trim().slice(0, 120)}"`).join('; ') : 'none'}`)
  for (const y of yours) fault(`C-12: Earn's Find work says "${y.trim().slice(0, 140)}" to a Hong Kong dollar household`)

  // ---- C-13: Home's two actions have room in their pills
  await go(page, '/', '.hm-acts')
  for (const width of [320, 375] as const) {
    await narrow(page, width)
    const n = await page.locator('.hm-acts a.btn').count()
    expect(n, 'a household with no investing desk has two actions on Home').toBe(2)
    for (let k = 0; k < n; k++) {
      const b = await textLines(page.locator('.hm-acts a.btn').nth(k))
      note(`C-13 ${width}: Home's "${b.text}": ${b.lines} line(s), ${b.roomLeft} px before its words and ${b.roomRight} px after, in a ${b.width} px pill`)
      if (b.lines !== 1 || b.roomRight < 8 || b.roomLeft < 8) fault(`C-13 at ${width} px: Home's "${b.text}" has ${b.roomLeft} px before and ${b.roomRight} px after its words in its pill (${b.lines} line(s))`)
    }
  }
  await narrow(page)
  await shot(page, 'C-13', '.hm-acts')
  await theme(page, 'light')

  // ---- C-13: the exchange's chosen currency fits its field
  await go(page, '/accounts', 'main')
  await page.getByRole('button', { name: 'Change money between currencies' }).click()
  await expect(page.locator('section.fx-desk select').first()).toBeVisible()
  for (const width of [320, 375] as const) {
    await narrow(page, width)
    const selects = await page.locator('section.fx-desk select').evaluateAll((els) => els.map((el) => {
      const sel = el as HTMLSelectElement, cs = getComputedStyle(sel)
      const ctx = document.createElement('canvas').getContext('2d')!
      ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
      ctx.letterSpacing = cs.letterSpacing === 'normal' ? '0px' : cs.letterSpacing
      const text = sel.selectedOptions[0]?.textContent ?? ''
      return { label: sel.labels?.[0]?.textContent ?? '', text, needs: Math.ceil(ctx.measureText(text).width), room: Math.floor(sel.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)) }
    }))
    for (const x of selects) {
      note(`C-13 ${width}: the exchange's "${x.label}" shows "${x.text}": needs ${x.needs} px, has ${x.room}`)
      if (x.needs > x.room) fault(`C-13 at ${width} px: the exchange's "${x.label}" cuts "${x.text}" (needs ${x.needs} px, has ${x.room})`)
    }
  }
  if (process.env.QED_FIX_V2_LOOK) { await narrow(page); await theme(page, 'dark'); await page.locator('section.fx-desk').scrollIntoViewIfNeeded(); await page.screenshot({ path: join(process.env.QED_FIX_V2_LOOK, 'fx-320-dark.png') }); await theme(page, 'light') }

  // ---- C-13, read only (their styles are in protect.css, another lane's file this round): Safeguards' figure and Readiness's tile
  await go(page, '/safeguards', '.pr-sg-level-v')
  await narrow(page)
  const sg = await page.locator('.pr-sg-level-v').evaluateAll((els) => els.map((el) => { const r = document.createRange(); r.selectNodeContents(el); const t = r.getBoundingClientRect(), lv = el.closest('.pr-sg-level') ?? el.parentElement!, p = lv.getBoundingClientRect(), cs = getComputedStyle(lv); return { text: (el.textContent ?? '').trim(), past: Math.round(t.right - (p.right - parseFloat(cs.paddingRight))) } }))
  for (const x of sg) note(`C-13 320 (read only): Safeguards' "${x.text}" ends ${x.past} px ${x.past > 0 ? 'past' : 'inside'} its panel's padding edge`)
  // R17 H-CLEAR: the path to real money (/readiness) has no tiles any more; r17-visual-fixes-v3.spec.ts reads its panels at 320 and 375 px

  expect(found).toEqual([])
})
