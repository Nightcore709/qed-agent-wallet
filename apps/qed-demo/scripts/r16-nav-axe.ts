// R16 navigation lane: axe (WCAG 2.0 to 2.2, A and AA) on the pages this lane changed, and the size of the practice chip's target.
//   QED_WALK_BASE=… QED_DEMO_ACCOUNTS=… node scripts/r16-nav-axe.ts <out dir> <account> <width> <light|dark> <route> …
import { mkdirSync } from 'node:fs'
import { chromium } from '@playwright/test'
import { AxeBuilder } from '@axe-core/playwright'
const { enter } = await import('../browser/support/r15.ts')
const [out, account, widthArg, theme, ...routes] = process.argv.slice(2)
const w = Number(widthArg)
mkdirSync(out!, { recursive: true })
const b = await chromium.launch({ channel: 'chrome' })
const e = await enter(b as never, account!, { width: w, height: w < 600 ? 844 : 900 })
await e.page.emulateMedia({ colorScheme: theme === 'light' ? 'light' : 'dark', reducedMotion: 'reduce' })
for (const route of routes) {
  await e.page.goto(route); await e.page.waitForLoadState('networkidle').catch(() => undefined); await e.page.waitForTimeout(900)
  const r = await new AxeBuilder({ page: e.page as never }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  const chip = await e.page.evaluate(() => { const s = document.querySelector('.pres-note summary'); if (!s) return 'no chip'; const r = s.getBoundingClientRect(), a = getComputedStyle(s, '::before'); return `chip line ${Math.round(r.width)}x${Math.round(r.height)}px, hit area ${a.height} high` })
  const file = `${out}/${account}${route.replace(/[/?=&#%]/g, '_')}-${w}-${theme}.png`
  await e.page.screenshot({ path: file })
  console.log(`${route} @${w} ${theme}: axe violations ${r.violations.length}${r.violations.length ? ' ' + r.violations.map((v) => `${v.id} (${v.nodes.length}: ${v.nodes[0]?.target.join(' ')})`).join('; ') : ''} | ${chip} | ${file}`)
}
await e.context.close(); await b.close()
