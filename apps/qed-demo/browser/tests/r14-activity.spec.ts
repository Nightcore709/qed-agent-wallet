/**
 * Activity: the page opens on ONE layout and stays there (no other layout drawn first and switched once the rows arrive,
 * even on a slow connection: the owner's R14 point), the filters sit on one baseline and no label or field overlaps
 * another, the amount and dates are behind "More filters", and the folders and the ledger each take keyboard focus with a
 * visible ring. R15 (the walk): what it opens on is the HISTORY, the ledger; the folders, which R14 opened on, are one
 * press away under "Records" (or the address's view=folders). A hold-to-confirm or any button here is presentation only;
 * it never authorises.
 */
import { expect, type Page, test } from '../support/test.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { extraPort, startExtraStack } from '../support/stack.ts'
import { fillHousehold } from '../support/household.ts' // R17 G-SETUP: every set-up field, typed

const PORT = Number(process.env.QED_R14_ACTIVITY_PORT ?? extraPort(116))
test.describe.configure({ mode: 'serial' })
let s: Awaited<ReturnType<typeof startExtraStack>>
test.beforeAll(async () => { s = await startExtraStack(PORT, {}) })
test.afterAll(async () => { await s?.stop() })

async function newOwner(page: Page): Promise<void> {
  await page.goto(`${s.base}/`)
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(`ac${Date.now().toString(36)}`)
  await page.getByLabel('Name to sign with').fill('Meera Iyer')
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)
}

