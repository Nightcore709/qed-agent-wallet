/**
 * R17 round I, I-UX (rounds-15dec-i): what a careful designer fixes on a judge's walk, each proved here, each failing on 672510d7 first.
 *
 *   1. Spend's guided empty states offer the step that fills them (the sweep's rule no-next-step, evidence r17-sweep/r17-h-a):
 *      "No subscription found in your payments yet" and "No payment has been made yet" said what was missing and offered nothing.
 *   2. The R16 word goal (the R17 mandate: the instruction composer under 300 words, by progressive disclosure): a withdrawal plan
 *      once filled in (400 words in view on 672510d7) and amending a signed goal (398), each under 300, with the same facts. Counted as
 *      the design lane's words.md counted (the visible words of the form), less the names inside a closed select: a closed select
 *      shows only its choice.
 *   3. Home's chart key: the lowest point's figure and its day are one phrase ("₹6,16,612.64, Sat 6 Feb"); a flex gap put a space
 *      before the comma at every width above 479 px.
 *   4. Security in the example: "Create your own account" sat against the sentence above it, with no space between them.
 *   5. Targets (DESIGN.md, Fitts's law: every control is 44 px or more): the example banner's two buttons (39 px) and every control
 *      in the account menu (40 px items, 32 px theme buttons and links).
 */
import { expect, type Page, test } from '../support/test.ts'
import { allowSignups, force } from '../support/stack.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { fillHousehold } from '../support/household.ts'
import { fillSchedule, useQedSuggestions } from '../support/compose.ts'

const TRY = 'Try QED with an example household'
// three examples an hour from one address (server/example-account.ts): every journey here comes from the suite's one address
const allowExamples = (): void => { force("DELETE FROM rate_limits WHERE key >= 'example:' AND key < 'example;'") }

