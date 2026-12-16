/**
 * R15 FIN-B independent review of the authority lane's round (merged at 0b762eee): D-225 / re-review R-1 (a signature counts
 * only while its passkey can still approve), R-3 (backup flags), R-4 (a release-12 database's unproven approvals named), and
 * the person's side of D-225 (Home, the instruction page). A same-model-family reviewer's tests, not the author's and not an
 * external audit. A test named FINDING states the outcome the rule promises and is left failing until it holds.
 *
 * In process, on in-memory databases (the release-12 store is copied into a fresh temporary folder per run), with a fake
 * time passed to every call, scripted prices only, no network, no model.
 *
 *   npx vitest run server/authority-r3.r15-review.test.ts --maxWorkers=1
 *
 * QED_R15_SEED=1 is a seeded fault: the "undone and redone" test then lifts the suspension by clearing the column only
 * (no applied unsuspend recorded), which the proof cannot tell from "never suspended", so that test must fail.
 * QED_R12_STORE3 names a release-12 store made by data/r15-logs/r12/src/apps/qed-demo/server/r15-make-store-3.ts (skipped
 * when unset).
 */
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { approvalProof, approvalProofById, expectRelyingParty, programAuthorityProof } from './approval-proof.ts'
import { createApproval, getApproval } from './approvals.ts'
import { unprovenAuthority } from './authority-rests.ts'
import { CnhkDesk, type OrderTermsIn } from './cn-hk-desk.ts'
import { CNHK_PROVIDER, type CnhkQuote, type PriceFeed } from './cn-hk-prices.ts'
import { openDb } from './core.ts'
import { unprovenAtStart } from './engine.ts'
import { getAction, stepAllActions } from './execute.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import { heldAmount, verifyLedger } from './ledger.ts'
import { previewAction, submitApprovedAction } from './owner.ts'
import { applyDueChanges, makeRecoveryCodes, PROTECTION_DELAY_MS, scheduleUnsuspend, suspendPasskeyWithCode } from './passkeys.ts'
import { activateProgram, requestProgramApproval, saveDraft } from './programs.ts'
import { runTick, schedulerTick } from './runner.ts'
import type { SoftAuthenticator } from './softauthn.ts'
import { approvalEvidence, approveWithPasskey, testPasskey, testSigners } from './test-passkey.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import type { OrderParams } from './types.ts'
import { confirmPrepared, ownerOrder } from './us-test-helpers.ts'
import { needsYou, programDetail } from './views.ts'
import { removeMember, changeRole } from './workspaces.ts'
import type { Session } from './auth.ts'
import { LISTINGS } from '../shared/cnhk/identity.ts'
import { parsePx } from '../shared/cnhk/market-rules.ts'
import { ZONE } from '../shared/cnhk/calendar.ts'
import { zonedInstant } from '../shared/zone.ts'

const SEED = process.env.QED_R15_SEED === '1'
const DAY = 86_400_000
const istInstant = (d: string, t: string) => zonedInstant(d, t, 'Asia/Kolkata')

/** The owner's passkey A (signs what follows; the kit's own) and B (the one the owner keeps, which suspends A with a code). */
function twoPasskeys(k: Kit) {
  const a = testPasskey(k.db, k.userId, k.clock.now())
  const b = testPasskey(k.db, k.userId, k.clock.now(), { fresh: true })
  return { a, b, codes: makeRecoveryCodes(k.db, k.userId, k.clock.now()) }
}
const sessionOf = (k: Kit, auth: SoftAuthenticator): Session => ({ userId: k.userId, csrf: 'c', sessionHash: `h-${auth.id}`, stepUpFresh: true, passwordStepUpFresh: false, expiresAt: k.clock.now() + DAY, authMethod: 'passkey', credentialId: auth.id, workspaceId: k.userId, confirmedBy: auth.id } as Session)
const fillsSince = (k: Kit, eid: string, t: number) => k.db.get<{ n: number }>('SELECT COUNT(*) n FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.client_ref = ? AND f.ts >= ?', eid, t)!.n
const fillsOf = (k: Kit, eid: string) => fillsSince(k, eid, 0)

