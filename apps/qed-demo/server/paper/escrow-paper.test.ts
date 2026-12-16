/**
 * The paper flavour of the Escrow port (A6): the SAME journeys run once through today's desk as the household reaches it and once through the port, on two fresh
 * households with the same clock, and the books are compared in canonical form (states, the ledger's postings, the receipts' outcomes and the steps' roles, with ids
 * and sequence numbers replaced by their order). Then the port's own promises: idempotency, conservation, the desk's refusals reach the caller unchanged.
 */
import { describe, expect, it } from 'vitest'
import { amount } from '../../shared/instrument.ts'
import { idempotencyKey, type Amount } from '../ports/common.ts'
import { balance } from '../ledger.ts'
import { clientPaper, earnerStep, previewTerms } from '../escrow.ts'
import { createJob, submitMilestone } from '../owner.ts'
import { makeKit, T0 } from '../testkit.ts'
import { PaperEscrow } from './escrow-paper.ts'

const INR = { id: 'iso4217:INR', exponent: 2 } as Parameters<typeof amount>[0]
const paise = (n: number): Amount => amount(INR, n)
const k = (n: string) => idempotencyKey(`esc:${n}-00000001`)
const RAW = { title: 'Quarterly accounts', client: 'Lakeview Studio', milestones: [{ title: 'Books closed', amount: 1_800_001 }] }

function world() { const w = makeKit(); return { w, db: w.db, ctx: w.ctx, ws: w.userId, port: new PaperEscrow(w.ctx, w.userId) } }
const terms = (x: ReturnType<typeof world>) => { const { hash } = previewTerms(x.db, x.ws, RAW, x.w.clock.now()); return { ...RAW, termsHash: hash, accept: { earner: true, client: true } } }
const milestoneId = (x: ReturnType<typeof world>): string => x.db.get<{ id: string }>('SELECT id FROM earn_milestones WHERE user_id = ?', x.ws)!.id
const submit = (x: ReturnType<typeof world>) => submitMilestone(x.db, x.ws, milestoneId(x), 'Trial balance and ledger export, shared with the client.', x.w.clock.now())

/** The books in canonical form: ids and sequence numbers become their order; times are the clock's. */
function canon(x: ReturnType<typeof world>) {
  const id = milestoneId(x)
  const m = x.db.get<{ state: string; amount: number }>('SELECT state, amount FROM earn_milestones WHERE id = ?', id)!
  const entries = x.db.all<{ kind: string; ref: string; amount_text: string }>(`SELECT e.kind, e.ref, p.amount_text FROM entries e JOIN postings p ON p.entry_id = e.id JOIN accounts a ON a.id = p.account_id WHERE e.user_id = ? AND a.code = 'bank' AND e.kind = 'income-earn' ORDER BY e.seq`, x.ws).map((e) => ({ kind: e.kind, ref: e.ref.replace(id, '<m>'), amount: e.amount_text }))
  const steps = x.db.all<{ actor: string; step: string }>('SELECT actor, step FROM earn_steps WHERE milestone_id = ? ORDER BY id', id).map((s) => `${s.actor}:${s.step}`)
  const receipts = x.db.all<{ body_json: string }>(`SELECT body_json FROM receipts WHERE user_id = ? AND kind = 'earning' ORDER BY seq`, x.ws).map((r) => { const b = JSON.parse(r.body_json) as Record<string, unknown>; return { outcome: b.outcome, amount: b.amount, toEarner: b.toEarner, toClient: b.toClient, decidedBy: b.decidedBy } })
  return { m, bank: balance(x.db, x.ws, 'bank'), entries, steps, receipts }
}

