/**
 * R15 lane UX-B: drives the changed interactions of a running design fixture (scripts/design-fixture.ts) with the real
 * keyboard and mouse in the system Chrome, and prints PASS or FAIL per case with what was read. It opens pages and
 * presses controls that only open forms and menus; it submits nothing and approves nothing.
 *
 *   node scripts/r15-ux-b-flows.ts          (reads data/design-fixture.json; the session cookie is never printed)
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { AxeBuilder } from '@axe-core/playwright'
import { chromium, type Page } from '@playwright/test'

const app = join(import.meta.dirname, '..')
const fx = JSON.parse(readFileSync(process.env.QED_FIXTURE_FILE ?? join(app, 'data', 'design-fixture.json'), 'utf8')) as { base: string; cookie: string }
const eq = fx.cookie.indexOf('=')
const results: string[] = []
const check = (name: string, ok: boolean, detail = ''): void => { results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `: ${detail}` : ''}`); if (!ok) process.exitCode = 1 }
const browser = await chromium.launch({ channel: 'chrome', headless: true })

async function open(path: string, width = 1280, scheme: 'dark' | 'light' = 'dark', dsf = 1): Promise<{ page: Page; close: () => Promise<void> }> {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: scheme, deviceScaleFactor: dsf, reducedMotion: 'reduce' })
  await ctx.addCookies([{ name: fx.cookie.slice(0, eq), value: fx.cookie.slice(eq + 1), domain: new URL(fx.base).hostname, path: '/', httpOnly: true, sameSite: 'Lax' }])
  const page = await ctx.newPage()
  await page.goto(fx.base + path, { waitUntil: 'domcontentloaded' })
  await page.waitForLoadState('networkidle').catch(() => {})
  await page.waitForTimeout(1200)
  return { page, close: () => ctx.close() }
}
const focused = (page: Page) => page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return e ? `${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}:${(e.innerText || e.getAttribute('aria-label') || '').trim().slice(0, 40)}` : 'none' })

// ---- Earn: the choice, the one action, the form, closing it, the jump links
{
  const { page, close } = await open('/earn')
  const start = page.getByRole('button', { name: 'Start a job' })
  check('Earn: one Start a job button', (await start.count()) === 1)
  check('Earn: no standalone "Who acts next" region', (await page.getByRole('region', { name: 'Who acts next' }).count()) === 0)
  check('Earn: Practice is the default choice', await page.getByRole('radio', { name: /Practice/ }).isChecked())
  await start.focus(); await page.keyboard.press('Enter')
  const composer = page.getByRole('group', { name: 'A new job, on paper' })
  check('Earn: Start a job opens the practice form', await composer.isVisible())
  check('Earn: the form takes focus', (await composer.evaluate((e) => e.contains(document.activeElement))) === true, await focused(page))
  await page.getByRole('button', { name: /^Close: a new job, on paper/ }).click()
  await page.waitForTimeout(150)
  check('Earn: closing the form returns focus to Start a job', (await focused(page)).startsWith('button:Start a job'), await focused(page))
  await page.getByRole('radio', { name: /With another QED user/ }).check()
  await start.click()
  const chainForm = page.getByRole('group', { name: 'A new job, for another QED account' })
  check('Earn: With another QED user opens the on-chain form', await chainForm.isVisible())
  // the known target-size defect: every box in the open form is at least 24 px, and axe (WCAG 2.2 AA) finds nothing in it
  const boxes = await chainForm.locator('input[type=checkbox], input[type=radio]').evaluateAll((xs) => xs.map((x) => `${Math.round(x.getBoundingClientRect().width)}x${Math.round(x.getBoundingClientRect().height)}`))
  check('Earn: the form\'s checkboxes are 24 px or more (the target-size defect)', boxes.length > 0 && boxes.every((b) => b.split('x').every((n) => Number(n) >= 24)), boxes.join(' '))
  const ax = await new AxeBuilder({ page: page as never }).include('.er-compose').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  check('Earn: axe finds nothing in the open on-chain job form', ax.violations.length === 0, ax.violations.map((v) => `${v.id} ${v.nodes[0]?.target.join(' ')}`).join('; '))
  await page.getByRole('button', { name: /^Close: a new job, for another qed account/i }).click()
  // jump links: focus lands on the target, no history entry, no hash change
  const before = await page.evaluate(() => ({ n: history.length, h: location.hash }))
  await page.getByRole('navigation', { name: 'On this page' }).getByRole('link', { name: 'Find work' }).click()
  const after = await page.evaluate(() => ({ n: history.length, h: location.hash, active: document.activeElement?.id }))
  check('Earn: a jump link focuses its heading and adds no history entry', after.n === before.n && after.h === before.h && after.active === 'dir-h', JSON.stringify(after))
  // directory: demo listings apart from open ones, and marked
  const demo = page.getByRole('heading', { name: 'Demo listings' })
  check('Earn: demo listings have their own heading and say they cannot be booked', (await demo.count()) === 1 && (await page.getByText('They cannot be booked.').count()) >= 1)
  check('Earn: Your listings heading exists', (await page.getByRole('heading', { name: 'Your listings' }).count()) === 1)
  check('Earn: Post a job or an offer button', (await page.getByRole('button', { name: 'Post a job or an offer' }).count()) === 1)
  await close()
}

// ---- Protect: tabs and More
{
  const { page, close } = await open('/protect')
  const nav = page.getByRole('navigation', { name: 'Protect pages' })
  check('Protect: four tabs and More', (await nav.getByRole('link').count()) === 4 && (await nav.getByRole('button', { name: 'More' }).count()) === 1)
  const more = nav.getByRole('button', { name: 'More' })
  check('Protect: More starts closed', (await more.getAttribute('aria-expanded')) === 'false')
  await more.focus(); await page.keyboard.press('Enter')
  const rest = page.getByRole('navigation', { name: 'Protect pages, more' })
  check('Protect: More opens six links', (await more.getAttribute('aria-expanded')) === 'true' && (await rest.getByRole('link').count()) === 6)
  check('Protect: opening More moves no focus', (await focused(page)).startsWith('button:More'), await focused(page))
  await page.keyboard.press('Escape')
  check('Protect: Escape closes More and focus stays on it', (await more.getAttribute('aria-expanded')) === 'false' && (await focused(page)).startsWith('button:More'), await focused(page))
  // the strip of "things to finish" leads straight to the right controls
  const strip = page.getByRole('navigation', { name: 'Things to finish on this page' })
  const links = await strip.getByRole('link').evaluateAll((as) => as.map((a) => `${(a as HTMLAnchorElement).textContent} -> ${(a as HTMLAnchorElement).getAttribute('href')}`))
  check('Protect: things-to-finish links open Security controls', links.some((l) => l.includes('/security#')), links.join(' | '))
  const n = await page.evaluate(() => history.length)
  await strip.getByRole('link').first().click()
  await page.waitForTimeout(800)
  const at = await page.evaluate(() => `${location.pathname}${location.hash}`)
  check('Protect: the first one opens /security at its control', at.startsWith('/security#'), at)
  await page.goBack(); await page.waitForTimeout(600)
  check('Protect: Back returns to Protect', (await page.evaluate(() => location.pathname)) === '/protect' && (await page.evaluate(() => history.length)) === n + 1)
  // the Rules band and its actions
  check('Protect: Your rules band, Add a rule or All rules, Manage payees, Safety minimum, Who approves', (await page.getByRole('heading', { name: 'Your rules' }).count()) === 1 && (await page.getByRole('link', { name: 'Manage payees' }).count()) === 1 && (await page.getByRole('heading', { name: 'Safety minimum' }).count()) === 1 && (await page.getByRole('heading', { name: 'Who approves' }).count()) === 1)
  await page.getByRole('link', { name: 'Download my data' }).click()
  await page.waitForTimeout(800)
  check('Protect: Download my data opens the Your data page at its block', (await page.evaluate(() => location.pathname + location.hash)) === '/your-data#take-data')
  check('Your data: the page has its own heading and the Download button', (await page.getByRole('heading', { level: 1, name: 'Your data' }).count()) === 1 && (await page.getByRole('button', { name: 'Download my data (JSON)' }).count()) === 1)
  await close()
}

// ---- Activity: Export menu, Done by
{
  const { page, close } = await open('/activity')
  const exp = page.getByRole('button', { name: 'Export' })
  await exp.focus(); await page.keyboard.press('Enter')
  const items = await page.locator('.ac-export-list :is(button, a)').evaluateAll((xs) => xs.map((x) => (x as HTMLElement).innerText.trim()))
  check('Activity: Export lists the day book, every receipt, my data and the wallet records', items.length === 4, items.join(' | '))
  await page.keyboard.press('Escape')
  check('Activity: Escape closes Export and returns focus', (await exp.getAttribute('aria-expanded')) === 'false' && (await focused(page)).startsWith('button:Export'), await focused(page))
  await page.getByRole('group', { name: 'Done by' }).getByRole('button', { name: 'QED', exact: true }).click()
  await page.waitForTimeout(400)
  check('Activity: Done by QED switches to the list with that filter on', (await page.getByRole('button', { name: /Filters: 1 on/ }).count()) === 1)
  await close()
}

// ---- Sign-in: the passkey button and its copy are one group, 12 to 16 px apart; labels are left-aligned
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' })
  const page = await ctx.newPage()
  await page.goto(fx.base + '/', { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(1500)
  const m = await page.evaluate(() => {
    const g = document.querySelector('.access-act[data-method="passkey"]') as HTMLElement
    const b = g.querySelector('.btn') as HTMLElement, p = g.querySelector('.access-explain') as HTMLElement
    const range = document.createRange(); range.selectNodeContents(p)
    const first = range.getClientRects()[0]!
    return { gapBox: Math.round(p.getBoundingClientRect().top - b.getBoundingClientRect().bottom), gapInk: Math.round(first.top - b.getBoundingClientRect().bottom), align: getComputedStyle(p).textAlign, label: getComputedStyle(document.querySelector('label')!).textAlign, text: p.innerText }
  })
  check('Sign-in: the button and its copy are 12 to 16 px apart', m.gapBox >= 12 && m.gapBox <= 16, `box gap ${m.gapBox}px, first line of text ${m.gapInk}px`)
  check('Sign-in: the supporting copy is centred and the field labels left-aligned', m.align === 'center' && ['start', 'left'].includes(m.label), `${m.align} / ${m.label}`)
  check('Sign-in: no single platform is named', !/Touch ID|Face ID|Windows Hello|Mac|iPhone|Android|Apple|Google Password/i.test(await page.locator('main, body').first().innerText()), m.text)
  await ctx.close()
}
await browser.close()
console.log(results.join('\n'))
