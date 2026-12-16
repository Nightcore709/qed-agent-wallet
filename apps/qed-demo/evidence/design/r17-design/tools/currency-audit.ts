// R17 design lane (DF-2, DF-4, DF-7, DF-8): what a household in another currency can read and reach, on the lane's own seeded stack.
// Opens each page as the account named, opens every closed disclosure on it, and reports
//   rupee    every line of text on the page that carries a rupee sign or the words rupee, paise, lakh or crore, with where it stands
//   closed   every in-app link on the page whose address opens the closed page or a page that says "Not offered for your home currency"
//   india    whether the page carries the one line that says India's rules apply (data-testid="india-rules"), and how many times
// It reads pages; it presses only disclosures (summary elements), never a button that sends anything.
//
//   QED_WALK_BASE=… QED_DEMO_ACCOUNTS=… node evidence/design/r17-design/tools/currency-audit.ts <out.json> <account> <route> [<route> …]
//   FOLLOW=0 leaves the links unvisited (the rupee and India checks only)
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { chromium, type Page } from '@playwright/test'
const { enter } = await import('../../../../browser/support/r15.ts')
const [out, account, ...routes] = process.argv.slice(2)
if (!out || !account || !routes.length) { console.error('usage: currency-audit.ts <out.json> <account> <route> …'); process.exit(2) }
mkdirSync(dirname(out), { recursive: true })
const b = await chromium.launch({ channel: 'chrome' })
const e = await enter(b as never, account, { width: 1440, height: 900 })
const page = e.page as unknown as Page
const settle = async (): Promise<void> => { await page.waitForLoadState('networkidle').catch(() => undefined); await page.waitForTimeout(900) }
let home: string | null = null

interface PageReport { route: string; at: string; rupee: { where: string; text: string }[]; india: number; links: string[] }
const reports: PageReport[] = []
const allLinks = new Map<string, string>()
for (const route of routes) {
  await page.goto(route); await settle()
  if (home === null) home = await page.evaluate(async () => { try { return ((await (await fetch('/api/session', { credentials: 'same-origin' })).json()) as { homeCurrency?: string }).homeCurrency ?? null } catch { return null } }).catch(() => null)
  for (let pass = 0; pass < 2; pass++) for (const el of await page.locator('main details:not([open]) > summary').all()) await el.click({ timeout: 400 }).catch(() => undefined)
  await page.waitForTimeout(250)
  const r = await page.evaluate(() => {
    const RE = /₹|\brupees?\b|\bpaise\b|\bpaisa\b|\blakhs?\b|\bcrores?\b/i
    const where = (el: Element): string => { const parts: string[] = []; for (let n: Element | null = el; n && n !== document.body && parts.length < 3; n = n.parentElement) { let s = n.tagName.toLowerCase(); if (n.classList.length) s += '.' + Array.from(n.classList).slice(0, 2).join('.'); parts.unshift(s) } return parts.join(' > ') }
    const hits: { where: string; text: string }[] = []
    const seen = new Set<string>()
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    let n: Node | null
    while ((n = walker.nextNode())) {
      const t = (n.textContent ?? '').replace(/\s+/g, ' ').trim()
      if (!t || !RE.test(t)) continue
      const el = n.parentElement
      if (!el || el.closest('script, style, noscript')) continue
      // the sentence it stands in: the nearest block's text
      let block: Element = el
      while (block.parentElement && getComputedStyle(block).display === 'inline') block = block.parentElement
      const said = (block.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 220)
      const k = `${where(block)}|${said}`
      if (seen.has(k)) continue
      seen.add(k)
      hits.push({ where: where(block), text: said })
    }
    // placeholders, labels and titles are read too
    for (const el of Array.from(document.querySelectorAll('[placeholder], [aria-label], [title], [data-sign]'))) for (const a of ['placeholder', 'aria-label', 'title', 'data-sign']) { const v = el.getAttribute(a); if (v && RE.test(v)) hits.push({ where: `${where(el)} [${a}]`, text: v.slice(0, 220) }) }
    const links = Array.from(new Set(Array.from(document.querySelectorAll('a[href]')).map((a) => a.getAttribute('href') ?? '').filter((h) => h.startsWith('/') && !h.startsWith('/api/'))))
    return { at: location.pathname + location.search, hits, india: document.querySelectorAll('[data-testid="india-rules"]').length, links }
  })
  reports.push({ route, at: r.at, rupee: r.hits, india: r.india, links: r.links })
  for (const l of r.links) if (!allLinks.has(l)) allLinks.set(l, route)
  console.log(`${account} ${route}: ${r.hits.length} line${r.hits.length === 1 ? '' : 's'} naming the rupee, India's-rules line ${r.india}, ${r.links.length} links`)
}

// every link found, opened once: does it lead to a part this household may not use?
const closed: { link: string; from: string; says: string }[] = []
if (process.env.FOLLOW !== '0') {
  const targets = [...allLinks.keys()].filter((l) => !/^\/(dev|auth)\//.test(l))
  const byPath = new Map<string, string>()
  for (const l of targets) { const path = l.replace(/#.*$/, ''); if (!byPath.has(path)) byPath.set(path, l) }
  for (const [path, link] of byPath) {
    try {
      await page.goto(path); await settle()
      const says = await page.evaluate(() => {
        const cp = document.querySelector('[data-testid="closed-page"]')
        if (cp) return (cp.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)
        const note = Array.from(document.querySelectorAll('main .note-title')).find((t) => /Not offered for your home currency/.test(t.textContent ?? ''))
        if (note) return (note.parentElement?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)
        const other = Array.from(document.querySelectorAll('main [data-testid="trade-closed"], main [data-testid="cnhk-closed"]')).map((x) => (x.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 200))[0]
        return other ?? ''
      })
      if (says) closed.push({ link, from: allLinks.get(link) ?? '', says })
    } catch { /* a link that does not open is not a closed part */ }
  }
}
writeFileSync(out, JSON.stringify({ account, home, at: new Date().toISOString(), pages: reports, closedLinks: closed }, null, 1) + '\n')
console.log(`\n${account} (home currency ${home ?? 'unknown'}): ${reports.reduce((s, r) => s + r.rupee.length, 0)} lines naming the rupee on ${reports.filter((r) => r.rupee.length).length} of ${reports.length} pages; ${closed.length} links to parts it may not use`)
for (const c of closed) console.log(`  closed: ${c.link}  (linked from ${c.from})  "${c.says.slice(0, 90)}"`)
await e.context.close(); await b.close()
