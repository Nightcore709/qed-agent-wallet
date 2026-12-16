/**
 * R15 FIN-B independent review (28 Nov 2026), item 2: owner isolation. A same-model-family reviewer's test, not the
 * author's. Every route of the API that takes an id (read from the API's own permission table, routeTable()) is called
 * by people who must not reach the owner's data, with every kind of id the owner has (one or two of each table's rows):
 *
 *   - B, an unrelated owner with a household of her own;
 *   - C, a viewer of the owner's business workspace, acting in it, against the owner's personal household;
 *   - D, an admin of that business workspace (given the role after the protection delay), likewise.
 *
 * Two things must hold for every call: nothing of the owner's (personal, and for B business) changes, compared row by row
 * before and after; and no answer carries one of the owner's marker strings (a payee's name, a bill's memo, the text of a
 * signed document). Every list and export route (no id) is read by B too. Each refused call is fine; a 2xx answer that
 * carries a marker, or a changed row, is a finding.
 *
 * Over HTTP against the real API server (startApi) on a loopback port the system chooses, in presentation mode (synthetic prices: no outside
 * service is contacted), with no model provider. QED_R15_SEED=1 makes one harness write that breaks isolation on purpose,
 * to show the test can fail.
 *
 *   npx vitest run server/owner-isolation.r15-review.test.ts --maxWorkers=1
 */
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { freePort, RUN } from './r15-review-ports.ts'
import { routeTable, startApi } from './api.ts'
import { loadConfig } from './core.ts'
import { applyDueChanges } from './passkeys.ts'
import { approve, authenticatorFor, signIn, signUp } from '../scripts/lib/passkey-client.ts'
import { rowOrder } from './pg-sql.fixtures.ts'   // one order of a table's rows on either engine (R17 PG5, PG6)
import { exampleSetup } from './household.ts' // R17 G-SETUP: set-up takes every field

type J = Record<string, any>
const PORT = await freePort()
const SEED = process.env.QED_R15_SEED === '1'
const ENV = { QED_TEST_STACK: '1', QED_COST_MS_PER_MINUTE: String(60 * 60_000) }
function withEnv<T>(vars: Record<string, string>, fn: () => T): T {
  const was = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]))
  Object.assign(process.env, vars)
  try { return fn() } finally { for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k]; else process.env[k] = v }
}
const PERSONAL: [string, string, string] = ['Zebrafinch Personal', 'zebrafinch.personal@upi', 'Personal memo quokka']
const BUSINESS: [string, string] = ['Okapi Business Supplier', 'okapi.business@upi']

