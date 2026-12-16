// R17 design lane, round 3: the Help links the interface queue asked for (item 8), each in its place, at 1440, 768, 375 and 320 px in
// dark and light, on the lane's OWN seeded stack. Each picture is a band of the window around the link (its context above and below).
// Logged for each: the link's text and address, its box (a 44 px target), and that nothing scrolls sideways. One link is followed, to
// show it opens its answer on Help. Reads only; nothing is sent or signed.
//
//   QED_WALK_BASE=… QED_DEMO_ACCOUNTS=… node evidence/design/r17-design/tools/help-shots.ts <out dir>
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { chromium, type Page } from '@playwright/test'
const { enter } = await import('../../../../browser/support/r15.ts')
const [out] = process.argv.slice(2)
if (!out) { console.error('usage: help-shots.ts <out dir>'); process.exit(2) }
mkdirSync(out, { recursive: true })
const b = await chromium.launch({ channel: 'chrome' })
const log = (o: Record<string, unknown>): void => { appendFileSync(`${out}/help.jsonl`, `${JSON.stringify(o)}\n`); console.log(JSON.stringify(o).slice(0, 220)) }
const PLACES: { topic: string; route: string; open?: (p: Page) => Promise<void> }[] = [
  { topic: 'passkey', route: '/security' },
  { topic: 'locked-out', route: '/security' },
  { topic: 'no-messages', route: '/security' },
  { topic: 'floor', route: '/safeguards' },
  { topic: 'due', route: '/safeguards' },
  { topic: 'my-data', route: '/your-data' },
  { topic: 'held', route: '/activity', open: async (p) => { await p.getByRole('button', { name: 'What the states mean' }).click() } },
]
const files: Record<string, string[]> = {}
for (const w of [1440, 768, 375, 320] as const) for (const theme of ['dark', 'light'] as const) {
  const e = await enter(b as never, 'returning', { width: w, height: w < 600 ? 844 : 900, theme: 'system' })
  const page = e.page as unknown as Page
  await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
  for (const pl of PLACES) {
    try {
      if (page.url().replace(/[?#].*$/, '').endsWith(pl.route) === false) { await page.goto(pl.route); await page.waitForLoadState('networkidle').catch(() => undefined); await page.waitForTimeout(900) }
      if (pl.open) { await pl.open(page); await page.waitForTimeout(400) }
      const a = page.locator(`.help-link a[href="/help#${pl.topic}"]`).first()
      await a.waitFor({ state: 'visible', timeout: 10_000 })
      await a.evaluate((n) => n.scrollIntoView({ block: 'center' })); await page.waitForTimeout(300)
      const box = (await a.boundingBox())!
      const vh = page.viewportSize()!.height
      const y = Math.max(0, Math.round(box.y - 200)), h = Math.min(vh - y, 420)
      const file = `help-${pl.topic}-${w}-${theme}.png`
      await page.screenshot({ path: `${out}/${file}`, clip: { x: 0, y, width: w, height: h } });
      (files[pl.topic] ??= []).push(file)
      log({ file, text: (await a.innerText()).trim(), href: await a.getAttribute('href'), w: Math.round(box.width), h: Math.round(box.height), sideways: await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth) })
    } catch (x) { log({ topic: pl.topic, w, theme, error: (x as Error).message.slice(0, 200) }) }
  }
  if (w === 1440 && theme === 'light') {
    await page.goto('/security'); await page.waitForLoadState('networkidle').catch(() => undefined)
    await page.locator('.help-link a[href="/help#passkey"]').first().click()
    await page.waitForURL(/\/help#passkey$/)
    await page.waitForTimeout(800)
    log({ key: 'followed', url: page.url().replace(/^https?:\/\/[^/]+/, ''), answerOpen: await page.locator('#passkey').evaluate((n) => (n as HTMLDetailsElement).open ?? n.getAttribute('open') !== null).catch(() => null), heading: await page.getByRole('heading', { level: 1 }).first().innerText() })
  }
  await e.context.close()
}
for (const [topic, list] of Object.entries(files)) {
  const html = `<!doctype html><html><body style="margin:0;background:#888;font:12px sans-serif"><div style="display:grid;grid-template-columns:repeat(2,1fr);gap:8px;padding:8px;align-items:start">${list.map((f) => `<figure style="margin:0;background:#fff"><figcaption style="padding:2px 4px">${f}</figcaption><img src="${f}" style="width:100%;display:block"></figure>`).join('')}</div></body></html>`
  writeFileSync(`${out}/contact-help-${topic}.html`, html)
  const ctx = await b.newContext({ viewport: { width: 1400, height: 900 } }); const p = await ctx.newPage()
  await p.goto(`file://${out}/contact-help-${topic}.html`); await p.waitForTimeout(400); await p.screenshot({ path: `${out}/contact-help-${topic}.png`, fullPage: true }); await ctx.close()
}
await b.close()
