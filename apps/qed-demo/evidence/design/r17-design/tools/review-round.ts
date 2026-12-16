// R17 design lane: the pictures of the review round (the lead's MUST FIX items 1 to 7 and the minor ones), on the lane's OWN seeded
// stack, in one browser run. Nothing is signed: a sheet is opened with "Review and sign" and closed with Escape, which withdraws the
// request (UX only; the server is what refuses or accepts a signature). Each picture is listed in round.jsonl with what it shows.
//
//   QED_WALK_BASE=… QED_DEMO_ACCOUNTS=… node evidence/design/r17-design/tools/review-round.ts <out dir> [only,…]
import { appendFileSync, mkdirSync } from 'node:fs'
import { chromium, type Page } from '@playwright/test'
const { enter } = await import('../../../../browser/support/r15.ts')
const [out, onlyArg = ''] = process.argv.slice(2)
if (!out) { console.error('usage: review-round.ts <out dir> [only,…]'); process.exit(2) }
mkdirSync(out, { recursive: true })
const only = onlyArg.split(',').filter(Boolean)
const b = await chromium.launch({ channel: 'chrome' })
const log = (o: Record<string, unknown>): void => { appendFileSync(`${out}/round.jsonl`, `${JSON.stringify(o)}\n`); console.log(JSON.stringify(o).slice(0, 260)) }
type Theme = 'light' | 'dark'

