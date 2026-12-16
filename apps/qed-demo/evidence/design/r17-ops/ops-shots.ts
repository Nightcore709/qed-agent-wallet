/**
 * OPS lane pictures (R17). A real API on 127.0.0.1:15101 (scratch database, HOME and key folders) serves the built interface. A household
 * signs up with a software passkey; its session opens /ops.
 *
 *   closed   /ops as that household, unaltered: the console refuses it.
 *   console  every section as an operator would see it. The money mode's stage 2 (enrolment) is not on this branch yet, so no one can
 *            stand as an operator on a real stack: the console's own requests (/api/ops/*) are answered with the output of the console's
 *            real handlers (server/ops/http.ts) run on a seeded database with a stand-in directory. LABELLED AS SUCH in the report.
 *
 * Pictures at 1440 and 375 px, light and dark; axe (WCAG 2.0 to 2.2, A and AA) on each; sideways overflow; table cells that break apart
 * when stacked on a phone; console errors.
 *   node evidence/design/r17-ops/ops-shots.ts <out dir>     (after `npx vite build`; port 15101, loopback only; never the owner's keys:
 *   HOME and the key folders point at a fresh scratch folder)
 * The pictures kept beside this file are its 1440 px dark and 375 px light ones, as JPEG; report.json has all 28 runs' axe, overflow and
 * console results.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
type Page = any

const APP = join(import.meta.dirname, '..', '..', '..')
// the browser and axe from the app's own packages, resolved from the app's package.json
const appRequire = createRequire(join(APP, 'package.json'))
const { chromium } = appRequire('@playwright/test')
const AxeBuilder = appRequire('@axe-core/playwright').default
const OUT = process.argv[2] ?? join(process.cwd(), 'ops-shots')
mkdirSync(OUT, { recursive: true })
const scratch = mkdtempSync(join(tmpdir(), 'qed-ops-shots-'))
process.env.HOME = scratch
process.env.QED_KEY_DIR = join(scratch, 'keys')
process.env.QED_BACKUP_DIR = join(scratch, 'backups')

const { startApi } = await import(`${APP}/server/api.ts`)
const { loadConfig } = await import(`${APP}/server/core.ts`)
const { SoftAuthenticator } = await import(`${APP}/server/softauthn.ts`)
const { makeKit, T0 } = await import(`${APP}/server/testkit.ts`)
const { testPasskey } = await import(`${APP}/server/test-passkey.ts`)
const { opsHandlers } = await import(`${APP}/server/ops/http.ts`)
const { recordOperatorCheck, recordIdentityCheck } = await import(`${APP}/server/ops/identity.ts`)
const { opsSettings } = await import(`${APP}/server/ops/roles.ts`)
const { draftProposal, submitProposal, approveProposal, assertionFrom, opsChallenge, proposalRow, withdrawProposal } = await import(`${APP}/server/ops/four-eyes.ts`)
const { standing } = await import(`${APP}/server/ops/access.ts`)
const { recordClaimStep } = await import(`${APP}/server/ops/claims.ts`)
const { askForHelp, recordRecoveryCheck } = await import(`${APP}/server/ops/recovery.ts`)

const PORT = 15101
const BASE = `http://localhost:${PORT}`

// ---------------------------------------------------------------- the real stack, and a household's passkey session
const api = startApi(loadConfig({ QED_DB: join(scratch, 'qed.db'), QED_API_PORT: String(PORT), QED_WEB_PORT: String(PORT), QED_AI_PROVIDER: 'none', QED_TEST_STACK: '1', HOME: scratch, QED_KEY_DIR: join(scratch, 'keys'), QED_BACKUP_DIR: join(scratch, 'backups') }))
await new Promise((r) => setTimeout(r, 300))
let cookie = ''
const call = async (method: string, path: string, body?: unknown): Promise<Record<string, any>> => {
  const res = await fetch(`${BASE}${path}`, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-qed-client': 'web' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
  const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0]!
  const j = (await res.json().catch(() => ({}))) as Record<string, any>
  if (res.status >= 300) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(j)}`)
  return j
}
const key = new SoftAuthenticator({ origin: BASE })
const b = await call('POST', '/api/auth/passkey/signup/begin', { handle: 'priya-household', displayName: 'Priya Household' })
await call('POST', '/api/auth/passkey/signup/finish', { challengeId: b.challengeId, response: key.create(b.options) })
const sessionCookie = cookie.split('=')

// ---------------------------------------------------------------- the console's answers, from its real handlers on a seeded database
const k = makeKit()
const keys: Record<string, any> = {}, enrolled: Record<string, string> = {}
const dir = { listed: (p: string) => p in enrolled, enrolment: (_db: unknown, p: string) => (enrolled[p] ? { credentialId: enrolled[p], enrolledAt: T0 } : null) }
const settings = opsSettings({ QED_OPS_ADMINS: 'usr_asha,usr_ben', QED_OPS_RECOVERY: 'on' })
const h = opsHandlers({ directory: () => dir, settings: () => settings })
const deps = { dir, settings, ctx: k.ctx }
const person = (id: string, name: string, born: string): void => {
  k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)', id, id.replace('usr_', ''), name, 'x', T0)
  keys[id] = testPasskey(k.db, id, T0); enrolled[id] = keys[id].id
  recordOperatorCheck(k.db, id, { provider: 'simulator', checkRef: `chk_${id}`, state: 'verified', tier: 'document-and-liveness', attributes: [{ name: 'legal-name', value: name, verifiedAt: T0 }, { name: 'date-of-birth', value: born, verifiedAt: T0 }], decidedAt: T0 }, T0)
}
person('usr_asha', 'Asha Admin', '1980-01-01'); person('usr_ben', 'Ben Admin', '1981-02-02'); person('usr_cora', 'Cora Compliance', '1979-03-03'); person('usr_sam', 'Sam Support', '1984-04-04')
const op = (id: string) => standing(k.db, dir, settings, id).operator!
const sign = (id: string, c: Uint8Array) => assertionFrom(keys[id].get({ challenge: Buffer.from(c).toString('base64url'), rpId: 'localhost' }, { origin: 'http://localhost:5175' }))
const propose = (by: string, input: Record<string, unknown>, now: number) => { const d = draftProposal(k.db, deps, op(by), input, now); return submitProposal(k.db, deps, op(by), d, sign(by, d.challenge), now) }
const approve = (by: string, id: string, now: number) => approveProposal(k.db, deps, op(by), id, sign(by, opsChallenge('approve', id, proposalRow(k.db, id).doc_hash)), now)
let t = T0 + 3600_000
for (const [who, role] of [['usr_cora', 'compliance'], ['usr_sam', 'support']] as const) { const p = propose('usr_asha', { kind: 'grant-role', target: `operator:${who}`, params: { role }, why: `New ${role} operator, starting this week` }, t += 60_000); approve('usr_ben', p.id, t += 60_000) }
const fin = propose('usr_asha', { kind: 'grant-role', target: 'operator:usr_cora', params: { role: 'finance' }, why: 'Cover for the finance desk during the month-end close' }, t += 60_000)
const late = propose('usr_ben', { kind: 'grant-role', target: 'operator:usr_sam', params: { role: 'compliance' }, why: 'Proposed by mistake; the wrong person' }, t += 60_000)
withdrawProposal(k.db, op('usr_ben'), late.id, 'Proposed for the wrong person', t += 60_000)
// households and their claims, in three markets
const household = (id: string, name: string, profile: Record<string, string>) => k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at, profile_json, email, email_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, name.toLowerCase().replace(/ /g, '-'), name, 'x', T0 - 40 * 86_400_000, JSON.stringify(profile), `${name.split(' ')[0]!.toLowerCase()}@example.com`, `${name.split(' ')[0]!.toLowerCase()}@example.com`)
household('usr_meera', 'Meera Iyer', { homeCurrency: 'INR', jurisdiction: 'IN', timeZone: 'Asia/Kolkata' })
household('usr_tom', 'Tom Hughes', { homeCurrency: 'GBP', jurisdiction: 'UK', timeZone: 'Europe/London' })
household('usr_ana', 'Ana Ruiz', { homeCurrency: 'USD', jurisdiction: 'US', timeZone: 'America/New_York' })
const dispute = (id: string, user: string, at: number, amount: string, reason: string, payee: string) => {
  k.db.run(`INSERT INTO actions (id, user_id, origin, kind, venue, economic_id, state, params_json, created_at, updated_at) VALUES (?, ?, 'owner', 'payment', 'paper-rail', ?, 'done', ?, ?, ?)`, `act_${id}`, user, `eco_${id}`, JSON.stringify({ payeeHandle: 'p', payeeName: payee, amount, purpose: 'spend' }), at, at)
  k.db.run(`INSERT INTO disputes (id, user_id, action_id, state, reason, created_at, updated_at) VALUES (?, ?, ?, 'open', ?, ?, ?)`, id, user, `act_${id}`, reason, at, at)
}
const NOW = T0 + 6 * 86_400_000
dispute('dsp_meera', 'usr_meera', T0 - 9 * 86_400_000, '1850000', 'I did not make this payment; my phone was stolen that evening', 'Quick Mart')
dispute('dsp_tom', 'usr_tom', T0 - 2 * 86_400_000, '240000', 'A caller said he was from my bank and told me to move the money', 'Secure Holding Account')
dispute('dsp_ana', 'usr_ana', T0, '7999', 'Charged twice for one order', 'Corner Books')
recordClaimStep(k.db, op('usr_sam'), 'dsp_tom', { step: 'classified', kind: 'app-scam', why: 'The customer was tricked by a caller posing as the bank' }, T0, null)
recordClaimStep(k.db, op('usr_sam'), 'dsp_meera', { step: 'passed-to-partner', why: 'Sent to the partner bank disputes desk with the evidence' }, T0 - 8 * 86_400_000, null)
// a recovery case, checked and waiting for two operators
recordIdentityCheck(k.db, 'usr_meera', 'onboarding', { provider: 'simulator', checkRef: 'chk_m0', state: 'verified', tier: 'document-and-liveness', attributes: [{ name: 'legal-name', value: 'Meera Iyer', verifiedAt: T0 }, { name: 'date-of-birth', value: '1990-09-09', verifiedAt: T0 }], decidedAt: T0 - 30 * 86_400_000 }, T0 - 30 * 86_400_000)
const token = (await import('node:crypto')).randomBytes(32).toString('base64url')
k.db.run(`INSERT INTO one_time_tokens (id, person_id, purpose, subject, token_hash, created_at, expires_at) VALUES ('ott_m', 'usr_meera', 'recovery-email', NULL, ?, ?, ?)`, (await import(`${APP}/server/receipts.ts`)).sha256hex(token), NOW - 1000, NOW + 3600_000)
const asked = askForHelp(k.db, settings, token, '127.0.0.1', NOW - 500)
recordRecoveryCheck(k.db, asked.reference, { provider: 'simulator', checkRef: 'chk_m1', state: 'verified', tier: 'document-and-liveness', attributes: [{ name: 'legal-name', value: 'Meera Iyer', verifiedAt: NOW }, { name: 'date-of-birth', value: '1990-09-09', verifiedAt: NOW }], decidedAt: NOW - 400 }, NOW - 400)

// one proposal waits for a second admin, an hour before the pictures' clock
propose('usr_asha', { kind: 'grant-role', target: 'operator:usr_cora', params: { role: 'finance' }, why: 'Second pair of hands for the month-end close' }, NOW - 3600_000)
const req = (id: string, extra: Record<string, unknown> = {}) => ({ ctx: k.ctx, cfg: loadConfig({ QED_DB: ':memory:' }), db: k.db, now: NOW, personId: id, session: { userId: id, csrf: 'c', sessionHash: 'h', stepUpFresh: false, passwordStepUpFresh: false, expiresAt: NOW + 1e9, authMethod: 'passkey', credentialId: enrolled[id], workspaceId: id }, body: {}, query: new URLSearchParams(), params: [], ip: '127.0.0.1', rp: { id: 'localhost', name: 'QED', origins: ['http://localhost:5175'] }, ...extra })
const safe = (fn: () => unknown): unknown => { try { return fn() } catch (e) { return { error: { code: (e as { code?: string }).code ?? 'error', message: (e as Error).message } } } }
const answersFor = (viewer: string): Record<string, unknown> => ({
  'GET /api/ops/me': safe(() => h.me(req(viewer))),
  'GET /api/ops/proposals': safe(() => h.proposals(req(viewer))),
  'GET /api/ops/claims': safe(() => h.claims(req(viewer))),
  'POST /api/ops/claims/dsp_tom/view': safe(() => h.claim(req(viewer, { params: ['dsp_tom'], body: { why: 'The customer called to follow up on the claim' } }))),
  'POST /api/ops/households/lookup': safe(() => h.households(req(viewer, { body: { q: 'meera-iyer', why: 'The customer called about a stolen phone' } }))),
  'GET /api/ops/recovery': safe(() => h.recovery(req(viewer))),
  'GET /api/ops/operators': safe(() => h.operators(req(viewer))),
  'GET /api/ops/audit': safe(() => h.audit(req(viewer))),
})
// Cora holds compliance and finance; Asha is an admin; Sam is support
const VIEWERS = { cora: answersFor('usr_cora'), asha: answersFor('usr_asha'), sam: answersFor('usr_sam') }
writeFileSync(join(OUT, 'answers.json'), JSON.stringify(VIEWERS, null, 1))

// ---------------------------------------------------------------- the browser
const browser = await chromium.launch({ channel: 'chrome' })
const report: Record<string, unknown>[] = []
async function shoot(name: string, path: string, width: number, theme: 'light' | 'dark', answers: Record<string, unknown> | null, after?: (p: Page) => Promise<void>) {
  const ctx = await browser.newContext({ viewport: { width, height: width < 600 ? 812 : 900 }, colorScheme: theme })
  await ctx.addCookies([{ name: sessionCookie[0]!, value: sessionCookie.slice(1).join('='), domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Strict' }])
  const page = await ctx.newPage()
  const errors: string[] = []
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  page.on('pageerror', (e) => errors.push(String(e)))
  if (answers) await page.route('**/api/ops/**', async (route) => {
    const u = new URL(route.request().url()), keyOf = `${route.request().method()} ${u.pathname}`
    const a = answers[keyOf] as { error?: { code: string } } | undefined
    if (a === undefined) return route.fulfill({ status: 404, json: { error: { code: 'not_found', message: `no recorded answer for ${keyOf}` } } })
    return route.fulfill({ status: a && a.error ? 403 : 200, json: a })
  })
  await page.goto(`${BASE}${path}`, { waitUntil: 'networkidle' })
  if (after) await after(page)
  await page.waitForTimeout(400)
  const file = join(OUT, `${name}-${width}-${theme}.png`)
  await page.screenshot({ path: file, fullPage: true })
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  // on a phone each stacked cell is a label-and-value grid (components.css stack-table): a cell with more than one item breaks apart
  const split = await page.evaluate(() => [...document.querySelectorAll('table.stack-table td, table.stack-table tbody th')].filter((td) => getComputedStyle(td).display === 'grid').map((td) => {
    let items = 0, inText = false
    for (const n of td.childNodes) {
      if (n.nodeType === 1) { items++; inText = false } else if (n.nodeType === 3 && (n.textContent ?? '').trim()) { if (!inText) items++; inText = true }
    }
    return items > 1 ? `${td.getAttribute('data-label') ?? '?'}: ${(td.textContent ?? '').trim().slice(0, 40)}` : null
  }).filter((x) => x !== null))
  report.push({ name, width, theme, file, axe: axe.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, target: v.nodes.slice(0, 2).map((n) => n.target.join(' ')) })), overflow, split, errors })
  await ctx.close()
}
for (const width of [1440, 375]) {
  for (const theme of ['light', 'dark'] as const) {
    await shoot('closed', '/ops', width, theme, null)
    await shoot('queue', '/ops', width, theme, VIEWERS.asha)
    await shoot('claims', '/ops/claims', width, theme, VIEWERS.cora, async (p) => { await p.getByRole('button', { name: 'Open' }).nth(1).click(); await p.getByLabel('Why are you opening it').fill('The customer called to follow up on the claim'); await p.getByRole('button', { name: 'Open the claim' }).click(); await p.waitForTimeout(300) })
    await shoot('households', '/ops/households', width, theme, VIEWERS.sam, async (p) => { await p.getByLabel('Handle, e-mail address or id').fill('meera-iyer'); await p.getByLabel('Why').fill('The customer called about a stolen phone'); await p.getByRole('button', { name: 'Find' }).click(); await p.waitForTimeout(300) })
    await shoot('recovery', '/ops/recovery', width, theme, VIEWERS.sam)
    await shoot('operators', '/ops/operators', width, theme, VIEWERS.asha)
    await shoot('audit', '/ops/audit', width, theme, VIEWERS.asha)
  }
}
writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 1))
await browser.close()
api.close()
rmSync(scratch, { recursive: true, force: true }) // the scratch database, HOME and key folders of this run
const bad = report.filter((r) => (r.axe as unknown[]).length || (r.overflow as number) > 0 || (r.split as unknown[]).length || (r.errors as unknown[]).length)
console.log(`pictures ${report.length}; with an axe violation, sideways overflow, a split table cell or a console error: ${bad.length}`)
for (const r of bad) console.log(JSON.stringify(r))
process.exit(0)
