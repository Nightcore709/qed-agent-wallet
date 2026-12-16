// Probe (design lane, round 3, items 1 and 2): in WebKit or Firefox, which step of moving between sections logs an error, with and
// without the page's view transition (reduced motion skips it). Every report the page's Content-Security-Policy sends is caught
// before it leaves the browser and printed whole (its document, blocked address, sample and source), because a refusal inside
// another document (an SVG image's) fires no event in the page. Reads only; signs in by password; nothing is sent or signed.
//   QED_WALK_BASE=… QED_DEMO_ACCOUNTS=… node <this file> <app dir> <webkit|firefox> [account]
import { firefox, type Page, webkit } from '@playwright/test'
const app = process.argv[2]!
const engine = process.argv[3] === 'firefox' ? firefox : webkit
const account = process.argv[4] ?? 'returning'
const { enter } = await import(`${app}/browser/support/r15.ts`)
const b = await engine.launch()
try {
  const e = await enter(b as never, account, { auth: 'password', width: 1280, height: 860, theme: 'light' })
  const page = e.page as unknown as Page
  const logs: string[] = []
  let step = 'start'
  await page.route('**/api/csp-report', async (r) => { logs.push(`[${step}] report: ${(r.request().postData() ?? '').slice(0, 900)}`); await r.fulfill({ status: 204 }) })
  page.on('console', (m) => { if (m.type() === 'error' || /Refused|ViewTransition|transition/i.test(m.text())) logs.push(`[${step}] ${m.type()}: ${m.text().slice(0, 400)}`) })
  page.on('pageerror', (x) => logs.push(`[${step}] pageerror: ${x.name}: ${x.message.slice(0, 300)}`))
  for (const motion of ['no-preference', 'reduce'] as const) {
    await page.emulateMedia({ reducedMotion: motion })
    step = `${motion} load`; await page.goto('/'); await page.waitForLoadState('networkidle').catch(() => undefined); await page.waitForTimeout(800)
    for (const to of ['/pay', '/save', '/holdings', '/earn', '/protect', '/activity', '/']) {
      step = `${motion} ${to}`
      await page.locator(`nav a[href="${to}"]`).first().click({ timeout: 5000 }).catch(async () => { await page.evaluate((p) => { history.pushState(null, '', p); dispatchEvent(new PopStateEvent('popstate')) }, to) })
      await page.waitForTimeout(1200)
    }
  }
  console.log(logs.length ? logs.join('\n') : 'no errors')
  console.log(`view transitions: ${await page.evaluate(() => typeof (document as unknown as { startViewTransition?: unknown }).startViewTransition)}`)
  await e.context.close()
} finally { await b.close() }