describe('A6: the port and the desk leave the same books', () => {
  it('hold, deliver, release: the earner is paid the whole amount, one entry, the same steps and receipt', async () => {
    const a = world(), b = world()
    createJob(a.db, a.ws, terms(a), a.w.clock.now()); submit(a); clientPaper(a.ctx, a.ws, milestoneId(a), 'accept')
    const held = await b.port.hold({ payerRef: 'paper-client', payeeRef: b.ws, amount: paise(1_800_001), releaseConditions: JSON.stringify(terms(b)), idempotencyKey: k('h1') })
    expect(held).toMatchObject({ state: 'held', amount: paise(1_800_001) })
    submit(b)
    expect(await b.port.release({ escrowId: held.escrowId, idempotencyKey: k('r1') })).toMatchObject({ state: 'released' })
    expect(canon(b)).toEqual(canon(a))
    expect(canon(b).entries).toHaveLength(1)
  })
  it('hold, refund asked by the client, the earner agrees (the earner\'s own step is the desk\'s, not the port\'s): refunded, nothing reaches the books, as at the desk', async () => {
    const a = world(), b = world()
    createJob(a.db, a.ws, terms(a), a.w.clock.now()); clientPaper(a.ctx, a.ws, milestoneId(a), 'refund'); earnerStep(a.ctx, a.ws, milestoneId(a), 'agree')
    const held = await b.port.hold({ payerRef: 'paper-client', payeeRef: b.ws, amount: paise(1_800_001), releaseConditions: JSON.stringify(terms(b)), idempotencyKey: k('h2') })
    // under accepted terms a refund is a REQUEST the earner answers: the escrow is still held until she does
    expect(await b.port.refund({ escrowId: held.escrowId, idempotencyKey: k('f2') })).toMatchObject({ state: 'held' })
    earnerStep(b.ctx, b.ws, milestoneId(b), 'agree')
    expect(await b.port.get(held.escrowId)).toMatchObject({ state: 'refunded' })
    expect(canon(b)).toEqual(canon(a))
    expect(canon(b).entries).toHaveLength(0)
  })
  it('settle by agreement on a split: both sides\' offers are recorded in their roles, the earner gets her part, the two shares add to the escrow to the paisa', async () => {
    const a = world(), b = world()
    createJob(a.db, a.ws, terms(a), a.w.clock.now()); submit(a)
    const id = milestoneId(a)
    for (const side of ['earner', 'client']) { /* the desk's own two-sided agreement */ (await import('../escrow.ts')).settleByAgreement(a.ctx, a.ws, id, { side, outcome: 'split', earnerPaise: 900_000 }) }
    const held = await b.port.hold({ payerRef: 'paper-client', payeeRef: b.ws, amount: paise(1_800_001), releaseConditions: JSON.stringify(terms(b)), idempotencyKey: k('h3') })
    submit(b)
    const r = await b.port.settle({ escrowId: held.escrowId, payeeShare: paise(900_000), payerShare: paise(900_001), idempotencyKey: k('s3') })
    expect(r.state).toBe('settled')
    expect(canon(b)).toEqual(canon(a))
    expect(canon(b).entries[0]!.amount).toMatch(/900000/)
  })
})

describe('the port\'s own promises', () => {
  it('a key repeats nothing: the same request returns the same escrow, a different request under it is refused, and the money moved once', async () => {
    const x = world()
    const req = { payerRef: 'paper-client', payeeRef: x.ws, amount: paise(1_800_001), releaseConditions: JSON.stringify(terms(x)), idempotencyKey: k('idem') }
    const one = await x.port.hold(req), two = await x.port.hold(req)
    expect(two).toEqual(one)
    expect(x.db.get<{ n: number }>('SELECT COUNT(*) n FROM earn_jobs WHERE user_id = ?', x.ws)!.n).toBe(1)
    await expect(x.port.hold({ ...req, amount: paise(5) })).rejects.toMatchObject({ kind: 'refused', detail: { code: 'idempotency_conflict' } })
    submit(x)
    await x.port.release({ escrowId: one.escrowId, idempotencyKey: k('rel') }); await x.port.release({ escrowId: one.escrowId, idempotencyKey: k('rel') })
    expect(canon(x).entries).toHaveLength(1)
    expect(await x.port.get(one.escrowId)).toMatchObject({ state: 'released' })
  })
  it('the desk\'s refusals reach the caller as refusals with the desk\'s own words: release before delivery, terms nobody read, wrong parties, wrong amount, shares that do not conserve, an unknown escrow', async () => {
    const x = world()
    const t = terms(x)
    const base = { payerRef: 'paper-client', payeeRef: x.ws, amount: paise(1_800_001), releaseConditions: JSON.stringify(t) }
    await expect(x.port.hold({ ...base, releaseConditions: JSON.stringify({ ...t, termsHash: 'sha256:0' }), idempotencyKey: k('a') })).rejects.toMatchObject({ kind: 'refused', detail: { code: 'terms_changed' } })
    await expect(x.port.hold({ ...base, payerRef: 'someone', idempotencyKey: k('b') })).rejects.toMatchObject({ kind: 'refused', detail: { code: 'bad_parties' } })
    await expect(x.port.hold({ ...base, amount: paise(5), idempotencyKey: k('c') })).rejects.toMatchObject({ kind: 'refused', detail: { code: 'bad_terms' } })
    await expect(x.port.hold({ ...base, amount: { instrument: 'iso4217:USD', exponent: 2, minor: 5n }, idempotencyKey: k('c2') })).rejects.toMatchObject({ kind: 'refused' })
    expect(x.db.get<{ n: number }>('SELECT COUNT(*) n FROM earn_jobs', )!.n).toBe(0)
    const h = await x.port.hold({ ...base, idempotencyKey: k('d') })
    await expect(x.port.release({ escrowId: h.escrowId, idempotencyKey: k('e') })).rejects.toMatchObject({ kind: 'refused', detail: { code: 'wrong_state' } })
    await expect(x.port.settle({ escrowId: h.escrowId, payeeShare: paise(1), payerShare: paise(1), idempotencyKey: k('f') })).rejects.toMatchObject({ detail: { code: 'not_conserved' } })
    await expect(x.port.get('mil_nope')).rejects.toMatchObject({ detail: { code: 'unknown_escrow' } })
    expect(canon(x).entries).toHaveLength(0)
  })
})

