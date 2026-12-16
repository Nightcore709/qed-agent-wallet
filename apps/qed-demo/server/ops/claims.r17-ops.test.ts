/**
 * R17 OPS: claims and their clocks (RR-8.3, RR-8.4). Each market's duties, counted from the day after the report in the household's zone,
 * every one citing the official page read on 10 Dec 2026; the console records steps and decides nothing.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { exportPerson } from '../records.ts'
import { makeKit, T0, type Kit } from '../testkit.ts'
import type { Operator } from './access.ts'
import { appendOps, opsAuditRows, verifyOpsAudit } from './audit-chain.ts'
import { claimDetail, claimsList, CLOCKS, dueDate, recordClaimStep, WINDOWS } from './claims.ts'
import { opsWorld } from './ops.fixtures.ts'

const op = (roles: Operator['roles']): Operator => ({ personId: 'usr_op', roles, credentialId: 'cred', subject: 's', designations: [] })

describe('the clocks', () => {
  it('count from the day after the report, in the household\'s zone; working and business days skip Sundays only', () => {
    // T0 is Wednesday 18 Nov 2026, 10:30 in Kolkata
    expect(dueDate(T0, 'Asia/Kolkata', 10, 'working')).toBe('2026-11-30') // 19..28 with Sunday 22 skipped, then Monday 30 (29 is a Sunday)
    expect(dueDate(T0, 'Asia/Kolkata', 90, 'calendar')).toBe('2027-02-16')
    expect(dueDate(Date.parse('2026-11-21T06:00:00Z'), 'Europe/London', 1, 'business')).toBe('2026-11-23') // a Saturday report: Sunday skipped
    // a report at 00:30 on the 19th in Kolkata is the 19th there, though it is still the 18th in London
    expect(dueDate(Date.parse('2026-11-18T19:00:00Z'), 'Asia/Kolkata', 1, 'calendar')).toBe('2026-11-20')
    expect(dueDate(Date.parse('2026-11-18T19:00:00Z'), 'Europe/London', 1, 'calendar')).toBe('2026-11-19')
  })
  it('every clock cites an official page read on 10 Dec 2026; what could not be read is NOT VERIFIED and needs legal review', () => {
    for (const c of CLOCKS) {
      expect(c.source.readOn, c.id).toBe('2026-12-10')
      expect(c.source.url, c.id).toMatch(/^https:\/\/(www\.rbi\.org\.in|www\.consumerfinance\.gov|www\.legislation\.gov\.uk|www\.psr\.org\.uk|eur-lex\.europa\.eu)\//)
      if (c.source.status === 'NOT VERIFIED') expect(c.legalReview, c.id).toBe(true)
    }
    expect(CLOCKS.find((c) => c.id === 'uk-refund')).toMatchObject({ legalReview: true, source: { status: 'NOT VERIFIED' } })
    expect(CLOCKS.map((c) => `${c.market}:${c.days}:${c.unit}`)).toEqual(['IN:10:working', 'IN:90:calendar', 'US:10:business', 'US:45:calendar', 'UK:1:business', 'UK:5:business', 'UK:35:business', 'EU:1:business', 'EU:15:business'])
    expect(Object.keys(WINDOWS).sort()).toEqual(['EU', 'IN', 'UK', 'US'])
  })
})

describe('the claims view', () => {
  let k: Kit
  const DAY = 86_400_000
  const dispute = (id: string, user: string, at: number, amount = '125000', state = 'open'): void => {
    k.db.run(`INSERT INTO actions (id, user_id, origin, kind, venue, economic_id, state, params_json, created_at, updated_at) VALUES (?, ?, 'owner', 'payment', 'paper-rail', ?, 'done', ?, ?, ?)`, `act_${id}`, user, `eco_${id}`, JSON.stringify({ payeeHandle: 'shop', payeeName: 'A Shop', amount, purpose: 'spend' }), at, at)
    k.db.run(`INSERT INTO disputes (id, user_id, action_id, state, reason, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, id, user, `act_${id}`, state, 'I did not make this payment to the shop', at, at)
  }
  /** Two operators, support and compliance, who are not of any household in these tests. */
  const world = () => { const w = opsWorld(k); w.operator('usr_sup', 'support', 'Sam Support', '1984-01-01'); w.operator('usr_com', 'compliance', 'Cora Compliance', '1979-02-02'); return w }
  const asOp = (w: ReturnType<typeof world>, id: string) => w.op(id)
  /** A four-eyes record of one step: proposed by `by`, approved by `with`. */
  const fourEyes = (w: ReturnType<typeof world>, by: string, second: string, kind: string, id: string, params: Record<string, unknown>, now: number) => {
    const p = w.propose(by, kind, `dispute:${id}`, params, now)
    return w.approve(second, p.id, now + 1)
  }
  beforeEach(() => { k = makeKit() })

  it('lists claims with the duties of the household\'s market, with no reason text and no payee; finance sees the amounts', () => {
    dispute('dsp_1', k.userId, T0)
    const [c] = claimsList(k.db, op(['finance']), T0 + DAY)
    expect(c).toMatchObject({ id: 'dsp_1', market: 'IN', country: 'IN', currency: 'INR', state: 'open', kind: 'unauthorised' })
    expect(c!.amount).toMatch(/1,250/)
    expect(c!.clocks.map((x) => [x.id, x.due, x.status])).toEqual([['in-shadow-credit', '2026-11-30', 'running'], ['in-resolve', '2027-02-16', 'running']])
    const text = JSON.stringify(c)
    expect(text).not.toContain('did not make')
    expect(text).not.toContain('A Shop')
    expect(() => claimsList(k.db, op(['admin']), T0)).toThrow(/do not include this view/)
  })

  it('support sees no claim amount, in the list, in a claim\'s detail or in what a step answers; finance and compliance do (ops-console.md, Roles)', () => {
    dispute('dsp_7', k.userId, T0)
    expect(claimsList(k.db, op(['support']), T0)[0]!.amount).toBeNull()
    expect(JSON.stringify(claimsList(k.db, op(['support']), T0))).not.toMatch(/1,250|125000/)
    expect(claimsList(k.db, op(['compliance']), T0)[0]!.amount).toMatch(/1,250/)
    expect(claimDetail(k.db, op(['support']), 'dsp_7', 'The customer called about this claim', T0, null).amount).toBeNull()
    expect(claimDetail(k.db, op(['compliance']), 'dsp_7', 'Second look for the monthly review', T0, null).amount).toMatch(/1,250/)
    expect(recordClaimStep(k.db, op(['support']), 'dsp_7', { step: 'note', why: 'Noted what the customer said' }, T0, null).amount).toBeNull()
    // a person who is both support and finance sees it
    expect(claimsList(k.db, op(['support', 'finance']), T0)[0]!.amount).toMatch(/1,250/)
  })

  it('a duty is met only by a partner\'s step approved by a second operator, with the partner\'s reference; one operator alone cannot make it show as met', () => {
    const w = world()
    dispute('dsp_2', k.userId, T0)
    const late = Date.parse('2026-12-02T06:00:00Z')
    expect(claimsList(k.db, asOp(w, 'usr_sup'), late)[0]!.clocks[0]).toMatchObject({ id: 'in-shadow-credit', status: 'overdue' })
    // alone: refused, with the way to do it
    expect(() => recordClaimStep(k.db, asOp(w, 'usr_sup'), 'dsp_2', { step: 'provisional-credit', why: 'The partner bank confirmed the credit by phone' }, late, null)).toThrow(/second operator/)
    // proposed and not approved: still overdue
    w.propose('usr_sup', 'claim-duty-met', 'dispute:dsp_2', { step: 'provisional-credit', partnerRef: 'BANK-7731' }, late)
    expect(claimsList(k.db, asOp(w, 'usr_sup'), late)[0]!.clocks.map((x) => x.status)).toEqual(['overdue', 'running'])
    // approved by the second operator: met
    const out = fourEyes(w, 'usr_sup', 'usr_com', 'claim-duty-met', 'dsp_2', { step: 'provisional-credit', partnerRef: 'BANK-7732' }, late + 10)
    expect(out.state).toBe('applied')
    expect(claimsList(k.db, asOp(w, 'usr_sup'), late + 20)[0]!.clocks.map((x) => x.status)).toEqual(['met', 'running'])
    expect(claimDetail(k.db, asOp(w, 'usr_com'), 'dsp_2', 'Checking who recorded the credit', late + 30, null).history.at(-1)).toMatchObject({ step: 'provisional-credit', partnerRef: 'BANK-7732' })
    expect(verifyOpsAudit(k.db).ok).toBe(true)
  })

  it('provisional credit without a partner reference cannot mark the credit duty met: not proposed, and a step row without one does not count', () => {
    const w = world()
    dispute('dsp_5', k.userId, T0)
    for (const params of [{ step: 'provisional-credit' }, { step: 'provisional-credit', partnerRef: '' }, { step: 'provisional-credit', partnerRef: '  ' }, { step: 'decided-refund', partnerRef: 'x' }]) {
      expect(() => w.propose('usr_sup', 'claim-duty-met', 'dispute:dsp_5', params, T0)).toThrow(/partner's reference/)
    }
    // an older row of the chain (made before references were asked for) has no reference: it records the step, never the duty
    appendOps(k.db, { who: 'usr_sup', role: 'support', action: 'claim.step', subject: 'dispute:dsp_5', why: 'Recorded before references were asked for', data: { step: 'provisional-credit', household: k.userId } }, T0, null)
    expect(claimsList(k.db, asOp(w, 'usr_sup'), T0 + DAY)[0]!.clocks.map((x) => x.status)).toEqual(['running', 'running'])
  })

  it('a note meets no duty (the EU complaint duty needs the partner\'s answer, not a note)', () => {
    k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at, profile_json) VALUES (?, ?, ?, ?, ?, ?)', 'usr_eu', 'eu-household', 'EU Household', 'x', T0, JSON.stringify({ homeCurrency: 'EUR', jurisdiction: 'EU', timeZone: 'Europe/Paris' }))
    dispute('dsp_eu', 'usr_eu', T0, '5000')
    recordClaimStep(k.db, op(['support']), 'dsp_eu', { step: 'note', why: 'The customer rang to ask for news' }, T0 + 1, null)
    expect(claimsList(k.db, op(['support']), T0 + 2).find((c) => c.id === 'dsp_eu')!.clocks.map((c) => [c.id, c.status])).toEqual([['eu-refund', 'running'], ['eu-complaint', 'running']])
  })

  it('reclassifying takes a second operator and keeps the reported kind\'s clocks: an Indian unauthorised claim called incorrect keeps the RBI 10-working-day and 90-day clocks', () => {
    const w = world()
    dispute('dsp_6', k.userId, T0)
    expect(() => recordClaimStep(k.db, asOp(w, 'usr_sup'), 'dsp_6', { step: 'classified', kind: 'incorrect', why: 'Reclassifying to make the clocks go away' }, T0, null)).toThrow(/second operator/)
    expect(claimsList(k.db, asOp(w, 'usr_sup'), T0)[0]!.kind).toBe('unauthorised')
    fourEyes(w, 'usr_sup', 'usr_com', 'claim-reclassify', 'dsp_6', { kind: 'incorrect' }, T0 + 10)
    const c = claimsList(k.db, asOp(w, 'usr_sup'), T0 + 20)[0]!
    expect(c.kind).toBe('incorrect')
    expect(c.clocks.map((x) => [x.id, x.due])).toEqual([['in-shadow-credit', '2026-11-30'], ['in-resolve', '2027-02-16']])
  })

  it('a UK household\'s claim classified as a scam shows the APP clocks besides the unauthorised one; elsewhere that class is refused', () => {
    const w = world()
    k.db.run('INSERT INTO users (id, handle, display_name, pw_hash, created_at, profile_json) VALUES (?, ?, ?, ?, ?, ?)', 'usr_uk', 'uk-household', 'UK Household', 'x', T0, JSON.stringify({ homeCurrency: 'GBP', jurisdiction: 'UK', timeZone: 'Europe/London' }))
    dispute('dsp_uk', 'usr_uk', T0, '5000')
    const before = claimsList(k.db, op(['support']), T0).find((c) => c.id === 'dsp_uk')!
    expect(before.clocks.map((c) => c.id)).toEqual(['uk-refund'])
    expect(before.clocks[0]!.legalReview).toBe(true)
    fourEyes(w, 'usr_sup', 'usr_com', 'claim-reclassify', 'dsp_uk', { kind: 'app-scam' }, T0 + 1000)
    const after = claimsList(k.db, op(['support']), T0 + 2000).find((c) => c.id === 'dsp_uk')!
    expect(after).toMatchObject({ kind: 'app-scam', currency: 'GBP' })
    expect(after.clocks.map((c) => [c.id, c.due])).toEqual([['uk-refund', '2026-11-19'], ['uk-app-reimburse', '2026-11-24'], ['uk-app-outcome', '2026-12-29']])
    dispute('dsp_in', k.userId, T0)
    expect(() => w.propose('usr_sup', 'claim-reclassify', 'dispute:dsp_in', { kind: 'app-scam' }, T0)).toThrow(/UK's/)
  })

  it('an operator never acts on their own household\'s claim: proposing, approving, a step and the detail are all refused', () => {
    const w = world()
    // the household of the operator usr_sup is usr_sup's own workspace
    dispute('dsp_own', 'usr_sup', T0)
    expect(() => w.propose('usr_sup', 'claim-reclassify', 'dispute:dsp_own', { kind: 'incorrect' }, T0)).toThrow(/household they belong to/)
    expect(() => recordClaimStep(k.db, asOp(w, 'usr_sup'), 'dsp_own', { step: 'note', why: 'Writing a note on my own claim' }, T0, null)).toThrow(/household they belong to/)
    expect(() => claimDetail(k.db, asOp(w, 'usr_sup'), 'dsp_own', 'Looking at my own household\'s claim', T0, null)).toThrow(/household they belong to/)
    // another operator proposes; the household's own operator may not approve
    const p = w.propose('usr_com', 'claim-duty-met', 'dispute:dsp_own', { step: 'decided-refund', partnerRef: 'BANK-1' }, T0)
    expect(() => w.approve('usr_sup', p.id, T0 + 1)).toThrow(/belong to the household/)
    // a household member (not only the owner) is refused as well
    k.db.run(`INSERT INTO memberships (workspace_id, person_id, role, created_at) VALUES (?, ?, 'viewer', ?)`, 'usr_sup', 'usr_com', T0)
    dispute('dsp_member', 'usr_sup', T0)
    expect(() => w.propose('usr_com', 'claim-reclassify', 'dispute:dsp_member', { kind: 'incorrect' }, T0)).toThrow(/household they belong to/)
  })

  it('one operator is never both places: the proposer cannot approve', () => {
    const w = world()
    dispute('dsp_8', k.userId, T0)
    const p = w.propose('usr_sup', 'claim-reclassify', 'dispute:dsp_8', { kind: 'incorrect' }, T0)
    expect(() => w.approve('usr_sup', p.id, T0 + 1)).toThrow(/never both proposes and approves/)
    expect(claimsList(k.db, asOp(w, 'usr_sup'), T0 + 2)[0]!.kind).toBe('unauthorised')
  })

  it('a claim\'s detail needs a reason and is recorded every time; finance may not open it; its steps are in the chain, not in the household\'s export', () => {
    dispute('dsp_3', k.userId, T0)
    expect(() => claimDetail(k.db, op(['finance']), 'dsp_3', 'Checking the amount of a claim', T0, null)).toThrow(/do not include this view/)
    expect(() => claimDetail(k.db, op(['support']), 'dsp_3', 'short', T0, null)).toThrow(/reason/)
    const d = claimDetail(k.db, op(['support']), 'dsp_3', 'The customer called about this claim', T0, '127.0.0.1')
    expect(d).toMatchObject({ reason: 'I did not make this payment to the shop', payee: 'A Shop', purpose: 'spend' })
    claimDetail(k.db, op(['compliance']), 'dsp_3', 'Second look for the monthly review', T0 + 1, null)
    expect(opsAuditRows(k.db).filter((r) => r.action === 'ops.claim.view')).toHaveLength(2)
    recordClaimStep(k.db, op(['support']), 'dsp_3', { step: 'passed-to-partner', why: 'Sent to the partner bank\'s disputes desk' }, T0 + 2, null)
    const x = JSON.stringify(exportPerson(k.db, k.userId, T0 + 3))
    expect(x).not.toContain('disputes desk')
    expect(x).not.toContain('claim.step')
  })

  it('a step is one of the named steps and changes nothing that can move: no ledger entry, no balance, no dispute state', () => {
    const w = world()
    dispute('dsp_4', k.userId, T0)
    const entries = k.db.get<{ n: number }>('SELECT COUNT(*) n FROM entries')!.n
    expect(() => recordClaimStep(k.db, op(['support']), 'dsp_4', { step: 'refund-now', why: 'Not a step the console knows' }, T0, null)).toThrow(/A step is one of/)
    recordClaimStep(k.db, op(['support']), 'dsp_4', { step: 'passed-to-partner', why: 'Passed to the partner bank\'s disputes desk' }, T0, null)
    fourEyes(w, 'usr_sup', 'usr_com', 'claim-duty-met', 'dsp_4', { step: 'decided-refund', partnerRef: 'BANK-9' }, T0 + 5)
    expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM entries')!.n).toBe(entries)
    expect(k.db.get<{ state: string }>('SELECT state FROM disputes WHERE id = ?', 'dsp_4')!.state).toBe('open')
    expect(() => recordClaimStep(k.db, op(['admin']), 'dsp_4', { step: 'note', why: 'An admin trying to add a note' }, T0, null)).toThrow(/do not include this action/)
  })
})
