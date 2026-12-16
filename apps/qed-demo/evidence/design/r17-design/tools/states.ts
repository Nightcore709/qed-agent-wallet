// R17 design lane, item 1: the wallet's lead card in each state it can be in. The seeded household's wallet is owned, holds tokens
// and has a mandate; the other states are shown by altering the page's own reading (/api/vault) IN THE BROWSER before the page draws
// it. Nothing on the chain or the server changes, nothing is signed: this is a picture of how the card reads, not a test of the
// wallet. States: holding (as seeded), paused, empty, no-mandate, offered.
//
//   QED_WALK_BASE=… QED_DEMO_ACCOUNTS=… node evidence/design/r17-design/tools/states.ts <out dir> <account> [widths=1440,375] [themes=dark,light]
import { mkdirSync, writeFileSync } from 'node:fs'
import { chromium, type Page } from '@playwright/test'
const { enter } = await import('../../../../browser/support/r15.ts')
const [out, account, widthsArg = '1440,375', themesArg = 'dark,light'] = process.argv.slice(2)
if (!out || !account) { console.error('usage: states.ts <out dir> <account> [widths] [themes]'); process.exit(2) }
mkdirSync(out, { recursive: true })
type Vault = { state: null | { provisioned: boolean; mandate: unknown; treasury: Record<string, unknown> }; workspace: null | { status: string } }
const ALTER: Record<string, (v: Vault) => void> = {
  holding: () => undefined,
  paused: (v) => { if (v.state) v.state.treasury.paused = true },
  empty: (v) => { if (v.state) Object.assign(v.state.treasury, { balance: '0', free: '0', ringFenced: '0', openLiabilities: '0' }) },
  'no-mandate': (v) => { if (v.state) v.state.mandate = null },
  offered: (v) => { if (v.state) { v.state.provisioned = false; v.state.mandate = null; Object.assign(v.state.treasury, { balance: '0', free: '0', ringFenced: '0', openLiabilities: '0' }) } if (v.workspace) v.workspace.status = 'awaiting-acceptance' },
}
const b = await chromium.launch({ channel: 'chrome' })
const rows: Record<string, unknown>[] = []
for (const w of widthsArg.split(',').map(Number)) {
  const e = await enter(b as never, account, { width: w, height: w < 600 ? 844 : 900 })
  const page = e.page as unknown as Page
  let alter: (v: Vault) => void = () => undefined
  await page.route('**/api/vault', async (route) => {
    const res = await route.fetch()
    const body = (await res.json()) as Vault
    alter(body)
    await route.fulfill({ response: res, json: body })
  })
  for (const theme of themesArg.split(',')) {
    await page.emulateMedia({ colorScheme: theme === 'light' ? 'light' : 'dark', reducedMotion: 'reduce' })
    for (const [name, fn] of Object.entries(ALTER)) {
      alter = fn
      await page.goto('/vault'); await page.waitForLoadState('networkidle').catch(() => undefined); await page.waitForTimeout(900)
      const card = page.locator('.vt-lead').first()
      await card.waitFor({ timeout: 15_000 })
      await page.evaluate((css) => { const sheet = new CSSStyleSheet(); sheet.replaceSync(css); document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet] }, '.topbar,.dock,.app::before,.app::after,.banner,.pres-note{visibility:hidden!important}')
      const file = `${out}/wallet-${name}-${w}-${theme}.png`
      await card.screenshot({ path: file })
      const text = (await card.innerText()).replace(/\s+/g, ' ').trim()
      const next = await card.locator('.vt-lead-next').innerText().then((t) => t.replace(/\s+/g, ' ').trim()).catch(() => '')
      const act = await card.locator('.vt-lead-next a, .vt-lead-next button').first().evaluate((n) => `${n.tagName.toLowerCase()} "${(n.textContent ?? '').trim()}"${n instanceof HTMLAnchorElement ? ` -> ${n.getAttribute('href')}` : ''}`).catch(() => 'none')
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      rows.push({ account, state: name, width: w, theme, stand: await card.getAttribute('data-stand'), words: text.split(' ').length, next, act, sideways: over, file })
      console.log(`${name} @${w} ${theme}: ${text.split(' ').length} words | next: ${next} | ${act} | sideways ${over}px`)
    }
  }
  await e.context.close()
}
writeFileSync(`${out}/wallet-states.json`, JSON.stringify(rows, null, 1) + '\n')
await b.close()
