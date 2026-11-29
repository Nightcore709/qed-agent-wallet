/**
 * The control inventory (R15): for each seeded account and each route the interface defines, at 1440 and 390 px, every distinct
 * interactive control by role and accessible name, grouped so that identical repeated rows count once. Writes
 * browser/coverage/controls.json; browser/coverage/report.ts turns it, with what the journeys exercised, into REPORT.md.
 *
 *   node browser/coverage/inventory.ts --base http://localhost:6760 --accounts data/demo-accounts.json [--persons returning,dollar,...]
 *                                      [--widths 1440,390] [--auth passkey|password] [--routes /,/pay] [--shots <dir>] [--out <file>]
 *
 * It signs each account in without a browser prompt: with the account's software passkey from the accounts file (a real passkey
 * session, so the controls a passkey session offers are listed) or, with --auth password, with its password (a session that approves
 * nothing, so approving controls are the ones it is offered). The cookie is put in a fresh browser context; nothing is ever typed into a
 * page and nothing is submitted. Nothing is clicked except what only opens: a disclosure or a menu whose name does not say it
 * does something (approve, pay, send, sign, stop, remove, revoke, cancel, delete, confirm, discard, end, clear) — so the controls inside
 * are listed too, tagged with what opened them.
 *
 * Reads the credentials file; prints none of it. Uses the system Chrome; one browser at a time.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { chromium, type Page } from '@playwright/test'
import { namedStack, parseArgs, refuse } from '../../scripts/lib/target.ts'
import { actorFor, type J, makeSession } from '../../scripts/lib/demo-kit.ts'
import { PersistentAuthenticator, type SavedAuthenticator } from '../../scripts/lib/persistent-authenticator.ts'
import { signIn } from '../../scripts/lib/passkey-client.ts'
import { PAGE_SCRIPT } from './page-script.ts'
import { routePattern, STATES } from './record.ts'

// D-268: it signs accounts in and presses disclosures, so the stack AND its accounts file are named (no defaults), an unknown argument is refused, and the
// review build's ports (5174 to 5176) are taken only with --review-build. The accounts file records the stack it was made for: a different one is refused.
let parsedArgs: ReturnType<typeof parseArgs>, base: string
try { parsedArgs = parseArgs(process.argv.slice(2), { value: ['base', 'accounts', 'persons', 'widths', 'auth', 'routes', 'shots', 'out'] }); base = namedStack(parsedArgs.flags.base, '--base', parsedArgs.bare.has('review-build')); if (!parsedArgs.flags.accounts) throw new Error('--accounts is not named: give the accounts file the seed wrote for this stack. Nothing was done.') } catch (e) { refuse(e) }
const flag = (n: string): string | undefined => parsedArgs.flags[n]
const app = join(import.meta.dirname, '..', '..')
const accountsFile = flag('accounts')!
const widths = (flag('widths') ?? '1440,390').split(',').map(Number)
const authMode = (flag('auth') ?? 'passkey') as 'passkey' | 'password'
const shots = flag('shots')
const out = flag('out') ?? join(import.meta.dirname, 'controls.json')
const onlyRoutes = flag('routes')?.split(',')
const DEFAULT_PERSONS = ['returning', 'dollar', 'shared.owner', 'shared.member', 'business.owner', 'business.operator', 'business.viewer', 'freelance.worker', 'separate']
const wantPersons = flag('persons')?.split(',') ?? DEFAULT_PERSONS

interface PersonRec { kind: string; role: string; handle: string; password: string; passkey: SavedAuthenticator | null; workspaceId?: string }
interface Accounts { origin: string; people: Record<string, PersonRec>; workspaces: Record<string, string> }
const accounts = JSON.parse(readFileSync(accountsFile, 'utf8')) as Accounts & { base?: string }
if (accounts.base && new URL(accounts.base).port !== new URL(base).port) refuse(new Error(`${accountsFile} was made for ${accounts.base}, not ${base}. Nothing was done.`))

/** The routes App.tsx's route table defines (src/app/App.tsx, Routes) with the vault's tabs; the dynamic ones are resolved per account. */
const STATIC = ['/', '/more', '/pay', '/save', '/holdings', '/holdings/lab', '/holdings/idea', '/earn', '/earn/bounties', '/protect', '/instructions', '/instructions/new', '/safeguards', '/security', '/readiness', '/notifications', '/activity', '/passbook', '/tax', '/evidence', '/judge', '/ask', '/workspace', '/workspace/desk', '/settle', '/your-data', '/vault', '/vault/mandate', '/vault/treasury', '/vault/convert', '/vault/policy', '/vault/records', '/vault/lab', '/vault/runs']
const DYNAMIC = ['/instructions/:id', '/instructions/:id/amend', '/record/:id', '/record/:id/pack', '/receipts/:id', '/evidence/:id', '/holdings/idea/:id', '/vault/job/:id']
const SIGNED_OUT = ['/', '/judge', '/reset-password', '/recover', '/verify-email', '/dev/outbox', '/auth/google/callback', '/no-such-page']
const SAFE_TO_OPEN = (name: string): boolean => !/approve|pay|send|sign out|sign in|stop|remove|revoke|cancel|delete|confirm|discard|end |clear|pause|resume|reset|accept|decline|dispute|release|refund|fund|deliver|submit|place|buy|sell|convert|open this|create/i.test(name)

