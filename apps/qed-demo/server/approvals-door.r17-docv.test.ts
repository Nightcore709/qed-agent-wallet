/**
 * R17 DOCV review M1, M2, m3, m4: the signing path, the size fallbacks, the lists of open requests, the policy's reads and the
 * mandate's "terms to sign again" all go through the one door (server/document-versions.ts). A request this build cannot read is
 * never created, signed, confirmed, renewed or sized, and it is served with no document at all.
 *
 *   npx vitest run server/approvals-door.r17-docv.test.ts --maxWorkers=2
 */
import { describe, expect, it } from 'vitest'
import { confirmApproval, createApproval, getApproval, openApprovals, passwordFreeApproved, renewApproval, signApproval, sizeOfApproval, unreadableApproval } from './approvals.ts'
import { type AppError } from './core.ts'
import { commerceState } from './commerce.ts'
import { createAction, getAction, stepAllActions } from './execute.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { type Kit, makeKit } from './testkit.ts'
import { format3, named, sha, stored, UNKNOWN_VERSIONS } from './document-versions.r17-docv.fixtures.ts'
import { istInstant } from './core.ts'
import type { OrderParams } from './types.ts'

const caught = (fn: () => unknown): AppError => { try { fn() } catch (e) { return e as AppError }; throw new Error('expected a refusal') }
const actionDoc = (extra: Record<string, unknown>) => ({ economicId: 'e1', action: { kind: 'payment', venue: 'paper-rail', params: { payeeHandle: 'x@upi', payeeName: 'X', amount: '100', purpose: 'spend' } }, sizePaise: 100, ...extra })
const signer = (k: Kit) => ({ personId: k.userId, role: 'owner' as const, credentialId: 'c', evidence: {}, sessionHash: 's' })

describe('M2: an unknown purpose is not created, signed, confirmed or renewed', () => {
  it('createApproval refuses it, by name', () => {
    const k = makeKit()
    expect(caught(() => createApproval(k.db, k.userId, { purpose: 'fx', subject: 'fx:x', document: '{"v":2}' }, k.clock.now())).message).toContain('"fx"')
  })
  it('the other doors refuse a row of an unknown purpose written into the table', () => {
    const k = makeKit(); const row = stored(k, 'fx', { v: 2 })
    for (const fn of [() => signApproval(k.db, k.userId, row.id, signer(k), row.doc_hash, k.clock.now()), () => confirmApproval(k.db, k.userId, row.id, { method: 'passkey', docHash: row.doc_hash }, k.clock.now()), () => renewApproval(k.db, k.userId, row.id, k.clock.now())]) {
      const e = caught(fn)
      expect(e.code).toBe('document_version_unknown')
      expect(e.message).toContain('"fx"')
    }
  })
})

