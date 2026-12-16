/**
 * R17 H-DEMO3: a judge finishes a payment and a rule inside the example household. In an example only, approving needs no passkey:
 * an example's approval, labelled as the example's and recorded on the approval (method 'example'), which the one proof every
 * spending path runs (approval-proof.ts approvalProof) accepts only for a live example account on paper money. A real account can
 * never use it: the route refuses it by the account's kind, and a row that says 'example' for any other account proves nothing.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startApi } from './api.ts'
import { approvalProofById } from './approval-proof.ts'
import { loadConfig, openDb } from './core.ts'
import { exampleSetup } from './household.ts'

type J = Record<string, any>
const PW = 'a long enough pass phrase'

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

describe("the example's own approval (paper money)", () => {
  const dir = mkdtempSync(join(tmpdir(), 'qed-example-approval-'))
  const PORT = 20000 + Math.floor(Math.random() * 20000)
  let api: ReturnType<typeof startApi>
  beforeAll(() => { api = startApi(loadConfig({ QED_DB: join(dir, 'qed.db'), QED_API_PORT: String(PORT), QED_TRUST_PROXY_HOPS: '1' })) })
  afterAll(() => { api.close(); rmSync(dir, { recursive: true, force: true }) })

  async function preparedPayment(c: ReturnType<typeof clientFor>) {
    const y = await c.ok('POST', '/api/payees', { name: 'Ravi Kumar', handle: 'ravi.kumar@upi', category: 'family' })
    return c.ok('POST', '/api/actions/preview', { kind: 'payment', purpose: 'spend', payeeId: y.id, amount: 245_000 })
  }

  it('approves a payment in the example without a passkey, labelled as the example\'s, and the payment is made on it', async () => {
    const c = clientFor(PORT, '198.51.100.31')
    const ex = await c.ok('POST', '/api/auth/example', {})
    const pv = await preparedPayment(c)
    const ok = await c.ok('POST', `/api/approvals/${String(pv.approvalId)}/example`, { docHash: pv.docHash })
    expect(ok).toMatchObject({ id: pv.approvalId, method: 'example', complete: true })
    const db = openDb(join(dir, 'qed.db'))
    try {
      expect(db.get<{ method: string }>('SELECT method FROM approvals WHERE id = ?', pv.approvalId)!.method).toBe('example')
      const proof = approvalProofById(db, String(ex.userId), String(pv.approvalId))
      expect(proof.ok).toBe(true)
      expect(proof.detail).toMatch(/^Approved in the example household, on paper money, without a passkey/)
    } finally { db.close() }
    const act = await c.ok('POST', '/api/actions', { approvalId: pv.approvalId })
    expect(act).toMatchObject({ kind: 'payment' })
  })

  it('a real account can never use it: the route refuses it by the account\'s kind and nothing is approved', async () => {
    const real = clientFor(PORT, '198.51.100.32')
    const me = await real.ok('POST', '/api/auth/signup', { email: 'real-approver@example.in', password: PW, displayName: 'Real Approver' })
    await real.ok('POST', '/api/household', exampleSetup('INR'))
    const pv = await preparedPayment(real)
    const refused = await real.call('POST', `/api/approvals/${String(pv.approvalId)}/example`, { docHash: pv.docHash })
    expect(refused.status).toBe(403)
    expect(refused.json.error?.code).toBe('example_approval_only')
    expect(refused.json.error?.message).toMatch(/passkey/)
    const db = openDb(join(dir, 'qed.db'))
    try {
      expect(db.get<{ confirmed_at: number | null; method: string | null }>('SELECT confirmed_at, method FROM approvals WHERE id = ?', pv.approvalId)).toEqual({ confirmed_at: null, method: null })
      // a row written as the example's for a real account (a forged row) proves nothing, and nothing is made on it
      db.run("UPDATE approvals SET confirmed_at = ?, method = 'example', evidence_json = ? WHERE id = ?", Date.now(), JSON.stringify({ example: true }), pv.approvalId)
      const proof = approvalProofById(db, String(me.userId), String(pv.approvalId))
      expect(proof.ok).toBe(false)
      expect(proof.detail).toMatch(/example household/)
    } finally { db.close() }
    expect((await real.call('POST', '/api/actions', { approvalId: pv.approvalId })).json.error?.code).toBe('approval_unproven')
  })

  it('an example\'s approval proves nothing once the example has ended, nor where QED holds anything but paper money', async () => {
    const c = clientFor(PORT, '198.51.100.33')
    const ex = await c.ok('POST', '/api/auth/example', {})
    const pv = await preparedPayment(c)
    await c.ok('POST', `/api/approvals/${String(pv.approvalId)}/example`, { docHash: pv.docHash })
    const db = openDb(join(dir, 'qed.db'))
    try {
      expect(approvalProofById(db, String(ex.userId), String(pv.approvalId)).ok).toBe(true)
      // the same store read as a sandbox store (storeMode reads the meta row once per open database)
      const sandbox = new Proxy(db, { get: (t, k) => k === 'get' ? (sql: string, ...a: unknown[]) => (a[0] === 'money_mode' ? { value: 'sandbox' } : t.get(sql, ...(a as []))) : (typeof (t as any)[k] === 'function' ? (t as any)[k].bind(t) : (t as any)[k]) })
      expect(approvalProofById(sandbox, String(ex.userId), String(pv.approvalId))).toMatchObject({ ok: false, detail: expect.stringMatching(/paper money/) })
    } finally { db.close() }
    await c.ok('POST', '/api/auth/example/end', {})
    const db2 = openDb(join(dir, 'qed.db'))
    try { expect(approvalProofById(db2, String(ex.userId), String(pv.approvalId))).toMatchObject({ ok: false, detail: expect.stringMatching(/ended/) }) } finally { db2.close() }
  })

  it('opens lived-in, in under two seconds: payees the paper bank knows and a bill due, so the first payment needs no typing', async () => {
    const c = clientFor(PORT, '198.51.100.35')
    const t0 = Date.now()
    await c.ok('POST', '/api/auth/example', {})
    expect(Date.now() - t0).toBeLessThan(2000)
    const payees = (await c.ok('GET', '/api/payees')).payees as { name: string; name_check: string }[]
    // R17 K-EXAMPLE: and the phone and internet billers its bills instruction has paid for six months
    expect(payees.map((p) => [p.name, p.name_check]).sort()).toEqual([['ACT Fibernet', 'match'], ['Airtel Postpaid', 'match'], ['BESCOM Electricity', 'match'], ['Meera Nair', 'match'], ['Sunrise Apartments', 'match']])
    const bills = (await c.ok('GET', '/api/bills')).bills as { amount: number; state: string; payee_id?: string; payeeId?: string }[]
    // one bill due (this month's electricity, the latest, listed first), and the months' bills paid
    expect(bills.filter((b) => b.state !== 'paid').map((b) => [b.amount, b.state])).toEqual([[245_000, 'due']])
    expect(bills[0]).toMatchObject({ amount: 245_000, state: 'due' })
    expect(bills.filter((b) => b.state === 'paid').length).toBeGreaterThanOrEqual(20)
    // the bill is paid in the example, approved with the example's own approval, and nothing else needs typing
    const city = (await c.ok('GET', '/api/payees')).payees.find((p: J) => p.name === 'BESCOM Electricity')
    const pv = await c.ok('POST', '/api/actions/preview', { kind: 'payment', purpose: 'bill', payeeId: city.id, amount: 245_000, billId: (await c.ok('GET', '/api/bills')).bills[0].id })
    await c.ok('POST', `/api/approvals/${String(pv.approvalId)}/example`, { docHash: pv.docHash })
    expect(await c.ok('POST', '/api/actions', { approvalId: pv.approvalId })).toMatchObject({ kind: 'payment' })
  })

  it('opens with a history made by QED\'s own paths: a payment approved as the example\'s and sent, and a bills rule signed and in force', async () => {
    const c = clientFor(PORT, '198.51.100.37')
    const ex = await c.ok('POST', '/api/auth/example', {})
    const db = openDb(join(dir, 'qed.db'))
    try {
      const pay = db.all<{ kind: string; params_json: string; approval_id: string }>("SELECT kind, params_json, approval_id FROM actions WHERE user_id = ? AND origin = 'owner' ORDER BY created_at", ex.userId)
      // R17 K-EXAMPLE: its own payments over six months (Meera Nair each month, the card in full each month), then today's to Meera Nair
      const said = pay.map((a) => [a.kind, JSON.parse(a.params_json).payeeName, JSON.parse(a.params_json).amount])
      expect(said[said.length - 1]).toEqual(['payment', 'Meera Nair', '150000'])
      expect(said.filter((x) => x[1] === 'Meera Nair' && x[2] === '500000').length).toBeGreaterThanOrEqual(5)
      expect(said.filter((x) => x[1] === 'your credit card').length).toBeGreaterThanOrEqual(5)
      for (const p of pay) expect(approvalProofById(db, String(ex.userId), p.approval_id).ok).toBe(true)
      // its instructions, each signed as the example's: the bills, the goal and five funds in force, three shares each bought once
      const rules = db.all<{ kind: string; state: string }>('SELECT kind, state FROM programs WHERE user_id = ?', ex.userId)
      const count = (kind: string, state: string) => rules.filter((r) => r.kind === kind && r.state === state).length
      // the shares' one-time instructions are signed only where the close of their day is on record, and each is complete once it has run
      expect([count('bills', 'active'), count('goal', 'active'), count('invest', 'active')]).toEqual([1, 1, 5])
      expect(count('invest', 'completed')).toBe(rules.length - 7)
      expect(db.get<{ n: number }>("SELECT COUNT(*) n FROM approvals WHERE user_id = ? AND method = 'example'", ex.userId)!.n).toBe(rules.length + pay.length)
    } finally { db.close() }
  })

  it('signs a rule in the example: drafted, approved with the example\'s approval, put in force, its version proven as the example\'s', async () => {
    const c = clientFor(PORT, '198.51.100.36')
    const ex = await c.ok('POST', '/api/auth/example', {})
    const DAY = 86_400_000
    const draft = await c.ok('POST', '/api/programs', { kind: 'bills', params: { payeeHandles: ['bescom.power@okaxis'], capPerBill: 300_000, leadMinutes: 0 }, authority: { expiresAt: Date.now() + 30 * DAY, runMode: 'notify', noticeSec: 3600, maxPerRun: 300_000, maxPerMonth: 1_000_000 } })
    const sent = await c.ok('POST', `/api/programs/${String(draft.programId)}/approval`, {})
    await c.ok('POST', `/api/approvals/${String(sent.approvalId)}/example`, { docHash: sent.docHash })
    await c.ok('POST', `/api/programs/${String(draft.programId)}/activate`, { approvalId: sent.approvalId })
    const db = openDb(join(dir, 'qed.db'))
    try {
      expect(db.get<{ state: string }>('SELECT state FROM programs WHERE id = ? AND user_id = ?', draft.programId, ex.userId)!.state).toBe('active')
      expect(db.get<{ method: string }>('SELECT method FROM approvals WHERE id = ?', sent.approvalId)!.method).toBe('example')
    } finally { db.close() }
  })

  it('H-11: three examples open at once from one visitor\'s address (R17 H-DEMO4: ten opened an hour), behind the one proxy hop production runs with: a forged forwarding entry does not get round it, and another visitor behind the same proxy is served', async () => {
    // QED_TRUST_PROXY_HOPS=1 (DEPLOY.md): the visitor's address is the entry the proxy appends, the right-most; anything the visitor sends before it is ignored
    for (let i = 0; i < 3; i++) await clientFor(PORT, `10.0.0.${i}, 203.0.113.77`).ok('POST', '/api/auth/example', {})
    const fourth = await clientFor(PORT, '10.0.0.99, 203.0.113.77').call('POST', '/api/auth/example', {})
    expect([fourth.status, fourth.json.error?.code]).toEqual([429, 'too_many'])
    expect(fourth.json.error.message).toMatch(/^Three examples are open from this address now\. End one to open another, or create your own account\.$/)
    expect((await clientFor(PORT, '10.0.0.99, 203.0.113.78').call('POST', '/api/auth/example', {})).status).toBe(200)
  }, 30_000)

  it('a judge can preview a rule, sign it and open a job inside the example; each write stays in its own household', async () => {
    const c = clientFor(PORT, '198.51.100.34')
    const ex = await c.ok('POST', '/api/auth/example', {})
    const pre = await c.call('POST', '/api/programs/preview', { kind: 'goal', params: { name: 'Holiday', target: 20_000_000, date: '2027-06-30' } })
    expect(pre.status).toBe(200)
    const job = { title: 'Quarterly accounts', client: 'Lakeview Studio', reviewDays: 3, onTimeout: { decision: { kind: 'locked' } }, milestones: [{ title: 'Books closed', amount: 1_800_000 }] }
    const terms = await c.ok('POST', '/api/earn/terms/preview', job)
    const opened = await c.call('POST', '/api/earn/jobs', { ...job, termsHash: terms.hash, accept: { earner: true, client: true } })
    expect(opened.status).toBe(200)
    const db = openDb(join(dir, 'qed.db'))
    try {
      expect(db.get<{ user_id: string }>('SELECT user_id FROM earn_jobs WHERE id = ?', opened.json.id)?.user_id).toBe(ex.userId)
    } finally { db.close() }
  })
})