describe('round 2: one transaction', () => {
  it('settle\'s two offers and the audit row that records the key are one unit: when the audit row cannot be written, neither offer is left behind, and the same key then succeeds', async () => {
    const x = world()
    const held = await x.port.hold({ payerRef: 'paper-client', payeeRef: x.ws, amount: paise(1_800_001), releaseConditions: JSON.stringify(terms(x)), idempotencyKey: k('tx-h') })
    submit(x)
    let fail = true
    const proxied = new Proxy(x.db, { get(t, p) { const v = Reflect.get(t, p, t); if (p === 'run') return (sql: string, ...a: unknown[]) => { if (fail && sql.includes('INSERT INTO audit')) throw new Error('disk full'); return (t.run as (...z: unknown[]) => unknown)(sql, ...a) }; return typeof v === 'function' ? v.bind(t) : v } }) as typeof x.db
    const port = new PaperEscrow({ ...x.ctx, db: proxied } as typeof x.ctx, x.ws)
    const offers = (): number => x.db.get<{ n: number }>(`SELECT COUNT(*) n FROM earn_steps WHERE milestone_id = ? AND step = 'offered-settlement'`, held.escrowId)!.n
    await expect(port.settle({ escrowId: held.escrowId, payeeShare: paise(900_000), payerShare: paise(900_001), idempotencyKey: k('tx-s') })).rejects.toThrow('disk full')
    expect(offers()).toBe(0)
    expect(await x.port.get(held.escrowId)).toMatchObject({ state: 'held' })
    fail = false
    expect(await port.settle({ escrowId: held.escrowId, payeeShare: paise(900_000), payerShare: paise(900_001), idempotencyKey: k('tx-s') })).toMatchObject({ state: 'settled' })
    expect(offers()).toBe(2)
  })

  it('round 3: a failure injected in the SECOND offer (the client\'s) rolls the first offer (the earner\'s) back: both nested settleByAgreement calls and the audit row are one unit', async () => {
    const x = world()
    const held = await x.port.hold({ payerRef: 'paper-client', payeeRef: x.ws, amount: paise(1_800_001), releaseConditions: JSON.stringify(terms(x)), idempotencyKey: k('tx2-h') })
    submit(x)
    let offered = 0, armed = true
    const proxied = new Proxy(x.db, { get(t, p) { const v = Reflect.get(t, p, t); if (p === 'run') return (sql: string, ...a: unknown[]) => { if (armed && sql.includes('INSERT INTO earn_steps') && a.includes('offered-settlement') && ++offered === 2) throw new Error('second step failed'); return (t.run as (...z: unknown[]) => unknown)(sql, ...a) }; return typeof v === 'function' ? v.bind(t) : v } }) as typeof x.db
    const port = new PaperEscrow({ ...x.ctx, db: proxied } as typeof x.ctx, x.ws)
    const steps = (): number => x.db.get<{ n: number }>(`SELECT COUNT(*) n FROM earn_steps WHERE milestone_id = ? AND step = 'offered-settlement'`, held.escrowId)!.n
    await expect(port.settle({ escrowId: held.escrowId, payeeShare: paise(900_000), payerShare: paise(900_001), idempotencyKey: k('tx2-s') })).rejects.toThrow('second step failed')
    expect(offered).toBe(2) // the first offer was made, then the second failed
    expect(steps()).toBe(0) // and the first is gone
    expect(x.db.get<{ n: number }>(`SELECT COUNT(*) n FROM audit WHERE action = 'escrow.port.settle'`)!.n).toBe(0)
    armed = false
    expect(await port.settle({ escrowId: held.escrowId, payeeShare: paise(900_000), payerShare: paise(900_001), idempotencyKey: k('tx2-s') })).toMatchObject({ state: 'settled' })
  })
})
