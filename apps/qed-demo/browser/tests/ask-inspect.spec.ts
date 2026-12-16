/**
 * Ask, inspected (R15, ASK lane): the states of the 28 Nov regression at 1024, 768 and 320 px, at 200% zoom (a 640 px CSS
 * viewport at device scale 2), light and dark, with axe, and with the keyboard alone.
 *
 * The replies come from the suite's SCRIPTED TEST DOUBLE on an isolated stack, never a model. What is judged is QED's own
 * screen: the answer first; "What QED checked, figure by figure" (with the model's own replaced reply), the records the reply
 * rests on, and what is sent and to which model each closed until opened; nothing sideways; every control reachable by Tab and
 * never wholly under the pinned composer, the dock or the top bar.
 *
 * Screenshots are taken scrolled to the top of the state (a full-page shot draws the pinned composer across the middle), into
 * evidence/design/r15-ask/inspect/.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { AxeBuilder } from '@axe-core/playwright'
import { expect, type Page, test } from '../support/test.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { APP, query } from '../support/stack.ts'
import { openHouseholdIn } from '../support/household.ts'
import { evidenceDir } from '../support/evidence-dir.ts'

const SHOTS = evidenceDir(['design', 'r15-ask', 'inspect'])
const unique = (p: string) => `${p}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
const CONFIGS = [
  { name: '1024', width: 1024, height: 768, scale: 1 },
  { name: '768', width: 768, height: 1024, scale: 1 },
  { name: '320', width: 320, height: 640, scale: 1 },
  { name: 'zoom200', width: 640, height: 400, scale: 2 }, // a 1280 px window at 200%
] as const
const HINDI = 'छुट्टी के लिए 31 March 2027 तक USD 3,000 अलग रखें'

async function newDollarOwner(page: Page): Promise<void> {
  const handle = unique('insp')
  await page.goto('/')
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill(`Owner ${handle}`)
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await openHouseholdIn(page, 'USD', (sql, ...p) => query<{ profile_json: string | null }>(sql, ...p), handle)
}
/** Ask a question on a new conversation; the conversation's address. */
async function askNew(page: Page, q: string, ready: RegExp): Promise<string> {
  await page.goto('/ask')
  await page.getByLabel('Your question').fill(q)
  await page.getByRole('button', { name: 'Ask', exact: true }).click()
  await page.waitForURL(/\/ask\?c=cnv_/)
  await expect(page.getByText(ready).first()).toBeVisible({ timeout: 30_000 })
  return new URL(page.url()).pathname + new URL(page.url()).search
}

