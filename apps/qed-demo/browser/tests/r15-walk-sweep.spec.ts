/**
 * R15 walk: the safe-control sweep. For each seeded account and each route, every distinct control that only reads or opens is
 * operated with a real click, selection or keystroke (so the recorder counts it): disclosures and tabs open, internal links are followed
 * and Back is pressed, selects take their next option, search boxes take a word and are cleared, the day-book and chart controls move.
 * A control whose name says it does something (approve, pay, send, sign, stop, pause, remove, revoke, cancel, delete, confirm, discard,
 * resume, accept, decline, dispute, release, refund, fund, deliver, submit, place, buy, sell, convert, create, add, save, sign out) is NOT
 * operated here: the journeys in the other r15-walk files do those, on terms they check. The sweep asserts only that a page survives
 * what it was asked (a heading remains, no script error); the point is the controls it reaches.
 *
 *   QED_SWEEP=returning,business.owner QED_WALK_BASE=http://localhost:6760 npx playwright test -c browser/playwright.walk.config.ts r15-walk-sweep
 */
import { expect, test } from '../support/test.ts'
import { enter, ready } from '../support/r15.ts'
import { PAGE_SCRIPT } from '../coverage/page-script.ts'

const KEYS = (process.env.QED_SWEEP ?? 'returning,business.owner').split(',')
const ROUTES = ['/', '/pay', '/save', '/holdings', '/earn', '/protect', '/activity', '/passbook', '/tax', '/evidence', '/instructions', '/safeguards', '/security', '/notifications', '/readiness', '/vault', '/vault/mandate', '/vault/treasury', '/vault/convert', '/vault/policy', '/vault/records', '/workspace', '/workspace/desk', '/settle', '/your-data', '/ask']
const DOES_SOMETHING = /approve|pay|send|sign|stop|pause|remove|revoke|cancel|delete|confirm|discard|resume|accept|decline|dispute|release|refund|fund|deliver|submit|place|buy|sell|convert|create|add |save|set up|open this|unlock|clear|reset|end |log out|ask$|^ask/i
const PER_PAGE = Number(process.env.QED_SWEEP_PER_PAGE ?? 14)
const WIDTHS = (process.env.QED_SWEEP_WIDTHS ?? '1440').split(',').map(Number)
const ONLY_ROUTES = process.env.QED_SWEEP_ROUTES?.split(',')