/** Concrete ids for the dynamic routes, read through the account's own session (best effort: a route with no record to open is "not reachable"). */
async function resolveIds(person: PersonRec): Promise<Record<string, string | null>> {
  const ids: Record<string, string | null> = {}
  if (!person.passkey) return ids
  const s = makeSession(`http://localhost:${new URL(accounts.origin).port}`)
  const auth = new PersistentAuthenticator(accounts.origin, person.passkey)
  await signIn(s.ok, auth)
  const a = actorFor(accounts.origin, auth, s)
  const get = async (path: string): Promise<J> => { try { return await a.ok('GET', path) } catch { return {} } }
  const acts = ((await get('/api/activity?limit=200')).actions ?? []) as J[]
  ids.record = acts[0]?.id ?? null
  ids.pack = (acts.find((x) => ['failed', 'unknown', 'disputed'].includes(String(x.state))) ?? acts.find((x) => x.kind === 'payment'))?.id ?? null
  ids.instruction = (((await get('/api/programs')).programs ?? []) as J[])[0]?.id ?? null
  const rc = (await get('/api/receipts')) as J
  ids.receipt = ((rc.receipts ?? rc.items ?? []) as J[])[0]?.id ?? null
  ids.evidence = (((await get('/api/evidence/cases')).cases ?? []) as J[])[0]?.id ?? null
  ids.idea = (((await get('/api/ideas')).ideas ?? []) as J[])[0]?.id ?? null
  const v = await get('/api/vault')
  ids.vaultJob = ((v.jobs ?? v.records ?? []) as J[])[0]?.id ?? ((v.jobs ?? v.records ?? []) as J[])[0]?.jobId ?? null
  return ids
}
const concrete = (pattern: string, ids: Record<string, string | null>): string | null => {
  const pick = pattern.startsWith('/record/') && pattern.endsWith('/pack') ? ids.pack : pattern.startsWith('/record/') ? ids.record : pattern.startsWith('/instructions/') ? ids.instruction : pattern.startsWith('/receipts/') ? ids.receipt : pattern.startsWith('/evidence/') ? ids.evidence : pattern.startsWith('/holdings/idea/') ? ids.idea : pattern.startsWith('/vault/job/') ? ids.vaultJob : null
  return pick ? pattern.replace(':id', encodeURIComponent(pick)) : null
}

/** Words that mark a state on a page, matched against its text. A heuristic, labelled as one in the report: the journeys' own marks are exact. */
const STATE_WORDS: Record<(typeof STATES)[number], RegExp> = {
  normal: /./,
  empty: /nothing (here|yet|to show|waiting)|no [a-z ]+ (yet|found|to show)|not (set up|started) yet|empty|none yet|you have no/i,
  pending: /pending|waiting for|on its way|in transit|awaiting|resting|being (sent|processed)|working|in review|not yet (sent|signed)|asked for/i,
  refused: /refused|declined|rejected|blocked|not allowed|was not approved|nothing sent/i,
  expired: /expired|lapsed|ran out|no longer open|ended at/i,
  interrupted: /interrupted|not answering|not reachable|unavailable|service is stopped|paused|offline|stopped at|did not answer/i,
  failed: /failed|did not go through|could not|error|went wrong/i,
  recoverable: /try again|retry|recover|dispute|cancel (it|this)|ask again|keep it open|undo|restore|get the money back|take the money back|renew/i,
}