// ------------------------------------------------------------------------------------------------ 1. the fill window, three desks
describe('D-225, a resting order between the suspension and the engine\'s next step (engine.ts tick: step, venue ticks, step)', () => {
  it('FINDING R3A-1 (crypto desk): no fill is made after the suspension of the passkey that signed the order', async () => {
    const k = makeKit(); k.btc(6_600_000)
    const { a, b, codes } = twoPasskeys(k)
    const order = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: 'coindcx:BTCINR', side: 'buy', type: 'limit', amount: 500_000, limitPrice: '6500000' })
    approveWithPasskey(k.db, k.userId, order.approvalId, k.clock.now(), { auth: a })
    const act = submitApprovedAction(k.ctx, k.userId, order.approvalId)
    await stepAllActions(k.ctx); await k.venues.crypto.tick(); await stepAllActions(k.ctx)
    expect(getAction(k.db, act.id)!.state).toBe('working')
    k.clock.advance(1000)
    const at = k.clock.now()
    const out = await suspendPasskeyWithCode(k.db, sessionOf(k, b), a.id, codes[0], at)
    expect(out.resting.map((x) => x.kind)).toEqual(['resting-order']) // told at once
    // the price reaches the limit before the engine's next step: the engine's own order of work is step, venue ticks, step,
    // so a suspension committed by the API during a pass meets the venue tick first
    k.clock.advance(500)
    k.book('coindcx:BTCINR', [['6498000', '0.5']], [['6499000', '0.5']])
    await k.venues.crypto.tick(); await stepAllActions(k.ctx)
    expect(fillsSince(k, act.economic_id, at), `state ${getAction(k.db, act.id)!.state}; error ${getAction(k.db, act.id)!.error}`).toBe(0)
  })

  it('FINDING R3A-1 (Indian exchange desk, NIFTYBEES at 10:30 IST): no fill after the suspension', async () => {
    const k = makeKit({ start: istInstant('2026-11-18', '10:30') })
    const ETF = 'xchg:NIFTYBEES'
    k.quote(ETF, 'bid', '99.95'); k.quote(ETF, 'ask', '100.00')
    const { a, b, codes } = twoPasskeys(k)
    const act = ownerOrder(k, { userId: k.userId, origin: 'owner', kind: 'order', venue: k.inst(ETF).venue, economicId: 'ra-in', params: { type: 'limit', purpose: 'manual', instrumentId: ETF, side: 'buy', amount: '1000000', limitPrice: '95.00', validity: { kind: 'gtc' } } as OrderParams })
    await stepAllActions(k.ctx); await k.venues.exchange!.tick(); await stepAllActions(k.ctx)
    expect(getAction(k.db, act.id)!.state).toBe('working')
    k.clock.advance(1000)
    const at = k.clock.now()
    const out = await suspendPasskeyWithCode(k.db, sessionOf(k, b), a.id, codes[0], at)
    expect(out.resting.map((x) => x.id)).toContain(act.id)
    k.quote(ETF, 'bid', '94.90'); k.quote(ETF, 'ask', '95.00')
    await k.venues.exchange!.tick(); await stepAllActions(k.ctx)
    expect(fillsSince(k, 'ra-in', at), `state ${getAction(k.db, act.id)!.state}; error ${getAction(k.db, act.id)!.error}`).toBe(0)
  }, 60_000)

  it('FINDING R3A-1 (US desk, SPY at 11:00 New York): no fill after the suspension', async () => {
    const k = makeKit({ start: Date.parse('2026-11-18T16:00:00Z') })
    const usPx = (bid: string, ask: string) => { for (const [t, p] of [['bid', bid], ['ask', ask]] as const) k.market.update({ instrumentId: 'xus:SPY', type: t, price: p, sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'synthetic-markets' } as never) }
    usPx('500.00', '500.05')
    const { a, b, codes } = twoPasskeys(k)
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount: '3000.00', fixed: 'buy' }); confirmPrepared(k, q); convertApproved(k.ctx, k.userId, q.approvalId)
    // R17 (P8): signed knowingly that, counting the example household's ₹1,20,000 of instalments due after the next 30 days, the purchase goes below its floor (the sheet now asks it of a US purchase this size); the first floor check and every other check are as they were
    const act = k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-us-exchange', economicId: 'ra-us', params: { type: 'limit', purpose: 'manual', instrumentId: 'xus:SPY', side: 'buy', amount: '96200', limitPrice: '480.00', currency: 'USD' } as OrderParams }, { acknowledged: { belowFloorWithLaterDues: true } })
    await stepAllActions(k.ctx); await k.venues.usExchange?.tick(); await stepAllActions(k.ctx)
    expect(getAction(k.db, act.id)!.state).toBe('working')
    k.clock.advance(1000)
    const at = k.clock.now()
    await suspendPasskeyWithCode(k.db, sessionOf(k, b), a.id, codes[0], at)
    usPx('479.90', '480.00')
    await k.venues.usExchange!.tick(); await stepAllActions(k.ctx)
    expect(fillsSince(k, 'ra-us', at), `state ${getAction(k.db, act.id)!.state}; error ${getAction(k.db, act.id)!.error}`).toBe(0)
  }, 60_000)
})

