// R17 design lane, round 3: Ask's engine line where a model answers. The lane's stack runs the scripted double (no model is ever
// called), so the line's model branches are drawn by answering GET /api/proposals IN THE BROWSER with the stack's own reply, its
// `ai` (and, for the two-model line, `models`) set to a model provider. That shows how the words read; it calls no model.
//
//   QED_WALK_BASE=… QED_DEMO_ACCOUNTS=… node evidence/design/r17-design/tools/ask-chip-shots.ts <out dir>
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { chromium, type Page } from '@playwright/test'
const { enter } = await import('../../../../browser/support/r15.ts')
const [out] = process.argv.slice(2)
if (!out) { console.error('usage: ask-chip-shots.ts <out dir>'); process.exit(2) }
mkdirSync(out, { recursive: true })
const b = await chromium.launch({ channel: 'chrome' })
const files: string[] = []
const log = (o: Record<string, unknown>): void => { appendFileSync(`${out}/ask-chip.jsonl`, `${JSON.stringify(o)}\n`); console.log(JSON.stringify(o).slice(0, 220)) }
const shots: [number, 'dark' | 'light', 'one' | 'two'][] = [[1440, 'dark', 'one'], [1440, 'light', 'one'], [768, 'dark', 'one'], [768, 'light', 'one'], [375, 'dark', 'one'], [375, 'light', 'one'], [320, 'dark', 'one'], [320, 'light', 'one'], [320, 'dark', 'two']]
for (const [w, theme, kind] of shots) {
  const e = await enter(b as never, 'returning', { width: w, height: w < 600 ? 844 : 900, theme: 'system' })
  const page = e.page as unknown as Page
  await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
  await page.route(/\/api\/proposals$/, async (r) => {
    if (r.request().method() !== 'GET') return r.continue()
    const real = await r.fetch(); const body = await real.json() as Record<string, unknown>
    body.ai = { provider: 'anthropic', model: 'Claude Sonnet 4.6', detail: '' }
    body.models = kind === 'two' ? { demanding: 'claude-opus-4-7', routine: 'claude-sonnet-4-6', readOnly: null } : null
    return r.fulfill({ response: real, json: body })
  })
  await page.goto('/ask'); await page.waitForLoadState('networkidle').catch(() => undefined); await page.waitForTimeout(900)
  const file = `ask-chip-${kind}-${w}-${theme}.png`
  const hero = page.locator('.ak-hero').first()
  await hero.screenshot({ path: `${out}/${file}` }); files.push(file)
  log({ file, chip: await page.locator('.ak-engine').first().innerText(), sideways: await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth) })
  await e.context.close()
}
const html = `<!doctype html><html><body style="margin:0;background:#888;font:12px sans-serif"><div style="display:grid;grid-template-columns:repeat(2,1fr);gap:8px;padding:8px;align-items:start">${files.map((f) => `<figure style="margin:0;background:#fff"><figcaption style="padding:2px 4px">${f}</figcaption><img src="${f}" style="width:100%;display:block"></figure>`).join('')}</div></body></html>`
writeFileSync(`${out}/contact-ask-chip.html`, html)
const ctx = await b.newContext({ viewport: { width: 1400, height: 900 } }); const p = await ctx.newPage()
await p.goto(`file://${out}/contact-ask-chip.html`); await p.waitForTimeout(500); await p.screenshot({ path: `${out}/contact-ask-chip.png`, fullPage: true }); await ctx.close()
await b.close()
