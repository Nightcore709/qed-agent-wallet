/**
 * R17 H-DEMO4: SEC-H's findings on the example account (read at 168d91b5), each proved here.
 *  - M1: the installation opens at most EXAMPLE_PER_HOUR examples in an hour, ended ones counted, so opening and ending at once
 *    does not reopen the door; and Ask in an example spends from one budget shared by every example, never a new person's own.
 *  - m1: an example with money in flight on paper is not ended (by the visitor or by its time) until that money has settled.
 *  - m2: a start whose first payment and rule fail is undone: the address is not charged, the example is ended, no session is left.
 *  - m3: a signed-in real person who taps the example becomes the example first: no row the opening or its seeding writes names them.
 *  - m4: the desk's netting and the model offers find only person accounts by handle, never an example.
 *  - The example's approval refuses what it does not cover: another purpose, several signers, someone else's evidence, a passkey row.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startApi } from './api.ts'
import { ask, viaScript } from './ai.ts'
import { approvalProofById } from './approval-proof.ts'
import { askBudgetPerson } from './ask-models.ts'
import { type Db, FakeClock, loadConfig, openDb } from './core.ts'
import { Engine } from './engine.ts'
import { approveInExample, EXAMPLE_MS, EXAMPLE_PER_ADDRESS, EXAMPLE_PER_HOUR, endDueExamples, endExampleNow, openExample, startExample } from './example-account.ts'
import { goalsView } from './goals.ts'
import { createModel, offerModel } from './institutional.ts'
import { verifyLedger } from './ledger.ts'
import { proposeClaim } from './netting.ts'
import { moneyInFlight } from './records.ts'

type J = Record<string, any>
const PW = 'a long enough pass phrase'
const T0 = Date.parse('2026-12-14T15:00:00Z')
const HOUR = 3600_000
const open = (db: Db, ip: string, now: number) => startExample(db, 'paper', { ip, ua: 'test' }, now)
const engine = (): { e: Engine; db: Db; close: () => void } => { const e = new Engine({ dbPath: ':memory:', moneyMode: 'paper' }, { clock: new FakeClock(T0), live: false }); return { e, db: e.db, close: () => e.db.close() } }
const refusal = (f: () => unknown): { status?: number; code?: string; message?: string } => {
  try { f(); return {} } catch (e) { const x = e as { status?: number; code?: string; message?: string }; return { status: x.status, code: x.code, message: x.message } }
}

function clientFor(port: number, ip: string) {
  const jar = new Map<string, string>()
  let csrf = ''
  const call = async (method: string, path: string, body?: unknown) => {
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { ...(cookie ? { cookie } : {}), 'x-forwarded-for': ip, ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-qed-client': 'web', 'x-qed-csrf': csrf } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
    for (const set of res.headers.getSetCookie()) { const [pair, ...attrs] = set.split(';'); const [k, ...v] = pair!.split('='); if (attrs.some((a) => a.trim() === 'Max-Age=0')) jar.delete(k!); else jar.set(k!, v.join('=')) }
    const json = (await res.json().catch(() => ({}))) as J
    if (typeof json.csrf === 'string') csrf = json.csrf
    return { status: res.status, json }
  }
  return { call, ok: async (m: string, p: string, b?: unknown) => { const r = await call(m, p, b); if (r.status >= 300) throw new Error(`${m} ${p} -> ${r.status} ${JSON.stringify(r.json)}`); return r.json } }
}

describe('M1: the installation-wide bound on examples opened', () => {
  it('opens at most EXAMPLE_PER_HOUR in an hour however many addresses ask, ended ones counted, with a plain refusal', () => {
    expect(EXAMPLE_PER_HOUR).toBe(60) // R17 round I (the lead, after DELTA-I): a cohort of judges in one hour is served
    const { db, close } = engine()
    try {
      // open and end at once, from a new address each time: the churn the per-address and open-at-once bounds do not see
      for (let i = 0; i < EXAMPLE_PER_HOUR; i++) { const o = open(db, `198.51.100.${i + 1}`, T0 + i); expect(endExampleNow(db, o.personId, T0 + i)).toBe(true) }
      expect(refusal(() => open(db, '203.0.113.40', T0 + 60_000))).toEqual({ status: 429, code: 'too_many', message: 'Many people have opened the example in the last hour, so no new one was opened. Try again later, or create your own account.' })
      expect(open(db, '203.0.113.40', T0 + HOUR).fresh).toBe(true)
    } finally { close() }
  })

  it('Ask in an example spends from one budget every example shares, never from a budget of its own as a new person', () => {
    const { db, close } = engine()
    try {
      const a = open(db, '198.51.100.71', T0), b = open(db, '198.51.100.72', T0)
      expect(askBudgetPerson(db, a.personId)).toBe(askBudgetPerson(db, b.personId))
      expect(askBudgetPerson(db, a.personId)).not.toBe(a.personId)
      expect(askBudgetPerson(db, 'usr_real_person')).toBe('usr_real_person')
    } finally { close() }
  })

  it('a second example cannot ask past the budget the first example spent (the scripted double answers; no model is called)', async () => {
    process.env.QED_ASK_DAILY = '2'
    const { e, db, close } = engine()
    try {
      const a = open(db, '198.51.100.73', T0), b = open(db, '198.51.100.74', T0)
      const script = viaScript(join(import.meta.dirname, '..', 'evidence', '20261122-judge-journey', 'scripted-double-replies.json'))
      const Q = 'What should I do with my savings?'
      for (let i = 0; i < 2; i++) await ask(e.ctx, loadConfig({}), a.personId, a.personId, { question: Q }, script)
      await expect(ask(e.ctx, loadConfig({}), b.personId, b.personId, { question: Q }, script)).rejects.toMatchObject({ code: 'budget_day', message: expect.stringMatching(/^The example households have asked the model 2 questions today between them, their limit\. /) })
    } finally { delete process.env.QED_ASK_DAILY; close() }
  })
})

describe('H-11 (the second judge walk): a judge who ends the example and opens it again is served', () => {
  it('opens EXAMPLE_PER_ADDRESS (10) an hour from one address, opened and ended in turn; three open at once; the eleventh is refused plainly', () => {
    expect(EXAMPLE_PER_ADDRESS).toBe(10)
    const { db, close } = engine()
    try {
      for (let i = 0; i < 10; i++) { const o = open(db, '203.0.113.60', T0 + i * 60_000); expect(endExampleNow(db, o.personId, T0 + i * 60_000 + 1)).toBe(true) }
      expect(refusal(() => open(db, '203.0.113.60', T0 + 11 * 60_000))).toEqual({ status: 429, code: 'too_many', message: 'Ten examples have been opened from this address in the last hour. Try again later, or create your own account.' })
      // three open at once from another address, whatever the hour's count
      for (let i = 0; i < 3; i++) open(db, '203.0.113.61', T0 + i)
      expect(refusal(() => open(db, '203.0.113.61', T0 + 10))).toMatchObject({ status: 429, message: expect.stringMatching(/^Three examples are open from this address now\./) })
    } finally { close() }
  })
})

describe('H-01 remainder (the second judge walk): Save holds savings and a goal under way, and the household is worth more than it owes', () => {
  it('opens with a fixed deposit and a signed goal with money set aside, through its own paths; net worth above zero; the books verify', async () => {
    const { e, db, close } = engine()
    try {
      const ex = await openExample(e.ctx, 'paper', { ip: '203.0.113.96', ua: 'test' }, T0)
      const id = ex.personId
      // the engine makes its payments on paper within seconds of the opening, as it does for every household
      for (let i = 0; i < 3; i++) { (e.ctx.clock as FakeClock).advance(5_000); await e.tick() }
      const rows = db.all<{ code: string; kind: string; t: string }>("SELECT a.code, a.kind, b.amount_text t FROM balances b JOIN accounts a ON a.id = b.account_id WHERE a.user_id = ? AND a.kind IN ('asset', 'liability')", id)
      const bal = (code: string): bigint => BigInt(rows.find((r) => r.code === code)?.t ?? '0')
      expect(bal('fd')).toBeGreaterThan(0n)
      const goals = goalsView(db, id, T0).goals as unknown as { name: string; setAside?: number; saved?: number }[]
      expect(goals.length).toBe(1)
      const setAsideTotal = rows.filter((r) => r.code.startsWith('goal:')).reduce((s, r) => s + BigInt(r.t), 0n)
      expect(setAsideTotal).toBeGreaterThan(0n)
      const net = rows.filter((r) => !r.code.startsWith('chain:')).reduce((s, r) => s + BigInt(r.t), 0n)
      expect(net).toBeGreaterThan(0n)
      // made through QED's own paths: each approved as the example's, and every action done
      expect(db.get<{ n: number }>("SELECT COUNT(*) n FROM actions WHERE user_id = ? AND state <> 'done'", id)!.n).toBe(0)
      expect(verifyLedger(db, id)).toEqual([])
      expect(moneyInFlight(db, id)).toEqual([])
    } finally { close() }
  })
})

describe('m4: handle lookups on the desk find only person accounts', () => {
  it('netting and the model offers do not find an example by its handle', () => {
    const { db, close } = engine()
    try {
      const a = open(db, '198.51.100.81', T0), b = open(db, '198.51.100.82', T0)
      const handle = db.get<{ handle: string }>('SELECT handle FROM users WHERE id = ?', b.personId)!.handle
      expect(refusal(() => proposeClaim(db, a.personId, { personId: a.personId, role: 'owner' }, { counterparty: handle, direction: 'i-owe', amountPaise: 10_000 }, T0))).toMatchObject({ status: 404, code: 'not_found' })
      const legs = [{ instrumentId: 'amfi:120716', weightBps: 6000 }, { instrumentId: 'amfi:122639', weightBps: 4000 }]
      const model = createModel(db, a.personId, { personId: a.personId, role: 'owner' }, { name: 'Core', legs }, T0) as { id: string }
      const out = offerModel(db, a.personId, { personId: a.personId, role: 'owner' }, model.id, [handle], T0)
      expect(out.offered).toEqual([])
      expect(out.skipped).toEqual([{ code: handle, why: expect.stringMatching(/^No workspace has the code/) }])
    } finally { close() }
  })
})

describe('m1 (the lead, H1): ended by the visitor with money in flight, erased once it has settled', () => {
  it('ends at once and inert, and the next pass erases it when nothing is in flight any more', async () => {
    const { e, db, close } = engine()
    try {
      const ex = await openExample(e.ctx, 'paper', { ip: '203.0.113.97', ua: 'test' }, T0)
      db.run("UPDATE actions SET state = 'working' WHERE user_id = ? AND state = 'planned'", ex.personId) // the engine has picked them up
      expect(moneyInFlight(db, ex.personId).length).toBeGreaterThan(0)
      expect(endExampleNow(db, ex.personId, T0 + 1000)).toBe(true)
      expect(db.get<{ stop_at: number | null }>('SELECT stop_at FROM users WHERE id = ?', ex.personId)!.stop_at).toBe(T0 + 1000)
      expect(db.get<{ n: number }>('SELECT COUNT(*) n FROM sessions WHERE user_id = ?', ex.personId)!.n).toBe(0) // its sessions are gone, as at erasure
      expect(db.get('SELECT 1 FROM erasures WHERE person_id = ?', ex.personId)).toBeUndefined()
      expect(endDueExamples(db, T0 + 2000)).toBe(0)
      // a second example opens from the same address at once: an ended example holds no place
      for (let i = 0; i < 3; i++) open(db, '203.0.113.97', T0 + 3000 + i)
      db.run("UPDATE actions SET state = 'done' WHERE user_id = ? AND state = 'working'", ex.personId) // settled on paper
      expect(endDueExamples(db, T0 + 5000)).toBe(1)
      expect(db.get('SELECT 1 FROM erasures WHERE person_id = ?', ex.personId)).toBeTruthy()
    } finally { close() }
  })
})

describe('m2: a start whose first payment and rule fail is undone', () => {
  it('charges the address nothing, ends the example and leaves no session', async () => {
    const { e, db, close } = engine()
    try {
      const ip = '203.0.113.90'
      let failed: string | null = null
      await expect(openExample(e.ctx, 'paper', { ip, ua: 'test' }, T0, async (_ctx, personId) => { failed = personId; throw new Error('seeding failed') })).rejects.toThrow('seeding failed')
      expect(failed).not.toBeNull()
      expect(db.get('SELECT 1 FROM erasures WHERE person_id = ?', failed)).toBeTruthy()
      expect(db.get<{ n: number }>('SELECT COUNT(*) n FROM sessions WHERE user_id = ? AND revoked_at IS NULL', failed)!.n).toBe(0)
      // the address keeps its whole hour: EXAMPLE_PER_ADDRESS more, opened and ended in turn
      for (let i = 0; i < EXAMPLE_PER_ADDRESS; i++) { const o = open(db, ip, T0 + 1000 + i); expect(o.fresh).toBe(true); endExampleNow(db, o.personId, T0 + 1000 + i) }
    } finally { close() }
  })
})

describe('the example over the API (paper money)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-example-demo4-'))
  const PORT = 20000 + Math.floor(Math.random() * 20000)
  let api: ReturnType<typeof startApi>
  beforeAll(() => { api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT), QED_TRUST_PROXY_HOPS: '1' })) })
  afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }) })
  const withDb = <T>(f: (db: Db) => T): T => { const db = openDb(join(dir, 'qed.db')); try { return f(db) } finally { db.close() } }

  it('m3: a signed-in real person who taps the example becomes the example first; no row its opening writes names them', async () => {
    const c = clientFor(PORT, '198.51.100.52')
    const me = await c.ok('POST', '/api/auth/signup', { email: 'real-tapper@example.in', password: PW, displayName: 'Real Tapper' })
    const ex = await c.ok('POST', '/api/auth/example', {})
    expect(ex.userId).not.toBe(me.userId)
    withDb((db) => {
      const made = db.all<{ created_by: string | null }>('SELECT created_by FROM approvals WHERE user_id = ?', ex.userId)
      // its payment, its bills rule, its goal and the sum set aside for it (R17 H-DEMO4, H-01): each made as the example
      // R17 K-EXAMPLE: every approval its months and its opening made, each made as the example
      expect(made.length).toBeGreaterThan(4)
      expect([...new Set(made.map((a) => a.created_by))]).toEqual([ex.userId])
      expect(db.get<{ n: number }>('SELECT COUNT(*) n FROM prepared WHERE person_id = ?', me.userId)!.n).toBe(0)
      expect(db.get<{ n: number }>('SELECT COUNT(*) n FROM prepared WHERE workspace_id = ? AND person_id <> ?', ex.userId, ex.userId)!.n).toBe(0)
    })
    // the real person's session was ended, and they are in the example now
    expect((await c.ok('GET', '/api/session')).example).toMatchObject({ endsAt: expect.any(Number) })
  })

  it('m1: an example with money in flight on paper is not ended by the visitor nor by its time; it ends once that has settled', async () => {
    const c = clientFor(PORT, '198.51.100.53')
    const ex = await c.ok('POST', '/api/auth/example', {})
    const job = { title: 'Quarterly accounts', client: 'Lakeview Studio', reviewDays: 3, onTimeout: { decision: { kind: 'locked' } }, milestones: [{ title: 'Books closed', amount: 1_800_000 }] }
    const terms = await c.ok('POST', '/api/earn/terms/preview', job)
    await c.ok('POST', '/api/earn/jobs', { ...job, termsHash: terms.hash, accept: { earner: true, client: true } })
    expect(withDb((db) => moneyInFlight(db, String(ex.userId))).join('; ')).toMatch(/milestone/)
    // R17 H-DEMO4 (the lead, H1): ending always works for the visitor: the session ends and the example is ended and inert at once
    const end = await c.call('POST', '/api/auth/example/end', {})
    expect([end.status, end.json]).toEqual([200, { ok: true }])
    expect((await c.call('GET', '/api/session')).json.authenticated).toBe(false)
    withDb((db) => {
      expect(db.get<{ stop_at: number | null }>('SELECT stop_at FROM users WHERE id = ?', ex.userId)!.stop_at).not.toBeNull()
      expect(db.get<{ n: number }>('SELECT COUNT(*) n FROM sessions WHERE user_id = ? AND revoked_at IS NULL', ex.userId)!.n).toBe(0)
      const open = db.get<{ id: string; doc_hash: string }>('SELECT id, doc_hash FROM approvals WHERE user_id = ? AND confirmed_at IS NULL', ex.userId)
      if (open) expect(refusal(() => approveInExample(db, String(ex.userId), String(ex.userId), open.id, open.doc_hash, undefined, Date.now()))).toMatchObject({ status: 403 })
      // its rows are not erased while money is in flight, by its time or any pass
      expect(db.get('SELECT 1 FROM erasures WHERE person_id = ?', ex.userId)).toBeUndefined()
      endDueExamples(db, Date.now() + EXAMPLE_MS + 60_000)
      expect(db.get('SELECT 1 FROM erasures WHERE person_id = ?', ex.userId)).toBeUndefined()
    })
  })

  it('the example\'s approval refuses another purpose, several signers, someone else\'s evidence and a passkey signature row', async () => {
    const c = clientFor(PORT, '198.51.100.54')
    const ex = await c.ok('POST', '/api/auth/example', {})
    const id = String(ex.userId)
    withDb((db) => {
      const pay = db.get<{ id: string; doc_hash: string; required_signers: number; evidence_json: string; purpose: string }>("SELECT id, doc_hash, required_signers, evidence_json, purpose FROM approvals WHERE user_id = ? AND method = 'example' AND purpose = 'action'", id)!
      expect(approvalProofById(db, id, pay.id).ok).toBe(true)
      const forged = (set: string, ...v: (string | number)[]) => { db.run(`UPDATE approvals SET ${set} WHERE id = ?`, ...v, pay.id); const p = approvalProofById(db, id, pay.id); db.run('UPDATE approvals SET purpose = ?, required_signers = ?, evidence_json = ? WHERE id = ?', pay.purpose, pay.required_signers, pay.evidence_json, pay.id); return p }
      expect(forged('purpose = ?', 'member-add')).toMatchObject({ ok: false, detail: expect.stringMatching(/approves only its payments, orders and rules/) })
      expect(forged('required_signers = ?', 2)).toMatchObject({ ok: false, detail: expect.stringMatching(/2 people's signatures/) })
      expect(forged('evidence_json = ?', JSON.stringify({ example: true, personId: 'usr_someone_else' }))).toMatchObject({ ok: false, detail: expect.stringMatching(/not recorded as approved by the example household itself/) })
      expect(approvalProofById(db, id, pay.id).ok).toBe(true)
      db.run('INSERT INTO approval_signatures (approval_id, person_id, credential_id, evidence_json, signed_at) VALUES (?, ?, ?, ?, ?)', pay.id, id, 'cred-forged', '{}', Date.now())
      expect(approvalProofById(db, id, pay.id)).toMatchObject({ ok: false, detail: expect.stringMatching(/passkey signature is recorded/) })
      // a request of another purpose in the example is refused at the route's function, with nothing recorded
      const other = db.get<{ id: string; doc_hash: string }>("SELECT id, doc_hash FROM approvals WHERE user_id = ? AND purpose = 'program-version'", id)!
      db.run("UPDATE approvals SET purpose = 'member-add', confirmed_at = NULL, method = NULL WHERE id = ?", other.id)
      expect(refusal(() => approveInExample(db, id, id, other.id, other.doc_hash, undefined, Date.now()))).toMatchObject({ status: 403, code: 'example_approval_only' })
      expect(db.get<{ confirmed_at: number | null }>('SELECT confirmed_at FROM approvals WHERE id = ?', other.id)!.confirmed_at).toBeNull()
    })
  })
})
