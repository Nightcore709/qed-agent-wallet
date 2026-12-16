// Probe (design lane, round 3, queue item 4): set-up's time-zone question end to end on the lane's OWN stack. An account that has not
// opened its household (signup-only.ts made it) chooses Europe/London and opens the household with the example figures; the probe
// then reads what the server kept (GET /api/session, the household's profile.timeZone) and what the shell says under the page.
//   QED_WALK_BASE=… QED_DEMO_ACCOUNTS=… node <this file> <account>
import { chromium, type Page } from '@playwright/test'
const { enter } = await import('../../../../browser/support/r15.ts')
const account = process.argv[2]!
const b = await chromium.launch({ channel: 'chrome' })
try {
  const e = await enter(b as never, account, { width: 1280, height: 900, theme: 'light' })
  const page = e.page as unknown as Page
  await page.goto('/'); await page.waitForLoadState('networkidle').catch(() => undefined)
  if (!(await page.getByLabel('Time zone').count())) { console.log(JSON.stringify({ landed: page.url().replace(/^https?:\/\/[^/]+/, ''), h1: await page.getByRole('heading', { level: 1 }).first().innerText().catch(() => null) })); throw new Error('the set-up form is not on the page') }
  await page.getByLabel('Time zone').selectOption('Europe/London')
  const device = await page.getByTestId('setup-device-zone').count()
  await page.getByRole('button', { name: 'Open the household' }).click()
  await page.getByRole('button', { name: 'Open the household' }).waitFor({ state: 'detached', timeout: 60_000 })
  await page.waitForLoadState('networkidle').catch(() => undefined); await page.waitForTimeout(1200)
  const kept = await page.evaluate(async () => { const r = await fetch('/api/session', { credentials: 'same-origin' }); return r.ok ? ((await r.json()) as { profile?: { timeZone?: string } }).profile?.timeZone ?? null : `status ${r.status}` })
  const line = await page.getByTestId('zone-line').innerText().catch(() => null)
  console.log(JSON.stringify({ chose: 'Europe/London', deviceLineAfterChoosing: device, profileTimeZone: kept, shellLine: line }))
  await e.context.close()
} finally { await b.close() }