describe('M1: createApproval, signApproval, confirmApproval, renewApproval and the open list refuse an unknown version FIRST', () => {
  for (const [label, v] of UNKNOWN_VERSIONS) {
    it(`version ${label}`, () => {
      const k = makeKit()
      // never created
      expect(caught(() => createApproval(k.db, k.userId, { purpose: 'action', subject: 'action:c', document: JSON.stringify(actionDoc({ v })) }, k.clock.now())).code).toBe('document_version_unknown')
      // a row a database writer left: refused at every door, by name, before the state of the request is looked at
      const row = stored(k, 'action', actionDoc({ v }), { subject: 'action:e1' })
      for (const [door, fn] of [
        ['sign', () => signApproval(k.db, k.userId, row.id, signer(k), row.doc_hash, k.clock.now())],
        ['confirm', () => confirmApproval(k.db, k.userId, row.id, { method: 'passkey', docHash: row.doc_hash }, k.clock.now())],
        ['renew', () => renewApproval(k.db, k.userId, row.id, k.clock.now())],
      ] as const) {
        const e = caught(fn)
        expect([door, e.code], door).toEqual([door, 'document_version_unknown'])
        expect(e.message).toContain(named(v))
      }
      expect(Number(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM approval_signatures')!.n)).toBe(0)
      expect(getApproval(k.db, k.userId, row.id)!.confirmed_at).toBeNull()
    })
  }
  it('a format 3 shape is refused at sign, confirm and renew, even when it is already expired or withdrawn (the version is read first)', () => {
    const k = makeKit(); const row = stored(k, 'action', format3({ ...actionDoc({}), v: 2, currency: 'INR' }), { subject: 'action:e1' })
    k.db.run('UPDATE approvals SET cancelled_at = ? WHERE id = ?', k.clock.now(), row.id)
    for (const fn of [() => signApproval(k.db, k.userId, row.id, signer(k), row.doc_hash, k.clock.now()), () => confirmApproval(k.db, k.userId, row.id, { method: 'passkey', docHash: row.doc_hash }, k.clock.now()), () => renewApproval(k.db, k.userId, row.id, k.clock.now())]) expect(caught(fn).code).toBe('document_version_unknown')
  })
  it('integrity first: a tampered row reports corruption at sign, confirm and renew (500), not an unknown version', () => {
    const k = makeKit(); const row = createApproval(k.db, k.userId, { purpose: 'action', subject: 'action:e1', document: JSON.stringify(actionDoc({ v: 2, currency: 'INR' })) }, k.clock.now())
    k.db.run('UPDATE approvals SET document = ? WHERE id = ?', JSON.stringify(actionDoc({ v: 3 })), row.id)
    for (const fn of [() => signApproval(k.db, k.userId, row.id, signer(k), row.doc_hash, k.clock.now()), () => confirmApproval(k.db, k.userId, row.id, { method: 'passkey', docHash: row.doc_hash }, k.clock.now()), () => renewApproval(k.db, k.userId, row.id, k.clock.now())]) {
      const e = caught(fn)
      expect([e.status, e.code]).toEqual([500, 'approval_corrupt'])
    }
  })
  it('GOLDEN: a readable request still signs, confirms and renews as before', () => {
    const k = makeKit(); const row = createApproval(k.db, k.userId, { purpose: 'action', subject: 'action:e1', document: JSON.stringify(actionDoc({ v: 2, currency: 'INR' })), requiresStepUp: false }, k.clock.now())
    expect(renewApproval(k.db, k.userId, row.id, k.clock.now() + 1000).id).not.toBe(row.id)
    const again = stored(k, 'action', actionDoc({ v: 1, economicId: 'e2' }), { subject: 'action:e2', sign: true })
    expect(again.confirmed_at).not.toBeNull()
  })
})

describe('M1: the size fallbacks take the whole row', () => {
  it('sizeOfApproval reads the stated size through the door, and throws by name for a row it cannot read', () => {
    expect(sizeOfApproval({ purpose: 'action', document: JSON.stringify(actionDoc({ v: 2 })), size_paise: null })).toBe(100)
    expect(sizeOfApproval({ purpose: 'action', document: JSON.stringify(actionDoc({ v: 3 })), size_paise: 7 })).toBe(7) // a recorded size needs no document
    expect(caught(() => sizeOfApproval({ purpose: 'action', document: JSON.stringify(actionDoc({ v: 3 })), size_paise: null })).message).toContain('version 3')
    expect(caught(() => sizeOfApproval({ purpose: 'fx', document: JSON.stringify(actionDoc({ v: 2 })), size_paise: null })).message).toContain('"fx"')
  })
  it('a missing size is no longer "no limit" for a document that cannot be read: password-free approval counts it as unlimited', () => {
    const k = makeKit()
    const row = stored(k, 'action', actionDoc({ v: 3 }), { subject: 'action:e1', sign: true })
    k.db.run(`UPDATE approvals SET method = 'session', confirmed_at = ? WHERE id = ?`, k.clock.now(), row.id)
    expect(passwordFreeApproved(k.db, k.userId, k.clock.now() + 1)).toBe(Infinity)
    const ok = stored(k, 'action', actionDoc({ v: 2, economicId: 'e9', sizePaise: 500 }), { subject: 'action:e9', sign: true })
    k.db.run(`UPDATE approvals SET method = 'session', confirmed_at = ? WHERE id = ?`, k.clock.now(), ok.id)
    k.db.run(`UPDATE approvals SET cancelled_at = ? WHERE id = ?`, k.clock.now(), row.id)
    expect(passwordFreeApproved(k.db, k.userId, k.clock.now() + 1)).toBe(500)
  })
})

describe('M1: a request this build cannot read is served as unreadable, with no document field', () => {
  it('unreadableApproval: null for a readable row; for others only its id, its timing, the reason and canSign false', () => {
    const k = makeKit()
    expect(unreadableApproval(stored(k, 'action', actionDoc({ v: 2, currency: 'INR' })))).toBeNull()
    for (const row of [stored(k, 'action', actionDoc({ v: 3 }), { subject: 'action:a' }), stored(k, 'fx', { v: 2 })]) {
      const u = unreadableApproval(row)!
      expect(u.unreadable).toBe(true)
      expect(Object.keys(u).sort()).toEqual(['cancelledAt', 'canSign', 'confirmedAt', 'consumedAt', 'createdAt', 'expiresAt', 'id', 'reason', 'subject', 'unreadable', 'why'].sort())
      expect(u.canSign).toBe(false)
      expect(u.subject).toBe('A request this version of QED cannot read') // one fixed sentence, never the row's own subject (review: no reader that falls back to it can crash)
      expect(String(u.reason)).toContain('It cannot be signed or run here.')
      expect(JSON.stringify(u)).not.toContain('economicId')
    }
  })
  it('a tampered row is unreadable too (integrity), by its hash', () => {
    const k = makeKit(); const row = createApproval(k.db, k.userId, { purpose: 'action', subject: 'action:t', document: JSON.stringify(actionDoc({ v: 2, currency: 'INR' })) }, k.clock.now())
    k.db.run('UPDATE approvals SET document = ? WHERE id = ?', JSON.stringify(actionDoc({ v: 2, currency: 'USD' })), row.id)
    expect(unreadableApproval(getApproval(k.db, k.userId, row.id)!)!.reason).toBe('The stored document does not match its hash. Nothing was done.')
  })
  it('openApprovals lists it with no document and no hash, beside readable ones, which are unchanged', () => {
    const k = makeKit()
    const good = stored(k, 'action', actionDoc({ v: 2, currency: 'INR' }), { subject: 'action:g' })
    const bad = stored(k, 'action', actionDoc({ v: 3, economicId: 'e3' }), { subject: 'action:b' })
    k.db.run('UPDATE approvals SET required_signers = 2 WHERE id IN (?, ?)', good.id, bad.id)
    const list = openApprovals(k.db, k.userId, k.userId, 'owner', k.clock.now())
    const g = list.find((x) => x.id === good.id)!, b = list.find((x) => x.id === bad.id)!
    expect(g).toMatchObject({ purpose: 'action', docHash: good.doc_hash, canSign: true })
    expect(typeof g.document).toBe('string')
    expect(b.unreadable).toBe(true)
    expect('document' in b || 'docHash' in b || 'purpose' in b).toBe(false)
    expect(b.subject).toBe('A request this version of QED cannot read')
  })
})

describe('m4: "the same terms to sign again" are offered only from a document this build reads', () => {
  function mandateInForce(k: Kit, v: number) {
    const doc = { v, kind: 'commerce-mandate', economicId: 'cmd_t', terms: { perPurchase: 5000, perMonth: 9000, services: ['sim-alpha'], days: 30 } }
    const a = stored(k, 'commerce-mandate', { ...doc, v: 1 }, { subject: 'commerce-mandate:cmd_t', sign: true })
    k.db.run(`INSERT INTO commerce_mandates (id, user_id, version, per_purchase, per_month, services_json, expires_at, approval_id, doc_hash, state, created_at) VALUES ('cmn_t', ?, 1, 5000, 9000, '["sim-alpha"]', ?, ?, ?, 'active', ?)`, k.userId, k.clock.now() + 30 * 86_400_000, a.id, a.doc_hash, k.clock.now())
    if (v !== 1) { const t = JSON.stringify(doc); k.db.run('UPDATE approvals SET document = ?, doc_hash = ? WHERE id = ?', t, sha(t), a.id); k.db.run(`UPDATE commerce_mandates SET doc_hash = ? WHERE id = 'cmn_t'`, sha(t)) }
    k.db.run(`UPDATE approvals SET method = 'session' WHERE id = ?`, a.id) // its signature no longer counts: the proof fails
  }
  it('version 1: the proof fails (a session, not a passkey) and the same terms are offered to sign again, as before', () => {
    const k = makeKit(); mandateInForce(k, 1)
    const st = commerceState(k.ctx, k.userId)
    expect(st.stopped).not.toBeNull()
    expect(st.stopped!.terms).toMatchObject({ perPurchase: 5000, perMonth: 9000 })
  })
  it('version 3: no terms are offered, and the reason names the version', () => {
    const k = makeKit(); mandateInForce(k, 3)
    const st = commerceState(k.ctx, k.userId)
    expect(st.stopped!.terms).toBeNull()
    expect(st.stopped!.reason).toContain('version 3')
  })
})

describe('m3: the policy believes an owner\'s acknowledgement only from a document it reads', () => {
  const IST = istInstant('2026-11-18', '10:30')
  const BILL = 'gsec:TB91'
  const resting = async (rewrite: boolean) => {
    const k = makeKit({ start: IST, profile: { spending: 0 } })
    const px = (bid: string, ask: string): void => { for (const [type, price] of [['bid', bid], ['ask', ask]] as const) k.market.update({ instrumentId: BILL, type, price, sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now() } as never) }
    px('98.50', '98.60')
    const params = { side: 'buy', purpose: 'manual', instrumentId: BILL, type: 'limit', amount: '70000000', limitPrice: '98.00', validity: { kind: 'gtc' } } as unknown as OrderParams
    const venue = k.inst(BILL).venue
    const document = JSON.stringify({ v: 1, economicId: 'ack-g', action: { kind: 'order', venue, params }, acknowledged: { belowFloor: true, intoReserve: true } })
    const a = createAction(k.ctx, { userId: k.userId, origin: 'owner', kind: 'order', venue, economicId: 'ack-g', params, approvalId: k.approveOwner('action:ack-g', document) })
    const pass = async () => { await stepAllActions(k.ctx); await k.venues.exchange!.tick(); await k.venues.debt!.tick(); await k.venues.funds.tick() }
    await pass()
    if (rewrite) { const ap = k.db.get<{ id: string }>(`SELECT id FROM approvals WHERE subject = 'action:ack-g'`)!; const t = JSON.stringify({ ...JSON.parse(document), v: 3 }); k.db.run('UPDATE approvals SET document = ?, doc_hash = ? WHERE id = ?', t, sha(t), ap.id) }
    for (let i = 0; i < 20; i++) { px('97.90', '98.00'); await pass() }
    return { fills: Number(k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.client_ref = 'ack-g'`)!.n), state: getAction(k.db, a.id)!.state }
  }
  it('GOLDEN: with a readable document the acknowledgement fills past the gate (as in floor-d243)', async () => { expect((await resting(false)).fills).toBeGreaterThan(0) }, 120_000)
  it('once its signed document is of a version this build cannot read, the order fills nothing', async () => { expect((await resting(true)).fills).toBe(0) }, 120_000)
})

describe('item 3: a refused create leaves the earlier request for the same subject open', () => {
  it('an unknown version or purpose is refused before the earlier open request is withdrawn', () => {
    const k = makeKit()
    const first = createApproval(k.db, k.userId, { purpose: 'action', subject: 'action:same', document: JSON.stringify(actionDoc({ v: 2, currency: 'INR' })) }, k.clock.now())
    expect(caught(() => createApproval(k.db, k.userId, { purpose: 'action', subject: 'action:same', document: JSON.stringify(actionDoc({ v: 3 })) }, k.clock.now() + 1)).code).toBe('document_version_unknown')
    expect(caught(() => createApproval(k.db, k.userId, { purpose: 'fx', subject: 'action:same', document: '{"v":2}' }, k.clock.now() + 1)).code).toBe('document_version_unknown')
    expect(getApproval(k.db, k.userId, first.id)!.cancelled_at).toBeNull()
    // GOLDEN: a readable replacement still withdraws it
    createApproval(k.db, k.userId, { purpose: 'action', subject: 'action:same', document: JSON.stringify(actionDoc({ v: 2, currency: 'INR', sizePaise: 5 })) }, k.clock.now() + 2)
    expect(getApproval(k.db, k.userId, first.id)!.cancelled_at).not.toBeNull()
  })
})

describe('item 6: the test kit\'s default approval document is a valid document of a real purpose', () => {
  it('approveOwner(subject) with no document makes a readable, signed action approval', () => {
    const k = makeKit()
    const id = k.approveOwner('action:default-doc')
    const row = getApproval(k.db, k.userId, id)!
    expect(unreadableApproval(row)).toBeNull()
    expect(row.confirmed_at).not.toBeNull()
    expect(JSON.parse(row.document)).toMatchObject({ v: 1, economicId: 'default-doc' })
  })
})