async function session(account: string, width: number, theme: Theme): Promise<{ page: Page; close: () => Promise<void> }> {
  const e = await enter(b as never, account, { width, height: width < 600 ? 844 : 900, theme: 'system' })
  const page = e.page as unknown as Page
  await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
  return { page, close: () => e.context.close() }
}
async function go(p: Page, route: string): Promise<void> { await p.goto(route); await p.waitForLoadState('networkidle').catch(() => undefined); await p.waitForTimeout(1000) }
async function view(p: Page, width: number, theme: Theme): Promise<void> { await p.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' }); await p.setViewportSize({ width, height: width < 600 ? 844 : 900 }); await p.waitForTimeout(450) }
// the pinned bars are hidden for a picture of a part only, so they do not lie over it (a constructed sheet: the page's CSP refuses a <style>)
async function bars(p: Page, hidden: boolean): Promise<void> {
  await p.evaluate((h) => { const w = window as unknown as { __qedBars?: CSSStyleSheet }; if (!w.__qedBars) { w.__qedBars = new CSSStyleSheet(); document.adoptedStyleSheets = [...document.adoptedStyleSheets, w.__qedBars] } w.__qedBars.replaceSync(h ? '.topbar,.dock,.app::before,.app::after{visibility:hidden!important}' : '') }, hidden)
}
async function part(p: Page, sel: string, file: string, what: string): Promise<void> {
  try {
    await bars(p, true)
    const el = p.locator(sel).first(); await el.waitFor({ timeout: 15_000 }); await el.scrollIntoViewIfNeeded(); await p.waitForTimeout(250)
    await el.screenshot({ path: `${out}/${file}` })
    const text = await el.evaluate((n) => ((n as HTMLElement).innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 400))
    log({ file, what, sel, text })
  } catch (x) { log({ file, what, sel, error: (x as Error).message.slice(0, 200) }) } finally { await bars(p, false).catch(() => undefined) }
}
const want = (k: string): boolean => !only.length || only.includes(k)

// ---- items 1, 2 and the minor tab order: the sheet, with the words outside the signed box and the bound exact
const bills = async (p: Page): Promise<void> => { await p.locator('.pr-cw-payees input[type=checkbox]').first().check(); const c = p.getByLabel('Never pay a single bill above'); await c.fill('251.37'); await c.press('Tab') }
const invest = async (p: Page): Promise<void> => { const a = p.getByLabel('With this much each time'); await a.fill('2500.50'); await a.press('Tab') }
const sheets: { key: string; account: string; name: string; route: string; fill: (p: Page) => Promise<void>; shots: [number, Theme, 'top' | 'end'][] }[] = [
  { key: 'sheet-invest', account: 'returning', name: 'invest', route: '/holdings/regular/new', fill: invest, shots: [[1440, 'dark', 'top']] },
  { key: 'sheet-bills', account: 'returning', name: 'bills', route: '/pay/repeat/new', fill: bills, shots: [[375, 'light', 'top'], [375, 'light', 'end']] },
  { key: 'sheet-dollar', account: 'dollar', name: 'bills', route: '/pay/repeat/new', fill: bills, shots: [[1440, 'dark', 'top'], [320, 'light', 'end']] },
]
for (const s of sheets) {
  if (!want(s.key)) continue
  const { page, close } = await session(s.account, 1440, 'dark')
  try {
    await go(page, s.route); await s.fill(page); await page.waitForTimeout(2500)
    await part(page, 'aside.cw-live', `${s.account}-${s.name}-side-1440-dark.png`, 'the composer beside the steps: the limits exact, what signing means in plain words, in view')
    for (const c of await page.locator('.pr-cw-accepts input[type=checkbox]').all()) await c.check()
    const btn = page.getByRole('button', { name: /Review and sign|Accept and continue to signing/ })
    if (!(await btn.isEnabled().catch(() => false))) { log({ key: s.key, error: 'Review and sign is not enabled' }); continue }
    await btn.click()
    const dlg = page.locator('dialog.sheet[open]'); await dlg.waitFor({ timeout: 20_000 }); await page.waitForTimeout(1200)
    const parts = await dlg.evaluate((d) => {
      const t = (sel: string): string | null => (d.querySelector(sel) as HTMLElement | null)?.innerText.replace(/\s+/g, ' ').trim() ?? null
      return { banner: t('.signing strong'), reading: t('[data-testid="doc-reading"]'), readingInsideDocument: !!d.querySelector('article.idoc [data-testid="doc-reading"], article.idoc .doc-words'), bound: t('.doc-bound'), limits: [...d.querySelectorAll('.doc-terms li')].slice(0, 3).map((e) => (e as HTMLElement).innerText) }
    })
    for (const [w, theme, where] of s.shots) {
      await view(page, w, theme)
      await page.locator('dialog.sheet[open] .sheet-body').evaluate((e, end) => { e.scrollTop = end ? e.scrollHeight : 0 }, where === 'end').catch(() => undefined)
      await page.waitForTimeout(250)
      await page.screenshot({ path: `${out}/${s.account}-${s.name}-sheet-${w}-${theme}-${where}.png` })
    }
    // the footer's order in the document against where each control is seen, on a phone
    await view(page, 375, 'light')
    const footer = await page.evaluate(() => [...document.querySelectorAll('dialog.sheet[open] .sheet-foot :is(button, a[href])')].map((e) => { const r = e.getBoundingClientRect(); return { text: (e as HTMLElement).innerText.replace(/\s+/g, ' ').trim().slice(0, 48), top: Math.round(r.top), left: Math.round(r.left) } }))
    const seen = [...footer].sort((a, c) => a.top - c.top || a.left - c.left).map((f) => f.text)
    log({ key: s.key, parts, footerDomOrder: footer.map((f) => f.text), footerSeenOrder: seen, sameOrder: JSON.stringify(seen) === JSON.stringify(footer.map((f) => f.text)) })
    await page.keyboard.press('Escape'); await page.waitForTimeout(1200)
  } catch (x) { log({ key: s.key, error: (x as Error).message.slice(0, 300) }) }
  await close()
}

// ---- item 3: a pound household's bills cap starts empty; item 4: a withdrawal plan's plain words in view
if (want('pound-bills')) {
  const { page, close } = await session('pound', 320, 'light')
  await go(page, '/pay/repeat/new'); await page.waitForTimeout(800)
  await part(page, '[aria-labelledby="does-h"]', 'pound-bills-cap-320-light.png', 'the cap starts empty for a pound household (was £5,000)')
  const cap = await page.getByLabel('Never pay a single bill above').inputValue().catch(() => 'not found')
  log({ key: 'pound-bills', capValue: cap })
  await close()
}
if (want('swp')) {
  const { page, close } = await session('returning', 1440, 'dark')
  await go(page, '/holdings/regular/new?kind=swp'); await page.waitForTimeout(2500)
  await part(page, 'aside.cw-live', 'returning-swp-side-1440-dark.png', 'a withdrawal plan: every plain-words consequence beside the button, not folded')
  await view(page, 375, 'light')
  await part(page, '[data-testid="cw-plain"]', 'returning-swp-plain-375-light.png', 'the same, on a phone')
  await close()
}

// ---- item 5: one name for the money mode
if (want('mode')) {
  const { page, close } = await session('returning', 320, 'light')
  await go(page, '/vault')
  await part(page, '.vt-head', 'returning-vault-head-320-light.png', 'the wallet heading in the server\'s words for the mode')
  await bars(page, false); await page.evaluate(() => window.scrollTo(0, 0)); await page.waitForTimeout(300)
  await page.screenshot({ path: `${out}/returning-top-320-light.png` }); log({ file: 'returning-top-320-light.png', what: 'chip and banner: one name' })
  await view(page, 1440, 'dark'); await go(page, '/safeguards')
  await page.locator('summary:has-text("How what is kept is worked out")').first().click({ timeout: 5000 }).catch(() => undefined); await page.waitForTimeout(600)
  await part(page, 'dl[aria-label="What is free, as a subtraction"]', 'returning-safeguards-free-1440-dark.png', 'In your bank: the mode in the server\'s words')
  await close()
}

// ---- item 6: 320 px
if (want('narrow')) {
  const d = await session('dollar', 320, 'light')
  await go(d.page, '/')
  await part(d.page, '.hm-figs', 'dollar-home-figures-320-light.png', 'net worth on one line with its code')
  await part(d.page, '.hz-frame', 'dollar-home-chart-320-light.png', 'the chart\'s axis: the code once, on the top tick')
  await view(d.page, 320, 'dark'); await go(d.page, '/')
  await part(d.page, '.hm-figs', 'dollar-home-figures-320-dark.png', 'the same, dark')
  await d.close()
  const r = await session('returning', 320, 'dark')
  await go(r.page, '/holdings?tab=trade')
  await part(r.page, '.gr-orders', 'returning-orders-320-dark.png', 'an order\'s state on its own line under its figure')
  await view(r.page, 1440, 'dark'); await go(r.page, '/')
  await part(r.page, '.hz-frame', 'returning-home-chart-1440-dark.png', 'a rupee household\'s axis: the symbol on every tick, at the column\'s outer edge')
  await r.close()
}

// ---- item 7: Grow's empty state for pounds
if (want('grow-pound')) {
  const { page, close } = await session('pound', 375, 'light')
  await go(page, '/holdings')
  await part(page, '.empty-state:has(.es-title:text-is("You hold no investments yet"))', 'pound-grow-empty-375-light.png', 'a next step open to pounds, not the desk')
  const links = await page.evaluate(() => [...document.querySelectorAll('a[href*="china-hk"]')].map((a) => (a as HTMLAnchorElement).innerText.trim()))
  log({ key: 'grow-pound', deskLinksOnPage: links })
  await go(page, '/holdings?tab=research')
  const research = await page.evaluate(() => [...document.querySelectorAll('a[href*="china-hk"]')].map((a) => (a as HTMLAnchorElement).innerText.trim()))
  log({ key: 'grow-pound-research', deskLinksOnPage: research })
  await close()
}

// ---- minor: the How choice at 375, Security's disclosures
if (want('minor')) {
  const { page, close } = await session('dollar', 375, 'light')
  await go(page, '/holdings?tab=trade#ticket')
  await part(page, '.field:has(> label:text-is("How"))', 'dollar-how-375-light.png', 'the How choice whole on a phone, what each way does under it')
  await go(page, '/security')
  await part(page, 'details.how', 'dollar-security-how-375-light.png', 'a fold drawn as one: chevron, 44 px')
  await close()
}
// ---- the lead's decision D-b: India's charges only where the Indian markets are open; a band left odd closes with its last card across
if (want('db')) {
  const shots: [string, string, string, number, Theme][] = [
    ['returning', 'section.pr-sg-row:has(#terms-h)', 'db-rupee-rates-1440-dark.png', 1440, 'dark'],
    ['returning', 'section.pr-sg-row:has(#terms-h)', 'db-rupee-rates-375-light.png', 375, 'light'],
    ['dollar', 'section.panel.pr-sg-band:has(#src-h)', 'db-dollar-depends-1440-dark.png', 1440, 'dark'],
    ['dollar', 'section.panel.pr-sg-band:has(#src-h)', 'db-dollar-depends-375-light.png', 375, 'light'],
  ]
  for (const [account, sel, file, w, theme] of shots) {
    const { page, close } = await session(account, w, theme)
    await go(page, '/safeguards')
    await page.locator('summary:has-text("What QED depends on")').first().click({ timeout: 5000 }).catch(() => undefined); await page.waitForTimeout(600)
    await part(page, sel, file, account === 'dollar' ? 'no table of India\'s charges for a dollar household; the band\'s odd last card across the row' : 'India\'s charges, said to be in rupees')
    log({ key: 'db', account, ratesRow: await page.locator('#terms-h').count() })
    await close()
  }
}
await b.close()
