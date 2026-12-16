/**
 * R17 CARDS lane: photographs of the Cards screen (/accounts/cards) on an isolated local stack, for reading at four widths in both themes.
 *
 *   node evidence/design/r17-cards/tools/cards-pictures.ts [port]      default 15801 (the lane's block is 15800 to 15819, on 127.0.0.1)
 *
 * Three throwaway households, signed up through the public API with a software passkey: `empty` (nothing added) and `cards` (a card
 * programme), both US-dollar households in the United States, the only ones the programme is offered to (the parts table's `cards` row);
 * and `closed`, a rupee household in India, which is told the programme is not offered. Sending card requests is switched off in this build (the lead's instruction of 10 Dec), so the `cards` household's programme
 * is a FIXTURE: the real Lithic adapter is run against the real simulator in this process, and each answer is written into the stack's
 * outbox as the worker records one (`approval_id` 'apr_fixture_pictures', a fixture write named here; nothing is sent anywhere). The
 * pictures show the screens as they will read once sending is on, with the "not sent yet" note the build shows today.
 *
 * Writes evidence/design/r17-cards/pictures/<household>-<width>-<theme>.png and report.json (console errors and anything wider than the
 * page). Stops its stack when done. Paper money only; no account anywhere; loopback only.
 */
import { mkdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { chromium, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { startExtraStack } from '../../../../browser/support/stack.ts'
import { authenticatorFor, signUp } from '../../../../scripts/lib/passkey-client.ts'
import { startSimHost } from '../../../../sim/host.ts'
import { simulator } from '../../../../sim/lithic/index.ts'
import { adapter } from '../../../../server/adapters/lithic/index.ts'
import { outboundFor } from '../../../../server/adapters/outbound.ts'
import { toRequestJson } from '../../../../server/outbox.ts'
import { cardCallKey, type CardPort } from '../../../../server/ports/card.ts'
import { idempotencyKey } from '../../../../server/ports/common.ts'
import { money } from '../../../../shared/currency.ts'
import { contentHash } from '../../../../shared/sha256.ts'

type J = Record<string, any>
const port = Number(process.argv[2] ?? 15801)
if (port < 15800 || port > 15819) throw new Error('The cards lane photographs on its own ports, 15800 to 15819.')
const here = import.meta.dirname
const out = join(here, '..', 'pictures')
mkdirSync(out, { recursive: true })
const log = (m: string) => console.log(`[cards pictures] ${m}`)

// the stack serves the BUILT interface (dist/): a build older than the screen's source photographs the old screen, so it is refused
const app = join(here, '..', '..', '..', '..')
const built = statSync(join(app, 'dist', 'index.html')).mtimeMs
for (const f of ['src/screens/cards/Cards.tsx', 'src/styles/cards.css', 'src/app/App.tsx']) if (statSync(join(app, f)).mtimeMs > built) throw new Error(`dist/ is older than ${f}: run npm run build first.`)
const s = await startExtraStack(port, { QED_SESSION_IDLE_MINUTES: '720', QED_SESSION_MAX_MINUTES: '10080' })
log(`stack at ${s.base}`)
try {
  function session() {
    let cookie = '', csrf = ''
    const auth = authenticatorFor(port)
    async function ok(method: string, path: string, body?: unknown): Promise<J> {
      const res = await fetch(s.base + path, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-qed-client': 'web', 'x-qed-csrf': csrf } : {}) }, ...(method !== 'GET' ? { body: JSON.stringify(body ?? {}) } : {}) })
      const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0]!
      const json = (await res.json().catch(() => ({}))) as J
      if (typeof json.csrf === 'string') csrf = json.csrf
      if (res.status < 200 || res.status > 299) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(json).slice(0, 300)}`)
      return json
    }
    return { ok, auth, cookie: () => cookie }
  }
  async function household(handle: string, name: string, home: 'USD' | 'INR', jurisdiction: 'US' | 'IN'): Promise<{ cookie: string; userId: string }> {
    const h = session()
    const u = await signUp(h.ok, h.auth, handle, name)
    const d = await h.ok('GET', `/api/household/defaults?currency=${home}`)
    await h.ok('POST', '/api/household', { opening: d.opening, profile: { ...d.profile, homeCurrency: home, jurisdiction } })
    return { cookie: h.cookie(), userId: u.userId }
  }
  const empty = await household('cards-empty', 'Rhea Shah', 'USD', 'US')
  const full = await household('cards-full', 'Rhea Shah', 'USD', 'US')
  const closed = await household('cards-closed', 'Rhea Shah', 'INR', 'IN')
  log('households open (two in US dollars in the United States, one in rupees in India)')

  // the card programme, made by the real adapter against the real simulator, recorded as the worker records an answer
  const sim = simulator()
  const host = await startSimHost({ providers: [sim] })
  const base = host.urlOf('lithic')
  const p = adapter.create({ baseUrl: base, secret: null, transport: outboundFor('lithic', 'simulator', base), now: Date.now, settings: {} }).ports.card as CardPort
  let n = 0
  const key = (op: string, target: string | null = null) => idempotencyKey(cardCallKey(op, target, `pic${String(++n).padStart(5, '0')}`))
  const db = new DatabaseSync(s.db)
  db.exec('PRAGMA busy_timeout = 5000')
  const t0 = Date.now() - 50 * 60_000
  const record = (operation: string, request: object, outcome: object, ref: string, minutesAgo: number): void => {
    const at = t0 + (50 - minutesAgo) * 60_000
    db.prepare(`INSERT INTO outbox (id, user_id, port, provider, operation, idempotency_key, request_json, request_hash, approval_id, written_mode, state, provider_ref, outcome_json, attempts, next_attempt_at, created_at, updated_at)
      VALUES (?, ?, 'card', 'lithic', ?, ?, ?, 'fixture', 'apr_fixture_pictures', 'paper', 'accepted', ?, ?, 1, ?, ?, ?)`).run(`obx_pic_${++n}`, full.userId, operation, `card:${operation}:new:pic${n}aaaa`, JSON.stringify(toRequestJson(request)), ref, JSON.stringify(toRequestJson(outcome)), at, at, at + 1500)
  }
  // the details go to the adapter; the row holds the request without them (they are resolved by reference at send time)
  const details = { givenName: 'Rhea', familyName: 'Shah', email: 'rhea@example.com', phone: '+15555550142', address: { line1: '20 Park Row', line2: null, city: 'New York', region: 'NY', postalCode: '10038', country: 'USA' } }
  const holder = await p.createCardholder({ personRef: full.userId, details, detailsHash: contentHash(details), idempotencyKey: key('createCardholder') })
  record('createCardholder', { personRef: full.userId, details: null, detailsHash: contentHash(details) }, holder, holder.cardholderId, 48)
  const issueReq = { accountRef: holder.accountRef, kind: 'virtual' as const, spendLimit: money('USD', 500_00), spendLimitPeriod: 'transaction' as const }
  const card = await p.issueCard({ ...issueReq, idempotencyKey: key('issueCard') })
  record('issueCard', issueReq, card, card.cardId, 46)
  const buy = async (merchant: string, cents: number, ago: number) => { const req = { cardId: card.cardId, amount: money('USD', cents), merchant }; const a = await p.testPurchase({ ...req, idempotencyKey: key('testPurchase', card.cardId) }); record('testPurchase', req, a, a.authorisationId, ago); return a }
  await buy('COFFEE SHOP', 12_50, 40)
  const books = await buy('CITY BOOKS', 36_20, 32)
  await buy('ELECTRONICS HUB', 620_00, 25)
  // a purchase not recognised, learned of today (New York's date): both of its clocks are shown
  const todayNy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
  const dReq = { authorisationId: books.authorisationId, amount: money('USD', 36_20), reason: 'not-recognised' as const, note: null, learnedOn: todayNy }
  const dispute = await p.openDispute({ ...dReq, idempotencyKey: key('openDispute', books.authorisationId) })
  record('openDispute', dReq, dispute, dispute.disputeId, 20)
  const tReq = { cardId: card.cardId, wallet: 'apple-pay' as const }
  const token = await p.testWalletToken({ ...tReq, idempotencyKey: key('testWalletToken', card.cardId) })
  record('testWalletToken', tReq, token, token.tokenId, 12)
  const cReq = { cardId: card.cardId, amount: money('USD', 89_99), merchant: 'CHALLENGE OUTFITTERS' }
  const ch = await p.testChallenge({ ...cReq, idempotencyKey: key('testChallenge', card.cardId) })
  record('testChallenge', cReq, ch, ch.challengeId, 1)
  db.close(); await host.close()
  log('card programme recorded (fixture rows from real adapter answers)')

  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const report: Record<string, { errors: string[]; overflow: string[]; axe: string[] }> = {}
  const logged = new Set<string>()
  /** axe on the page's main region (DESIGN.md M9: axe 0): each violation's rule, impact and how many elements. */
  const axe = async (page: Page): Promise<string[]> => (await new AxeBuilder({ page }).include('main').analyze()).violations.map((v) => `${v.id} (${v.impact ?? 'n/a'}): ${v.nodes.length}`)
  const settled = async (page: Page): Promise<void> => {
    await page.waitForLoadState('networkidle').catch(() => undefined)
    await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]') && document.fonts.status === 'loaded', undefined, { timeout: 20_000 }).catch(() => undefined)
    await page.waitForTimeout(600)
  }
  /**
   * The whole page in one picture, with the dock where it is when the page is scrolled to its end. A full-page capture keeps a fixed bar at the first
   * screen's bottom, over whatever is there (the review saw it cover the check's buttons and the card's footer), which no person ever sees at rest:
   * the viewport is grown to the page's height first, so the bar sits over the shell's own room for it, and set back after.
   */
  const shoot = async (page: Page, file: string): Promise<void> => {
    const size = page.viewportSize()!
    for (let i = 0; i < 3; i++) {
      const h = await page.evaluate(() => Math.ceil(document.documentElement.scrollHeight))
      if (h === page.viewportSize()!.height) break
      await page.setViewportSize({ width: size.width, height: h }); await page.waitForTimeout(250)
    }
    await page.screenshot({ path: join(out, file) })
    await page.setViewportSize(size); await page.waitForTimeout(150)
  }
  const overflow = (page: Page): Promise<string[]> => page.evaluate(() => {
    const w = document.documentElement.clientWidth, bad: string[] = []
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('main *'))) { const r = el.getBoundingClientRect(); if (r.width > 0 && r.right > w + 1 && !el.closest('.sr')) bad.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]} ${Math.round(r.right - w)}px`); if (bad.length > 8) break }
    return bad
  })
  for (const theme of ['dark', 'light'] as const) for (const [name, h] of [['empty', empty], ['cards', full], ['closed', closed]] as const) for (const w of [1440, 768, 375, 320]) {
    if (name === 'closed' && w !== 375) continue // the refusal: one width is enough to read it
    const ctx = await browser.newContext({ viewport: { width: w, height: w < 600 ? 844 : 900 }, colorScheme: theme, reducedMotion: 'reduce', locale: name === 'closed' ? 'en-IN' : 'en-US', timezoneId: name === 'closed' ? 'Asia/Kolkata' : 'America/New_York' })
    const [cn, cv] = [h.cookie.slice(0, h.cookie.indexOf('=')), h.cookie.slice(h.cookie.indexOf('=') + 1)]
    await ctx.addCookies([{ name: cn, value: cv, url: s.base }])
    const page = await ctx.newPage()
    const errors: string[] = []
    // the refused household's own refusal (the browser logs every 4xx answer) is what that picture is of, so it alone is not counted
    page.on('console', (m) => { if (m.type() === 'error' && !(name === 'closed' && /status of 40[39]/.test(m.text()))) errors.push(m.text().slice(0, 200)) })
    await page.goto(`${s.base}/accounts/cards`)
    await settled(page)
    const file = `${name}-${w}-${theme}.png`
    await shoot(page, file)
    report[file] = { errors, overflow: await overflow(page), axe: await axe(page) }
    if (name === 'empty' && w === 1440) {
      await page.getByRole('button', { name: 'Get a card' }).click(); await settled(page)
      await shoot(page, `enrol-${w}-${theme}.png`)
      report[`enrol-${w}-${theme}.png`] = { errors, overflow: await overflow(page), axe: await axe(page) }
    }
    if (name === 'cards' && (w === 1440 || w === 375)) {
      // the dispute form, with "I do not recognise it" chosen so that the date it asks for is shown
      await page.getByRole('button', { name: 'Dispute' }).first().click(); await settled(page)
      await page.getByRole('radio', { name: 'I do not recognise it' }).check(); await settled(page)
      await shoot(page, `dispute-${w}-${theme}.png`)
      report[`dispute-${w}-${theme}.png`] = { errors, overflow: await overflow(page), axe: await axe(page) }
    }
    await ctx.close()
    for (const f of [file, `enrol-${w}-${theme}.png`, `dispute-${w}-${theme}.png`].filter((x) => report[x] && !logged.has(x))) { logged.add(f); log(`${f}: ${report[f]!.errors.length} console errors, ${report[f]!.overflow.length} overflowing, axe ${report[f]!.axe!.length ? report[f]!.axe!.join('; ') : '0'}`) }
  }
  await browser.close()
  writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2))
} finally {
  await s.stop()
  log('stack stopped')
}