test('Activity opens on its history without a flash, the folders are one press away, and its filters do not overlap', async ({ page }) => {
  test.setTimeout(180_000)
  await addAuthenticator(page)
  await newOwner(page)

  // a slow connection: the rows arrive 2.5 s late; at no frame before then, or after, is the OTHER layout (the folders) drawn
  await page.route('**/api/activity*', async (route) => { await new Promise((r) => setTimeout(r, 2500)); await route.continue() })
  await page.addInitScript(() => {
    ;(window as unknown as { __seen: string[] }).__seen = []
    const look = () => { const w = window as unknown as { __seen: string[] }; if (document.querySelector('.fold-shelf, [aria-label="Your records, filed"]')) w.__seen.push('folders-layout'); requestAnimationFrame(look) }
    requestAnimationFrame(look)
  })
  for (const how of ['direct', 'reload'] as const) {
    if (how === 'direct') await page.goto(`${s.base}/activity`); else await page.reload()
    // the history is what the page opens on: while the rows are read the ledger's own skeleton, then (a new household) that nothing has happened yet
    await expect(page.locator('.ac-skel, .ac-book, .ac-empty').first()).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Nothing has happened yet' })).toBeVisible()
    await page.waitForTimeout(1500)
    expect(await page.evaluate(() => (window as unknown as { __seen: string[] }).__seen), `${how}: the folders' layout was drawn`).toEqual([])
    // the history is the first thing under the heading: nothing but the one-line bar comes before it
    const order = await page.evaluate(() => { const y = (sel: string) => document.querySelector(sel)?.getBoundingClientRect().top ?? 1e9; return { find: y('.ac-find'), history: y('.ac-empty, .ac-book') } })
    expect(order.history).toBeGreaterThan(order.find)
    expect(order.history).toBeLessThan(1e9)
  }
  await page.unroute('**/api/activity*')

  // client-side navigation to Activity: the same
  await page.goto(`${s.base}/`)
  await page.evaluate(() => { (window as unknown as { __seen: string[] }).__seen = [] })
  await page.getByRole('link', { name: 'Activity', exact: true }).first().click()
  await expect(page.getByRole('heading', { name: 'Nothing has happened yet' })).toBeVisible()
  await page.waitForTimeout(1500)
  expect(await page.evaluate(() => (window as unknown as { __seen: string[] }).__seen), 'client-side navigation: the folders\' layout was drawn').toEqual([])

  // the folders are one press away, and by their address; the ledger is one press back
  await page.getByRole('button', { name: 'Records', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Your records, filed' })).toBeVisible()
  await expect(page).toHaveURL(/[?&]view=folders/)
  await page.goto(`${s.base}/activity?view=folders`)
  await expect(page.getByRole('heading', { name: 'Your records, filed' })).toBeVisible()
  await page.getByRole('button', { name: 'Ledger', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Nothing has happened yet' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Your records, filed' })).toHaveCount(0)

  for (const w of [1440, 1024, 768, 390]) {
    await page.setViewportSize({ width: w, height: 900 })
    await page.goto(`${s.base}/activity?view=list`)
    await page.getByRole('button', { name: /^Filters/ }).click()
    await expect(page.getByRole('group', { name: 'Filter the ledger' })).toBeVisible()
    if (w >= 760) {
      // the amount and the dates are behind "More filters"
      await expect(page.getByRole('group', { name: 'Narrow by amount and dates' })).toBeHidden()
      await page.getByRole('button', { name: 'More filters' }).click()
    } else {
      // R17, a phone (under 760 px, src/screens/Activity.tsx): Filters opens a sheet holding every filter, the amount and the
      // dates included, so there is no "More filters"
      await expect(page.getByRole('dialog', { name: 'Filters' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'More filters' })).toHaveCount(0)
    }
    await expect(page.getByRole('group', { name: 'Narrow by amount and dates' })).toBeVisible()
    // the overlaps are found in the page, where the elements' parents can be compared (read out of the page, a parent was a
    // plain object and the comparison threw as soon as two boxes overlapped). On a phone the sheet is modal: what is under it
    // cannot be reached, so the sheet's own labels and fields are the ones read
    const within = w >= 760 ? '.ac-find' : 'dialog[open]'
    const bad = await page.evaluate((root) => {
      const els = [...document.querySelectorAll(['label', 'legend', 'input', 'select', 'button'].map((t) => `${root} ${t}`).join(', '))].filter((e) => (e as HTMLElement).offsetParent !== null)
      const name = (e: Element): string => `${e.tagName.toLowerCase()} ${(e.textContent || (e as HTMLInputElement).id || '').trim().slice(0, 24)}`
      // the part of a box that can be seen: a box scrolled out of a scrolling part (the sheet's body) is clipped by it, so it
      // cannot sit over anything outside that part. A modal sheet is drawn above the page, so nothing outside it clips it
      const seen = (e: Element): { left: number; right: number; top: number; bottom: number } => {
        const r = e.getBoundingClientRect()
        let v = { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
        for (let p = e.parentElement; p; p = p.parentElement) {
          if (getComputedStyle(p).overflowY !== 'visible' || getComputedStyle(p).overflowX !== 'visible') {
            const c = p.getBoundingClientRect()
            v = { left: Math.max(v.left, c.left), right: Math.min(v.right, c.right), top: Math.max(v.top, c.top), bottom: Math.min(v.bottom, c.bottom) }
          }
          if (p.tagName === 'DIALOG') break
        }
        return v
      }
      const found: string[] = []
      for (let i = 0; i < els.length; i++) for (let j = i + 1; j < els.length; j++) {
        const a = els[i]!, b = els[j]!
        const ra = seen(a), rb = seen(b)
        const ow = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left), oh = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top)
        const pa = a.parentElement, pb = b.parentElement
        // an input and the clear button or the icon button drawn inside its own box are meant to sit over it
        if (ow > 1 && oh > 1 && !(pa && pb && (pa.contains(pb) || pb.contains(pa)))) found.push(`${name(a)} / ${name(b)}`)
      }
      return found
    }, within)
    expect(bad, `${w}px: overlapping labels or fields`).toEqual([])
    const sel = await page.evaluate(() => [...document.querySelectorAll('.ac-filters select')].map((e) => Math.round(e.getBoundingClientRect().bottom)))
    if (w >= 1024) expect(new Set(sel).size, `${w}px: the selects share one baseline`).toBe(1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${w}px: no sideways scroll`).toBe(true)
  }

  // keyboard: the toggle takes focus with a visible ring, and the search opens the ledger
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`${s.base}/activity`)
  await page.getByRole('button', { name: 'Ledger', exact: true }).focus()
  const ring = await page.evaluate(() => { const c = getComputedStyle(document.activeElement!); return `${c.outlineStyle} ${c.outlineWidth} ${c.boxShadow}` })
  expect(ring).not.toMatch(/^none 0px none$/)
  await page.getByLabel('Search', { exact: true }).fill('zzz')
  // the ledger's own count (R17 keeps one more polite status on every page, empty until a new version is offered:
  // src/ui/update-line.tsx)
  await expect(page.getByRole('search', { name: 'Find in the ledger' }).getByRole('status')).toContainText('Showing 0 of')
})