// ------------------------------------------------------------------------------------------------ the China and Hong Kong desk
class Feed implements PriceFeed {
  private readonly qs = new Map<string, CnhkQuote>()
  private readonly now: () => number
  constructor(now: () => number) { this.now = now }
  set(code: string, bid: string, ask: string, prev: string): void {
    const l = LISTINGS.find((x) => x.code === code)!
    this.qs.set(l.id, { listingId: l.id, bid: parsePx(bid)!, ask: parsePx(ask)!, last: parsePx(ask)!, prevClose: parsePx(prev)!, bidSize: 100_000n, askSize: 100_000n, provider: CNHK_PROVIDER, sourceTs: this.now(), recvTs: this.now() } as CnhkQuote)
  }
  held(): boolean { return false }
  quote(id: string, now: number): CnhkQuote | null { const q = this.qs.get(id); return q ? { ...q, recvTs: now } : null }
}
describe('D-225 on the China and Hong Kong desk (outside the action engine: cn-hk-desk.ts checks the proof at every fill)', () => {
  async function cnhk() {
    const k = makeKit({ start: zonedInstant('2026-11-30', '10:00', ZONE), profile: { line: 3_000_000 } })
    const feed = new Feed(() => k.clock.now())
    const desk = new CnhkDesk(k.db, k.clock, k.market, feed)
    const { a, b, codes } = twoPasskeys(k)
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'CNH', amount: '10000.00', fixed: 'buy' })
    approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now(), { auth: a }); convertApproved(k.ctx, k.userId, q.approvalId)
    feed.set('601318', '49.99', '50.00', '50.00')
    const t: OrderTermsIn = { route: 'northbound-shanghai', listingId: LISTINGS.find((l) => l.code === '601318')!.id, side: 'buy', type: 'limit', qty: '100', limitPrice: '49.00' }
    const s = desk.prepare(k.userId, t)
    if (s.refusal || !s.approval) throw new Error(`refused: ${s.refusal?.code} ${s.refusal?.text}`)
    approveWithPasskey(k.db, k.userId, s.approval.id, k.clock.now(), { auth: a })
    const o = desk.place(k.userId, s.approval.id)
    await desk.tick()
    expect(desk.get(o.clientRef)!.fills).toHaveLength(0) // it rests below the market
    k.clock.advance(1000)
    const out = await suspendPasskeyWithCode(k.db, sessionOf(k, b), a.id, codes[0], k.clock.now())
    return { k, feed, desk, o, out }
  }
  it('no fill after the suspension: the desk checks the proof at the fill itself', async () => {
    const { feed, desk, o } = await cnhk()
    feed.set('601318', '48.89', '48.90', '50.00')
    await desk.tick()
    expect(desk.get(o.clientRef)!.fills).toHaveLength(0)
  }, 60_000)
  it('FINDING R3A-2 (Medium): the person is told the China and Hong Kong order rests on that passkey (the suspension\'s answer and Home)', async () => {
    const { k, o, out } = await cnhk()
    const listed = [...out.resting.map((x) => x.id), ...needsYou(k.db, k.userId, k.clock.now()).filter((n) => n.type === 'sign-again').map((n) => String(n.id))]
    // its money stays set aside until the day's close while it can never fill; the person learns of it only on the desk's page
    expect(listed.filter((id) => id === o.id || id === o.clientRef).length, `listed: ${JSON.stringify(listed)}; order ${o.id} (${o.clientRef})`).toBe(2)
  }, 60_000)
})

