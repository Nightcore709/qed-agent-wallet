// Probe (design lane, round 3, item 1): make the browser skip the page's own view transition, deterministically, and count the
// errors the page logs. Inside the page, a section link is clicked (the router starts its transition) and at once either
//   skip:   a second transition is started (the browser skips the first: its `ready` rejects with AbortError), or
//   hidden: the next page is loaded (the document is hidden while the first transition waits: InvalidStateError in Firefox).
// The probe's own second transition answers its promises, so every error counted is the page's. Reads only; signs in by password.
//   QED_WALK_BASE=… QED_DEMO_ACCOUNTS=… node <this file> <app dir> <firefox|webkit|chrome> [rounds]
import { chromium, firefox, type Page, webkit } from '@playwright/test'
const app = process.argv[2]!
const which = process.argv[3] ?? 'firefox'
const rounds = Number(process.argv[4] ?? 5)
const { enter } = await import(`${app}/browser/support/r15.ts`)
const b = which === 'webkit' ? await webkit.launch() : which === 'chrome' ? await chromium.launch({ channel: 'chrome' }) : await firefox.launch()
const errors: string[] = []
let step = 'start'
try {
  const e = await enter(b as never, 'returning', { auth: 'password', width: 1280, height: 860, theme: 'light' })
  const page = e.page as unknown as Page
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`[${step}] console: ${m.text().slice(0, 300)}`) })
  page.on('pageerror', (x) => errors.push(`[${step}] pageerror: ${x.name}: ${x.message.slice(0, 300)}`))
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const sections = ['/pay', '/save', '/holdings', '/earn', '/protect', '/activity']
  for (let i = 0; i < rounds; i++) {
    for (const mode of ['skip', 'hidden'] as const) {
      const to = sections[i % sections.length]!, next = sections[(i + 1) % sections.length]!
      step = `${mode} ${i + 1} ${to}`
      await page.goto('/'); await page.getByRole('heading', { level: 1 }).first().waitFor(); await page.waitForTimeout(400)
      await page.evaluate(([href, nextHref, how]) => {
        const link = document.querySelector<HTMLAnchorElement>(`nav a[href="${href}"]`)
        if (!link) throw new Error(`no section link ${href}`)
        link.click()
        if (how === 'skip') {
          const d = document as Document & { startViewTransition?: (cb: () => void) => { ready: Promise<void>; finished: Promise<void>; updateCallbackDone: Promise<void> } }
          const t = d.startViewTransition?.(() => undefined)
          if (t) for (const p of [t.ready, t.finished, t.updateCallbackDone]) p.catch(() => undefined)
        } else location.assign(nextHref)
      }, [to, next, mode] as const)
      await page.waitForLoadState('load').catch(() => undefined); await page.waitForTimeout(700)
    }
  }
  console.log(`${which}: view transitions ${await page.evaluate(() => typeof (document as unknown as { startViewTransition?: unknown }).startViewTransition)}; ${rounds * 2} skips forced; errors ${errors.length}`)
  if (errors.length) console.log(errors.join('\n'))
  await e.context.close()
} finally { await b.close() }
