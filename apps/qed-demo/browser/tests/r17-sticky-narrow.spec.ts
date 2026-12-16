/**
 * R17 FIX-STICKY: a sticky side summary (layout rule L2, DESIGN.md; kit.tsx useStickySide) keeps its place wherever its
 * layout has one column.
 *
 * components.css gave every .sticky-side its `top` at every width, while each layout makes its summary sticky only from a
 * width up (.cols, the composer and Spend's checkout from 960 px, the China and Hong Kong grid from 1000 px, the set-up from
 * 1024 px, the wallet's split and the bounties' work from 1100 px). Below that width a summary that is a glass panel is
 * `position: relative`, and that `top` drew it about 90 px below its place, over whatever follows it. SPECS-M found it on the
 * China and Hong Kong ticket at 320 px and FIX-CNHK reset it for that screen alone; the bounties' board and the wallet's
 * historical evidence were drawn over what follows them in the same way.
 *
 * On every page with a sticky summary that one household can reach (the set-up, Spend, the composer, China and Hong Kong, the
 * wallet's mandate, automatic conversions and records, the bounties):
 *   - at 320, 375 and 768 px no .sticky-side box intersects the element drawn after it, and none is drawn away from its place;
 *   - at 1440 px each one is still sticky, with a `top` (the stylesheet's), so what L2 promises there is unchanged.
 * With QED_SHOTS set, each page is photographed at 320, 375, 768, 1024 and 1440 px in both themes, with the summary's foot in
 * the middle of the window, where a summary drawn out of its place would show.
 */
import { join } from 'node:path'
import { expect, type Page, test } from '../support/test.ts'
import { addAuthenticator } from '../support/passkey.ts'
import { allowSignups } from '../support/stack.ts'
import { accept, setUpVault } from '../support/vault.ts'
import { fillHousehold } from '../support/household.ts' // R17 G-SETUP: every set-up field, typed

const SHOTS = process.env.QED_SHOTS ?? ''

/** Two frames and a pause: the summary's hook measures on resize, a frame later. */
const settle = async (page: Page): Promise<void> => {
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  await page.waitForTimeout(250)
}

/**
 * Each .sticky-side drawn on the page, the element drawn after it, how far their boxes overlap (px; 0 when they do not), and
 * how far the summary is drawn from its place (px: its box with the stylesheet's `top`, against its box with `top: auto`, set
 * and taken away again before anything is drawn). The second reading holds where nothing follows the summary (the wallet's
 * records): drawn below its place there, its foot went under the bottom navigation at the end of the page.
 */
const overlaps = (page: Page) => page.evaluate(() => {
  const name = (e: Element | null): string => e ? `${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ''}${[...e.classList].map((c) => `.${c}`).join('')}` : 'nothing'
  // drawn in the page's flow: shown, with a box, and not taken out of the flow (the bottom navigation is fixed and over everything by design)
  const drawn = (e: Element): boolean => {
    const cs = getComputedStyle(e), r = e.getBoundingClientRect()
    return cs.display !== 'none' && cs.visibility !== 'hidden' && cs.position !== 'fixed' && cs.position !== 'absolute' && r.width > 0 && r.height > 0
  }
  return [...document.querySelectorAll('.sticky-side')].filter(drawn).map((el) => {
    // the element drawn after it: its next sibling with a box, else its parent's, and so on up to the page
    let next: Element | null = null
    for (let at: Element | null = el; at && at !== document.body && !next; at = at.parentElement) {
      for (let sib = at.nextElementSibling; sib && !next; sib = sib.nextElementSibling) if (drawn(sib)) next = sib
    }
    const a = el.getBoundingClientRect(), b = next?.getBoundingClientRect()
    const down = b ? Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) : 0
    const across = b ? Math.min(a.right, b.right) - Math.max(a.left, b.left) : 0
    const cs = getComputedStyle(el), position = cs.position, top = cs.top
    const s = (el as HTMLElement).style, inline = s.getPropertyValue('top'), weight = s.getPropertyPriority('top')
    s.setProperty('top', 'auto', 'important')
    const placed = el.getBoundingClientRect().top
    if (inline) s.setProperty('top', inline, weight); else s.removeProperty('top')
    return { side: name(el), next: name(next), overlap: down > 0.5 && across > 0.5 ? Math.round(down) : 0, moved: Math.round(a.top - placed), position, top }
  })
})

/** At 1440 px: how the stylesheet places each summary where its layout has two columns (data-sticky="static", the hook's
 * answer for a summary taller than the room, set aside for the reading and put back at once). */
const pinned = (page: Page) => page.evaluate(() => [...document.querySelectorAll('.sticky-side')].map((el) => {
  const was = el.getAttribute('data-sticky')
  el.removeAttribute('data-sticky')
  const cs = getComputedStyle(el)
  const read = { side: `${el.tagName.toLowerCase()}${[...el.classList].map((c) => `.${c}`).join('')}`, position: cs.position, top: cs.top }
  if (was !== null) el.setAttribute('data-sticky', was)
  return read
}))

