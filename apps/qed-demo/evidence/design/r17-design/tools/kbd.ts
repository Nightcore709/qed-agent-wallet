// R17 design lane: a keyboard walk of one flow on the lane's own seeded stack. Nothing is clicked: the page is driven with Tab,
// Shift+Tab, Enter and Escape (and, where a native control needs them, the arrow keys and Space, said in the steps). Each stop is
// written down: what has focus, its name, whether it is inside the window and whether it shows a focus ring. A sheet that asks for a
// passkey is opened and closed with Escape; nothing is ever signed or sent.
//
//   QED_WALK_BASE=… QED_DEMO_ACCOUNTS=… node evidence/design/r17-design/tools/kbd.ts <out.json> <account> <route> <width> <step> [<step> …]
// Steps:  tab            one Tab, and the stop is written down
//         tab:N          N Tabs
//         back           one Shift+Tab
//         to:<words>     Tab until the stop's name contains the words (at most 90 Tabs); fails the walk if it never does
//         enter | esc | space | down | up
//         type:<text>    the text is typed where the focus is (a closed select takes it as a choice by its first letters)
//         expect:<words> the page's dialog (if one is open) or main must contain the words now
//         focus:<words>  the stop that has focus now must contain the words in its name
//         url:<part>     the address must contain the part now
//         shot:<file>    a picture of the window as it is now (the focus ring in it)
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { chromium, type Page } from '@playwright/test'
const { enter, WALK_BASE } = await import('../../../../browser/support/r15.ts')
const [out, account, route, widthArg, ...steps] = process.argv.slice(2)
if (!out || !account || !route || !widthArg || !steps.length) { console.error('usage: kbd.ts <out.json> <account|signed-out> <route> <width> <step> …'); process.exit(2) }
mkdirSync(dirname(out), { recursive: true })
const w = Number(widthArg), h = w < 600 ? 844 : 900
const b = await chromium.launch({ channel: 'chrome' })
let page: Page
if (account === 'signed-out') { const c = await b.newContext({ baseURL: WALK_BASE, viewport: { width: w, height: h }, reducedMotion: 'reduce' }); page = await c.newPage() }
else { const e = await enter(b as never, account, { width: w, height: h }); page = e.page as unknown as Page }
await page.emulateMedia({ colorScheme: (process.env.THEME ?? 'dark') === 'light' ? 'light' : 'dark', reducedMotion: 'reduce' })
await page.goto(route); await page.waitForLoadState('networkidle').catch(() => undefined); await page.waitForTimeout(900)