/** The focused control, and how much of it lies under something pinned to the window (0 to 1); null when it is a pinned bar itself or nothing. */
async function focusProbe(page: Page): Promise<{ control: string; hidden: number; under: string; inComposer: boolean } | null> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null
    if (!el || el === document.body) return null
    const r = el.getBoundingClientRect()
    if (r.height === 0 || r.width === 0) return null
    const control = `${el.tagName.toLowerCase()} ${(el.innerText || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').replace(/\s+/g, ' ').trim().slice(0, 50)}`
    const inComposer = !!el.closest('.ak-foot')
    if (el.closest('.topbar, .dock, .bottombar, .skip-link, dialog') || inComposer) return { control, hidden: 0, under: '', inComposer }
    if (r.bottom <= 0 || r.top >= window.innerHeight) return { control, hidden: 1, under: 'outside the window', inComposer }
    let hidden = 0, under = ''
    for (const [sel, name] of [['.topbar', 'the bar at the top'], ['.dock', 'the dock'], ['.ak-foot', 'the composer'], ['.bottombar', 'the tab bar']] as const) {
      const bar = document.querySelector(sel)
      if (!bar || getComputedStyle(bar).display === 'none') continue
      const b = bar.getBoundingClientRect()
      const part = Math.max(0, Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top)) / r.height
      if (part > hidden) { hidden = part; under = name }
    }
    return { control, hidden, under, inComposer }
  })
}
/** Tab through the page; every stop not wholly under a pinned bar; the names of the stops. */
async function walk(page: Page, presses = 90): Promise<{ stops: string[]; hidden: string[] }> {
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); window.scrollTo(0, 0) })
  const stops: string[] = [], hidden: string[] = []
  for (let i = 0; i < presses; i++) {
    await page.keyboard.press('Tab')
    const at = await focusProbe(page)
    if (!at) continue
    if (!stops.includes(at.control)) stops.push(at.control)
    if (at.hidden >= 0.99) hidden.push(`${at.control} (under ${at.under})`)
  }
  return { stops, hidden }
}
const noSideways = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1)
/** A viewport shot of the state, scrolled so that its top is at the top of the window: the newest turn, or the element named. */
async function shot(page: Page, file: string, selector?: string): Promise<void> {
  await page.evaluate((sel) => { const t = sel ? document.querySelector(sel) : [...document.querySelectorAll('.ak-turn')].at(-1); window.scrollTo(0, 0); t?.scrollIntoView({ block: 'start' }) }, selector)
  await page.waitForTimeout(250)
  await page.screenshot({ path: join(SHOTS, `${file}.png`) })
}
async function axe(page: Page, label: string, found: string[]): Promise<void> {
  const r = await new AxeBuilder({ page: page as never }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  for (const v of r.violations) found.push(`${label}: ${v.id} (${v.impact}) ${v.nodes.length} node(s): ${v.nodes[0]?.target.join(' ')}`)
}

test.use({ actionTimeout: 20_000 })
test('Ask inspected: sizes, zoom, light and dark, axe, keyboard; what is collapsed until opened', async ({ page, browser }) => {
  test.setTimeout(900_000)
  mkdirSync(SHOTS, { recursive: true })
  await addAuthenticator(page)
  await newDollarOwner(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  const c1 = await askNew(page, 'is this a right time to invest in the market', /What drives this/)
  const c2 = await askNew(page, HINDI, /QED was not sure whether this was a question or a request, so it drafted nothing\./)
  const c3 = await askNew(page, HINDI, /QED was not sure whether this was a question or a request, so it drafted nothing\./)

  // C3: the offered draft is pressed with the keyboard alone, and goes through the same validation as any draft
  const first = await walk(page, 60)
  expect(first.stops.join(' | ')).toMatch(/Draft: A savings goal of USD 3,000/)
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur() })
  for (let i = 0; i < 80; i++) { await page.keyboard.press('Tab'); const a = await focusProbe(page); if (a?.control.includes('Draft: A savings goal of USD 3,000')) break }
  await page.keyboard.press('Enter')
  // the button drafts the suggestion QED holds, by its id: no words are sent as the owner's, and the turn is QED's
  await expect(page.getByText(/QED drafted the model's suggestion as a proposal/)).toBeVisible({ timeout: 30_000 })
  await expect(page.locator('.ak-cards').first()).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText(/Not valid/)).toHaveCount(0)


  const state = await page.context().storageState()
  const problems: string[] = [], stopsSeen: Record<string, string[]> = {}
  for (const cfg of CONFIGS) {
    const ctx = await browser.newContext({ storageState: state, viewport: { width: cfg.width, height: cfg.height }, deviceScaleFactor: cfg.scale })
    const p = await ctx.newPage()
    for (const scheme of ['light', 'dark'] as const) {
      await p.emulateMedia({ colorScheme: scheme })
      const tag = `${cfg.name}-${scheme}`
      // S1: the timing answer: the answer first, everything else closed
      await p.goto(c1)
      await expect(p.getByText('What drives this').first()).toBeVisible({ timeout: 30_000 })
      for (const closed of ['details.ak-checks', 'details.ak-cites', 'details.ak-sent']) expect(await p.locator(closed).first().evaluate((d) => (d as HTMLDetailsElement).open), `${closed} at ${tag}`).toBe(false)
      await expect(p.getByText(/The model's own reply was not shown\. What QED found when it checked it:/)).toBeHidden()
      await expect(p.getByText(/Payees are sent only as anonymous labels/)).toBeHidden()
      await noSideways(p); await shot(p, `s1-answer-${tag}`); await axe(p, `S1 ${tag}`, problems)
      // S2: the same, every disclosure opened (light only)
      if (scheme === 'light') {
        await p.locator('details.ak-checks > summary').click(); await p.locator('details.ak-cites > summary').click()
        await expect(p.getByText(/The model's own reply was not shown\. What QED found when it checked it:/)).toBeVisible()
        await noSideways(p); await shot(p, `s2a-checked-${tag}`, 'details.ak-checks'); await shot(p, `s2b-rests-on-${tag}`, 'details.ak-cites'); await axe(p, `S2 ${tag}`, problems)
      }
      // S3: a request QED could not read: the line, and the offered draft
      await p.goto(c2)
      await expect(p.getByText('QED was not sure whether this was a question or a request, so it drafted nothing.')).toBeVisible({ timeout: 30_000 })
      await expect(p.getByRole('button', { name: 'Draft: A savings goal of USD 3,000' })).toBeVisible()
      await noSideways(p); await shot(p, `s3-unsure-${tag}`, '.ak-reply'); await axe(p, `S3 ${tag}`, problems)
      // S4: after the draft was pressed
      if (scheme === 'light') {
        await p.goto(c3)
        await expect(p.locator('.ak-cards').first()).toBeVisible({ timeout: 30_000 })
        await noSideways(p); await shot(p, `s4-drafted-${tag}`, '.ak-cards'); await axe(p, `S4 ${tag}`, problems)
      }
    }
    // the keyboard alone, in light, on the answer and on the offer
    await p.emulateMedia({ colorScheme: 'light' })
    for (const [name, url] of [['answer', c1], ['offer', c2]] as const) {
      await p.goto(url)
      await expect(p.locator('.ak-turn').first()).toBeVisible({ timeout: 30_000 })
      const w = await walk(p, 90)
      stopsSeen[`${cfg.name} ${name}`] = w.stops
      for (const h of w.hidden) problems.push(`keyboard ${cfg.name} ${name}: ${h}`)
      // a disclosure opens from the keyboard
      if (name === 'answer') {
        await p.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); window.scrollTo(0, 0) })
        let opened = false
        for (let i = 0; i < 90 && !opened; i++) {
          await p.keyboard.press('Tab')
          const a = await focusProbe(p)
          if (a?.control.includes('What QED checked')) { await p.keyboard.press('Enter'); opened = await p.locator('details.ak-checks').evaluate((d) => (d as HTMLDetailsElement).open) }
        }
        expect(opened, `the disclosure opens with Enter at ${cfg.name}`).toBe(true)
      }
    }
    await ctx.close()
  }
  writeFileSync(join(SHOTS, 'keyboard-and-axe.json'), JSON.stringify({ about: 'Scripted test double on an isolated stack; not a model.', problems, stopsSeen }, null, 1))
  const wide = Object.values(stopsSeen).flat().join(' | ')
  expect(wide).toMatch(/What QED checked/); expect(wide).toMatch(/Rests on/); expect(wide).toMatch(/Under a year/); expect(wide).toMatch(/Draft: A savings goal of USD 3,000/); expect(wide).toMatch(/What is sent, and to which model/)
  expect(problems).toEqual([])
})
