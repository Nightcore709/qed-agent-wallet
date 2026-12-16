/**
 * R17 J-NAV: every page reachable from QED's navigation, at a phone's, a tablet's and a computer's width, inside the example
 * household (the judge's way in). The navigation is what is drawn on every page, not a page's own content: the dock, the top bar,
 * the account menu, a section's tabs and the row its "More" tab opens, a breadcrumb, the example's banner, and the More page's rows.
 * From Home, each address one of them leads to is opened in turn and its own navigation read, until no new address appears.
 *
 * FLOOR is what the navigation reached on revision H11 (4cd3b851), read by this spec on 15 Dec 2026: a change may add a page to the
 * navigation, never take one away (the owner: nothing may make a feature or a path harder to reach). ADDED is what round J added.
 */
import { expect, type Page, test } from '../support/test.ts'
import { force } from '../support/stack.ts'

const SURFACES = ['nav.dock a', 'header.topbar a', 'nav.secnav a', 'nav.secnav-more a', 'nav.crumb a', '[data-example="banner"] a', '.more-group a'].join(', ')

/** What the navigation reached on H11, at each width (every address with its query; a #part is dropped). */
const WIDE = ['/', '/about', '/accounts', '/activity', '/ask', '/business', '/business/services', '/earn', '/evidence', '/help', '/holdings', '/holdings?tab=automate', '/holdings?tab=research', '/holdings?tab=trade', '/instructions', '/notifications', '/passbook', '/pay', '/protect', '/safeguards', '/save', '/security', '/settle', '/tax', '/vault', '/workspace', '/workspace/desk', '/your-data']
const FLOOR: Record<number, string[]> = {
  // a phone: the wide list, and the More page with what it leads to (the path to real money, how QED decides)
  375: [...WIDE, '/judge', '/more', '/readiness'].sort(),
  768: WIDE,
  1440: WIDE,
}
/**
 * What round J added to the navigation, at each width: on a tablet and a computer, the example's banner leads to the judge's tour
 * (/judge), which the navigation did not reach there before. (On a phone the More page already led to it; Help, now on the More page
 * too, was already reached from the account menu.)
 */
const ADDED: Record<number, string[]> = { 375: [], 768: ['/judge'], 1440: ['/judge'] }

// three examples may be open from one address at once, ten opened an hour (server/example-account.ts): each journey clears the hour's
// count, as the suite's other example journeys do, and ends its example when it ends, as a visitor would ("End it" is refused while the
// example's first payments are on their way, so it is asked again for up to 30 s)
const allowExamples = (): void => { force("DELETE FROM rate_limits WHERE key >= 'example:' AND key < 'example;'") }
test.afterEach(async ({ page }) => {
  await page.evaluate(async () => {
    for (let i = 0; i < 30; i++) {
      const s = await (await fetch('/api/session', { headers: { 'x-qed-client': 'web' } })).json() as { example?: unknown; csrf?: string }
      if (!s.example || !s.csrf) return
      const r = await fetch('/api/auth/example/end', { method: 'POST', headers: { 'content-type': 'application/json', 'x-qed-client': 'web', 'x-qed-csrf': s.csrf }, body: '{}' })
      if (r.ok) return
      await new Promise((done) => setTimeout(done, 1000))
    }
  }).catch(() => undefined)
})

async function opened(page: Page): Promise<void> {
  await page.locator('main h1').first().waitFor({ timeout: 15_000 })
}
/** The addresses this page's navigation leads to, as drawn at this width (a link the width does not show is not counted). */
async function reach(page: Page): Promise<string[]> {
  const more = page.locator('button.secnav-more-btn')
  if (await more.count() && await more.isVisible() && (await more.getAttribute('aria-expanded')) !== 'true') await more.click()
  // the Ask field in the top bar (a computer or a tablet): focused, it offers this page's questions and the way to Ask's own page
  const ask = page.locator('header.topbar #ask-q')
  const asks = await ask.isVisible() ? (await ask.focus(), await page.locator('.ask-pop a').evaluateAll((els) => els.map((e) => e.getAttribute('href') ?? ''))) : []
  if (asks.length) await page.keyboard.press('Escape')
  return [...asks, ...await page.locator(SURFACES).evaluateAll((els) => els.filter((e) => e.getClientRects().length > 0).map((e) => (e.getAttribute('href') ?? '').split('#')[0]!).filter((h) => h.startsWith('/')))]
}

for (const width of [375, 768, 1440] as const) {
  test(`every page the navigation reaches at ${width} px, inside the example`, async ({ page }, info) => {
    test.setTimeout(300_000)
    allowExamples()
    await page.setViewportSize({ width, height: width === 375 ? 812 : width === 768 ? 1024 : 900 })
    await page.goto('/')
    await page.getByRole('button', { name: 'Try QED with an example household' }).first().click()
    await expect(page.locator('[data-example="banner"]')).toBeVisible()
    await opened(page)
    const seen = new Set<string>(['/'])
    const queue: string[] = []
    const add = (hrefs: string[]) => { for (const h of hrefs) if (!seen.has(h)) { seen.add(h); queue.push(h) } }
    add(await reach(page))
    // the account menu, the same on every page: opened once
    await page.getByRole('button', { name: /account menu$/ }).click()
    add(await page.locator('#account-menu a').evaluateAll((els) => els.map((e) => (e.getAttribute('href') ?? '').split('#')[0]!).filter((h) => h.startsWith('/'))))
    await page.keyboard.press('Escape')
    while (queue.length) {
      const to = queue.shift()!
      await page.goto(to)
      await opened(page)
      add(await reach(page))
    }
    const found = [...seen].sort()
    await info.attach(`reached-${width}.json`, { body: JSON.stringify(found, null, 1), contentType: 'application/json' })
    console.log(`reached at ${width}: ${JSON.stringify(found)}`)
    // nothing the navigation reached before is lost; what round J added is there too
    expect(found, `at ${width} px the navigation still reaches every page it reached on H11`).toEqual(expect.arrayContaining(FLOOR[width]!))
    expect(found, `at ${width} px the navigation reaches what round J added`).toEqual(expect.arrayContaining(ADDED[width]!))
  })
}
