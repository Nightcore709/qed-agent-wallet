// R17 design lane, DF-2: the rendered check. For a household in another currency, the instruction document's amount in words is read
// where a person reads it: in the composer's own copy of the document, and in the approval sheet that asks for the passkey. A goal is
// written (what it is for, how much, by when), the document is opened, "Review and sign" is pressed, the sheet is photographed and
// closed with Escape: nothing is signed, and closing withdraws the request. Where the household has a payee, a bills instruction too.
//
//   QED_WALK_BASE=… QED_DEMO_ACCOUNTS=… node evidence/design/r17-design/tools/words-check.ts <out dir> <account> [<account> …]
import { mkdirSync, writeFileSync } from 'node:fs'
import { chromium, type Page } from '@playwright/test'
const { enter } = await import('../../../../browser/support/r15.ts')
const [out, ...accounts] = process.argv.slice(2)
if (!out || !accounts.length) { console.error('usage: words-check.ts <out dir> <account> …'); process.exit(2) }
mkdirSync(out, { recursive: true })
const b = await chromium.launch({ channel: 'chrome' })
const results: Record<string, unknown>[] = []
const settle = async (page: Page): Promise<void> => { await page.waitForLoadState('networkidle').catch(() => undefined); await page.waitForTimeout(700) }
const inDays = (n: number): string => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)

for (const account of accounts) {
  const e = await enter(b as never, account, { width: 1440, height: 900 })
  const page = e.page as unknown as Page
  await page.goto('/'); await settle(page)
  const home = await page.evaluate(async () => ((await (await fetch('/api/session', { credentials: 'same-origin' })).json()) as { homeCurrency?: string }).homeCurrency ?? null)
  const read = async (kind: string, fill: () => Promise<boolean>): Promise<void> => {
    await page.goto(kind === 'goal' ? '/save/auto/new?kind=goal' : '/pay/repeat/new?kind=bills'); await settle(page)
    // an earlier visit's draft, if this tab kept one, is not what is checked
    const again = page.getByRole('button', { name: 'Start again from the usual figures' })
    if (await again.count()) { await again.click(); await settle(page) }
    if (!(await fill())) { results.push({ account, home, kind, skipped: 'nothing to fill it with (no payee on record)' }); return }
    await page.locator('aside.pr-cw-live .pr-cw-may').first().waitFor({ timeout: 20_000 })
    await settle(page)
    const may = (await page.locator('aside.pr-cw-live .pr-cw-may').allInnerTexts()).join(' ')
    // the composer's copy of the document, behind its one disclosure
    await page.locator('details.cw-all-fold > summary').click()
    await page.locator('.cw-all .idoc .doc-pay').first().waitFor({ timeout: 10_000 })
    const draftWords = await page.locator('.cw-all .idoc .doc-words').allInnerTexts()
    await page.locator('.cw-all .idoc').scrollIntoViewIfNeeded()
    await page.locator('.cw-all .idoc').screenshot({ path: `${out}/${account}-${kind}-document.png` })
    // the approval sheet: the same document, at the moment the passkey is asked for; closed with Escape, nothing signed
    await page.getByRole('button', { name: 'Review and sign' }).click()
    const sheet = page.locator('dialog[open]')
    await sheet.locator('.idoc .doc-pay').first().waitFor({ timeout: 20_000 })
    await page.waitForTimeout(500)
    const sheetWords = await sheet.locator('.idoc .doc-words').allInnerTexts()
    const sheetPay = (await sheet.locator('.idoc .doc-pay').allInnerTexts()).join(' ')
    await sheet.screenshot({ path: `${out}/${account}-${kind}-sheet.png` })
    const whole = (await sheet.innerText()).replace(/\s+/g, ' ')
    await page.keyboard.press('Escape'); await page.waitForTimeout(600)
    results.push({ account, home, kind, summarySays: may, documentSays: sheetPay, wordsInTheComposer: draftWords, wordsInTheSheet: sheetWords, namesTheRupee: /rupee|paise|lakh|crore|₹/i.test(`${draftWords.join(' ')} ${sheetWords.join(' ')}`), sheetNamesTheRupee: /rupee|paise|lakh|crore|₹/i.test(whole) })
  }
  await read('goal', async () => {
    await page.getByLabel('What it is for').fill('A week away')
    await page.getByLabel('How much').fill('1500.50')
    await page.getByLabel('By', { exact: true }).fill(inDays(200))
    return true
  })
  await read('bills', async () => {
    const boxes = page.locator('.pr-cw-payees input[type="checkbox"]')
    await page.waitForTimeout(600)
    if (!(await boxes.count())) return false
    await boxes.first().check()
    await page.getByLabel('Never pay a single bill above').fill('75.25')
    return true
  })
  await e.context.close()
}
writeFileSync(`${out}/words-check.json`, JSON.stringify(results, null, 1) + '\n')
for (const r of results) console.log(JSON.stringify(r))
await b.close()