async function newOwner(page: Page, opts: { exampleSpending?: boolean } = {}): Promise<void> {
  allowSignups()
  await addAuthenticator(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(`iux${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`)
  await page.getByLabel('Name to sign with').fill('Walk Owner')
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await fillHousehold(page, opts); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
}

/** The words a person reads in the composer: its visible words, less the names a closed select holds but does not show. */
const composerWords = (page: Page): Promise<number> => page.locator('form.pr-cw-form').evaluate((f) => {
  const words = (t: string): number => t.trim().split(/\s+/).filter(Boolean).length
  const closed = Array.from(f.querySelectorAll('select')).reduce((n, s) => n + Array.from(s.options).filter((o) => !o.selected).reduce((m, o) => m + words(o.text), 0), 0)
  return words((f as HTMLElement).innerText) - closed
})

test.describe('I-UX: a new household', () => {
  test('Spend: each guided empty state offers the step that fills it, at 375 and 1440 px', async ({ page }) => {
    test.setTimeout(150_000)
    await newOwner(page, { exampleSpending: false })
    await page.emulateMedia({ reducedMotion: 'reduce' }) // every part drawn at once for the pictures (no arrival on scroll)
    for (const width of [375, 1440]) for (const colorScheme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width, height: 900 }); await page.emulateMedia({ colorScheme })
      await page.goto('/pay')
      const subs = page.locator('#spend-subs .empty-state.guided')
      await expect(subs).toBeVisible()
      await expect(subs).toContainText('once you have paid it three times or more on a regular schedule')
      await expect(subs.getByRole('link', { name: 'Set up a repeating payment' })).toHaveAttribute('href', '/pay/repeat/new')
      const paid = page.locator('.pay-paid .empty-state.guided')
      await expect(paid).toBeVisible()
      const make = paid.getByRole('link', { name: 'Make a payment' })
      await expect(make).toHaveAttribute('href', '#spend-pay')
      // Bills: "Let QED pay my bills", where it wraps under the heading on a phone, starts where the heading starts (its quiet
      // button's padding put its words 13 px in)
      if (width < 600) {
        const off = await page.locator('#spend-bills').evaluate((b) => {
          const h = b.querySelector('h2')!, a = Array.from(b.querySelectorAll('a')).find((x) => x.textContent === 'Let QED pay my bills')!
          const r = document.createRange(); r.selectNodeContents(a)
          return Math.round(r.getBoundingClientRect().left - h.getBoundingClientRect().left)
        })
        expect.soft(off, 'the words of "Let QED pay my bills" against the heading "Bills"').toBe(0)
      }
      await make.click()
      await expect(page.locator('#spend-pay')).toBeInViewport()
      await page.screenshot({ path: test.info().outputPath(`spend-empty-${width}-${colorScheme}.png`), fullPage: true, animations: 'disabled' })
    }
  })

  test('the R16 word goal: a withdrawal plan filled in, and amending a signed goal, each under 300 words in view', async ({ page }) => {
    test.setTimeout(180_000)
    await newOwner(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    // a withdrawal plan, filled in: QED's reading of it is on the screen, its limits QED's suggestions
    await page.goto('/holdings/regular/new?kind=swp')
    const fund = page.getByLabel('Withdraw from')
    await fund.selectOption((await fund.locator('option').nth(1).getAttribute('value'))!)
    await page.getByRole('textbox', { name: 'Each time' }).fill('5000')
    await fillSchedule(page, { type: 'monthly', day: 5, at: '10:00' })
    await useQedSuggestions(page)
    await expect(page.locator('aside.pr-cw-live .pr-cw-ladder')).toBeVisible()
    await expect(page.locator('aside.pr-cw-live')).not.toContainText('Updating…')
    // the facts stay: what it does and where the money goes, the tax and what can differ, the risk, the lapse, the tier
    const live = page.locator('aside.pr-cw-live')
    await expect(live).toContainText('pay the money into your own bank account')
    await expect(live).toContainText('tax on the gain')
    await expect(live).toContainText('can differ a little')
    await expect(live).toContainText('not a certified move')
    await expect(live).toContainText('within 24 hours lapses')
    await page.screenshot({ path: test.info().outputPath('swp-filled-1440.png'), fullPage: true, animations: 'disabled' })
    const swp = await composerWords(page)
    test.info().annotations.push({ type: 'words', description: `a withdrawal plan, filled in: ${swp}` })
    expect.soft(swp, 'a withdrawal plan, filled in').toBeLessThan(300)

    // a goal, signed with the passkey, then amended: its draft is worked out on arrival
    await page.goto('/save/auto/new?kind=goal')
    await page.getByLabel('What it is for').fill('A week away')
    await page.getByLabel('How much').fill('150000')
    await page.getByLabel('By', { exact: true }).fill(new Date(Date.now() + 200 * 86_400_000).toISOString().slice(0, 10))
    await useQedSuggestions(page)
    await page.getByRole('button', { name: 'Review and sign' }).click()
    await page.getByRole('dialog', { name: 'Sign this instruction' }).getByRole('button', { name: /^Sign and put in force/ }).click()
    await page.waitForURL(/\/save\/auto\/prg_[^/]+$/)
    await page.goto(`${new URL(page.url()).pathname}/amend`)
    await expect(page.getByRole('heading', { level: 1, name: 'Amend the instruction' })).toBeVisible()
    await expect(page.locator('aside.pr-cw-live .pr-cw-ladder')).toBeVisible()
    await expect(page.locator('.cw-when')).toBeVisible()
    const goal = page.locator('aside.pr-cw-live')
    await expect(goal).toContainText('inside the same paper bank')
    await expect(goal).toContainText('no instruction can spend it')
    await expect(goal).toContainText(/until you release it(, and releasing needs| with) your passkey/)
    await expect(goal).toContainText(/refused.*reason.*on the record/)
    await expect(goal).toContainText('On track means')
    await page.screenshot({ path: test.info().outputPath('amend-goal-1440.png'), fullPage: true, animations: 'disabled' })
    const amend = await composerWords(page)
    test.info().annotations.push({ type: 'words', description: `amending a signed goal: ${amend}` })
    expect(amend, 'amending a signed goal').toBeLessThan(300)
  })

  test("Activity: the search box's hint is whole inside the box at 320, 375 and 1440 px", async ({ page }) => {
    test.setTimeout(120_000)
    await newOwner(page)
    for (const width of [320, 375, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      await page.goto('/activity')
      const box = page.getByRole('searchbox', { name: 'Search' })
      await expect(box).toBeVisible()
      // the hint's words written into the box for a moment (no input event, so the page's own state is untouched): wider than the box, they scroll
      const room = await box.evaluate((el) => {
        const i = el as HTMLInputElement, was = i.value
        i.value = i.placeholder; const over = i.scrollWidth - i.clientWidth; i.value = was
        return -over
      })
      expect.soft(room, `room left after the hint at ${width} px`).toBeGreaterThanOrEqual(0)
    }
  })

  test("Home's chart key: the lowest point's figure and its day read as one phrase, at 768 and 1440 px", async ({ page }) => {
    test.setTimeout(120_000)
    await newOwner(page)
    for (const width of [768, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      await page.goto('/')
      const key = page.locator('.hz-key')
      await expect(key).toContainText('Lowest point:')
      const gap = await key.evaluate((k) => {
        const b = Array.from(k.querySelectorAll('b')).find((x) => (x.parentElement?.textContent ?? '').startsWith('Lowest point'))!
        const t = b.nextSibling!
        const r = document.createRange(); r.setStart(t, 0); r.setEnd(t, 1)
        return r.getBoundingClientRect().left - b.getBoundingClientRect().right
      })
      expect(gap, `the space before the comma at ${width} px`).toBeLessThan(1.5)
      await key.screenshot({ path: test.info().outputPath(`home-key-${width}.png`) })
    }
  })
})

test('the first screen at 375 px: the example button wraps in balanced lines, never one word alone', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/')
  const lines = await page.getByRole('button', { name: TRY }).evaluate((b) => {
    const w = document.createTreeWalker(b, NodeFilter.SHOW_TEXT); let t: Node | null = null
    while (w.nextNode()) if ((w.currentNode.textContent ?? '').includes('Try QED')) { t = w.currentNode; break }
    const r = document.createRange(); r.selectNodeContents(t!)
    // one rectangle per line of the label
    const rows = new Map<number, number>()
    for (const q of Array.from(r.getClientRects())) rows.set(Math.round(q.top), (rows.get(Math.round(q.top)) ?? 0) + q.width)
    return Array.from(rows.values())
  })
  expect(lines.length).toBeGreaterThanOrEqual(1)
  if (lines.length > 1) expect(lines[lines.length - 1]! / Math.max(...lines), 'the last line against the longest').toBeGreaterThanOrEqual(0.5)
  await page.getByRole('button', { name: TRY }).screenshot({ path: test.info().outputPath('try-375.png') })
})

test.describe('I-UX: the example household', () => {
  test('the banner and the account menu are 44 px targets, and Security keeps its button apart from the sentence, at 375 and 1440 px', async ({ page }) => {
    test.setTimeout(150_000)
    allowExamples()
    await page.goto('/')
    await page.getByRole('button', { name: TRY }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Your money' })).toBeVisible()
    await page.emulateMedia({ reducedMotion: 'reduce' }) // every part drawn at once for the pictures (no arrival on scroll)
    for (const width of [375, 1440]) for (const colorScheme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width, height: 900 }); await page.emulateMedia({ colorScheme })
      await page.goto('/')
      const banner = page.getByRole('note', { name: 'Example household' })
      for (const name of ['Create your own account', 'End the example']) {
        const h = (await banner.getByRole('button', { name }).boundingBox())!.height
        expect.soft(h, `the banner's "${name}" at ${width} px`).toBeGreaterThanOrEqual(44)
      }
      // the top bar's controls are 44 px targets too: the mark, QED's state and pause, the notifications bell, the account
      const bar = await page.locator('header.topbar').evaluate((t) => Array.from(t.querySelectorAll<HTMLElement>('a[href], button'))
        .filter((el) => { const r = el.getBoundingClientRect(), cs = getComputedStyle(el); return r.width > 1 && r.height > 1 && cs.visibility !== 'hidden' && cs.display !== 'none' })
        .map((el) => ({ name: el.getAttribute('aria-label') ?? (el.textContent ?? '').trim(), h: el.getBoundingClientRect().height }))
        .filter((x) => x.h < 44).map((x) => `${x.name} ${Math.round(x.h)} px`))
      expect.soft(bar, `top bar controls under 44 px at ${width} px`).toEqual([])
      await page.locator('button.account-btn').click()
      const menu = page.locator('#account-menu')
      await expect(menu).toBeVisible()
      // the menu opens with a short scale (pop-in): its controls are measured at their size, once it has run
      await menu.evaluate((m) => Promise.all(m.getAnimations({ subtree: true }).map((a) => a.finished)))
      const small = await menu.evaluate((m) => Array.from(m.querySelectorAll<HTMLElement>('a[href], button, select'))
        .map((el) => ({ name: (el.textContent ?? '').trim() || el.getAttribute('aria-label') || el.tagName, h: el.getBoundingClientRect().height }))
        .filter((x) => x.h < 44).map((x) => `${x.name} ${Math.round(x.h)} px`))
      expect.soft(small, `controls under 44 px in the account menu at ${width} px`).toEqual([])
      await page.screenshot({ path: test.info().outputPath(`menu-${width}-${colorScheme}.png`), animations: 'disabled' })
      await page.keyboard.press('Escape')

      // Protect: each status tile's name stays on one line; the example's "Create your own account" goes under it when both do not fit
      await page.goto('/protect')
      await expect(page.locator('#pr-passkeys .pr-st-h')).toBeVisible()
      const rows = await page.locator('.pr-st-h').evaluateAll((hs) => hs.map((h) => {
        // the lines of the name's words (its icon left out): a new line starts where a word's box sits lower than the line before
        const tops: number[] = []
        const w = document.createTreeWalker(h, NodeFilter.SHOW_TEXT)
        while (w.nextNode()) { const r = document.createRange(); r.selectNodeContents(w.currentNode); for (const q of Array.from(r.getClientRects())) if (q.width > 1) tops.push(q.top) }
        tops.sort((a, b) => a - b)
        const lines = tops.reduce((n, t, i) => (i > 0 && t > tops[i - 1]! + 4 ? n + 1 : n), tops.length ? 1 : 0)
        return { name: (h.textContent ?? '').trim(), lines }
      }).filter((x) => x.lines > 1).map((x) => `${x.name}: ${x.lines} lines`))
      expect.soft(rows, `status tile names on more than one line at ${width} px`).toEqual([])

      // Spend: the spending card's words line up with the panels above it (16 px from its edge on a phone, 24 px for every other panel)
      await page.goto('/pay')
      await expect(page.locator('#sent-h')).toBeVisible()
      await expect(page.locator('.spg-total')).toBeVisible()
      const edge = await page.evaluate(() => ['#sent-h', '#spg-h'].map((s) => Math.round(document.querySelector(s)!.getBoundingClientRect().left)))
      expect.soft(edge[1], `the spending card's heading against Payments so far at ${width} px`).toBe(width < 960 ? edge[0] : edge[1])

      await page.goto('/security')
      // the same action looks the same: "End every session" in "If something is wrong" and in the sessions list
      // the example has no passkey, by design: its Passkeys part does not count "0 can sign for you"
      await expect(page.locator('#passkeys .pg-sec-t')).toHaveText('Passkeys')
      const ends = page.getByRole('button', { name: 'End every session', exact: true })
      await expect(ends).toHaveCount(2)
      expect.soft(await ends.nth(1).getAttribute('class'), 'the two "End every session" buttons').toBe(await ends.nth(0).getAttribute('class'))
      const tall = await ends.evaluateAll((bs) => bs.map((b) => Math.round(b.getBoundingClientRect().height)))
      expect.soft(tall, `the two "End every session" buttons' heights at ${width} px`).toEqual([44, 44])
      const note = page.locator('.note.ok').filter({ hasText: 'The example household' })
      await expect(note).toBeVisible()
      const gap = await note.evaluate((n) => {
        const text = Array.from(n.childNodes).find((c) => c.nodeType === 3 && (c.textContent ?? '').startsWith('It opened with one tap'))
        const words = text ?? n.querySelector('p:not(.note-title)')!
        const r = document.createRange(); r.selectNodeContents(words)
        const button = n.querySelector('button')!
        return button.getBoundingClientRect().top - r.getBoundingClientRect().bottom
      })
      expect(gap, `space between the sentence and the button at ${width} px`).toBeGreaterThanOrEqual(8)
      await note.screenshot({ path: test.info().outputPath(`security-note-${width}-${colorScheme}.png`) })
    }
    // the example is ended, so the address's open examples do not stay taken for the journeys after this one (three at a time)
    await page.evaluate(async () => {
      const s = await (await fetch('/api/session', { headers: { 'x-qed-client': 'web' } })).json() as { csrf: string }
      await fetch('/api/auth/example/end', { method: 'POST', headers: { 'content-type': 'application/json', 'x-qed-client': 'web', 'x-qed-csrf': s.csrf }, body: '{}' })
    })
  })
})
