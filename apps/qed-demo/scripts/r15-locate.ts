/**
 * Locate what the R15 walk found (QA lane): the clipped elements at 320 and 390 px (browser/support/overflow.ts) and WebKit's refused
 * stylesheet and failed module import. Prints a table; reads the seeded accounts file; prints no credential.
 *
 *   node scripts/r15-locate.ts overflow   [--base http://localhost:6760]
 *   node scripts/r15-locate.ts webkit     [--base ...]
 */
import { chromium, webkit } from '@playwright/test'
import { parseArgs, refuse } from './lib/target.ts'
import { enter } from '../browser/support/r15.ts'
import { overflowCulprits } from '../browser/support/overflow.ts'

// D-268: the stack comes from QED_WALK_BASE and QED_DEMO_ACCOUNTS (no defaults, see browser/support/r15.ts); the mode is the only argument and an unknown one is refused
let mode = 'overflow'
try { const p = parseArgs(process.argv.slice(2), { positional: true }); if (p.rest.length > 1 || (p.rest[0] && !['overflow', 'webkit'].includes(p.rest[0]))) throw new Error('Mode is overflow or webkit. Nothing was done.'); mode = p.rest[0] ?? 'overflow' } catch (e) { refuse(e) }
if (mode === 'overflow') {
  const b = await chromium.launch({ channel: 'chrome' })
  for (const [key, route] of [['returning', '/vault'], ['freelance.worker', '/vault'], ['business.owner', '/workspace/desk'], ['returning', '/safeguards'], ['returning', '/'], ['returning', '/pay'], ['returning', '/earn']] as const) {
    for (const w of [390, 320]) {
      const e = await enter(b as never, key, { width: w, height: 844 })
      await e.page.goto(route); await e.page.waitForLoadState('networkidle').catch(() => undefined); await e.page.waitForTimeout(800)
      const c = (await overflowCulprits(e.page)).slice(0, 4)
      console.log(`${key} ${route} @${w}: ${c.length ? '' : 'fits'}`)
      for (const x of c) console.log(`   ${x.past}px past | ${x.selector} | w ${x.width} right ${x.right} | in ${x.container} w ${x.containerWidth} | "${x.text}"`)
      await e.context.close()
    }
  }
  await b.close()
} else {
  const b = await webkit.launch()
  const e = await enter(b as never, 'returning')
  await e.context.addInitScript(() => { (window as unknown as { __csp: unknown[] }).__csp = []; document.addEventListener('securitypolicyviolation', (v) => (window as unknown as { __csp: unknown[] }).__csp.push({ dir: v.violatedDirective, blocked: v.blockedURI, file: v.sourceFile, line: v.lineNumber, col: v.columnNumber, sample: v.sample.slice(0, 120), disposition: v.disposition })) })
  const bad: string[] = []
  e.page.on('console', (m) => { if (m.type() === 'error') bad.push(`console: ${m.text().slice(0, 160)}`) })
  e.page.on('pageerror', (x) => bad.push(`pageerror: ${x.message.slice(0, 200)} ${(x.stack ?? '').split('\n').slice(0, 2).join(' / ').slice(0, 200)}`))
  e.page.on('requestfailed', (r) => bad.push(`requestfailed: ${r.url()} ${r.failure()?.errorText}`))
  e.page.on('response', (r) => { if (/\.(js|css)(\?|$)/.test(r.url()) && r.status() >= 400) bad.push(`HTTP ${r.status()} ${r.url()}`) })
  for (const r of ['/', '/pay', '/holdings', '/earn', '/protect', '/activity', '/passbook', '/vault']) {
    await e.page.goto(r); await e.page.waitForLoadState('networkidle').catch(() => undefined); await e.page.waitForTimeout(600)
    const v = (await e.page.evaluate(() => (window as unknown as { __csp: unknown[] }).__csp)) as { dir: string; blocked: string; file: string; line: number; sample: string }[]
    console.log(`${r}: ${v.length} violations`); for (const x of v.slice(0, 3)) console.log('   ', JSON.stringify(x))
  }
  console.log([...new Set(bad)].join('\n') || 'no other errors')
  await b.close()
}
