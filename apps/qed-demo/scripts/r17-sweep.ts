/**
 * R17 lane SWEEP: one scripted sweep of the running wallet on a local, isolated test stack (ports 14100 to 14119, QED_TEST_STACK=1, its
 * own fresh data folder, scripted Ask, synthetic prices). It MEASURES; it fixes nothing. Two measurements:
 *   LIVE PARITY   which pages, tabs and API areas are open, read-only or closed for a household in each home currency
 *   BLANK BOXES   every visible element with no text, no marks and no meaning, per page and tab, for a new and a seeded household,
 *                 at 320, 375, 768 and 1440 px, dark and light
 *
 *   node scripts/r17-sweep.ts --run <id> [--currencies INR,USD] [--households new,seeded] [--widths 1440,375] [--themes dark]
 *                             [--mode matrix|parity] [--limit N] [--no-shots] [--plant]
 * Output: evidence/r17-sweep/<id>/ (pages.json, results.jsonl, findings.json, parity-live.json, words.json, mode-words.json, shots/, crops/).
 * The browser opens http://localhost:<port> (the app redirects 127.0.0.1 to localhost for its passkeys); every browser context has its own
 * cookie jar, and the stack listens on 127.0.0.1 only. Sessions come from the household's own sign-up through the API (nothing typed).
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
import { startSweepStack, sweepPort } from './lib/r17-sweep/stack.ts'
import { type Household, makeHousehold } from './lib/r17-sweep/household.ts'
import { attach, capture, type Capture, type Combo, type VisitEnv, visitRoute } from './lib/r17-sweep/visit.ts'
import { normRoute, patternOf, SEEDS, SIGNED_OUT } from './lib/r17-sweep/pages.ts'
import { probesFor, stateOf } from './lib/r17-sweep/parity.ts'

const arg = (n: string, d?: string): string | undefined => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : d }
const flag = (n: string): boolean => process.argv.includes(`--${n}`)
const ALL = ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'JPY', 'BHD', 'CNY', 'CNH', 'HKD']
const run = arg('run') ?? `r17-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}`
const currencies = (arg('currencies') ?? ALL.join(',')).split(',')
const households = (arg('households', 'new,seeded') as string).split(',') as ('new' | 'seeded')[]
const widths = (arg('widths', '320,375,768,1440') as string).split(',').map(Number)
const themes = (arg('themes', 'dark,light') as string).split(',')
const mode = arg('mode', 'matrix') as 'matrix' | 'parity'
const limit = Number(arg('limit', '0'))
const shots = !flag('no-shots') && mode === 'matrix'
const app = join(import.meta.dirname, '..')
const out = join(app, 'evidence', 'r17-sweep', run)
mkdirSync(out, { recursive: true })
const log = (m: string): void => { const l = `${new Date().toISOString().slice(11, 19)} ${m}`; console.log(l); appendFileSync(join(out, 'run.log'), l + '\n') }
const df = (): void => undefined; void df

// ---------------------------------------------------------------------------------------------------- stack
const SWEEP_PORT = sweepPort()
const stack = await startSweepStack(SWEEP_PORT)
log(`stack up ${stack.base} (data ${stack.dir})`)
process.on('SIGTERM', () => { void stack.stop().then(() => process.exit(143)) })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const closeAll = async (): Promise<void> => { await browser.close().catch(() => undefined); await stack.stop().catch(() => undefined) }

async function newContext(hh: Household | null, width: number, theme: string) {
  const ctx = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 900 }, colorScheme: theme === 'light' ? 'light' : 'dark', reducedMotion: 'reduce' })
  if (hh?.cookie) { const [name, ...v] = hh.cookie.split('='); await ctx.addCookies([{ name: name!, value: v.join('='), url: stack.base }]) }
  const page = await ctx.newPage()
  return { ctx, page, listeners: attach(page) }
}
const results: Capture[] = []
const record = (c: Capture): void => { results.push(c); appendFileSync(join(out, 'results.jsonl'), JSON.stringify(c) + '\n') }
const envFor = (page: VisitEnv['page'], listeners: VisitEnv['listeners'], combo: Combo, cropped: Set<string>, detect = true): VisitEnv =>
  ({ page, base: stack.base, outDir: out, combo, shots, detect, cropped, listeners, edges: flag('edges'), panelSelectors: ['.pr-cw', '[class^="pr-cw"]', '[class*=" pr-cw"]'] })

try {
  // ---------------------------------------------------------------------------------------------------- 1 route inventory (crawl on the richest household)
  const pagesFile = join(app, 'evidence', 'r17-sweep', 'pages.json')
  type PageRec = { id: string; route: string; reachedBy: string; kind: 'route' | 'tab' | 'signed-out'; pattern?: string }
  let inventory: PageRec[] = []
  const crawler = await makeHousehold(stack.base, SWEEP_PORT, 'INR', 'seeded')
  log(`crawler household INR seeded: ${crawler.steps.filter((s) => s.ok).length}/${crawler.steps.length} seed steps done; refused: ${crawler.steps.filter((s) => !s.ok).map((s) => s.name).join('; ') || 'none'}`)
  {
    const { ctx, page, listeners } = await newContext(crawler, 1440, 'dark')
    const env = envFor(page, listeners, { currency: 'INR', household: 'crawl', width: 1440, theme: 'dark' }, new Set(), false)
    env.shots = false
    const seen = new Map<string, PageRec>()
    const queue: [string, string][] = SEEDS.map(([r, why]) => [r, why])
    const patterns = new Set<string>()
    while (queue.length && seen.size < 160) {
      const [route, why] = queue.shift()!
      const n = normRoute(route); if (!n) continue
      const pat = patternOf(n)
      if (seen.has(n) || (pat !== n && patterns.has(pat))) continue
      patterns.add(pat)
      seen.set(n, { id: pat !== n ? pat : n, route: n, reachedBy: why, kind: 'route', ...(pat !== n ? { pattern: pat } : {}) })
      const caps = await visitRoute(env, n, why, true)
      for (const c of caps.slice(1)) seen.set(c.pageId, { id: c.pageId, route: n, reachedBy: c.how, kind: 'tab' })
      for (const l of new Set(caps.flatMap((c) => c.links))) { const nl = normRoute(l); if (nl && !seen.has(nl) && !queue.some(([q]) => q === nl)) queue.push([nl, `link on ${n}`]) }
      log(`crawl ${n}: ${caps.length} page(s), ${queue.length} queued`)
    }
    inventory = [...seen.values()]
    await ctx.close()
  }
  inventory.push(...SIGNED_OUT.map(([r, why]): PageRec => ({ id: `signedout:${r}`, route: r, reachedBy: why, kind: 'signed-out' })))
  writeFileSync(join(out, 'pages.json'), JSON.stringify({ run, at: new Date().toISOString(), count: inventory.length, note: 'tabs are pages: a tab is clicked at visit time; the list is what the INR seeded household at 1440 px reaches by the router seeds and a link crawl', pages: inventory }, null, 1))
  const routes = inventory.filter((p) => p.kind === 'route' && !p.pattern).slice(0, limit || 1e9)
  const patternRoutes = inventory.filter((p) => p.kind === 'route' && p.pattern)
  log(`inventory: ${inventory.length} pages (${routes.length} routes, ${inventory.filter((p) => p.kind === 'tab').length} tabs)`)
  void pagesFile

  // ---------------------------------------------------------------------------------------------------- 2 households and the matrix
  const parity: Record<string, Record<string, unknown>> = {}
  const seedNotes: Record<string, unknown> = {}
  const cropped = new Set<string>()
  for (const cur of currencies) {
    const kinds: ('new' | 'seeded' | 'onboarding')[] = mode === 'parity' ? ['new'] : [...households, 'onboarding']
    for (const kind of kinds) {
      const hh = kind === 'seeded' && cur === 'INR' ? crawler : await makeHousehold(stack.base, SWEEP_PORT, cur, kind)
      seedNotes[`${cur}/${kind}`] = { opened: hh.opened, refusal: hh.refusal, closed: hh.closed, steps: hh.steps }
      log(`household ${cur}/${kind}: ${hh.opened ? 'open' : kind === 'onboarding' ? 'signed up, not set up' : `REFUSED ${hh.refusal?.message.slice(0, 100)}`}; seed ${hh.steps.filter((s) => s.ok).length}/${hh.steps.length}`)
      if (kind !== 'onboarding' && !hh.opened) {
        if (mode === 'parity') parity[cur] = { '*': { state: 'cannot-open', notice: hh.refusal?.message, api: [{ method: 'POST', path: '/api/household', status: hh.refusal?.status, message: hh.refusal?.message }] }, ...Object.fromEntries(routes.map((r) => [r.id, { state: 'unreachable', notice: 'no household can be opened in this home currency', api: [] }])) }
        continue
      }
      for (const theme of themes) for (const width of widths) {
        if (mode === 'parity' && (theme !== 'dark' || width !== 1440)) continue
        const combo: Combo = { currency: cur, household: kind, width, theme }
        const { ctx, page, listeners } = await newContext(hh, width, theme)
        const env = envFor(page, listeners, combo, cropped, mode === 'matrix')
        const todo = kind === 'onboarding' ? [{ id: '/', route: '/', reachedBy: 'signed up, set-up form', kind: 'route' as const }] : routes
        const links: string[] = []
        const visits: { p: { id: string; route: string; reachedBy: string }; caps: Capture[] }[] = []
        for (const p of todo) { const caps = await visitRoute(env, p.route, p.reachedBy, true); for (const c of caps) links.push(...c.links); visits.push({ p, caps }) }
        // a page with an id in its address is opened through the first link of its pattern this household has
        if (kind !== 'onboarding' && !limit) for (const pr of patternRoutes) {
          const hit = [...new Set(links)].map((l) => normRoute(l)).find((l) => l && patternOf(l) === pr.id)
          if (!hit) { appendFileSync(join(out, 'no-instance.log'), `${cur}/${kind}: no ${pr.id}\n`); continue }
          visits.push({ p: pr, caps: await visitRoute(env, hit, `${pr.reachedBy} (first ${pr.id} this household has)`, false, pr.id) })
        }
        for (const { caps } of visits) {
          for (const c of caps) {
            record(c)
            if (mode === 'parity' && hh.actor) {
              const probes = await probesFor(hh.actor, c.pageId, 'amfi:119110')
              const readApi = [...new Map(c.api.filter((a) => a.method === 'GET').map((a) => [a.path, a])).values()].map((a) => ({ method: a.method, path: a.path, status: a.status, message: a.message }))
              ;(parity[cur] ??= {})[c.pageId] = { state: stateOf(c, probes), notice: c.notice.text || c.notice.inline[0] || '', api: [...readApi, ...probes], finalPath: c.finalPath }
            }
          }
        }
        if (flag('plant') && cur === currencies[0] && kind === kinds[0] && width === widths[0] && theme === themes[0]) await plantCheck(page, env)
        await ctx.close()
        log(`done ${cur}/${kind} ${theme} ${width}: ${results.length} captures, ${results.reduce((n, c) => n + c.findings.length, 0)} findings so far`)
      }
    }
  }
  if (mode === 'parity') writeFileSync(join(out, 'parity-live.json'), JSON.stringify(parity, null, 1))
  writeFileSync(join(out, 'seed-notes.json'), JSON.stringify(seedNotes, null, 1))

  // signed-out pages (once per width and theme)
  if (mode === 'matrix' && !flag('no-signedout')) for (const theme of themes) for (const width of widths) {
    const { ctx, page, listeners } = await newContext(null, width, theme)
    const env = envFor(page, listeners, { currency: '-', household: 'signed-out', width, theme }, cropped)
    for (const [r, why] of SIGNED_OUT) for (const c of await visitRoute(env, r, why, false)) record(c)
    await ctx.close()
  }
  aggregate()
} finally { await closeAll() }

/** Plant three blanks in the REAL app's page (injected DOM) and show the detector, on this page and its CSS, catches them; and a correct empty state is not reported. */
async function plantCheck(page: VisitEnv['page'], env: VisitEnv): Promise<void> {
  await page.goto(stack.base + '/accounts', { waitUntil: 'domcontentloaded' })
  await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => undefined)
  await page.evaluate(() => {
    const m = document.querySelector('main')!
    const wrap = document.createElement('div'); wrap.id = 'r17-plant'
    // the page's content-security policy blocks style attributes written as HTML, so every style is set through the CSSOM
    const mk = (tag: string, attrs: Record<string, string>, css: Record<string, string>, ns = false): HTMLElement => { const e = (ns ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag)) as HTMLElement; for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); for (const [k, v] of Object.entries(css)) e.style.setProperty(k, v); return e }
    wrap.append(mk('div', { id: 'pl-box', class: 'card' }, { 'min-height': '90px', border: '1px solid #765', background: '#222', margin: '12px' }))
    const svg = mk('svg', { id: 'pl-chart', width: '300', height: '120' }, { margin: '12px' }, true)
    for (const [cls, y] of [['grid', '30'], ['axis', '119']] as const) svg.append(mk('line', { class: cls, x1: '0', x2: '300', y1: y, y2: y, stroke: '#888' }, {}, true))
    wrap.append(svg, mk('div', { id: 'pl-skel', class: 'skel' }, { width: '200px', height: '40px', margin: '12px' }))
    const good = mk('div', { id: 'pl-good', class: 'empty-state guided' }, { margin: '12px' })
    good.innerHTML = '<div class="es-words"><h3 class="es-title">Nothing here yet</h3><p>What you add will be listed here.</p></div><div class="es-act"><a class="btn" href="/accounts">Add something</a></div>'
    wrap.append(good)
    m.prepend(wrap)
  })
  const { detectInPage } = await import('./lib/r17-sweep/detector.ts')
  const r = await page.evaluate(detectInPage, {})
  const hit = (id: string, rule: string): boolean => r.findings.some((f) => f.rule === rule && f.selector.includes(id))
  const rep = { 'empty-box caught': hit('pl-box', 'empty-box'), 'empty-chart caught': hit('pl-chart', 'empty-chart'), 'stuck-loading caught': hit('pl-skel', 'stuck-loading'), 'correct empty state NOT reported': !r.findings.some((f) => f.selector.includes('pl-good')) }
  writeFileSync(join(out, 'plant-check.json'), JSON.stringify({ page: '/accounts', rep, findingsOnPlanted: r.findings.filter((f) => f.selector.includes('r17-plant') || /pl-/.test(f.selector)).map((f) => ({ rule: f.rule, selector: f.selector })) }, null, 1))
  log(`plant check on the live /accounts: ${JSON.stringify(rep)}`)
  void env
}