interface Seen { role: string; name: string; nameKey: string; section: string; via: string; flags: Record<string, unknown>; count: number; rect: { w: number; h: number }; widths: Set<number> }
const log = (m: string): void => console.log(`[inventory] ${m}`)
const idOf = (route: string, role: string, nameKey: string, section: string): string => createHash('sha1').update(`${route}|${role}|${nameKey}|${section}`).digest('hex').slice(0, 10)

async function collect(page: Page, via: string, into: Map<string, Seen>, width: number): Promise<number> {
  const list = (await page.evaluate(() => (window as unknown as { __qedCov: { controls(): J[] } }).__qedCov.controls())) as J[]
  let added = 0
  // Repeated rows count once: a link, button or disclosure inside one of several like rows whose name is its row's own data (it appears
  // once on the page, as a payee's or a record's name does) is one "row control" of its role; one whose name repeats row after row
  // ("Every detail and time") keeps its name. A link to a record is told by where it goes, not by what it is called.
  const seenName = new Map<string, number>()
  for (const c of list) { const k = `${c.role}|${c.nameKey}|${c.section}`; seenName.set(k, (seenName.get(k) ?? 0) + 1) }
  for (const c of list) {
    if (c.row && ['link', 'button', 'disclosure', 'checkbox', 'radio'].includes(c.role) && (seenName.get(`${c.role}|${c.nameKey}|${c.section}`) ?? 0) === 1) c.nameKey = `(a ${c.role} in a row)`
    if (c.role === 'link' && /\/(record|receipts|evidence|instructions|vault\/job|holdings\/idea)\/[^/?#]+/.test(c.href)) c.nameKey = `link to ${c.href.replace(/^(\/[a-z-]+(\/[a-z-]+)?)\/[^/?#]+.*$/, '$1/:id')}`
    // a control already listed before something was opened is not listed again under what opened it
    if (via && into.has(`${c.role}|${c.nameKey}|${c.section}|`)) continue
    const key = `${c.role}|${c.nameKey}|${c.section}|${via}`
    const f = into.get(key)
    if (f) { f.count++; f.widths.add(width); f.rect = { w: Math.min(f.rect.w, c.rect.w), h: Math.min(f.rect.h, c.rect.h) }; continue }
    into.set(key, { role: c.role, name: c.name, nameKey: c.nameKey, section: c.section, via, count: 1, rect: c.rect, widths: new Set([width]), flags: { unnamed: c.unnamed, dead: c.dead, disabled: c.disabled, handler: c.handler, tag: c.tag, type: c.type, href: c.href, inline: c.inline, download: c.download, hasPopup: c.hasPopup, expanded: c.expanded } })
    added++
  }
  return added
}

async function visit(page: Page, path: string, width: number, person: string, pattern: string): Promise<J> {
  const issues: string[] = []
  const onErr = (e: Error): void => { issues.push(`pageerror: ${e.message.slice(0, 160)}`) }
  const onConsole = (m: { type(): string; text(): string }): void => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) issues.push(`console.error: ${m.text().slice(0, 160)}`) }
  const onResp = (r: { status(): number; url(): string }): void => { if (r.status() >= 400 && r.url().includes('/api/') && ![401, 404, 409].includes(r.status())) issues.push(`HTTP ${r.status()} ${new URL(r.url()).pathname}`) }
  page.on('pageerror', onErr); page.on('console', onConsole); page.on('response', onResp)
  let status = 0
  try {
    const r = await page.goto(base + path, { waitUntil: 'domcontentloaded', timeout: 30_000 }); status = r?.status() ?? 0
    await page.waitForSelector('h1, .empty-state, main', { timeout: 15_000 }).catch(() => undefined)
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined)
    await page.waitForTimeout(500)
  } catch (e) { issues.push(`navigation: ${e instanceof Error ? e.message.slice(0, 120) : String(e)}`) }
  const seen = new Map<string, Seen>()
  const url = new URL(page.url())
  const redirected = url.pathname !== path.split('?')[0]
  await page.evaluate(PAGE_SCRIPT)
  await collect(page, '', seen, width)
  // open what only opens: disclosures and menus, one level, then list what appeared
  const openers = (await page.evaluate(() => {
    const out: { i: number; name: string; role: string }[] = []
    const els = Array.from(document.querySelectorAll('summary, button[aria-expanded="false"], [role=button][aria-expanded="false"], [role=tab][aria-selected="false"]'))
    els.forEach((el, i) => { const r = el.getBoundingClientRect(); if (r.width && r.height) out.push({ i, role: el.tagName === 'SUMMARY' ? 'disclosure' : (el.getAttribute('role') || 'button') + ' ' + (el.closest('section, nav, header, aside, form')?.getAttribute('aria-label') || el.closest('section, nav, header, aside, form')?.tagName || ''), name: (el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60) }) })
    return out
  })) as { i: number; name: string; role: string }[]
  let opened = 0
  for (const o of openers) {
    if (opened >= 14 || !SAFE_TO_OPEN(o.name)) continue
    const before = page.url()
    const ok = await page.evaluate((i) => { const el = document.querySelectorAll('summary, button[aria-expanded="false"], [role=button][aria-expanded="false"], [role=tab][aria-selected="false"]')[i] as HTMLElement | undefined; if (!el) return false; el.click(); return true }, o.i).catch(() => false)
    if (!ok) continue
    await page.waitForTimeout(250)
    if (page.url() !== before) { await page.goBack().catch(() => undefined); await page.waitForTimeout(300); await page.evaluate(PAGE_SCRIPT); continue }
    await collect(page, `opened: ${o.role}`, seen, width); opened++
  }
  const meta = (await page.evaluate(() => ({ h1: document.querySelector('h1')?.textContent?.trim().slice(0, 80) ?? '', title: document.title, overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth, text: (document.querySelector('main') ?? document.body).innerText.replace(/\s+/g, ' ').slice(0, 6000), empty: !!document.querySelector('.empty-state'), landmarks: { main: document.querySelectorAll('main').length, nav: document.querySelectorAll('nav').length } }))) as { h1: string; title: string; overflowX: number; text: string; empty: boolean; landmarks: J }
  const states: Record<string, string> = {}
  for (const st of STATES) { if (st === 'normal') continue; const m = STATE_WORDS[st].exec(meta.text); if (m) states[st] = meta.text.slice(Math.max(0, m.index - 30), m.index + 60) }
  if (meta.empty && !states.empty) states.empty = '.empty-state present'
  if (meta.h1 && !/nothing at this address/i.test(meta.h1) && status < 400) states.normal = meta.h1
  if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, `${person}${pattern.replace(/[/:]/g, '_') || '_home'}-${width}.png`), fullPage: true }).catch(() => undefined) }
  page.off('pageerror', onErr); page.off('console', onConsole); page.off('response', onResp)
  return { person, route: pattern, path, width, status, redirectedTo: redirected ? url.pathname : null, h1: meta.h1, overflowX: meta.overflowX, states, issues: [...new Set(issues)], landmarks: meta.landmarks, controls: [...seen.values()].map((c) => ({ ...c, widths: [...c.widths] })) }
}

