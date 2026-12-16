// R17 design lane: axe (WCAG 2.0 to 2.2, A and AA) on pages of the lane's own seeded stack, as scripts/r16-nav-axe.ts runs it, with
// two additions: PRESS opens named disclosures or a sheet first (never a control that sends anything), so what is behind them is
// analysed too, and every violation is written to a JSON line with all its nodes. Automatic checks find a part of what can be wrong;
// the keyboard walks and the pictures are the rest.
//   QED_WALK_BASE=… QED_DEMO_ACCOUNTS=… node evidence/design/r17-design/tools/axe.ts <out.jsonl> <account|signed-out> <width> <light|dark> <route> …
//   PRESS="details.gr-fold > summary|…"
import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { chromium, type Page } from '@playwright/test'
import { AxeBuilder } from '@axe-core/playwright'
const { enter, WALK_BASE } = await import('../../../../browser/support/r15.ts')
const [out, account, widthArg, theme, ...routes] = process.argv.slice(2)
if (!out || !account || !widthArg || !theme || !routes.length) { console.error('usage: axe.ts <out.jsonl> <account|signed-out> <width> <light|dark> <route> …'); process.exit(2) }
mkdirSync(dirname(out), { recursive: true })
const w = Number(widthArg), h = w < 600 ? 844 : 900
const b = await chromium.launch({ channel: 'chrome' })
let page: Page
if (account === 'signed-out') { const c = await b.newContext({ baseURL: WALK_BASE, viewport: { width: w, height: h }, reducedMotion: 'reduce' }); page = await c.newPage() }
else { const e = await enter(b as never, account, { width: w, height: h }); page = e.page as unknown as Page }
await page.emulateMedia({ colorScheme: theme === 'light' ? 'light' : 'dark', reducedMotion: 'reduce' })
const press = (process.env.PRESS ?? '').split('|').map((x) => x.trim()).filter(Boolean)
let total = 0
for (const route of routes) {
  await page.goto(route); await page.waitForLoadState('networkidle').catch(() => undefined); await page.waitForTimeout(900)
  const pressed: string[] = []
  for (const sel of press) { const all = page.locator(sel); const n = await all.count(); for (let i = 0; i < n; i++) { await all.nth(i).click({ timeout: 3000 }).then(() => pressed.push(sel)).catch(() => undefined); await page.waitForTimeout(350) } }
  const r = await new AxeBuilder({ page: page as never }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  total += r.violations.length
  appendFileSync(out, JSON.stringify({ account, route, width: w, theme, pressed: pressed.length, passes: r.passes.length, violations: r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.map((n) => ({ target: n.target.join(' '), html: n.html.slice(0, 160), why: (n.failureSummary ?? '').replace(/\s+/g, ' ').slice(0, 220) })) })) }) + '\n')
  console.log(`${account} ${route} @${w} ${theme}${pressed.length ? ` (${pressed.length} opened)` : ''}: ${r.passes.length} rules passed, ${r.violations.length} violated${r.violations.length ? ': ' + r.violations.map((v) => `${v.id} (${v.nodes.length}: ${v.nodes[0]?.target.join(' ')})`).join('; ') : ''}`)
}
await b.close()
process.exit(total ? 1 : 0)
