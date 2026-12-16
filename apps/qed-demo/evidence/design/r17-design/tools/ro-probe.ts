// Probe (design lane, round 3, the lead's item 2): which ResizeObserver callback is running when WebKit reports "ResizeObserver loop
// completed with undelivered notifications". An init script wraps the page's ResizeObserver so each callback is named by its first
// line of source and the element it watches; when the loop error fires, the callbacks of that frame are printed. Reads only.
//   QED_WALK_BASE=… QED_DEMO_ACCOUNTS=… node <this file> <app dir> [webkit|firefox|chrome] [account]
import { chromium, firefox, type Page, webkit } from '@playwright/test'
const app = process.argv[2]!
const which = process.argv[3] ?? 'webkit'
const account = process.argv[4] ?? 'returning'
const { enter } = await import(`${app}/browser/support/r15.ts`)
const b = which === 'firefox' ? await firefox.launch() : which === 'chrome' ? await chromium.launch({ channel: 'chrome' }) : await webkit.launch()
const out: string[] = []
let step = 'start'
try {
  const e = await enter(b as never, account, { auth: 'password', width: 1280, height: 860, theme: 'light' })
  const page = e.page as unknown as Page
  await page.addInitScript(() => {
    const Native = window.ResizeObserver
    const ran: string[] = []
    const name = (cb: unknown): string => String(cb).replace(/\s+/g, ' ').slice(0, 90)
    const where = (el: Element): string => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${el.classList.length ? `.${[...el.classList].slice(0, 2).join('.')}` : ''}`
    class Tagged extends Native {
      constructor(cb: ResizeObserverCallback) {
        super((entries, ro) => { ran.push(`${name(cb)} <- ${entries.map((x) => where(x.target)).slice(0, 3).join(', ')}`); if (ran.length > 40) ran.shift(); cb(entries, ro) })
      }
    }
    window.ResizeObserver = Tagged
    window.addEventListener('error', (ev) => { if (/ResizeObserver loop/.test(ev.message)) { console.log(`RO-LOOP after: ${ran.slice(-6).join(' || ')}`) } })
    const clear = () => { ran.length = 0; requestAnimationFrame(clear) }
    requestAnimationFrame(clear)
  })
  page.on('console', (m) => { if (/RO-LOOP/.test(m.text())) out.push(`[${step}] ${m.text().slice(0, 1400)}`) })
  page.on('pageerror', (x) => { if (/ResizeObserver/.test(x.message)) out.push(`[${step}] pageerror: ${x.message}`) })
  for (const [w, h] of [[1280, 860], [390, 844]] as const) {
    await page.setViewportSize({ width: w, height: h })
    for (const to of ['/', '/pay', '/save', '/holdings', '/earn', '/protect', '/activity', '/more', '/security', '/']) {
      step = `${w} ${to}`
      await page.goto(to); await page.waitForLoadState('networkidle').catch(() => undefined); await page.waitForTimeout(900)
    }
  }
  await e.context.close()
} finally { await b.close() }
console.log(`${which}: ${out.length ? `\n${out.join('\n')}` : 'no ResizeObserver errors'}`)