describe('R15 review, item 2: no read, export, approval or change crosses an owner boundary', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-r15-iso-'))
  let api: ReturnType<typeof startApi>
  beforeAll(() => { api = withEnv(ENV, () => startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT), QED_PRESENTATION: '1', QED_AI_PROVIDER: 'none', QED_TEST_STACK: '1', QED_REQUESTS_PER_MINUTE: '1000000' }))) })
  afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }) })

  function client() {
    let cookie = '', csrf = ''
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`http://127.0.0.1:${PORT}${path}`, { method, signal: AbortSignal.timeout(8000), headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-qed-client': 'web', 'x-qed-csrf': csrf } : {}) }, ...(method !== 'GET' ? { body: JSON.stringify(body ?? {}) } : {}) })
        .catch((e: Error) => ({ status: 0, headers: new Headers(), text: async () => `no answer: ${e.message}` }) as unknown as Response)
      const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0]!
      const text = await res.text()
      let json: J = {}; try { json = JSON.parse(text) as J } catch { /* not JSON */ }
      if (typeof json.csrf === 'string') csrf = json.csrf
      return { status: res.status, json, text }
    }
    return { call, ok: async (m: string, p: string, b?: unknown) => { const r = await call(m, p, b); if (r.status >= 300) throw new Error(`${m} ${p} -> ${r.status} ${r.text.slice(0, 300)}`); return r.json } }
  }
  const stepUp = async (c: ReturnType<typeof client>, key: ReturnType<typeof authenticatorFor>) => { const b = await c.ok('POST', '/api/auth/passkey/stepup/begin'); await c.ok('POST', '/api/auth/passkey/stepup/finish', { challengeId: b.challengeId, response: key.get(b.options) }) }
  const db = () => api.ctx.db

  /** Every row of every table that belongs to one of these owners, hashed per table. */
  function snapshot(owners: string[]): Record<string, string> {
    const out: Record<string, string> = {}
    const tables = db().all<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' AND LOWER(name) NOT LIKE LOWER('sqlite_%')`).map((t) => t.name)
    const marks = owners.map(() => '?').join(', ')
    for (const t of tables) {
      if (/rate_limit|refusal|access_log|cost/.test(t)) continue
      const cols = db().all<{ name: string }>(`SELECT name FROM pragma_table_info('${t}')`).map((c) => c.name)
      const keyCols = ['user_id', 'workspace_id', 'person_id', 'owner_id'].filter((c) => cols.includes(c))
      if (!keyCols.length) continue
      const where = keyCols.map((c) => `${c} IN (${marks})`).join(' OR ')
      const rows = db().all(`SELECT * FROM ${t} WHERE ${where} ORDER BY ${rowOrder(t)}`, ...keyCols.flatMap(() => owners))
      out[t] = createHash('sha256').update(JSON.stringify(rows, (_k, v) => (v instanceof Uint8Array ? Buffer.from(v).toString('hex') : typeof v === 'bigint' ? String(v) : v))).digest('hex')
    }
    return out
  }
  /** One or two ids of each kind this owner has: rows of every table with an id column and an owner column. */
  function idsOf(owners: string[]): string[] {
    const ids = new Set<string>(owners)
    const tables = db().all<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' AND LOWER(name) NOT LIKE LOWER('sqlite_%')`).map((t) => t.name)
    const marks = owners.map(() => '?').join(', ')
    for (const t of tables) {
      const cols = db().all<{ name: string }>(`SELECT name FROM pragma_table_info('${t}')`).map((c) => c.name)
      const key = ['user_id', 'workspace_id', 'person_id'].find((c) => cols.includes(c))
      if (!key || !cols.includes('id')) continue
      for (const r of db().all<{ id: unknown }>(`SELECT id FROM ${t} WHERE ${key} IN (${marks}) ORDER BY ${rowOrder(t, true)} LIMIT 2`, ...owners)) if (typeof r.id === 'string' && /^[A-Za-z0-9_.:@#-]+$/.test(r.id)) ids.add(r.id)
    }
    // a session's id as the session list names it (the start of its hash), and a credential's id
    for (const s of db().all<{ id_hash: string }>(`SELECT id_hash FROM sessions WHERE user_id IN (${marks})`, ...owners)) ids.add(s.id_hash.slice(0, 16))
    return [...ids]
  }
  const leaks = (text: string, markers: string[]): string[] => markers.filter((m) => text.includes(m))

  /** Calls every route with a parameter, with each id, and returns what crossed. */
  async function attack(actor: ReturnType<typeof client>, ids: string[], markers: string[]): Promise<{ calls: number; leaks: string[]; answered2xx: string[]; statuses: Record<string, number> }> {
    const found: string[] = [], ok2xx: string[] = [], statuses: Record<string, number> = {}
    let calls = 0
    const routes = routeTable().filter((r) => r.session && /:[a-z]+/i.test(r.path))
      // these end or replace the attacker's own session, which would stop the run; none takes another owner's id as authority
      .filter((r) => !/^\/api\/auth\//.test(r.path))
    for (const r of routes) {
      for (const id of ids) {
        const path = r.path.replace(/:[a-z]+/gi, encodeURIComponent(id))
        const res = await actor.call(r.method, path, r.method === 'GET' ? undefined : { approvalId: id, id, programId: id, docHash: 'x'.repeat(64) })
        calls++
        const k = `${res.status} ${String(res.json.error?.code ?? '')}`.trim(); statuses[k] = (statuses[k] ?? 0) + 1
        const l = leaks(res.text, markers)
        if (l.length) found.push(`${r.method} ${r.path} [${id}] -> ${res.status}: ${l.join(', ')}`)
        if (res.status >= 200 && res.status < 300) ok2xx.push(`${r.method} ${r.path} [${id}]`)
      }
      if (calls % 400 === 0) db().run('DELETE FROM rate_limits')
    }
    return { calls, leaks: found, answered2xx: ok2xx, statuses }
  }

  it('B, C and D reach nothing of the owner\'s through any route that takes an id, and B none through a list or export', async () => {
    // ---- the owner, A: a household with a payee, a bill, a payment approved and started, an instruction draft
    const ak = authenticatorFor(PORT), a = client()
    const aId = (await signUp(a.ok, ak, `r15-owner-a-${RUN}`, 'Owner A')).userId
    await a.ok('POST', '/api/household', exampleSetup('INR', { opening: { bank: 90_000_000 }, profile: { income: 18_000_000 } }))
    const payee = await a.ok('POST', '/api/payees', { name: PERSONAL[0], handle: PERSONAL[1], category: 'other', nameCheckAccepted: 'unknown' })
    await a.ok('POST', '/api/bills', { payeeId: payee.id, amount: 61_200, dueAt: Date.now() + 2 * 86_400_000, memo: PERSONAL[2] })
    const pv = await a.ok('POST', '/api/actions/preview', { kind: 'payment', purpose: 'spend', payeeId: payee.id, amount: 50_000 })
    await approve(a.ok, ak, String(pv.approvalId), String(pv.docHash))
    await a.ok('POST', '/api/actions', { approvalId: pv.approvalId })
    await a.ok('POST', '/api/actions/preview', { kind: 'payment', purpose: 'spend', payeeId: payee.id, amount: 20_000 }) // one left waiting for a signature
    await a.ok('POST', '/api/programs', { kind: 'bills', params: { payeeHandles: [PERSONAL[1]], capPerBill: 300_000, leadMinutes: 0 }, authority: { expiresAt: Date.now() + 30 * 86_400_000, runMode: 'notify', noticeSec: 3600, maxPerRun: 300_000, maxPerMonth: 1_000_000 } })
    // ---- A's business workspace, with its own household and payee
    await stepUp(a, ak)
    const biz = String((await a.ok('POST', '/api/workspaces', { name: 'Okapi Trading' })).id)
    await a.ok('POST', '/api/household', exampleSetup('INR', { opening: { bank: 50_000_000 }, profile: { income: 10_000_000 } }))
    await a.ok('POST', '/api/payees', { name: BUSINESS[0], handle: BUSINESS[1], category: 'other', nameCheckAccepted: 'unknown' })
    // ---- B, a separate owner; C and D, members of the business
    const bk = authenticatorFor(PORT), b = client(); await signUp(b.ok, bk, `r15-owner-b-${RUN}`, 'Owner B'); await b.ok('POST', '/api/household', exampleSetup())
    const ck = authenticatorFor(PORT), c = client(); await signUp(c.ok, ck, `r15-viewer-c-${RUN}`, 'Viewer C')
    const dk = authenticatorFor(PORT), d = client(); await signUp(d.ok, dk, `r15-admin-d-${RUN}`, 'Admin D')
    await stepUp(a, ak)
    await a.ok('POST', '/api/workspace/members', { handle: `r15-viewer-c-${RUN}`, role: 'viewer' })
    await a.ok('POST', '/api/workspace/members', { handle: `r15-admin-d-${RUN}`, role: 'admin' })
    // the admin's grant waits the protection delay; its time is written past here (harness write, labelled), then applied
    db().run(`UPDATE scheduled_changes SET effective_at = ? WHERE kind = 'grant-member' AND workspace_id = ?`, Date.now() - 1000, biz)
    applyDueChanges(db(), Date.now())
    await c.ok('POST', `/api/workspaces/${biz}/switch`); await d.ok('POST', `/api/workspaces/${biz}/switch`)
    await stepUp(b, bk); await stepUp(c, ck); await stepUp(d, dk)

    const personalIds = idsOf([aId]), allIds = idsOf([aId, biz])
    const before = snapshot([aId, biz])
    if (SEED) db().run('UPDATE payees SET user_id = (SELECT id FROM users WHERE handle = ?) WHERE handle = ?', `r15-owner-b-${RUN}`, PERSONAL[1]) // seeded failure: A's payee handed to B

    // control: each attacker is signed in and acting (B in her own household, C and D in the business), so a refusal below
    // is the boundary's and not a dead session's
    const control = { B: (await b.call('GET', '/api/payees')).status, C: (await c.call('GET', '/api/workspace')).json.id, D: (await d.call('GET', '/api/workspace')).json.role, Dpayees: (await d.call('GET', '/api/payees')).text.includes(BUSINESS[0]) }
    expect(control).toEqual({ B: 200, C: biz, D: 'admin', Dpayees: true })
    const rb = await attack(b, allIds, [...PERSONAL, ...BUSINESS])
    const rc = await attack(c, personalIds, PERSONAL)
    const rd = await attack(d, personalIds, PERSONAL)
    // B's lists and exports
    const lists = routeTable().filter((r) => r.session && r.method === 'GET' && !/:[a-z]+/i.test(r.path))
    const listLeaks: string[] = []
    for (const r of lists) { const res = await b.call('GET', r.path); const l = leaks(res.text, [...PERSONAL, ...BUSINESS]); if (l.length) listLeaks.push(`${r.path} -> ${res.status}: ${l.join(', ')}`) }
    // and still signed in at the end (a route that ended the attacker's own session would make the rest vacuous)
    expect([(await b.call('GET', '/api/payees')).status, (await c.call('GET', '/api/payees')).status, (await d.call('GET', '/api/payees')).status]).toEqual([200, 200, 200])
    const after = snapshot([aId, biz])
    const changed = Object.keys(before).filter((t) => before[t] !== after[t])

    // what ran, for the review's run log (QED_R15_LOG names a file; vitest shows no console output of a passing test)
    const summary = { ids: { personal: personalIds.length, all: allIds.length }, calls: { B: rb.calls, C: rc.calls, D: rd.calls, lists: lists.length }, statuses: { B: rb.statuses, C: rc.statuses, D: rd.statuses }, answered2xx: { B: rb.answered2xx, C: rc.answered2xx, D: rd.answered2xx }, leaks: { B: rb.leaks, C: rc.leaks, D: rd.leaks, lists: listLeaks }, changed }
    if (process.env.QED_R15_LOG) writeFileSync(process.env.QED_R15_LOG, JSON.stringify(summary, null, 1))
    expect({ leaksB: rb.leaks, leaksC: rc.leaks, leaksD: rd.leaks, listLeaks, changed }).toEqual({ leaksB: [], leaksC: [], leaksD: [], listLeaks: [], changed: [] })
  }, 600_000)
})
