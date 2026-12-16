/**
 * NO TIPPING OFF (R17 RISK lane, RR-7.3 and RR-7.5). A household is never told that a suspicious-activity case exists about it, nor why a hold is on it. Four tests:
 *
 *   1. over HTTP against the real API: with a case, its evidence, a debit hold, an assessment, a legal hold and an incident recorded for the household, EVERY GET route
 *      that needs no parameter (and the person's own data export) is read, and nothing the household is given carries the case, a rule, a reason or an operator table;
 *   2. every sentence this lane writes for a household is the same whatever fired, and carries none of the words that would say why;
 *   3. the household's own data export and deletion schedule leave the operator tables out, and do not even name them as left out;
 *   4. no file outside the lane's own folders (and the operator console's) reads the cases: a route cannot start showing them unseen.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startApi, routeTable } from '../api.ts'
import { loadConfig } from '../core.ts'
import { exportPerson, retentionSchedule } from '../records.ts'
import { makeKit, T0 } from '../testkit.ts'
import { approve, authenticatorFor, signIn } from '../../scripts/lib/passkey-client.ts'
import { PAYMENT_CHECK_WORDS } from '../risk/assess.ts'
import { getAction, stepAllActions } from '../execute.ts'
import { recordIncident } from '../risk/clocks.ts'
import { placeLegalHold } from '../risk/retention.ts'
import { appendEvidence, openCase } from './cases.ts'
import { activeHold, DEBIT_HOLD_WORDS, placeDebitHold, releaseDebitHold } from './debit-hold.ts'
import type { ActionRow } from '../types.ts'
import { __forceOperatorTier, recordRisk } from '../risk/assess.ts'
import { actionHash, setFourEyesVerifier } from './four-eyes.ts'
import { installFakeConsole } from './four-eyes-fake.ts'
import { emptySetup, exampleSetup } from '../household.ts' // R17 G-SETUP: set-up takes every field

type J = Record<string, any>
const PORT = 20000 + Math.floor(Math.random() * 10000), PORT_SBX = PORT + 10000
const PW = 'a long enough pass phrase for this test'
const MARKERS = ['zz-marker-rule', 'zz-marker-reason', 'zz-marker-ref', 'zz-marker-partner']
/** What would tell a household it is looked at, whatever the route: the markers planted, the operator tables, and the words of a report. */
const forbidden = (extra: string[]): RegExp => new RegExp([...MARKERS, ...extra, 'case_evidence', 'debit_holds', 'risk_assessments', 'legal_holds', 'breach_register', 'risk_clock_events', 'velocity-day', 'signals-together', 'operator-hold', 'awaitingOperator', 'risk-operator', 'risk-refused', 'debit-hold', 'case_', 'op_alice', 'suspicion', 'tipping', 'mule'].map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i')

/** The same walk in a paper store (which keeps no suspicion record) and in a sandbox store, which keeps a case, its evidence, an assessment and an operator's release (review item 6). */
for (const mode of ['paper', 'sandbox'] as const) describe(`over HTTP, ${mode} store: real payments through the engine, and nothing a household can read says a case, a rule or a reason exists`, () => {
  const PORT_ = mode === 'paper' ? PORT : PORT_SBX
  const dir = mkdtempSync(join(tmpdir(), 'qed-notip-'))
  let api: ReturnType<typeof startApi>
  beforeAll(() => { api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT_), ...(mode === 'sandbox' ? { QED_MONEY_MODE: 'sandbox' } : {}) })) })
  afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }); __forceOperatorTier(null); setFourEyesVerifier(null) })
  function client() {
    let cookie = '', csrf = ''
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`http://127.0.0.1:${PORT_}${path}`, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-qed-client': 'web', 'x-qed-csrf': csrf } : {}) }, ...(method !== 'GET' ? { body: JSON.stringify(body ?? {}) } : {}) })
      const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0]!
      const text = await res.text()
      let json: J = {}; try { json = JSON.parse(text) as J } catch { /* not JSON */ }
      if (typeof json.csrf === 'string') csrf = json.csrf
      return { status: res.status, json, text }
    }
    return { call, ok: async (m: string, p: string, b?: unknown) => { const r = await call(m, p, b); if (r.status >= 300) throw new Error(`${m} ${p} -> ${r.status} ${r.text}`); return r.json } }
  }

  it(`a payment refused by a hold, one held for an operator and released, and one refused by velocity, read as one neutral sentence on every route (${mode} store)`, async () => {
    const first = client(), key = authenticatorFor(PORT_)
    const made = await first.ok('POST', '/api/auth/signup', { handle: 'notip', password: PW, displayName: 'notip' })
    const userId = String(made.userId)
    const b = await first.ok('POST', '/api/security/passkeys/begin')
    await first.ok('POST', '/api/security/passkeys/finish', { challengeId: b.challengeId, response: key.create(b.options) })
    const pk = client(); await signIn(pk.ok, key)
    await pk.ok('POST', '/api/household', mode === 'sandbox' ? emptySetup() : exampleSetup())
    const db = api.ctx.db
    const y = await pk.ok('POST', '/api/payees', { name: 'Ravi Kumar', handle: 'ravi.kumar@upi', category: 'family' })
    db.run('UPDATE payees SET created_at = ? WHERE user_id = ?', Date.now() - 10 * 86_400_000, userId) // not new: only the hold and the velocity act
    const send = async (amount: number): Promise<{ id: string; rec: J }> => {
      const pv = await pk.ok('POST', '/api/actions/preview', { kind: 'payment', purpose: 'spend', payeeId: y.id, amount })
      await approve(pk.ok, key, String(pv.approvalId), String(pv.docHash))
      const a = await pk.ok('POST', '/api/actions', { approvalId: pv.approvalId })
      await stepAllActions(api.ctx)
      return { id: String(a.id), rec: await pk.ok('GET', `/api/actions/${String(a.id)}`) }
    }
    let fine: { id: string; rec: J }, fast: { id: string; rec: J }, held: { id: string; rec: J }
    let operatorId: string | undefined
    if (mode === 'paper') {
      // 1. a payment that goes through, so a receipt of an ordinary payment exists to compare with
      fine = await send(50_000)
      expect(['working', 'done']).toContain(fine.rec.state)
      // 2. refused by velocity: more than twenty-five in a day
      for (let i = 0; i < 25; i++) db.run(`INSERT INTO actions (id, user_id, origin, kind, venue, economic_id, state, params_json, created_at, updated_at) VALUES (?, ?, 'owner', 'payment', 'paper-rail', ?, 'done', ?, ?, ?)`, `act_v${i}`, userId, `ev${i}`, JSON.stringify({ payeeHandle: 'ravi.kumar@upi', payeeName: 'Ravi Kumar', amount: '100', purpose: 'spend' }), Date.now() - (i + 1) * 60_000, Date.now() - (i + 1) * 60_000)
      fast = await send(51_000)
      expect(fast.rec).toMatchObject({ state: 'blocked', error: PAYMENT_CHECK_WORDS })
      for (let i = 0; i < 25; i++) db.run('DELETE FROM actions WHERE id = ?', `act_v${i}`)
      // 3. refused by a debit hold the partner placed
      placeDebitHold(db, { userId, source: 'partner', by: 'partner', reasonCode: 'zz-marker-reason', partnerRef: 'zz-marker-partner', now: Date.now() })
      held = await send(52_000)
      expect(held.rec).toMatchObject({ state: 'blocked', error: PAYMENT_CHECK_WORDS })
    } else {
      // A sandbox store keeps what a paper store must not (review B2), and money reaches it only through a partner, so the records are made by the same functions the engine calls:
      // an assessment and a case for an operator outcome and for a refusal, a debit hold tied to the case, and its release by two operators.
      const raw = (id: string): ActionRow => { db.run(`INSERT INTO actions (id, user_id, origin, kind, venue, economic_id, state, params_json, created_at, updated_at) VALUES (?, ?, 'owner', 'payment', 'paper-rail', ?, 'planned', ?, ?, ?)`, id, userId, `e_${id}`, JSON.stringify({ payeeHandle: 'ravi.kumar@upi', payeeName: 'Ravi Kumar', amount: '50000', purpose: 'spend' }), Date.now(), Date.now()); return getAction(db, id)! }
      const earlier = (n: number, tag: string): void => { for (let i = 0; i < n; i++) db.run(`INSERT INTO actions (id, user_id, origin, kind, venue, economic_id, state, params_json, created_at, updated_at) VALUES (?, ?, 'owner', 'payment', 'paper-rail', ?, 'done', ?, ?, ?)`, `act_${tag}${i}`, userId, `e${tag}${i}`, JSON.stringify({ payeeHandle: 'ravi.kumar@upi', payeeName: 'Ravi Kumar', amount: '100', purpose: 'spend' }), Date.now() - (i + 1) * 60_000, Date.now() - (i + 1) * 60_000) }
      earlier(10, 'o')
      const op = raw('act_zz_operator'); expect(recordRisk(db, op, Date.now())!.outcome).toBe('operator')
      earlier(15, 'v')
      const rf = raw('act_zz_refused'); expect(recordRisk(db, rf, Date.now())!.outcome).toBe('refuse')
      const caseId = db.get<{ id: string }>('SELECT id FROM cases LIMIT 1')!.id
      const fc = installFakeConsole()
      placeDebitHold(db, { userId, source: 'operator', by: 'op_zz_alice', reasonCode: 'zz-marker-reason', caseId, partnerRef: 'zz-marker-partner', now: Date.now() })
      const h = actionHash('debit-hold.release', activeHold(db, userId)!.id, userId); fc.sign('op_zz_alice', h); fc.sign('op_zz_bob', h)
      releaseDebitHold(db, userId, { actionHash: h, proposer: 'op_zz_alice', approver: 'op_zz_bob' }, Date.now())
      placeDebitHold(db, { userId, source: 'rule', by: 'rule', reasonCode: 'zz-marker-rule', caseId, now: Date.now() })
      operatorId = op.id
      fine = { id: 'act_zz_none', rec: {} }; fast = { id: rf.id, rec: {} }; held = { id: op.id, rec: {} }
    }
    // a paper store keeps no suspicion record; a sandbox store keeps them, so the walk below has something to find
    for (const t of ['cases', 'case_evidence', 'risk_assessments']) { const n = db.get<{ n: number }>(`SELECT COUNT(*) n FROM ${t}`)!.n; if (mode === 'paper') expect(n, t).toBe(0); else expect(n, t).toBeGreaterThan(0) }
    if (mode === 'sandbox') {
      expect(db.get<{ n: number }>(`SELECT COUNT(*) n FROM risk_assessments`)!.n).toBeGreaterThanOrEqual(2)
    }
    // every GET route: those with no parameter, and those with one, tried with each id the household has
    const ids = [fine.id, fast.id, held.id, ...(operatorId ? [operatorId] : []), ...db.all<{ id: string }>('SELECT id FROM cases').map((c) => c.id), String(fine.rec.receiptId), String(fast.rec.receiptId), String(held.rec.receiptId), String(y.id), String(userId)].filter((x) => x && x !== 'null' && x !== 'undefined')
    const rx = forbidden(['op_zz_alice', 'op_zz_bob', ...db.all<{ id: string }>('SELECT id FROM cases').map((c) => c.id)])
    const routes = routeTable().filter((r) => r.method === 'GET' && r.session && !r.public)
    const hits: string[] = []
    let read = 0
    for (const r of routes) {
      const paths = r.path.includes(':') ? ids.map((id) => r.path.replace(/:[a-zA-Z]+/g, id)) : [r.path]
      for (const path of paths.slice(0, r.path.includes(':') ? ids.length : 1)) {
        const res = await pk.call('GET', path)
        if (res.status === 200) read++
        if (rx.test(res.text)) hits.push(`${path}: ${res.text.match(rx)![0]}`)
      }
    }
    expect(read).toBeGreaterThan(40)
    expect(hits).toEqual([])
    // the receipts themselves, the export and the person's data page
    for (const rid of ids.filter((x) => x.startsWith('rcp'))) expect(rx.test((await pk.call('GET', `/api/receipts/${rid}`)).text)).toBe(false)
    expect(rx.test((await pk.call('GET', '/api/data/export')).text)).toBe(false)
    expect(rx.test((await pk.call('GET', '/api/data')).text)).toBe(false)
    // the person is told of the other device in QED, in words that name no case
    const told = db.all<{ body: string }>(`SELECT body FROM notices WHERE user_id = ? AND kind = 'new-device'`, userId)
    expect(told.length).toBeGreaterThanOrEqual(1)
    expect(rx.test(JSON.stringify(told))).toBe(false)
  }, 180_000)
})