const found: string[] = []
const read: string[] = []

/** Read the page's summaries: at three narrow widths against what follows them, at 1440 px for their pin; then the pictures. */
async function check(page: Page, what: string, slug: string): Promise<void> {
  for (const width of [320, 375, 768]) {
    await page.setViewportSize({ width, height: 812 })
    await settle(page)
    const sides = await overlaps(page)
    if (!sides.length) found.push(`${what} at ${width} px: no .sticky-side is drawn`)
    for (const s of sides) {
      read.push(`${what} ${width}: ${s.side} then ${s.next}, overlap ${s.overlap}, moved ${s.moved} (position ${s.position}, top ${s.top})`)
      if (s.overlap > 0) found.push(`${what} at ${width} px: ${s.side} (position ${s.position}, top ${s.top}) is drawn ${s.overlap} px over ${s.next}`)
      if (s.moved !== 0) found.push(`${what} at ${width} px: ${s.side} (position ${s.position}, top ${s.top}) is drawn ${s.moved} px from its place`)
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.evaluate(() => window.scrollTo(0, 0))
  await settle(page)
  for (const p of await pinned(page)) {
    read.push(`${what} 1440: ${p.side} position ${p.position}, top ${p.top}`)
    if (p.position !== 'sticky' || !/^-?[\d.]+px$/.test(p.top)) found.push(`${what} at 1440 px: ${p.side} is not pinned (position ${p.position}, top ${p.top})`)
  }
  if (SHOTS) {
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
      for (const width of [320, 375, 768, 1024, 1440]) {
        await page.setViewportSize({ width, height: width <= 375 ? 812 : width === 768 ? 1024 : 900 })
        await page.evaluate(() => window.scrollTo(0, 0))
        await settle(page)
        await page.evaluate(() => { const r = document.querySelector('.sticky-side')!.getBoundingClientRect(); window.scrollTo(0, window.scrollY + r.bottom - innerHeight / 2) })
        await settle(page)
        await page.screenshot({ path: join(SHOTS, `${slug}-${scheme}-${width}.png`), animations: 'disabled' })
      }
    }
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' })
  }
  await page.setViewportSize({ width: 1280, height: 860 })
}

async function open(page: Page, path: string, side: string): Promise<void> {
  await page.goto(path)
  await expect(page.locator(side).first(), `${path}: its sticky summary is drawn`).toBeVisible({ timeout: 30_000 })
  await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => { /* the live event stream keeps one request open */ })
}

test('a sticky side summary is drawn in its place where its layout has one column, and pinned where it has two', async ({ page }) => {
  test.setTimeout(420_000)
  allowSignups()
  await addAuthenticator(page)
  const handle = `stk${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
  await page.goto('/')
  await page.getByRole('button', { name: 'Create an account' }).click()
  await page.getByRole('button', { name: 'Use a passkey instead' }).click()
  await page.getByLabel('Handle').fill(handle)
  await page.getByLabel('Name to sign with').fill('Meera Iyer')
  await page.getByRole('button', { name: 'Create account with a passkey' }).click()
  await expect(page.getByRole('list', { name: 'Recovery codes' }).locator('li')).toHaveCount(10)
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.getByRole('heading', { name: 'Open your paper household' })).toBeVisible()

  // the set-up: "Where these figures leave you" beside the form (sticky from 1024 px)
  await expect(page.locator('.setup-side')).toBeVisible()
  await check(page, 'the set-up', 'setup')
  await fillHousehold(page); await page.getByRole('button', { name: 'Open the household' }).click()
  await expect(page.getByRole('button', { name: 'Open the household' })).toHaveCount(0)

  // Spend's summary (960 px), the composer's "What signing would allow" (960 px), the China and Hong Kong ticket (1000 px)
  await open(page, '/pay', '#pay-review')
  await check(page, 'Spend', 'pay')
  await open(page, '/instructions/new?kind=goal', '.cw-live')
  await check(page, 'the composer', 'compose')
  await open(page, '/holdings?market=china-hk', '#cnhk-ticket')
  await check(page, 'China and Hong Kong', 'cnhk')

  // the blockchain wallet's mandate, automatic conversions and records, and the bounties' board (1100 px): a wallet set up and accepted
  await setUpVault(page)
  await accept(page)
  await open(page, '/vault/mandate', '.vt-split > .sticky-side')
  await check(page, 'the wallet\'s mandate', 'vault-mandate')
  await open(page, '/vault/policy', '.vt-split > .sticky-side')
  await check(page, 'automatic conversions', 'vault-policy')
  await open(page, '/vault/records', '.vt-split > .sticky-side')
  await check(page, 'the wallet\'s records', 'vault-records')
  await open(page, '/earn/bounties', '.bt-board')
  await check(page, 'the bounties', 'bounties')

  await test.info().attach('what was read', { body: read.join('\n'), contentType: 'text/plain' })
  console.log(read.join('\n'))
  expect(found).toEqual([])
})
