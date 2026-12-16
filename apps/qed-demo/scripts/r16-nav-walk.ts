// R16 navigation lane: the in-section instruction flows walked in a browser on a seeded stack, with a picture at each step.
// Signs in a seeded account (the seed's accounts file, read at run time; nothing printed), and for Grow, Save and Spend:
// opens the section's composer, changes a figure, opens the approval sheet (signs nothing), closes it, and checks where
// each step leaves the person and which section the bar marks. Then the old addresses, existing instructions, and the
// bar's active section on a list of routes.
//   QED_WALK_BASE=… QED_DEMO_ACCOUNTS=… node scripts/r16-nav-walk.ts <out dir> [account] [width]
import { mkdirSync } from 'node:fs'
import { chromium } from '@playwright/test'
const { enter } = await import('../browser/support/r15.ts')
const [out, account = 'returning', widthArg = '1440'] = process.argv.slice(2)
if (!out) { console.error('usage: r16-nav-walk.ts <out dir> [account] [width]'); process.exit(2) }
const w = Number(widthArg), h = w < 600 ? 844 : 900
mkdirSync(out, { recursive: true })
const b = await chromium.launch({ channel: 'chrome' })
const e = await enter(b as never, account, { width: w, height: h })
const page = e.page
await page.emulateMedia({ colorScheme: 'dark' })
const errs: string[] = []
page.on('pageerror', (x: Error) => errs.push('pageerror: ' + x.message.slice(0, 160)))
let n = 0
const settle = async () => { await page.waitForLoadState('networkidle').catch(() => undefined); await page.waitForTimeout(700) }
const where = async () => page.evaluate(() => {
  const vis = (el: Element) => { const r = (el as HTMLElement).getBoundingClientRect(); return r.width > 0 && r.height > 0 }
  return {
    url: location.pathname + location.search,
    bar: [...document.querySelectorAll('.dock a[aria-current="page"]')].filter(vis).map((a) => a.textContent?.trim()).join('+') || '(none)',
    tabs: [...document.querySelectorAll('.secnav a[aria-current="page"]')].filter(vis).map((a) => a.textContent?.trim()).join('+') || '',
    back: document.querySelector('main .crumb a')?.textContent?.trim() ?? '',
    h1: document.querySelector('main h1')?.textContent?.trim() ?? '',
  }
})
const step = async (name: string, shot = true) => {
  await settle()
  const s = await where()
  const file = `${out}/${account}-${w}-${String(++n).padStart(2, '0')}-${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.png`
  if (shot) await page.screenshot({ path: file })
  console.log(`${String(n).padStart(2, '0')} ${name} | url ${s.url} | bar ${s.bar}${s.tabs ? ` | tabs ${s.tabs}` : ''} | back "${s.back}" | h1 "${s.h1}"${shot ? ` | ${file}` : ''}`)
  return s
}
const closeSheet = async () => {
  const d = page.getByRole('dialog')
  const names = await d.getByRole('button').allTextContents()
  console.log(`   sheet buttons: ${names.map((x) => x.trim()).filter(Boolean).join(' / ')}`)
  const cancel = d.getByRole('button', { name: /^(Cancel|Not now|Close)/ }).first()
  if (await cancel.count()) await cancel.click(); else await page.keyboard.press('Escape')
}

