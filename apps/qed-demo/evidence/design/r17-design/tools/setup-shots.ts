// R17 design lane: the set-up screen as an account that has not opened its household sees it (signup-only.ts makes one), on the
// lane's OWN seeded stack. Pictures of: paper money with the rupee (as it was); paper money with US dollars chosen (ADR-5 A2's line);
// and test money. The lane's stack runs paper money, so for the test-money pictures the session's reading (/api/session) is altered
// IN THE BROWSER before the page draws it: moneyMode "sandbox", its words "Test money", and the zero opening balances the server
// sends in that mode (server/api.ts ZERO_OPENING). That shows how the form reads; it is not a test of the server's refusals, which
// are the money mode's own (server/api.ts POST /api/household). Nothing is submitted: "Open the household" is never pressed.
//
//   QED_WALK_BASE=… QED_DEMO_ACCOUNTS=… node evidence/design/r17-design/tools/setup-shots.ts <out dir> <account>
import { mkdirSync, writeFileSync } from 'node:fs'
import { chromium, type Page } from '@playwright/test'
const { enter } = await import('../../../../browser/support/r15.ts')
const [out, account] = process.argv.slice(2)
if (!out || !account) { console.error('usage: setup-shots.ts <out dir> <account>'); process.exit(2) }
mkdirSync(out, { recursive: true })
const b = await chromium.launch({ channel: 'chrome' })
const rows: Record<string, unknown>[] = []
// R17 review: the banner is left in the picture, so the set-up page is seen as a person sees it (its chip and its banner)
const hideBars = async (page: Page): Promise<void> => { await page.evaluate((css) => { const sheet = new CSSStyleSheet(); sheet.replaceSync(css); document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet] }, '.topbar,.dock,.app::before,.app::after{visibility:hidden!important}') }
for (const [label, sandbox, currency] of [['paper-INR', false, null], ['paper-USD', false, 'USD'], ['test-INR', true, null]] as const) {
  for (const [w, theme] of [[1440, 'dark'], [375, 'light']] as const) {
    const e = await enter(b as never, account, { width: w, height: w < 600 ? 844 : 900 })
    const page = e.page as unknown as Page
    if (sandbox) {
      await page.route('**/api/session', async (route) => {
        const res = await route.fetch()
        const body = (await res.json()) as Record<string, unknown> & { defaults?: { opening?: Record<string, number> } }
        Object.assign(body, { moneyMode: 'sandbox', moneyModeWords: 'Test money' })
        if (body.defaults) body.defaults.opening = { bank: 0, fd: 0, card: 0, personalLoan: 0, homeLoan: 0 }
        await route.fulfill({ response: res, json: body })
      })
    }
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
    await page.goto('/'); await page.waitForLoadState('networkidle').catch(() => undefined); await page.waitForTimeout(900)
    if (currency) { await page.getByLabel('Home currency').selectOption(currency); await page.waitForLoadState('networkidle').catch(() => undefined); await page.waitForTimeout(900) }
    await hideBars(page)
    const file = `${out}/setup-${label}-${w}-${theme}.png`
    await page.screenshot({ path: file, fullPage: true })
    const said = await page.evaluate(() => ({
      heading: document.querySelector('main h1')?.textContent ?? '',
      chip: document.querySelector('.practice-chip')?.textContent ?? null,
      empty: document.querySelector('[data-testid="setup-empty"]')?.textContent ?? null,
      otherMoney: document.querySelector('[data-testid="setup-other-money"]')?.textContent ?? null,
      fields: Array.from(document.querySelectorAll('main .setup-form label')).map((l) => (l.textContent ?? '').trim()).filter(Boolean),
      sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }))
    rows.push({ label, width: w, theme, file, ...said })
    console.log(`${label} @${w} ${theme}: "${said.heading}" | chip ${said.chip} | empty line: ${said.empty ?? 'none'} | other money: ${said.otherMoney ?? 'none'} | ${said.fields.length} labels | sideways ${said.sideways}px`)
    await e.context.close()
  }
}
writeFileSync(`${out}/setup.json`, JSON.stringify(rows, null, 1) + '\n')
await b.close()