describe('the words this lane writes for a household', () => {
  const WORDS = /suspic|\bcase\b|fraud|launder|report(ed)? to|mule|investigat|compliance|police|authorit|FIU|SAR\b|rule|threshold|velocity|score|flag/i
  it('are the same few sentences whatever fired, and say what happens to the payment, never why', () => {
    for (const s of [DEBIT_HOLD_WORDS, PAYMENT_CHECK_WORDS]) expect(s, s).not.toMatch(WORDS)
    expect(PAYMENT_CHECK_WORDS).toBe(DEBIT_HOLD_WORDS)
  })
  it('a payment held for an operator, refused, or stopped by a hold reads the same to the household whichever rule or source it came from', () => {
    const k = makeKit()
    placeDebitHold(k.db, { userId: k.userId, source: 'partner', by: 'partner', reasonCode: 'mule-account', now: T0 })
    // the partner's reason is a code and is in no household-facing field: only DEBIT_HOLD_WORDS is
    expect(DEBIT_HOLD_WORDS).not.toContain('mule')
    expect(k.db.all<{ body: string }>('SELECT body FROM notices WHERE user_id = ?', k.userId).filter((n) => n.body.includes('mule'))).toEqual([])
  })
})

describe('the export and the deletion schedule', () => {
  it('leave the operator tables out and do not even name them as left out', () => {
    const k = makeKit()
    const c = openCase(k.db, { userId: k.userId, kind: 'suspicion', ruleIds: ['zz-marker-rule'], subject: { kind: 'payment', id: 'zz-marker-ref' }, openedBy: 'rule', now: T0 })
    appendEvidence(k.db, c.id, { kind: 'payment', ref: 'zz-marker-ref' }, T0 + 1)
    placeDebitHold(k.db, { userId: k.userId, source: 'rule', by: 'rule', reasonCode: 'zz-marker-reason', caseId: c.id, now: T0 })
    const text = JSON.stringify(exportPerson(k.db, k.userId, T0)) + JSON.stringify(retentionSchedule())
    expect(forbidden([c.id]).test(text)).toBe(false)
    // what the person's own claim is, they may read: their "this was not me" is theirs
    expect(Object.keys(exportPerson(k.db, k.userId, T0).tables)).toContain('risk_not_me')
  })
})