const flows: { name: string; start: string; open: string; prepare: () => Promise<void> }[] = [
  { name: 'grow', start: '/holdings?tab=automate', open: '/holdings/regular/new', prepare: async () => { await page.getByLabel('With this much each time').fill('2500') } },
  { name: 'save', start: '/save', open: '/save/auto/new?kind=sweep', prepare: async () => { await page.getByLabel('Always keep in the bank').fill('150000') } },
  { name: 'spend', start: '/pay', open: '/pay/repeat/new', prepare: async () => { const box = page.locator('.pr-cw-payees input[type=checkbox]').first(); if (await box.count()) await box.check(); await page.getByLabel('Never pay a single bill above').fill('4000') } },
]
// QED_NAV_ONLY=1: only the old addresses, the existing instructions and the bar's active section
for (const f of process.env.QED_NAV_ONLY === '1' ? [] : flows) {
  try {
    await page.goto(f.start); await step(`${f.name} section`)
    await page.goto(f.open); await step(`${f.name} composer`)
    await f.prepare(); await page.waitForTimeout(1200); await step(`${f.name} configured`)
    // Back from the form, then Back in the browser: what was typed is still there
    await page.locator('main .crumb a').first().click(); await step(`${f.name} back link`, false)
    await page.goBack(); await settle()
    console.log(`   after Back: restored note ${await page.getByText('Your draft is back as you left it').count() ? 'shown' : 'NOT shown'}`)
    const keep = page.getByRole('button', { name: 'Keep it' }); if (await keep.count()) await keep.click()
    const review = page.getByRole('button', { name: 'Review and sign' })
    await review.scrollIntoViewIfNeeded(); await step(`${f.name} review`)
    if (await review.isDisabled()) { console.log(`   Review and sign is disabled for ${f.name}: ${(await page.locator('.pr-cw-refused, .pr-cw-sign .note').allTextContents()).join(' | ').slice(0, 300)}`) }
    else {
      await review.click(); await page.getByRole('dialog').waitFor({ timeout: 15000 }).catch(() => undefined)
      await step(`${f.name} approval sheet`)
      if (await page.getByRole('dialog').count()) { await closeSheet(); await step(`${f.name} after closing the sheet`) }
      else console.log(`   no sheet: ${(await page.locator('.pr-cw-conflicts, .problem, [role=alert]').allTextContents()).join(' | ').slice(0, 300)}`)
      // the draft's own page: its back link leads to the section
      const back = page.locator('main .crumb a').first(); if (await back.count()) { await back.click(); await step(`${f.name} back from the instruction`, false) }
    }
    // Cancel on the form returns to the section
    await page.goto(f.open); await settle()
    const keep2 = page.getByRole('button', { name: 'Keep it' }); if (await keep2.count()) await keep2.click()
    await page.getByRole('link', { name: 'Cancel' }).click(); await step(`${f.name} cancel`, false)
  } catch (x) { console.log(`   ${f.name} FAILED: ${(x as Error).message.slice(0, 300)}`); await page.screenshot({ path: `${out}/${account}-${w}-${f.name}-failed.png` }).catch(() => undefined) }
}

// the old addresses are replaced by the section's own
for (const old of ['/instructions/new?kind=invest', '/instructions/new?kind=rebalance', '/instructions/new?kind=sweep&from=/save', '/instructions/new?kind=goal', '/instructions/new?kind=bills&from=/pay', '/instructions/new?kind=exit', '/instructions/new?kind=split', '/instructions/new', '/save/auto/new', '/holdings/regular/new?kind=bills']) {
  try { await page.goto(old); await step(`old ${old}`, false) } catch (x) { console.log(`   ${old} FAILED: ${(x as Error).message.slice(0, 200)}`) }
}

// an existing instruction of each kind, opened at the old address
const programs = await page.evaluate(async () => { const r = await fetch('/api/programs', { credentials: 'same-origin' }); const j = await r.json() as { programs: { id: string; kind: string; state: string; title: string }[] }; return j.programs.map((p) => ({ id: p.id, kind: p.kind, state: p.state })) })
const seen = new Set<string>()
for (const p of programs) {
  if (seen.has(p.kind)) continue
  seen.add(p.kind)
  try {
    await page.goto(`/instructions/${p.id}`); const s = await step(`existing ${p.kind} (${p.state})`); if (!s.url.includes(p.id)) console.log('   the address lost the instruction')
    // its amendment, opened at the old address, is drawn in the same section
    if (p.state === 'active') { await page.goto(`/instructions/${p.id}/amend`); await step(`amend ${p.kind}`, false) }
  } catch (x) { console.log(`   existing ${p.kind} FAILED: ${(x as Error).message.slice(0, 200)}`) }
}
// the overview lists every rule, each linking into its own section
await page.goto('/instructions'); await settle()
console.log(`   Your rules rows link to: ${(await page.locator('.pr-il-what a').evaluateAll((as) => as.map((a) => a.getAttribute('href')))).join(' ')}`)

// the bar's active section
for (const r of ['/', '/accounts', '/pay', '/pay/repeat/new', '/save', '/save/auto/new', '/holdings', '/holdings?tab=automate', '/holdings/regular/new', '/holdings/lab', '/holdings/idea', '/earn', '/earn/bounties', '/protect', '/instructions', '/instructions/new?kind=exit', '/security', '/your-data', '/vault', '/safeguards', '/notifications', '/activity', '/passbook', '/tax', '/evidence', '/judge', '/business', '/workspace', '/workspace/desk', '/business/services', '/settle', '/about', '/readiness', '/more', '/ask']) {
  try { await page.goto(r); await step(`route ${r}`, false) } catch (x) { console.log(`   ${r} FAILED: ${(x as Error).message.slice(0, 200)}`) }
}
console.log(`page errors: ${errs.length}${errs.length ? ' ' + errs.slice(0, 5).join(' || ') : ''}`)
await e.context.close(); await b.close()
