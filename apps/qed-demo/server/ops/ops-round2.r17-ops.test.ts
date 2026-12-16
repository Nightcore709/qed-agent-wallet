/**
 * R17 OPS, round 2 (the Opus review's findings): every look at personal data is a row of the audit chain; an admin sees operators only; the
 * approver's roles are read again after the passkey prompt; the 24-hour limit reads the signed document; the log is paged newest first and
 * its chain is reported from a signed checkpoint, never recomputed whole at a view.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import type { Session } from '../auth.ts'
import { type Config, type Db, loadConfig } from '../core.ts'
import { makeKit, T0, type Kit } from '../testkit.ts'
import { opsAuditRows, verifyOpsAudit } from './audit-chain.ts'
import { enrolOperator } from '../operators.ts'
import { type OpsReq, operatorDirectory, opsHandlers } from './http.ts'
import { opsWorld } from './ops.fixtures.ts'
import { SEES } from './roles.ts'

const RP = { id: 'localhost', name: 'QED', origins: ['http://localhost:5175'] }
const DAY = 86_400_000

describe('the console\'s handlers, round 2', () => {
  let k: Kit, w: ReturnType<typeof opsWorld>, now: number
  const cfg: Config = loadConfig({ QED_DB: ':memory:' })
  const h = () => opsHandlers({ directory: () => w.dir, settings: () => w.deps.settings })
  const session = (id: string): Session => ({ userId: id, csrf: 'c', sessionHash: 's', stepUpFresh: false, passwordStepUpFresh: false, expiresAt: T0 + 1e9, authMethod: 'passkey', credentialId: w.keys[id]?.id ?? null, workspaceId: id })
  const req = (id: string, extra: Partial<OpsReq> = {}, db: Db = k.db): OpsReq => ({ ctx: k.ctx, cfg, db, now, personId: id, session: session(id), body: {}, query: new URLSearchParams(), params: [], ip: '127.0.0.1', rp: RP, ...extra })
  const dispute = (id: string, user: string, at: number): void => {
    k.db.run(`INSERT INTO actions (id, user_id, origin, kind, venue, economic_id, state, params_json, created_at, updated_at) VALUES (?, ?, 'owner', 'payment', 'paper-rail', ?, 'done', ?, ?, ?)`, `act_${id}`, user, `eco_${id}`, JSON.stringify({ payeeName: 'A Shop', amount: '125000' }), at, at)
    k.db.run(`INSERT INTO disputes (id, user_id, action_id, state, reason, created_at, updated_at) VALUES (?, ?, ?, 'open', 'I did not make this payment', ?, ?)`, id, user, `act_${id}`, at, at)
  }
  const actions = (name: string) => opsAuditRows(k.db).filter((r) => r.action === `ops.${name}`)

  beforeEach(() => {
    k = makeKit(); now = T0 + 60_000; w = opsWorld(k)
    w.operator('usr_sup', 'support', 'Sam Support', '1984-01-01'); w.operator('usr_com', 'compliance', 'Cora Compliance', '1979-02-02')
  })

  it('every list view is a row each time, with no spacing: a refresh and every page of the log are each recorded', () => {
    for (let i = 0; i < 3; i++) h().operators(req('usr_a1'))
    for (let i = 0; i < 3; i++) h().claims(req('usr_sup'))
    for (let i = 0; i < 3; i++) h().proposals(req('usr_sup'))
    expect(actions('operators.list')).toHaveLength(3)
    expect(actions('claims.list')).toHaveLength(3)
    expect(actions('proposals.list')).toHaveLength(3)
    // paging through the log under one operator writes one row per page, each saying which page
    const before = actions('audit.list').length
    const p1 = h().audit(req('usr_com'))
    const p2 = h().audit(req('usr_com', { query: new URLSearchParams({ before: String(p1.next ?? 1) }) }))
    const p3 = h().audit(req('usr_com', { query: new URLSearchParams({ before: String(p2.next ?? 1) }) }))
    const rows = actions('audit.list')
    expect(rows.length - before).toBe(3)
    expect(rows.slice(-3).map((r) => r.data.before)).toEqual([0, p1.next ?? 1, p2.next ?? 1])
    expect(p3.chain.ok).toBe(true)
    expect(verifyOpsAudit(k.db).ok).toBe(true)
  })

  it('opening a proposal is a row about that proposal, every time, in the viewer\'s name', () => {
    dispute('dsp_1', k.userId, T0)
    const p = w.propose('usr_sup', 'claim-duty-met', 'dispute:dsp_1', { step: 'decided-refund', partnerRef: 'BANK-1' }, now)
    const before = actions('proposal.view').length
    h().proposal(req('usr_com', { params: [p.id] })); h().proposal(req('usr_com', { params: [p.id] }))
    const rows = actions('proposal.view')
    expect(rows.length - before).toBe(2)
    expect(rows.at(-1)).toMatchObject({ who: 'usr_com', subject: `proposal:${p.id}`, data: { kind: 'claim-duty-met' } })
    // a proposal the viewer's roles do not reach is not found, and writes no row
    expect(() => h().proposal(req('usr_a1', { params: [p.id] }))).toThrow(/not found|That proposal/i)
    expect(actions('proposal.view').length - before).toBe(2)
  })

  it('an admin sees operators only: no recovery cases, claims, households or detail', () => {
    expect(SEES.admin).toEqual(['proposals', 'operators', 'audit'])
    expect(() => h().recovery(req('usr_a1'))).toThrow(/do not include this view/)
    expect(() => h().claims(req('usr_a1'))).toThrow(/do not include this view/)
    expect(() => h().households(req('usr_a1', { body: { q: 'usr_sup', why: 'An admin looking up a household' } }))).toThrow(/do not include this view/)
    expect(h().operators(req('usr_a1')).operators.length).toBeGreaterThan(0)
    // and the admin's refused views leave no row
    expect(actions('recovery.list')).toHaveLength(0)
  })

  it('the log is paged newest first, 50 at a time, with a cursor; the chain is reported from the signed checkpoint', () => {
    const first = h().audit(req('usr_com'))
    expect(first.rows.length).toBeLessThanOrEqual(50)
    expect(first.rows[0]!.seq).toBeGreaterThan(first.rows.at(-1)!.seq)
    expect(first.chain).toMatchObject({ ok: true })
    expect(first.chain.problems).toEqual([])
  })

  it('the approver\'s roles are read again after the passkey prompt: a role ended while the prompt was open ends the approval', async () => {
    dispute('dsp_2', k.userId, T0)
    const p = w.propose('usr_sup', 'claim-duty-met', 'dispute:dsp_2', { step: 'decided-refund', partnerRef: 'BANK-2' }, now)
    const ab = await h().approveBegin(req('usr_com', { params: [p.id] }))
    // the two admins end usr_com's compliance role while the prompt is open: the moment the console takes the signed answer back
    let ended = false
    const during = new Proxy(k.db, { get(t, prop) {
      const v = Reflect.get(t, prop, t)
      if (prop !== 'run' || typeof v !== 'function') return typeof v === 'function' ? v.bind(t) : v
      return (sql: string, ...a: never[]) => {
        const out = (v as Db['run']).call(t, sql, ...a)
        if (!ended && sql.includes('UPDATE webauthn_challenges SET used_at')) {
          ended = true
          const rm = w.propose('usr_a1', 'remove-operator', 'operator:usr_com', { role: 'compliance' }, now + 1)
          expect(w.approve('usr_a2', rm.id, now + 2).state).toBe('applied')
        }
        return out
      }
    } })
    await expect(h().approve(req('usr_com', { params: [p.id], body: { challengeId: ab.challengeId, response: w.keys.usr_com!.get(ab.options as never) } }, during))).rejects.toThrow(/open only to QED's operators/)
    expect(ended).toBe(true)
    expect(k.db.get<{ state: string }>('SELECT state FROM ops_proposals WHERE id = ?', p.id)!.state).toBe('open')
  })

  it('the 24-hour limit reads the signed document, not the unsigned expires_at column beside it', () => {
    dispute('dsp_3', k.userId, T0)
    const p = w.propose('usr_sup', 'claim-duty-met', 'dispute:dsp_3', { step: 'decided-refund', partnerRef: 'BANK-3' }, now)
    // someone with the database moves the column a year out; the signed document still says 24 hours
    k.db.run('UPDATE ops_proposals SET expires_at = ? WHERE id = ?', now + 365 * DAY, p.id)
    const late = now + 25 * 3600_000
    expect(() => w.approve('usr_com', p.id, late)).toThrow(/expired/)
    expect(k.db.get<{ state: string }>('SELECT state FROM ops_proposals WHERE id = ?', p.id)!.state).toBe('open')
    // the sweep marks it expired by the signed time too
    const q = w.propose('usr_sup', 'claim-duty-met', 'dispute:dsp_3', { step: 'provisional-credit', partnerRef: 'BANK-4' }, now + 2)
    k.db.run('UPDATE ops_proposals SET expires_at = ? WHERE id = ?', now + 365 * DAY, q.id)
    h().proposals(req('usr_sup', {}, k.db)) // lists, and sweeps, at `now`: nothing is past 24 hours yet
    expect(k.db.get<{ state: string }>('SELECT state FROM ops_proposals WHERE id = ?', q.id)!.state).toBe('open')
    const view = h().proposals(req('usr_sup', { now: late + 10 }))
    expect(view.proposals.find((x) => x.id === q.id)).toMatchObject({ state: 'expired' })
    // and an approval inside the signed 24 hours still works when the column is wrong the other way
    const r = w.propose('usr_sup', 'claim-duty-met', 'dispute:dsp_3', { step: 'decided-upheld', partnerRef: 'BANK-5' }, late + 20)
    k.db.run('UPDATE ops_proposals SET expires_at = ? WHERE id = ?', late, r.id)
    expect(w.approve('usr_com', r.id, late + 30).state).toBe('applied')
  })

  it('the console\'s directory is the money mode\'s operator list: a person enrolled there is listed, with the passkey recorded at enrolment; anyone else is neither', () => {
    const d = operatorDirectory(k.db)
    expect([d.listed('usr_x'), d.enrolment(k.db, 'usr_x')]).toEqual([false, null])
    enrolOperator(k.db, 'usr_x', 'cred_x', T0)
    enrolOperator(k.db, 'usr_y', null, T0)
    expect(d.listed('usr_x')).toBe(true)
    expect(d.enrolment(k.db, 'usr_x')).toEqual({ credentialId: 'cred_x', enrolledAt: T0 })
    expect(d.listed('usr_y')).toBe(true)
    expect(d.enrolment(k.db, 'usr_y')).toBeNull() // listed, but with no passkey recorded: not enrolled
  })
})