// ------------------------------------------------------------------------------------------------ 2. part filled, undone and redone
describe('D-225: a part-filled order; a suspension undone and redone', () => {
  it('a part fill before the suspension stays booked, once; the rest is withdrawn at the next step and its money freed; nothing fills afterwards', async () => {
    const k = makeKit(); k.btc(6_600_000)
    const { a, b, codes } = twoPasskeys(k)
    const order = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: 'coindcx:BTCINR', side: 'buy', type: 'limit', amount: 500_000, limitPrice: '6500000' })
    approveWithPasskey(k.db, k.userId, order.approvalId, k.clock.now(), { auth: a })
    const act = submitApprovedAction(k.ctx, k.userId, order.approvalId)
    await stepAllActions(k.ctx); await k.venues.crypto.tick(); await stepAllActions(k.ctx)
    // a thin book at the limit: part of it fills (0.0003 BTC of about 0.00077)
    k.book('coindcx:BTCINR', [['6497000', '0.5']], [['6499000', '0.0003'], ['6600000', '1']])
    await k.venues.crypto.tick(); await stepAllActions(k.ctx)
    expect([getAction(k.db, act.id)!.state, fillsOf(k, act.economic_id)]).toEqual(['working', 1])
    k.clock.advance(1000)
    await suspendPasskeyWithCode(k.db, sessionOf(k, b), a.id, codes[0], k.clock.now())
    await stepAllActions(k.ctx) // the engine's next step, before any venue tick
    const done = getAction(k.db, act.id)!
    expect(done.error).toMatch(/^Withdrawn from the market: its approval no longer counts: it was signed by a passkey that has since been suspended/)
    expect(String(done.result.filledQty)).toBe('30000') // 0.0003 BTC at the venue's scale, booked
    expect(heldAmount(k.db, k.userId, 'bank')).toBe(0n)
    // a deep book at the limit afterwards: nothing more fills
    k.book('coindcx:BTCINR', [['6497000', '0.5']], [['6498000', '5']])
    await settle(k, 3)
    expect(fillsOf(k, act.economic_id)).toBe(1)
    expect(k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM entries WHERE user_id = ? AND LOWER(ref) LIKE LOWER(?)`, k.userId, `%${k.db.get<{ id: string }>('SELECT f.id FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.client_ref = ?', act.economic_id)!.id}%`)!.n).toBeGreaterThanOrEqual(1)
    expect(verifyLedger(k.db, k.userId)).toEqual([])
  })

  it('a suspension undone and redone: what A signed before the first suspension never counts again; what it signed between counts until the second', async () => {
    const k = makeKit()
    const { a, b, codes } = twoPasskeys(k)
    const ask = (s: string) => createApproval(k.db, k.userId, { purpose: 'fx-conversion', subject: `fx:${s}`, document: JSON.stringify({ v: 2, s }), requiresStepUp: false }, k.clock.now())
    const x = ask('x'); approveWithPasskey(k.db, k.userId, x.id, k.clock.now(), { auth: a })
    k.clock.advance(1000)
    await suspendPasskeyWithCode(k.db, sessionOf(k, b), a.id, codes[0], k.clock.now())
    if (SEED) k.db.run('UPDATE webauthn_credentials SET suspended_at = NULL WHERE id = ?', a.id) // seeded fault: no applied change recorded
    else { const u = scheduleUnsuspend(k.db, sessionOf(k, b), a.id, k.clock.now()); k.clock.set(u.effectiveAt); applyDueChanges(k.db, u.effectiveAt) }
    expect(k.db.get<{ s: number | null }>('SELECT suspended_at s FROM webauthn_credentials WHERE id = ?', a.id)!.s).toBeNull()
    expect(approvalProofById(k.db, k.userId, x.id).detail).toMatch(/since been suspended/)
    k.clock.advance(1000)
    const y = ask('y'); approveWithPasskey(k.db, k.userId, y.id, k.clock.now(), { auth: a })
    expect(approvalProofById(k.db, k.userId, y.id).ok).toBe(true)
    k.clock.advance(1000)
    await suspendPasskeyWithCode(k.db, sessionOf(k, b), a.id, codes[1], k.clock.now())
    expect(approvalProofById(k.db, k.userId, y.id).detail).toMatch(/since been suspended/)
    const u2 = scheduleUnsuspend(k.db, sessionOf(k, b), a.id, k.clock.now()); k.clock.set(u2.effectiveAt); applyDueChanges(k.db, u2.effectiveAt)
    expect([approvalProofById(k.db, k.userId, x.id).ok, approvalProofById(k.db, k.userId, y.id).ok]).toEqual([false, false])
    void PROTECTION_DELAY_MS
  })
})

// ------------------------------------------------------------------------------------------------ 3. who signed: members, authority
describe('D-225: who can still approve, beyond the passkey row', () => {
  function business() {
    const db = openDb(':memory:'); const now = Date.parse('2026-11-28T06:00:00Z')
    expectRelyingParty(db, { id: 'localhost', name: 'QED', origins: ['http://localhost:5175'] })
    db.run(`INSERT INTO users (id, handle, display_name, pw_hash, created_at, kind) VALUES ('usr_hh', 'hh', 'Household', 'x', ?, 'business')`, now - 40 * DAY)
    const [p1, p2] = testSigners(db, 'usr_hh', 2, now)
    db.run(`UPDATE memberships SET role = 'owner' WHERE workspace_id = 'usr_hh'`) // two owners
    const ap = createApproval(db, 'usr_hh', { purpose: 'fx-conversion', subject: 'fx:two-owners', document: '{"v":2}', requiresStepUp: false, required: 1 }, now)
    approveWithPasskey(db, 'usr_hh', ap.id, now, { personId: p1!, role: 'owner' })
    return { db, now, p1: p1!, p2: p2!, ap }
  }
  it('two owners: the signing owner\'s passkey suspended voids it even though the other owner could approve', () => {
    const { db, now, p1, ap } = business()
    expect(approvalProofById(db, 'usr_hh', ap.id).ok).toBe(true)
    db.run('UPDATE webauthn_credentials SET suspended_at = ? WHERE person_id = ?', now + 1, p1) // harness write: the person's own suspension
    expect(approvalProofById(db, 'usr_hh', ap.id).detail).toMatch(/since been suspended/)
  })
  it('FINDING R3A-3 (Medium): a member removed from the workspace after signing no longer approves for it, so what they signed stops', () => {
    const { db, now, p1, p2, ap } = business()
    removeMember(db, 'usr_hh', { personId: p2, role: 'owner' }, p1, now + 1000)
    expect(approvalProofById(db, 'usr_hh', ap.id).ok, 'the removed member\'s signature still counts').toBe(false)
  })
  it('FINDING R3A-3: a member lowered to a role that may not sign (viewer) no longer approves, so what they signed stops', () => {
    const { db, now, p1, p2, ap } = business()
    changeRole(db, 'usr_hh', { personId: p2, role: 'owner' }, p1, 'viewer', now + 1000)
    expect(approvalProofById(db, 'usr_hh', ap.id).ok, 'the lowered member\'s signature still counts').toBe(false)
  })
  it('a sign-in-only passkey\'s assertion does not count, and still does not after that passkey is given authority', () => {
    const k = makeKit()
    const s = testPasskey(k.db, k.userId, k.clock.now(), { fresh: true })
    k.db.run(`UPDATE webauthn_credentials SET authority = 'signin', authority_reason = 'recovery' WHERE id = ?`, s.id)
    const ap = createApproval(k.db, k.userId, { purpose: 'fx-conversion', subject: 'fx:signin', document: '{"v":2}', requiresStepUp: false }, k.clock.now())
    const ev = approvalEvidence(k.db, ap, s)
    // written as a writer of the database would (signApproval refuses a sign-in-only passkey): a real assertion by it
    k.db.run('INSERT INTO approval_signatures (approval_id, person_id, credential_id, evidence_json, signed_at) VALUES (?, ?, ?, ?, ?)', ap.id, k.userId, s.id, JSON.stringify(ev), k.clock.now())
    k.db.run(`UPDATE approvals SET confirmed_at = ?, method = 'passkey', evidence_json = ? WHERE id = ?`, k.clock.now(), JSON.stringify(ev), ap.id)
    expect(approvalProofById(k.db, k.userId, ap.id).detail).toMatch(/signs in only/)
    k.clock.advance(PROTECTION_DELAY_MS)
    // its authority restored as applyDueChanges does it (passkeys.ts 'restore-authority')
    k.db.run(`INSERT INTO scheduled_changes (id, person_id, kind, subject, detail_json, requested_at, requested_by, effective_at, applied_at) VALUES ('chg_r', ?, 'restore-authority', ?, '{}', ?, ?, ?, ?)`, k.userId, s.id, k.clock.now() - PROTECTION_DELAY_MS, s.id, k.clock.now(), k.clock.now())
    k.db.run(`UPDATE webauthn_credentials SET authority = 'full', authority_reason = NULL WHERE id = ?`, s.id)
    expect(approvalProofById(k.db, k.userId, ap.id).detail).toMatch(/could only sign in when it signed/)
  })
  it('a passkey in its cool-off: a small approval counts; one above the new-passkey limit is refused when signed', async () => {
    const k = makeKit()
    const c = testPasskey(k.db, k.userId, k.clock.now(), { fresh: true })
    k.db.run('UPDATE webauthn_credentials SET cool_off_until = ? WHERE id = ?', k.clock.now() + DAY, c.id)
    const small = createApproval(k.db, k.userId, { purpose: 'fx-conversion', subject: 'fx:small', document: '{"v":2,"n":"s"}', requiresStepUp: false, sizePaise: 500_000 }, k.clock.now())
    approveWithPasskey(k.db, k.userId, small.id, k.clock.now(), { auth: c })
    expect(approvalProofById(k.db, k.userId, small.id).ok).toBe(true)
    const big = createApproval(k.db, k.userId, { purpose: 'fx-conversion', subject: 'fx:big', document: '{"v":2,"n":"b"}', requiresStepUp: false, sizePaise: 5_000_000 }, k.clock.now())
    expect(() => approveWithPasskey(k.db, k.userId, big.id, k.clock.now(), { auth: c })).toThrow()
    expect(getApproval(k.db, k.userId, big.id)!.confirmed_at).toBeNull()
  })
})

// ------------------------------------------------------------------------------------------------ R-3, the backup flags
describe('R-3: backup flags', () => {
  const withFlags = (auth: SoftAuthenticator, flags: number) => { (auth as unknown as { flags: () => number }).flags = () => flags; return auth }
  it('an assertion that says backed up (BS) without backup eligible (BE) is refused; one with both is accepted', () => {
    const k = makeKit()
    const ap1 = createApproval(k.db, k.userId, { purpose: 'fx-conversion', subject: 'fx:bs', document: '{"v":2,"f":"bs"}', requiresStepUp: false }, k.clock.now())
    const bad = withFlags(testPasskey(k.db, k.userId, k.clock.now(), { fresh: true }), 0x01 | 0x04 | 0x10)
    expect(() => approveWithPasskey(k.db, k.userId, ap1.id, k.clock.now(), { auth: bad })).toThrow(/backed up but not that it may be/)
    const ap2 = createApproval(k.db, k.userId, { purpose: 'fx-conversion', subject: 'fx:bebs', document: '{"v":2,"f":"bebs"}', requiresStepUp: false }, k.clock.now())
    const good = withFlags(testPasskey(k.db, k.userId, k.clock.now(), { fresh: true }), 0x01 | 0x04 | 0x08 | 0x10)
    approveWithPasskey(k.db, k.userId, ap2.id, k.clock.now(), { auth: good })
    expect(approvalProof(k.db, getApproval(k.db, k.userId, ap2.id) as never).ok).toBe(true)
  })
})

// ------------------------------------------------------------------------------------------------ 4. the person's side
describe('D-225, the cost to the person: told, and the way back', () => {
  function stoppedInstructions(k: Kit) {
    k.btc(6_600_000)
    const { a, b, codes } = twoPasskeys(k)
    const mk = (kind: 'invest' | 'exit') => {
      const params = kind === 'invest' ? { instrumentId: 'coindcx:BTCINR', amount: 100_000, schedule: { type: 'every', minutes: 2 } } : { instrumentId: 'coindcx:BTCINR', mode: 'below', price: '1000', sellBps: 10_000 }
      const d = saveDraft(k.ctx, k.userId, { kind, params, authority: { expiresAt: k.clock.now() + 30 * DAY, runMode: 'auto', maxPerRun: 100_000, maxPerMonth: 1_000_000 } })
      const req = requestProgramApproval(k.ctx, k.userId, d.programId, ['schedule-over-limit'])
      approveWithPasskey(k.db, k.userId, req.approvalId, k.clock.now(), { auth: a })
      activateProgram(k.ctx, k.userId, d.programId, req.approvalId)
      return d.programId
    }
    const invest = mk('invest')
    // something to protect first: a holding bought and settled (as the author's own test does)
    k.ownerAction({ userId: k.userId, origin: 'owner', kind: 'order', venue: 'paper-crypto', economicId: 'hold-btc', params: { instrumentId: 'coindcx:BTCINR', side: 'buy', type: 'market', amount: '1000000', maxSlippageBps: 100, purpose: 'manual' } as OrderParams })
    return settle(k, 3).then(() => ({ a, b, codes, invest, exit: mk('exit') }))
  }

  it('R3A-4 (restated 28 Nov after the fix): every "sign it again" item has its own key, and no two items on Home share one', async () => {
    const k = makeKit()
    const { b, a, codes } = await stoppedInstructions(k)
    await suspendPasskeyWithCode(k.db, sessionOf(k, b), a.id, codes[0], k.clock.now() + 1000)
    // the key Home renders each item with, read from the screen's source (one expression; this test fails if it is not found once)
    const src = readFileSync(join(import.meta.dirname, '../src/screens/Home.tsx'), 'utf8')
    const found = [...src.matchAll(/<article key=\{`([^`]+)`\} className=\{`need /g)].map((m) => m[1]!)
    expect(found, 'the need card key expression').toHaveLength(1)
    const keyOf = new Function('n', `return \`${found[0]}\``) as (n: Record<string, unknown>) => string
    const items = needsYou(k.db, k.userId, k.clock.now() + 2000) as Record<string, unknown>[]
    expect(items.filter((n) => n.type === 'sign-again').length).toBeGreaterThanOrEqual(2)
    const keys = items.map(keyOf)
    expect(new Set(keys).size, `keys: ${keys.join(', ')}`).toBe(keys.length)
  })

  it('FINDING R3A-5 (High for the person): "Sign it again" leads to a page that says it stopped and signs the same terms in one step', async () => {
    const k = makeKit()
    const { b, a, codes, exit } = await stoppedInstructions(k)
    await suspendPasskeyWithCode(k.db, sessionOf(k, b), a.id, codes[0], k.clock.now() + 1000)
    k.clock.advance(2000)
    expect(programAuthorityProof(k.db, k.userId, exit, 1).ok).toBe(false)
    // where Home's button goes (href /instructions/:id): what the page reads says nothing of it
    const detail = JSON.stringify(programDetail(k.db, k.userId, exit, k.clock.now()))
    let oneStep: string
    try { oneStep = requestProgramApproval(k.ctx, k.userId, exit).approvalId } catch (e) { oneStep = `refused: ${(e as Error).message}` }
    const page = readFileSync(join(import.meta.dirname, '../src/screens/Instructions.tsx'), 'utf8')
    expect({ pageSaysStopped: /since been (suspended|removed)|no longer counts/.test(detail), sameTermsInOneCall: oneStep.startsWith('apr_'), pageHasSignAgain: /Sign it again|sign it again/.test(page) },
      `the API answers "${oneStep}"; the page signs only a draft ("Review and sign", Instructions.tsx), so the way back is Change it, the composer, then sign`).toEqual({ pageSaysStopped: true, sameTermsInOneCall: true, pageHasSignAgain: true })
  })

  it('what a stopped instruction leaves behind while it waits to be signed again (measured; asserted only that it is not one notice per run)', async () => {
    const k = makeKit()
    const { b, a, codes, invest } = await stoppedInstructions(k)
    await suspendPasskeyWithCode(k.db, sessionOf(k, b), a.id, codes[0], k.clock.now() + 1000)
    const before = k.db.get<{ n: number }>('SELECT COUNT(*) n FROM notices WHERE user_id = ?', k.userId)!.n
    for (let i = 0; i < 30; i++) { k.clock.advance(60_000); k.btc(6_600_000); schedulerTick(k.ctx); runTick(k.ctx); await settle(k, 1); runTick(k.ctx) }
    const blocked = k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM actions WHERE program_id = ? AND state = 'blocked'`, invest)!.n
    const runs = k.db.get<{ n: number }>('SELECT COUNT(*) n FROM runs WHERE program_id = ?', invest)!.n
    const notices = k.db.get<{ n: number }>('SELECT COUNT(*) n FROM notices WHERE user_id = ?', k.userId)!.n - before
    console.log(`R3A measure: 30 minutes after the suspension, a two-minute instruction made ${runs} runs, ${blocked} blocked actions and ${notices} notices`)
    expect(notices).toBeLessThanOrEqual(Math.max(1, Math.ceil(runs / 2)))
  }, 120_000)
})

// ------------------------------------------------------------------------------------------------ R-4 on a release-12 store
describe('R-4 on the reviewer\'s own release-12 store (an instruction put in force by a password approval, release 12 code)', () => {
  const store = process.env.QED_R12_STORE3
  it.skipIf(!store || !existsSync(store))('it is named at the engine\'s start and on Home, with the reason and the one action; nothing else is', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qed-r3a-r12-'))
    try {
      const path = join(dir, 'qed.db'); copyFileSync(store!, path)
      const db = openDb(path)
      try {
        expectRelyingParty(db, { id: 'localhost', name: 'QED', origins: ['http://localhost:5175'] })
        expect(db.get<{ v: string }>(`SELECT value v FROM meta WHERE key = 'schema_version'`)!.v).toBe('11')
        const p = db.get<{ id: string; user_id: string; title: string }>(`SELECT id, user_id, title FROM programs WHERE state = 'active'`)!
        expect(unprovenAtStart(db)).toEqual([{ workspace: p.user_id, kind: 'instruction', id: p.id, title: p.title }])
        const home = needsYou(db, p.user_id, Date.parse('2026-11-28T06:00:00Z')).filter((n) => n.type === 'sign-again')
        expect(home).toEqual([expect.objectContaining({ id: p.id, detail: expect.stringMatching(/"password", and only a passkey approves/) })])
        expect(unprovenAuthority(db, p.user_id)[0]!.action).toMatch(/Sign it again with the passkey you use now/)
      } finally { db.close() }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

// ------------------------------------------------------------------------------------------------ D-223, the readiness rule
describe('D-223: approval-origins fails only when an engine has recorded a relying party that differs', () => {
  it('none recorded: not failed; the same in another order: agrees; another origin or id: differs', async () => {
    const { engineAgrees, recordEngineRelyingParty } = await import('./approval-proof.ts')
    const db = openDb(':memory:')
    const api = { id: 'localhost', name: 'QED', origins: ['http://localhost:5175', 'http://127.0.0.1:5175'] }
    expect(engineAgrees(db, api).agrees).toBeNull()
    expectRelyingParty(db, { ...api, origins: [...api.origins].reverse() }); recordEngineRelyingParty(db)
    expect(engineAgrees(db, api).agrees).toBe(true)
    expect(engineAgrees(db, { ...api, origins: ['http://localhost:5175'] }).agrees).toBe(false)
    expect(engineAgrees(db, { ...api, id: '127.0.0.1' }).agrees).toBe(false)
    // the name is not part of the comparison (it is not checked in an assertion)
    expect(engineAgrees(db, { ...api, name: 'Other' }).agrees).toBe(true)
  })
})