interface Stop { n: number; key: string; tag: string; role: string; name: string; inWindow: boolean; ring: boolean; inDialog: boolean; size: string }
const where = async (key: string, n: number): Promise<Stop> => page.evaluate(({ key, n }) => {
  const el = document.activeElement as HTMLElement | null
  if (!el || el === document.body) return { n, key, tag: 'body', role: '', name: '(nothing has focus)', inWindow: true, ring: false, inDialog: false, size: '' }
  const r = el.getBoundingClientRect(), cs = getComputedStyle(el)
  const lab = el.getAttribute('aria-label') || (el.getAttribute('aria-labelledby') ?? '').split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ').trim()
    || (el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`)?.textContent : '') || el.closest('label')?.textContent || el.textContent || (el as HTMLInputElement).placeholder || ''
  const value = el instanceof HTMLSelectElement ? ` = ${el.selectedOptions[0]?.textContent ?? ''}` : el instanceof HTMLInputElement && (el.type === 'radio' || el.type === 'checkbox') ? (el.checked ? ' (on)' : ' (off)') : el instanceof HTMLInputElement ? ` = ${el.value}` : ''
  const pressed = el.getAttribute('aria-pressed') ?? el.getAttribute('aria-expanded') ?? el.getAttribute('aria-selected')
  // a ring: an outline with a width, or a shadow or border the page gives the focused control
  const ring = (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) || /inset|\dpx/.test(cs.boxShadow) && cs.boxShadow !== 'none'
  return { n, key, tag: el.tagName.toLowerCase() + (el instanceof HTMLInputElement ? `[${el.type}]` : ''), role: el.getAttribute('role') ?? '', name: `${String(lab).replace(/\s+/g, ' ').trim().slice(0, 70)}${value}${pressed !== null ? ` [${pressed}]` : ''}`, inWindow: r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth && r.width > 0, ring, inDialog: !!el.closest('dialog[open]'), size: `${Math.round(r.width)}x${Math.round(r.height)}` }
}, { key, n })

const stops: Stop[] = []
const notes: string[] = []
let failed = false, n = 0
const press = async (key: string): Promise<Stop> => { await page.keyboard.press(key); await page.waitForTimeout(140); const s = await where(key, ++n); stops.push(s); return s }
for (const step of steps) {
  const [op, ...rest] = step.split(':'); const arg = rest.join(':')
  if (op === 'tab') { for (let i = 0; i < Number(arg || 1); i++) await press('Tab') }
  else if (op === 'back') await press('Shift+Tab')
  else if (op === 'to') {
    let found = false
    for (let i = 0; i < 90 && !found; i++) { const s = await press('Tab'); found = s.name.toLowerCase().includes(arg.toLowerCase()) }
    if (!found) { failed = true; notes.push(`NOT REACHED by Tab: "${arg}"`) } else notes.push(`reached "${arg}" at stop ${n}`)
  }
  else if (op === 'enter' || op === 'esc' || op === 'space' || op === 'down' || op === 'up') {
    const key = { enter: 'Enter', esc: 'Escape', space: 'Space', down: 'ArrowDown', up: 'ArrowUp' }[op]!
    const before = page.url()
    await page.keyboard.press(key); await page.waitForTimeout(700)
    const s = await where(key, ++n); stops.push(s)
    const dialog = await page.locator('dialog[open]').first().evaluate((d) => (d.querySelector('h1, h2, h3')?.textContent ?? d.getAttribute('aria-label') ?? 'a dialog').trim()).catch(() => null)
    notes.push(`${key} at stop ${n - 1}: ${dialog ? `dialog open: "${dialog}"` : 'no dialog open'}${page.url() !== before ? `; address now ${page.url().replace(WALK_BASE, '')}` : ''}; focus on ${s.tag} "${s.name}"`)
  }
  else if (op === 'type') { await page.keyboard.type(arg); await page.waitForTimeout(500); const s = await where(`type ${arg}`, ++n); stops.push(s); notes.push(`typed "${arg}": ${s.tag} "${s.name}"`) }
  else if (op === 'expect') {
    const text = await page.evaluate(() => ((document.querySelector('dialog[open]') ?? document.querySelector('main')) as HTMLElement).innerText.replace(/\s+/g, ' '))
    const ok = text.toLowerCase().includes(arg.toLowerCase()); if (!ok) failed = true
    notes.push(`${ok ? 'reads' : 'DOES NOT READ'}: "${arg}"`)
  }
  else if (op === 'focus') { const s = await where('', n); const ok = s.name.toLowerCase().includes(arg.toLowerCase()); if (!ok) failed = true; notes.push(`${ok ? 'focus is on' : 'FOCUS IS NOT ON'} "${arg}" (it is on ${s.tag} "${s.name}")`) }
  else if (op === 'url') { const ok = page.url().includes(arg); if (!ok) failed = true; notes.push(`${ok ? 'address has' : 'ADDRESS LACKS'} "${arg}" (${page.url().replace(WALK_BASE, '')})`) }
  else if (op === 'shot') { mkdirSync(dirname(arg), { recursive: true }); await page.screenshot({ path: arg }); notes.push(`picture ${arg}`) }
  else { console.error(`unknown step ${step}`); process.exit(2) }
}
const noRing = stops.filter((s) => s.key === 'Tab' && s.tag !== 'body' && !s.ring)
const outside = stops.filter((s) => s.key === 'Tab' && s.tag !== 'body' && !s.inWindow)
writeFileSync(out, JSON.stringify({ account, route, width: w, steps, failed, notes, stopsWithoutARing: noRing.length, stopsOutsideTheWindow: outside.length, stops }, null, 1) + '\n')
console.log(`${account} ${route} @${w}: ${stops.length} stops; ${failed ? 'FAILED' : 'walked'}; ${noRing.length} without a ring; ${outside.length} outside the window`)
for (const note of notes) console.log(`  ${note}`)
if (process.env.SHOW) for (const s of stops) console.log(`  ${String(s.n).padStart(3)} ${s.key.padEnd(9)} ${s.tag}${s.role ? `[${s.role}]` : ''} "${s.name}"${s.inDialog ? ' (in the dialog)' : ''}${s.ring ? '' : ' NO RING'}${s.inWindow ? '' : ' OUTSIDE THE WINDOW'}`)
await b.close()
process.exit(failed ? 1 : 0)