for (const key of KEYS) {
  test(`${key}: the safe controls of every page are operated and the pages survive`, async ({ browser }) => {
    test.setTimeout(1_800_000)
    for (const width of WIDTHS) {
    const e = await enter(browser, key, { width, height: width > 700 ? 900 : 844, label: `r15-walk sweep ${key}` })
    const errors: string[] = []
    e.page.on('pageerror', (x) => { if (!/due to access control checks/.test(x.message)) errors.push(x.message) })
    let operated = 0
    for (const route of ONLY_ROUTES ?? ROUTES) {
      await e.page.goto(route); await ready(e.page)
      const done = new Set<string>()
      for (let n = 0; n < PER_PAGE; n++) {
        await e.page.evaluate(PAGE_SCRIPT)
        const list = (await e.page.evaluate(() => (window as unknown as { __qedCov: { controls(): { role: string; name: string; nameKey: string; section: string; disabled: boolean; href: string; type: string; tag: string }[] } }).__qedCov.controls()))
        const next = list.find((c) => !c.disabled && !done.has(`${c.role}|${c.nameKey}|${c.section}`) && !DOES_SOMETHING.test(c.name) && ['link', 'disclosure', 'button', 'tab', 'combobox', 'searchbox', 'checkbox'].includes(c.role) && !(c.role === 'link' && (!c.href || c.href.startsWith('http') || c.href.startsWith('#') || /\/api\//.test(c.href))) && !(c.type === 'file'))
        if (!next) break
        done.add(`${next.role}|${next.nameKey}|${next.section}`)
        const sel = next.role === 'link' ? e.page.locator('a[href]').filter({ hasText: next.name || undefined }).first() : next.role === 'searchbox' ? e.page.getByRole('searchbox').first() : next.role === 'combobox' ? e.page.getByRole('combobox', { name: next.name, exact: false }).first() : next.role === 'checkbox' ? e.page.getByRole('checkbox', { name: next.name }).first() : e.page.getByRole(next.role === 'disclosure' ? 'group' : (next.role as 'button' | 'tab'), { name: next.name, exact: false }).first()
        try {
          const loc = next.role === 'disclosure' ? e.page.locator('summary', { hasText: next.name }).first() : next.role === 'link' && next.name === '' ? null : sel
          if (!loc) continue
          if (next.role === 'combobox') { const opts = await loc.locator('option').evaluateAll((o) => (o as HTMLOptionElement[]).map((x) => x.value)); if (opts.length > 1) await loc.selectOption(opts[1]!, { timeout: 4000 }) }
          else if (next.role === 'searchbox') { await loc.fill('a', { timeout: 4000 }); await loc.fill('', { timeout: 4000 }) }
          else if (next.role === 'checkbox') { await loc.check({ timeout: 4000, force: true }).catch(() => undefined); await loc.uncheck({ timeout: 4000, force: true }).catch(() => undefined) }
          else {
            const before = e.page.url()
            await loc.click({ timeout: 4000 })
            await e.page.waitForTimeout(250)
            if (e.page.url() !== before) { await e.page.goBack(); await ready(e.page) }
          }
          operated++
        } catch { /* a control that moved or went away is not a failure of the page */ }
      }
      await expect(e.page.getByRole('heading', { level: 1 }).first(), `${route} still has its heading`).toBeVisible()
    }
    await e.context.close()
    test.info().annotations.push({ type: 'controls operated', description: `${operated} (to ${width} px)` })
    expect(errors, errors.join('\n')).toEqual([])
    }
  })
}

// The signed-out pages: the controls that only switch what the first screen shows (the sign-in and sign-up toggle, the password's show
// and hide, the help links, the demonstration), and the pages a message's link opens. Nothing is submitted.
test('signed-out: the first screen\'s toggles, the help views and the public pages are operated at 1440 and 390', async ({ browser }) => {
  test.setTimeout(300_000)
  const { WALK_BASE } = await import('../support/r15.ts')
  const { attachRecorder } = await import('../coverage/record.ts')
  for (const width of [1440, 390]) {
    const context = await browser.newContext({ baseURL: WALK_BASE, viewport: { width, height: width > 700 ? 900 : 844 }, reducedMotion: 'reduce' })
    await attachRecorder(context, 'r15-walk sweep signed-out')
    const page = await context.newPage()
    const errors: string[] = []
    page.on('pageerror', (x) => { if (!/due to access control checks/.test(x.message)) errors.push(x.message) })
    await page.goto('/'); await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
    for (const name of ['Create an account', 'Sign in']) await page.getByRole('button', { name, exact: true }).click()
    for (const name of [/^Show/, /Show password|Hide password/]) { const b = page.getByRole('button', { name }).first(); if (await b.count()) await b.click().catch(() => undefined) }
    await page.getByRole('button', { name: 'Create an account', exact: true }).click()
    await page.getByText('Choose your handle (optional)').click()
    await page.getByRole('button', { name: 'Use a passkey instead' }).click().catch(() => undefined)
    await page.goto('/')
    for (const name of ['Reset your password', 'Recover your account']) { await page.goto('/'); await page.getByRole('button', { name, exact: true }).click(); await expect(page.getByRole('heading').first()).toBeVisible() }
    for (const r of ['/judge', '/recover', '/reset-password', '/verify-email', '/no-such-page']) {
      await page.goto(r); await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
      for (const d of await page.locator('summary').all()) await d.click().catch(() => undefined)
      for (const a of (await page.locator('a[href^="/"]').all()).slice(0, 6)) { const before = page.url(); await a.click().catch(() => undefined); if (page.url() !== before) await page.goBack().catch(() => undefined) }
    }
    await context.close()
    expect(errors, errors.join('\n')).toEqual([])
  }
})
