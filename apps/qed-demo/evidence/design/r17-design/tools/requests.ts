// R17 design lane: what a page asks of the server when it loads, on the lane's OWN seeded stack. Opens each route as the account named,
// waits for the page to settle, and writes every request that answered 400 or more (method, address, status, the answer's first words)
// and every console error. Reads only: it presses nothing.
//
//   QED_WALK_BASE=… QED_DEMO_ACCOUNTS=… node evidence/design/r17-design/tools/requests.ts <out.json> <account> <route> [<route> …]
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { chromium, type Page } from '@playwright/test'
const { enter, WALK_BASE } = await import('../../../../browser/support/r15.ts')
const [out, account, ...routes] = process.argv.slice(2)
if (!out || !account || !routes.length) { console.error('usage: requests.ts <out.json> <account> <route> …'); process.exit(2) }
mkdirSync(dirname(out), { recursive: true })
const b = await chromium.launch({ channel: 'chrome' })
const e = await enter(b as never, account, { width: 1440, height: 900 })
const page = e.page as unknown as Page
const rows: Record<string, unknown>[] = []
for (const route of routes) {
  const failed: { method: string; url: string; status: number; body: string; sent: string }[] = []
  const errors: string[] = []
  const onRes = async (r: import('@playwright/test').Response): Promise<void> => {
    if (r.status() < 400) return
    const req = r.request()
    failed.push({ method: req.method(), url: r.url().replace(WALK_BASE, ''), status: r.status(), body: (await r.text().catch(() => '')).slice(0, 240), sent: (req.postData() ?? '').slice(0, 240) })
  }
  const onCon = (m: import('@playwright/test').ConsoleMessage): void => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)) }
  page.on('response', onRes); page.on('console', onCon)
  await page.goto(route); await page.waitForLoadState('networkidle').catch(() => undefined); await page.waitForTimeout(2500)
  page.off('response', onRes); page.off('console', onCon)
  rows.push({ account, route, failed, consoleErrors: errors })
  console.log(`${account} ${route}: ${failed.length} request${failed.length === 1 ? '' : 's'} at 400 or more, ${errors.length} console error${errors.length === 1 ? '' : 's'}`)
  for (const f of failed) console.log(`  ${f.method} ${f.url} -> ${f.status} ${f.body.slice(0, 120)}${f.sent ? ` | sent ${f.sent.slice(0, 120)}` : ''}`)
}
writeFileSync(out, JSON.stringify(rows, null, 1) + '\n')
await e.context.close(); await b.close()
