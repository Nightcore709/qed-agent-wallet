/**
 * R15 UX-A: the nine boards built with useMasonry (Home; an instruction; Readiness; Notifications; Security; and the four in
 * Vault.tsx: the wallet's home, Treasury, Convert and a job), read on a SEEDED household (scripts/demo-stack.ts, demo-seed.ts):
 *
 *   node scripts/r15-ux-a-boards.ts positions <label> [base] [accounts]   position (x, y, width, height) of every card, at 1440 and 1024
 *   node scripts/r15-ux-a-boards.ts compare <labelA> <labelB>             cards that moved between two builds (exit 1 if any)
 *   node scripts/r15-ux-a-boards.ts tab [base] [accounts]                 Tab order of each board: breaks against reading order, and
 *                                                                         cards whose drawn column disagrees with data-col
 *
 * Writes data/r15-logs/boards-<label>.json. The password is read from the seed's file when the script runs and never printed.
 * A board is a parent of elements that carry data-col; a card is such a child.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, type Page } from '@playwright/test'

const app = join(import.meta.dirname, '..')
const [mode = 'positions', a1 = 'run', a2, a3] = process.argv.slice(2)
const logs = join(app, 'data', 'r15-logs')
mkdirSync(logs, { recursive: true })
interface Card { h: string; col: string | null; ord: string | null; x: number; y: number; w: number; hgt: number }
type Boards = Record<string, Card[][]>

if (mode === 'compare') {
  const A = JSON.parse(readFileSync(join(logs, `boards-${a1}.json`), 'utf8')) as Boards, B = JSON.parse(readFileSync(join(logs, `boards-${a2}.json`), 'utf8')) as Boards
  let moved = 0, total = 0
  for (const k of Object.keys(A)) {
    const [ba, bb] = [A[k]!, B[k] ?? []]
    if (ba.length !== bb.length) { console.log(`${k}: ${ba.length} boards against ${bb.length}`); moved++; continue }
    ba.forEach((cards, i) => cards.forEach((c) => {
      total++
      const d = bb[i]?.find((z) => z.h === c.h)
      if (!d || d.x !== c.x || d.y !== c.y || d.w !== c.w || d.hgt !== c.hgt) { moved++; console.log(`${k} board ${i} "${c.h}": ${JSON.stringify([c.x, c.y, c.w, c.hgt])} against ${d ? JSON.stringify([d.x, d.y, d.w, d.hgt]) : 'missing'}`) }
    }))
  }
  console.log(`${total} cards compared in ${Object.keys(A).length} board views; ${moved} moved`)
  process.exit(moved ? 1 : 0)
}

const base = (mode === 'tab' ? (a1 === 'run' ? undefined : a1) : a2) ?? 'http://localhost:6674'
const file = (mode === 'tab' ? a2 : a3) ?? join(app, 'data', 'r15-demo-accounts.json')
const acct = (JSON.parse(readFileSync(file, 'utf8')) as { people: Record<string, { handle: string; password: string }> }).people.returning!

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle').catch(() => undefined)
  await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]') && document.fonts.status === 'loaded', undefined, { timeout: 25_000 }).catch(() => undefined)
  await page.waitForTimeout(1800)
}
const cards = (page: Page): Promise<Card[][]> => page.evaluate(() => {
  const boards = [...new Set(Array.from(document.querySelectorAll('[data-col]')).map((e) => e.parentElement!))]
  return boards.map((b) => Array.from(b.children).map((e) => { const r = e.getBoundingClientRect(); return { h: (e.querySelector('h1, h2, h3')?.textContent ?? e.getAttribute('aria-label') ?? '').trim().slice(0, 40), col: (e as HTMLElement).dataset.col ?? null, ord: (e as HTMLElement).dataset.ord ?? null, x: Math.round(r.left), y: Math.round(r.top + scrollY), w: Math.round(r.width), hgt: Math.round(r.height) } }))
})

const browser = await chromium.launch({ channel: 'chrome', headless: true })
const out: Boards = {}
const tabOut: Record<string, { stops: number; breaks: string[]; columnMismatch: string[]; seq?: string[]; seqStops?: string[] }> = {}
for (const w of [1440, 1024]) {
  const stateFile = join(logs, 'boards-session.json')
  const have = existsSync(stateFile)
  const ctx = await browser.newContext({ viewport: { width: w, height: 900 }, reducedMotion: 'reduce', locale: 'en-IN', timezoneId: 'Asia/Kolkata', colorScheme: 'dark', ...(have ? { storageState: stateFile } : {}) })
  const page = await ctx.newPage()
  if (!have) {
    // one sign-in, kept for every later run (a list of sessions on Security would grow with each sign-in and move its cards)
    await page.goto(base + '/')
    await page.getByLabel('Email or handle').fill(acct.handle)
    await page.getByLabel('Password', { exact: true }).fill(acct.password)
    await page.getByRole('button', { name: 'Sign in with your password' }).click()
    await page.waitForTimeout(3500)
    await ctx.storageState({ path: stateFile })
  }
  const progs = (await (await page.request.get(`${base}/api/programs`)).json()) as { programs?: { id: string; state: string }[] }
  const pid = progs.programs?.find((p) => p.state === 'active')?.id ?? progs.programs?.[0]?.id
  const jobs = await page.request.get(`${base}/api/vault/jobs`).then((r) => r.json()).catch(() => ({})) as { jobs?: { id: string }[] }
  const jid = jobs.jobs?.[0]?.id
  const routes: [string, string][] = [['home', '/'], ['instruction', `/instructions/${pid}`], ['readiness', '/readiness'], ['notifications', '/notifications'], ['security', '/security'], ['vault', '/vault'], ['treasury', '/vault/treasury'], ['convert', '/vault/convert'], ['job', `/vault/job/${jid}`]]
  for (const [name, route] of routes) {
    await page.goto(base + route); await settle(page)
    const c = await cards(page)
    out[`${name} ${w}`] = c
    if (mode === 'tab') {
      await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); window.scrollTo(0, 0) })
      const stops: { col: string; y: number; name: string; card?: string }[] = []
      for (let i = 0; i < 260; i++) {
        await page.keyboard.press('Tab')
        const s = await page.evaluate(() => {
          const e = document.activeElement as HTMLElement | null
          if (!e || e === document.body) return null
          if (e.closest('.topbar, .dock')) return 'skip' as const
          const r = e.getBoundingClientRect()
          const card = e.closest('[data-col]') as HTMLElement | null
          const wide = card ? card.getBoundingClientRect().width > innerWidth * 0.6 : true
          // the column is the card's, not the control's: a control at the right of a wide left card is still in the left column
          const col = !card || innerWidth < 900 || wide ? 'W' : card.getBoundingClientRect().left - (card.parentElement as HTMLElement).getBoundingClientRect().left < 40 ? 'L' : 'R'
          return { col, y: Math.round(r.top + scrollY), name: `${e.tagName.toLowerCase()} ${(e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 30)}`, card: (card?.querySelector('h1, h2, h3')?.textContent ?? '').trim().slice(0, 24) }
        })
        if (s === null) break
        if (s !== 'skip') stops.push(s)
        if (stops.length > 1 && stops[stops.length - 1]!.name === stops[0]!.name) { stops.pop(); break }
      }
      const breaks: string[] = []
      let last: string | null = null
      const lastY: Record<string, number> = {}
      for (const s of stops) {
        if (s.col === 'W') continue
        if (last === 'R' && s.col === 'L') breaks.push(`right back to left: ${s.name}`)
        if (lastY[s.col] !== undefined && s.y < lastY[s.col]! - 24) breaks.push(`up in ${s.col}: ${s.name}`)
        lastY[s.col] = s.y; last = s.col
      }
      // a card drawn in a column other than its own: data-col 1 must start at the left edge of the board, 2 to the right of it
      const mismatch: string[] = []
      for (const board of c) {
        const xs = board.map((k) => k.x), left = Math.min(...xs)
        for (const k of board) {
          if (w < 1000 || k.w > (Math.max(...board.map((z) => z.x + z.w)) - left) * 0.9) continue
          const drawn = k.x <= left + 2 ? '1' : '2'
          if (k.col === '1' || k.col === '2') { if (drawn !== k.col) mismatch.push(`"${k.h}" is data-col ${k.col} but drawn in column ${drawn}`) }
        }
      }
      tabOut[`${name} ${w}`] = { stops: stops.length, breaks, columnMismatch: mismatch, seqStops: stops.map((z) => `${z.col} y${z.y} ${z.name}`), seq: stops.reduce<string[]>((a, z) => (a[a.length - 1] === `${z.col}:${z.card}` ? a : [...a, `${z.col}:${z.card}`]), []) }
      console.log(`${name} ${w}: boards ${c.length}, cards ${c.reduce((n, b) => n + b.length, 0)}, stops ${stops.length}, order breaks ${breaks.length}, column mismatches ${mismatch.length}`)
    } else console.log(`${name} ${w}: boards ${c.length}, cards ${c.reduce((n, b) => n + b.length, 0)}`)
  }
  await ctx.close()
}
writeFileSync(join(logs, `boards-${mode === 'tab' ? 'tab' : a1}.json`), JSON.stringify(mode === 'tab' ? { out, tabOut } : out, null, 1))
await browser.close()