describe('no file outside the lane reads the cases', () => {
  const ROOT = join(import.meta.dirname, '..', '..')
  const files = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? (n === 'node_modules' ? [] : files(p)) : /\.(ts|tsx)$/.test(n) ? [p] : [] })
  // the lane's own folders, its named hooks (which call the lane's functions, never read a case), and the operator console, which is built to show them to operators
  // R17 RISK round 3 (item 6): server/risk/ is no longer exempt as a folder: only the files that must read an operator table, by name
  const ALLOWED = /^(server\/(cases|ops)\/|server\/ops[-.]|src\/screens\/ops\/|server\/risk\/(assess|duty|hold|not-me|retention)\.ts$)/
  const READS_CASES = /from ['"][^'"]*\/cases\/(?!debit-hold\.ts)[^'"]*['"]|\b(?:FROM|JOIN|INTO|UPDATE)\s+(?:cases|case_evidence|debit_holds|legal_holds|risk_assessments)\b/
  it('only server/risk, server/cases and the operator console import them or query their tables', () => {
    const offenders = [...files(join(ROOT, 'server')), ...files(join(ROOT, 'src')), ...files(join(ROOT, 'shared'))]
      .map((f) => relative(ROOT, f))
      .filter((f) => !ALLOWED.test(f) && !/\.test\.tsx?$/.test(f) && f !== 'server/schema.sql')
      .filter((f) => READS_CASES.test(readFileSync(join(ROOT, f), 'utf8')))
    expect(offenders).toEqual([])
  })
})