// ---------------------------------------------------------------------------------------------------- aggregate
function aggregate(): void {
  // read everything the run wrote so far (a run restarted under the same id after a crash adds to the file)
  const all = readFileSync(join(out, 'results.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Capture)
  results.length = 0; results.push(...all)
  type F = { key: string; route: string; pageId: string; currency: string; household: string; rule: string; severity: string; selector: string; box: unknown; html: string; note?: string; crop?: string; shot?: string | null; where: { width: number; theme: string }[] }
  const map = new Map<string, F>()
  for (const c of results) for (const f of c.findings) {
    const key = `${c.pageId}|${c.combo.currency}|${c.combo.household}|${f.rule}|${f.selector}`
    const e = map.get(key) ?? { key, route: c.route, pageId: c.pageId, currency: c.combo.currency, household: c.combo.household, rule: f.rule, severity: f.severity, selector: f.selector, box: f.box, html: f.html, note: f.note, crop: f.crop, shot: c.shot, where: [] }
    if (!e.crop && f.crop) e.crop = f.crop
    e.where.push({ width: c.combo.width, theme: c.combo.theme }); map.set(key, e)
  }
  const findings = [...map.values()]
  writeFileSync(join(out, 'findings.json'), JSON.stringify(findings, null, 1))
  const by = (fn: (f: F) => string): Record<string, number> => findings.reduce<Record<string, number>>((m, f) => { const k = fn(f); m[k] = (m[k] ?? 0) + 1; return m }, {})
  const consoleList = results.filter((c) => c.consoleErrors.length || c.failedRequests.length).map((c) => ({ pageId: c.pageId, ...c.combo, consoleErrors: c.consoleErrors, failedRequests: c.failedRequests }))
  writeFileSync(join(out, 'console.json'), JSON.stringify(consoleList, null, 1))
  writeFileSync(join(out, 'overflow.json'), JSON.stringify(results.filter((c) => c.overflow.px > 0).map((c) => ({ pageId: c.pageId, ...c.combo, overflowPx: c.overflow.px, scrollWidth: c.overflow.scrollWidth })), null, 1))
  writeFileSync(join(out, 'overflow-edges.json'), JSON.stringify(results.filter((c) => c.edges?.length).map((c) => ({ pageId: c.pageId, ...c.combo, culprits: c.edges })), null, 1))
  writeFileSync(join(out, 'clipped.json'), JSON.stringify(results.filter((c) => c.clipped.length).map((c) => ({ pageId: c.pageId, ...c.combo, clipped: c.clipped })), null, 1))
  // words: the seeded INR household at 1440, dark (the R16 "before" figures), by the method of scripts/uiux-shots.ts
  const words: Record<string, unknown> = {}
  for (const c of results.filter((x) => x.combo.currency === 'INR' && x.combo.household === 'seeded' && x.combo.width === 1440 && x.combo.theme === 'dark')) words[c.pageId] = { words: c.words, method: "main.innerText.trim().split(/\\s+/).length (as scripts/uiux-shots.ts)", ...(c.panel ? { panel: c.panel } : {}) }
  writeFileSync(join(out, 'words.json'), JSON.stringify(words, null, 1))
  // not-real-money wording, per page, de-duplicated by text and selector, with the currencies it appears for
  const mw: Record<string, { text: string; selector: string; words: string[]; currencies: string[] }[]> = {}
  const counts: Record<string, number> = {}
  for (const c of results) for (const m of c.modeWords) {
    const list = (mw[c.pageId] ??= []); let e = list.find((x) => x.text === m.text && x.selector === m.selector)
    if (!e) { e = { ...m, currencies: [] }; list.push(e); for (const w of m.words) counts[w] = (counts[w] ?? 0) + 1 }
    if (!e.currencies.includes(c.combo.currency)) e.currencies.push(c.combo.currency)
  }
  writeFileSync(join(out, 'mode-words.json'), JSON.stringify({ countsByWord: counts, pages: mw }, null, 1))
  const summary = { run, captures: results.length, screenshots: results.filter((c) => c.shot).length, findings: findings.length, byRule: by((f) => f.rule), byCurrency: by((f) => f.currency), byRoute: by((f) => f.pageId), consolePages: consoleList.length, overflowCaptures: results.filter((c) => c.overflow.px > 0).length }
  writeFileSync(join(out, 'summary.json'), JSON.stringify(summary, null, 1))
  log(`summary ${JSON.stringify(summary)}`)
}
void readFileSync
