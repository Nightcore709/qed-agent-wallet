/**
 * The judges' demonstration without an account (R15, section 9 of the owner's 28 November directive): in a fresh browser with no
 * cookies, a signed-out visitor opens the address, follows the one link, and reaches the recorded demonstration with its figures and
 * its first evidence case verified, in under a minute. The test measures the time and the number of interactions, and fails above
 * 60 s. It asserts that every request the page made was a read of the public files or of the (signed-out) session, that none returned
 * a household's data, that every state-changing route of the API refuses a context with no session, and that the page is usable at
 * 1440, 390 and 320 px and has no axe violation. Its own stack (no wallet, no model): the public page reads files only.
 * R17 I-JUDGE: the page opens with the judge's three-minute tour (its first heading; browser/tests/r17-i-judge.spec.ts drives its
 * taps); the demonstration follows it, one heading level down, and is otherwise as it was.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { AxeBuilder } from '@axe-core/playwright'
import { expect, type Page, test } from '../support/test.ts'
import { DEMO_FOLDER, type DemoRecord, demoLineWords, demoWords } from '../../shared/judge.ts'
import { APP, extraPort, startExtraStack } from '../support/stack.ts'
import { evidenceDir } from '../support/evidence-dir.ts'

const PORT = Number(process.env.QED_JUDGE_PUBLIC_PORT ?? extraPort(40))
const SHOTS = process.env.QED_SHOTS ?? evidenceDir(['design', 'r15-judge-public'])
const demo = JSON.parse(readFileSync(join(APP, 'evidence', DEMO_FOLDER, 'demo.json'), 'utf8')) as DemoRecord
const words = demoWords(demo)
const PUBLIC = /^\/api\/judge\/(demo|demo\/cases\/[^/]+|recorded|recorded\/[^/]+\/cases\/[^/]+|adversarial|october)$|^\/api\/session$/

test.describe.configure({ mode: 'serial' })
let s: Awaited<ReturnType<typeof startExtraStack>>
test.beforeAll(async () => { s = await startExtraStack(PORT, { QED_AI_PROVIDER: 'none', QED_REQUESTS_PER_MINUTE: '6000' }) })
test.afterAll(async () => { await s?.stop() })

test('a signed-out visitor reaches the demonstration, with its first evidence case verified, in under a minute', async ({ browser }) => {
  test.setTimeout(120_000)
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  expect(await context.cookies()).toEqual([])
  const page = await context.newPage()
  // Every request is recorded when it is sent, with the screen that sent it: the first screen is the address the visitor
  // opened ('/'), before the link is followed. (Counting the answers read by the time the link showed put the first screen's
  // passkey autofill on either side, by when its answer's body was read: sent 400 ms before the click, it was counted as the
  // demonstration's in a run of 11 Dec.) The answers are read before anything is checked, and, as before, a request that
  // was never answered is not counted.
  const sent: { method: string; path: string; status: number; body: string; first: boolean; answered: boolean }[] = []
  const answered: Promise<void>[] = []
  page.on('request', (q) => {
    const u = new URL(q.url())
    if (!u.pathname.startsWith('/api/')) return
    const x = { method: q.method(), path: u.pathname, status: 0, body: '', first: new URL(page.url()).pathname === '/', answered: false }
    sent.push(x)
    answered.push(q.response().then(async (r) => { if (r) { x.answered = true; x.status = r.status(); x.body = await r.text().catch(() => '') } }, () => undefined))
  })
  let interactions = 0
  const t0 = Date.now()
  await page.goto(s.base); interactions++
  await expect(page.getByRole('link', { name: 'See how QED decides, no account needed' })).toBeVisible()
  // the sign-in form's own request for this device's passkeys (autofill) is made on the first screen; the demonstration makes none
  await page.getByRole('link', { name: 'See how QED decides, no account needed' }).click(); interactions++
  // R17 I-JUDGE: the page opens with the judge's three-minute tour; the demonstration follows it, one heading level down
  await expect(page.getByRole('heading', { level: 1, name: 'QED in three minutes' })).toBeVisible()
  await expect(page.getByRole('heading', { level: 2, name: 'How QED decides' })).toBeVisible()
  // the consequence first, in the record's own words and figures
  await expect(page.getByText(words.consequence, { exact: true })).toBeVisible()
  const figures = page.getByRole('list', { name: 'The four figures' }).or(page.getByLabel('The four figures'))
  for (const f of words.headline) await expect(figures.getByText(f.text, { exact: true }).first()).toBeVisible()
  // the six steps in order, each with its line
  const steps = page.getByRole('list', { name: 'The decision, in six steps' }).locator(':scope > li')
  await expect(steps).toHaveCount(6)
  // the record's own line, read as the page reads it (R17 I-WORDS: the scripted agent said as an exact replay under the same checks)
  for (const [i, st] of demo.steps.entries()) await expect(steps.nth(i)).toContainText(demoLineWords(st.line))
  // the first evidence case, opened one press away and verified in this browser
  // each step's detail, with its evidence case, sits behind its own disclosure: open it, then check
  await steps.first().getByText('Details of this step').click(); interactions++
  await steps.first().getByRole('button', { name: /check the evidence/i }).click(); interactions++
  await expect(steps.first().getByText(/Every hash matches, recomputed in this browser/)).toBeVisible()
  const elapsedMs = Date.now() - t0
  await page.screenshot({ path: join(mkdirSync(SHOTS, { recursive: true }) ?? SHOTS, '01-demonstration-1440.png'), fullPage: true })
  // the sign-in way stays one plain link
  await expect(page.getByRole('link', { name: 'Sign in to run it yourself' }).first()).toBeVisible()

  // what the page asked of the server: reads of public files and the signed-out session, and nothing else
  await Promise.all(answered)
  const seen = sent.filter((x) => x.answered)
  expect(seen.filter((x) => x.first && x.path !== '/api/session' && x.path !== '/api/auth/passkey/login/begin').map((x) => `${x.method} ${x.path} ${x.status}`), 'the first screen asks for the session and the passkey autofill only').toEqual([])
  const bad = seen.filter((x) => !x.first).filter((x) => x.method !== 'GET' || !PUBLIC.test(x.path) || x.status !== 200)
  expect(bad.map((x) => `${x.method} ${x.path} ${x.status}`)).toEqual([])
  const session = JSON.parse(seen.find((x) => x.path === '/api/session')!.body) as Record<string, unknown>
  expect(session.authenticated).toBe(false)
  expect(Object.keys(session).filter((k) => ['user', 'profile', 'workspace', 'email', 'csrf', 'sessions'].includes(k))).toEqual([])
  for (const x of seen) expect(x.body, x.path).not.toMatch(/"(handle|displayName|csrf|passwordHash|pw_hash)"/)
  expect(await context.cookies()).toEqual([])

  const result = { measuredAt: new Date().toISOString(), elapsedMs, interactions, steps: ['open the address (page load)', 'follow "See how QED decides, no account needed" (click)', 'open the first step\'s details (click)', 'check the first evidence case (click)'], requests: seen.map((x) => `${x.method} ${x.path} ${x.status}`), limitMs: 60_000 }
  writeFileSync(join(SHOTS, 'time-to-demonstration.json'), `${JSON.stringify(result, null, 1)}\n`)
  console.log(`time to the demonstration with its first case verified: ${elapsedMs} ms in ${interactions} interactions`)
  expect(elapsedMs, 'the whole path takes under a minute').toBeLessThan(60_000)
  await context.close()
})

test('every state-changing route refuses a context with no session, and a public path accepts no change', async ({ browser }) => {
  test.setTimeout(180_000)
  const context = await browser.newContext()
  const rows = readFileSync(join(APP, 'docs', 'PERMISSIONS.md'), 'utf8').split('\n').map((l) => /^\| (POST|PATCH|PUT|DELETE) \| `([^`]+)` \| yes \|/.exec(l)).filter((m): m is RegExpExecArray => !!m)
  expect(rows.length).toBeGreaterThan(150)
  const bad: string[] = []
  for (const [, method, path] of rows) {
    const r = await context.request.fetch(`${s.base}${path!.replace(/:[a-z]+/gi, 'x')}`, { method, headers: { 'content-type': 'application/json', 'x-qed-client': 'web' }, data: '{}' })
    if (r.status() !== 401) bad.push(`${method} ${path} -> ${r.status()}`)
  }
  expect(bad).toEqual([])
  for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const r = await context.request.fetch(`${s.base}/api/judge/demo`, { method: m, headers: { 'content-type': 'application/json', 'x-qed-client': 'web' }, data: '{}' })
    expect([404, 405]).toContain(r.status())
  }
  expect((await context.request.get(`${s.base}/api/judge`)).status()).toBe(401)
  expect((await context.request.get(`${s.base}/api/home`)).status()).toBe(401)
  await context.close()
})

async function overflow(page: Page): Promise<number> { return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth) }

for (const [w, h] of [[1440, 900], [390, 844], [320, 640]] as const) {
  test(`the page and the way in are usable at ${w} px, by keyboard, with no axe violation`, async ({ browser }) => {
    test.setTimeout(120_000)
    const context = await browser.newContext({ viewport: { width: w, height: h } })
    const page = await context.newPage()
    mkdirSync(SHOTS, { recursive: true })
    await page.goto(s.base)
    const link = page.getByRole('link', { name: 'See how QED decides, no account needed' })
    await expect(link).toBeVisible()
    expect(await overflow(page), 'no sideways scroll on the first screen').toBeLessThanOrEqual(0)
    await page.screenshot({ path: join(SHOTS, `02-first-screen-${w}.png`) })
    // the link is reachable and works by keyboard alone
    await link.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { level: 1, name: 'QED in three minutes' })).toBeVisible()
    await expect(page.getByRole('heading', { level: 2, name: 'How QED decides' })).toBeVisible()
    await expect(page.getByText(words.consequence, { exact: true })).toBeVisible()
    await page.getByText('Details of this step').first().click()
    await page.getByRole('button', { name: /check the evidence/i }).first().focus()
    await page.keyboard.press('Enter')
    await expect(page.getByText(/Every hash matches, recomputed in this browser/).first()).toBeVisible()
    // the rest of the page is read, then checked
    await expect(page.getByRole('heading', { name: 'Other evidence, kept apart from the demonstration' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'October public-chain evidence' })).toBeVisible()
    await expect(page.getByText(/actual-model adversarial evaluation/i).first()).toBeVisible()
    expect(await overflow(page), 'no sideways scroll on the demonstration').toBeLessThanOrEqual(0)
    await page.screenshot({ path: join(SHOTS, `03-demonstration-${w}.png`), fullPage: true })
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.screenshot({ path: join(SHOTS, `04-top-${w}.png`) })
    const r = await new AxeBuilder({ page: page as never }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
    expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((x) => x.target.join(' ')).join(', ')}`)).toEqual([])
    await context.close()
  })
}

for (const scheme of ['light', 'dark'] as const) {
  for (const [w, h] of [[1440, 900], [390, 844]] as const) {
    test(`the first screen at ${w} px (${scheme}): the tour, then the scene, the question, the consequence, the four cards and the sum, nothing technical`, async ({ browser }) => {
      const context = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: scheme })
      const page = await context.newPage()
      mkdirSync(SHOTS, { recursive: true })
      await page.goto(`${s.base}/judge`)
      await expect(page.getByRole('heading', { level: 2, name: 'How QED decides' })).toBeVisible()
      const sum = page.getByText(words.sumLine, { exact: true })
      await expect(sum).toBeVisible()
      await expect(page.getByText(demo.scene)).toBeVisible()
      for (const f of words.headline) await expect(page.getByLabel('The four figures').getByText(f.text, { exact: true })).toBeVisible()
      // exactly true to the paisa
      const fig = (id: string): bigint => BigInt(demo.figures.find((x) => x.id === id)!.paise)
      expect(fig('bankAfter')).toBe(fig('mustStay') + fig('freeToUse'))
      // R17 I-JUDGE: the first screen is the judge's tour, all five steps of it at 1440 px; the demonstration's sum line follows it
      if (w >= 1440) { const last = (await page.getByRole('list', { name: 'The tour, in order' }).locator(':scope > li').nth(4).boundingBox())!; expect(last.y + last.height, 'the tour is on the first screen without scrolling').toBeLessThanOrEqual(h) }
      // nothing technical on the first screen: route names and field paths are in the closed "Where each figure comes from"
      const top = await page.evaluate(() => { const d = document.querySelector('details.jg-expert'); return (document.querySelector('.jg-demo')?.textContent ?? '').replace(d?.textContent ?? '', '') })
      expect(top).not.toMatch(/\/api\/|liquidity\.|overview\.|worst\.cushion/)
      await page.screenshot({ path: join(SHOTS, `05-first-screen-${w}-${scheme}.png`) })
      const step3 = page.getByRole('region', { name: 'Independent financial check' })
      await step3.scrollIntoViewIfNeeded()
      await page.screenshot({ path: join(SHOTS, `06-step3-${w}-${scheme}.png`) })
      const step5 = page.getByRole('region', { name: 'Refused alternative' })
      await step5.scrollIntoViewIfNeeded()
      await page.screenshot({ path: join(SHOTS, `07-step5-${w}-${scheme}.png`) })
      await context.close()
    })
  }
}

test('the visible text, every disclosure opened, holds no escape sequence and no placeholder word', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  await page.goto(`${s.base}/judge`)
  await expect(page.getByRole('heading', { level: 2, name: 'How QED decides' })).toBeVisible()
  await expect(page.getByText('Details of this step').first()).toBeVisible()
  // open every disclosure, then read what a person can read
  await page.evaluate(() => document.querySelectorAll('details').forEach((d) => { d.open = true }))
  await expect(page.getByText('Other evidence, kept apart from the demonstration')).toBeVisible()
  const text = await page.locator('main').innerText()
  expect(text.length).toBeGreaterThan(3000)
  expect(text.match(/\\u[0-9a-fA-F]{4}|\\u\{|\\x[0-9a-fA-F]{2}|\\n|\\t|\\"|\\'/g) ?? []).toEqual([])
  expect(text.match(/\b(undefined|NaN|null)\b|\[object/g) ?? []).toEqual([])
  await context.close()
})