const browser = await chromium.launch({ channel: 'chrome', headless: true })
const pages: J[] = []
try {
  // signed out
  for (const width of widths) {
    const ctx = await browser.newContext({ viewport: { width, height: width > 700 ? 900 : 844 }, reducedMotion: 'reduce', baseURL: base })
    await ctx.addInitScript(PAGE_SCRIPT)
    const page = await ctx.newPage()
    for (const r of SIGNED_OUT) { if (onlyRoutes && !onlyRoutes.includes(r)) continue; pages.push(await visit(page, r, width, 'signed-out', r)); log(`signed-out ${r} ${width}`) }
    // the sign-up and sign-in views behind the first screen's buttons
    for (const [label, name] of [['sign-up', 'Create an account'], ['sign-in', 'Sign in']] as const) {
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' }); await page.waitForSelector('h1, main').catch(() => undefined)
      const b = page.getByRole('button', { name, exact: true }).first()
      if (await b.count()) { await b.click().catch(() => undefined); await page.waitForTimeout(400) }
      const p = await visit(page, '/', width, 'signed-out', `/ (${label})`).catch(() => null)
      if (p) pages.push(p)
    }
    await ctx.close()
  }
  for (const key of wantPersons) {
    const person = accounts.people[key]
    if (!person) { log(`no account ${key} in ${accountsFile}`); continue }
    const ids = await resolveIds(person)
    const routes = [...STATIC, ...DYNAMIC].filter((r) => !onlyRoutes || onlyRoutes.includes(r))
    for (const width of widths) {
      const ctx = await browser.newContext({ viewport: { width, height: width > 700 ? 900 : 844 }, reducedMotion: 'reduce', baseURL: base })
      await ctx.addInitScript(PAGE_SCRIPT)
      // a session: the passkey's (a real passkey session) or the password's
      const s = makeSession(`http://localhost:${new URL(accounts.origin).port}`)
      if (authMode === 'passkey' && person.passkey) await signIn(s.ok, new PersistentAuthenticator(accounts.origin, person.passkey))
      else await s.ok('POST', '/api/auth/login', { handle: person.handle, password: person.password })
      const cookie = s.cookie().split('=')
      await ctx.addCookies([{ name: cookie[0]!, value: cookie.slice(1).join('='), url: base }])
      // a member of a workspace acts in it: the workspace of this account's kind
      const ws = person.kind === 'shared' ? accounts.workspaces.shared : person.kind === 'business' ? accounts.workspaces.business : undefined
      if (ws) { const sw = await ctx.request.post(`${base}/api/workspaces/${ws}/switch`, { headers: { 'x-qed-client': 'web', 'x-qed-csrf': s.csrf(), 'content-type': 'application/json' }, data: {} }); if (!sw.ok()) log(`workspace switch for ${key}: ${sw.status()}`) }
      const page = await ctx.newPage()
      for (const pattern of routes) {
        const path = pattern.includes(':id') ? concrete(pattern, ids) : pattern
        if (!path) { pages.push({ person: key, route: pattern, path: null, width, status: 0, notReachable: 'the account has no record to open on this route', controls: [], states: {}, issues: [] }); continue }
        pages.push(await visit(page, path, width, key, routePattern(path)))
      }
      log(`${key} ${width}: ${routes.length} routes`)
      await ctx.close()
    }
  }
} finally { await browser.close() }

// ------------------------------------------------------------------------------------------------ distinct controls
interface Distinct { id: string; route: string; role: string; name: string; nameKey: string; section: string; via: string; count: number; persons: string[]; widths: number[]; flags: Record<string, unknown>; smallest: { w: number; h: number } }
const byRoute = new Map<string, Set<string>>()
for (const p of pages) { if (!p.controls?.length) continue; const k = `${p.person}|${p.width}`; if (!byRoute.has(k)) byRoute.set(k, new Set()); byRoute.get(k)!.add(p.route as string) }
// a control present on most routes of one account at one width is the shell (navigation, Ask field, account menu): listed once, under "*"
const sig = (c: J): string => `${c.role}|${c.nameKey}|${c.section}|${c.via}`
const shellFreq = new Map<string, number>()
for (const p of pages) { if (p.person === 'signed-out') continue; for (const c of p.controls as J[]) shellFreq.set(`${p.person}|${p.width}|${sig(c)}`, (shellFreq.get(`${p.person}|${p.width}|${sig(c)}`) ?? 0) + 1) }
const distinct = new Map<string, Distinct>()
for (const p of pages) {
  const routes = byRoute.get(`${p.person}|${p.width}`)?.size ?? 1
  for (const c of p.controls as J[]) {
    const shell = p.person !== 'signed-out' && routes >= 6 && (shellFreq.get(`${p.person}|${p.width}|${sig(c)}`) ?? 0) >= Math.ceil(routes * 0.6)
    const route = shell ? '*' : (p.route as string)
    const id = idOf(route, c.role, c.nameKey, `${c.section}|${c.via}`)
    const d = distinct.get(id)
    if (d) { if (!d.persons.includes(p.person as string)) d.persons.push(p.person as string); if (!d.widths.includes(p.width as number)) d.widths.push(p.width as number); d.count += c.count; d.smallest = { w: Math.min(d.smallest.w, c.rect.w), h: Math.min(d.smallest.h, c.rect.h) }; d.flags.dead = d.flags.dead && c.flags.dead; d.flags.unnamed = d.flags.unnamed || c.flags.unnamed; continue }
    distinct.set(id, { id, route, role: c.role, name: c.name, nameKey: c.nameKey, section: c.section, via: c.via, count: c.count, persons: [p.person as string], widths: [p.width as number], flags: c.flags, smallest: c.rect })
  }
}
mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, `${JSON.stringify({ generatedAt: new Date().toISOString(), base, auth: authMode, widths, persons: wantPersons.filter((k) => accounts.people[k]), routes: { static: STATIC, dynamic: DYNAMIC, signedOut: SIGNED_OUT }, note: 'Names are as the page gives them; "*" is the shell shared by most routes of an account. No credentials are in this file.', pages, distinct: [...distinct.values()] }, null, 1)}\n`)
log(`${pages.length} page visits, ${distinct.size} distinct controls -> ${out}`)
