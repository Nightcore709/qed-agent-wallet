/**
 * R17 faults lane, DF-1: a new passkey's 24-hour approval limit is a RUPEE figure (NEW_PASSKEY_LIMIT_PAISE, 10,000.00). It is
 * converted to the household's home currency as the sibling thresholds are (thresholdIn), at every place it is read: the
 * refusal when a passkey signs (passkeys.ts), the proof of a confirmed approval (approval-proof.ts, by the WORKSPACE's home
 * currency, not the signer's), what the Security screen is sent, and the words of both. A rupee household reads what it did.
 */
import { describe, expect, it } from 'vitest'
import { createApproval, signApproval } from './approvals.ts'
import { approvalProof } from './approval-proof.ts'
import { sessionFor } from './auth.ts'
import { j, openDb } from './core.ts'
import { DEFAULT_OPENING, getProfile, openHousehold, saveProfile } from './household.ts'
import { noneRecorded, useRecordedReferences } from './fx-rates.ts'
import { suspendPasskey } from './passkeys.ts'
import { confirmApproval } from './approvals.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { signatureProblem } from './approval-proof.ts'
import { seedRegistry } from './registry.ts'
import { beginAddPasskey, beginLogin, beginReauth, beginSignup, COOL_OFF_MS, finishAddPasskey, finishLogin, finishReauth, finishSignup, NEW_PASSKEY_LIMIT_PAISE, type RelyingParty, securityView, approvalChallenge } from './passkeys.ts'
import { sha256hex } from './receipts.ts'
import { SoftAuthenticator } from './softauthn.ts'
import { makeKit } from './testkit.ts'
import { approvalEvidence, testPasskey, testSigners } from './test-passkey.ts'
import type { Currency } from '../shared/currency.ts'

const RP: RelyingParty = { id: 'localhost', name: 'QED', origins: ['http://localhost:5175'] }
const META = { ip: '127.0.0.1', ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) test' }
const T0 = Date.UTC(2026, 10, 20, 10, 0)
type DB = ReturnType<typeof openDb>
const HOMES: Currency[] = ['USD', 'GBP', 'HKD']
// fixed figures, not thresholdIn's own output: USD 100.00, GBP 81.00, HKD 830.00, INR 10,000.00 in minor units. R17 EXCHANGE: the
// protective table's row (ADR-5 A5); the Hong Kong dollar takes its band's tighter edge, 7.75 per US dollar (A3), so 830.00, not 840.00
const LIMIT: Record<string, number> = { USD: 10_000, GBP: 8_100, HKD: 83_000, INR: 1_000_000 }

async function account(db: DB, home: Currency) {
  seedRegistry(db, { presentation: true })
  const laptop = new SoftAuthenticator({ origin: RP.origins[0]! })
  const b = await beginSignup(db, RP, { handle: 'asha', displayName: 'Asha' }, META.ip, T0)
  const r = await finishSignup(db, RP, { challengeId: b.challengeId, response: laptop.create(b.options as never) }, META, T0)
  openHousehold(db, r.personId, DEFAULT_OPENING, home === 'INR' ? {} : { homeCurrency: home }, T0)
  return { personId: r.personId, token: r.session.token }
}
async function phoneOf(db: DB, token: string) {
  const phone = new SoftAuthenticator({ origin: RP.origins[0]! })
  const s = sessionFor(db, token, T0 + 1000)!
  const add = await beginAddPasskey(db, RP, s, T0 + 1000)
  await finishAddPasskey(db, RP, s, { challengeId: add.challengeId, response: phone.create(add.options as never), passkeyName: 'Phone' }, META.ua, T0 + 1000)
  const b = await beginLogin(db, RP, T0 + 2000)
  const tok = (await finishLogin(db, RP, { challengeId: b.challengeId, response: phone.get(b.options as never) }, META, T0 + 2000)).token
  return { phone, tok }
}
async function sign(db: DB, personId: string, phone: SoftAuthenticator, tok: string, sizePaise: number, now: number) {
  const document = JSON.stringify({ v: 1, kind: 'payment', sizePaise, what: `pay ${sizePaise}` })
  const a = createApproval(db, personId, { purpose: 'action', subject: `action:test-${sizePaise}-${now}`, document }, now)
  const s = sessionFor(db, tok, now)!
  const b = await beginReauth(db, RP, personId, 'approval', approvalChallenge(a.id, a.doc_hash), { approvalId: a.id, docHash: a.doc_hash }, now)
  const response = phone.get(b.options as never) as { response: { authenticatorData: string; clientDataJSON: string; signature: string } }
  const v = await finishReauth(db, RP, s, 'approval', { challengeId: b.challengeId, response }, now)
  const evidence = { credentialId: v.credential.id, challenge: v.challenge, authenticatorData: response.response.authenticatorData, clientDataJSON: response.response.clientDataJSON, signature: response.response.signature }
  return signApproval(db, personId, a.id, { personId, role: 'owner', credentialId: v.credential.id, evidence, sessionHash: s.sessionHash }, sha256hex(document), now)
}

describe('DF-1: the new passkey limit follows the household\'s home currency', () => {
  for (const home of HOMES) {
    it(`${home}: a new passkey signs up to the converted limit and no more, in its first 24 hours`, async () => {
      const limit = LIMIT[home]!
      expect(limit).toBeLessThan(NEW_PASSKEY_LIMIT_PAISE) // the converted limit is the smaller figure for these currencies
      const db = openDb(':memory:')
      const { personId, token } = await account(db, home)
      const { phone, tok } = await phoneOf(db, token)
      expect((await sign(db, personId, phone, tok, limit, T0 + 3000)).complete).toBe(true)
      const refused = await sign(db, personId, phone, tok, limit + 1, T0 + 4000).catch((e: unknown) => e as { status: number; code: string; message: string })
      expect(refused).toMatchObject({ status: 409, code: 'passkey_cooling_off' })
      expect((refused as { message: string }).message).not.toContain('₹')
      // and once its cool-off is over it signs any size
      const after = T0 + 1000 + COOL_OFF_MS + 1
      const b = await beginLogin(db, RP, after)
      const later = (await finishLogin(db, RP, { challengeId: b.challengeId, response: phone.get(b.options as never) }, META, after)).token
      expect((await sign(db, personId, phone, later, limit * 50, after + 1)).complete).toBe(true)
    })
    it(`${home}: the Security screen is sent the converted limit and its words`, async () => {
      const db = openDb(':memory:')
      const { token } = await account(db, home)
      await phoneOf(db, token)
      const view = securityView(db, sessionFor(db, token, T0 + 5000)!, T0 + 5000) as { delays: { newPasskeyLimitPaise: number; newPasskeyLimitText: string } }
      expect(view.delays.newPasskeyLimitPaise).toBe(LIMIT[home])
      expect(view.delays.newPasskeyLimitText).not.toContain('₹')
    })
    it(`${home} workspace: a member of another currency signs by the workspace's limit, and the proof holds the recorded one`, () => {
      const k = makeKit({ profile: { homeCurrency: home } })
      const m = newMember(k) // a member whose own household is in rupees
      expect(() => signAs(k, LIMIT[home]! + 1, m)).toThrow(expect.objectContaining({ code: 'passkey_cooling_off' }))
      const id = signAs(k, LIMIT[home]!, m)
      expect(proofOf(k, id).ok).toBe(true)
    })
  }

  it('a rupee household is unchanged: the limit is 10,000 rupees and the screen is sent it as before', async () => {
    expect(LIMIT.INR).toBe(NEW_PASSKEY_LIMIT_PAISE)
    const db = openDb(':memory:')
    const { personId, token } = await account(db, 'INR')
    const { phone, tok } = await phoneOf(db, token)
    expect((await sign(db, personId, phone, tok, 1_000_000, T0 + 3000)).complete).toBe(true)
    await expect(sign(db, personId, phone, tok, 1_000_001, T0 + 4000)).rejects.toMatchObject({ status: 409, code: 'passkey_cooling_off', message: expect.stringContaining('₹10,000') })
    const view = securityView(db, sessionFor(db, token, T0 + 5000)!, T0 + 5000) as { delays: { newPasskeyLimitPaise: number; newPasskeyLimitText: string } }
    expect(view.delays).toMatchObject({ newPasskeyLimitPaise: 1_000_000, newPasskeyLimitText: '₹10,000' })
  })
})

// ---------------------------------------------------------------------------------------------- R17 review M1, M2, M3

const aMonth = 30 * 86_400_000
/** A member of the workspace with a passkey added an hour ago (so in its cool-off), whose OWN household is in `own` (rupees when none). */
function newMember(k: ReturnType<typeof makeKit>, own?: Currency) {
  const member = testSigners(k.db, k.userId, 1, k.clock.now())[0]!
  if (own) openHousehold(k.db, member, DEFAULT_OPENING, { homeCurrency: own }, k.clock.now() - aMonth)
  const fresh = testPasskey(k.db, member, k.clock.now(), { fresh: true, addedAt: k.clock.now() - 3_600_000 })
  k.db.run('UPDATE webauthn_credentials SET cool_off_until = ? WHERE id = ?', k.clock.now() + 82_800_000, fresh.id)
  return { member, fresh }
}
const askSize = (k: ReturnType<typeof makeKit>, n: number, tag: string) => createApproval(k.db, k.userId, { purpose: 'action', subject: `action:${tag}${n}`, document: JSON.stringify({ v: 1, sizePaise: n, what: 'x' }) }, k.clock.now())
const signAs = (k: ReturnType<typeof makeKit>, n: number, m: ReturnType<typeof newMember>) => {
  const a = askSize(k, n, 'm')
  approveWithPasskey(k.db, k.userId, a.id, k.clock.now(), { personId: m.member, role: 'approver', auth: m.fresh })
  return a.id
}
const proofOf = (k: ReturnType<typeof makeKit>, id: string) => approvalProof(k.db, k.db.get<Parameters<typeof approvalProof>[1]>('SELECT * FROM approvals WHERE id = ?', id)!)

describe('M3 (a): the WORKSPACE\'s currency decides, not the signer\'s own household', () => {
  it('a member whose own household is in rupees signs in an HKD workspace: HKD 830.00 is the limit', () => {
    const k = makeKit({ profile: { homeCurrency: 'HKD' } }); const m = newMember(k)
    expect(() => signAs(k, 83_000, m)).not.toThrow()
    expect(() => signAs(k, 83_001, m)).toThrow(expect.objectContaining({ code: 'passkey_cooling_off' }))
  })
  it('a member whose own household is in HKD signs in a rupee workspace: the limit is the rupees\' 10,000.00', () => {
    const k = makeKit(); const m = newMember(k, 'HKD')
    expect(() => signAs(k, 1_000_000, m)).not.toThrow()
    expect(() => signAs(k, 1_000_001, m)).toThrow(expect.objectContaining({ code: 'passkey_cooling_off' }))
  })
})

describe('M1: the proof does not re-judge the past', () => {
  it('a signature made before this change (no recorded limit) is judged by the rule then: 1,000,000 minor units', () => {
    const k = makeKit({ profile: { homeCurrency: 'HKD' } }); const m = newMember(k)
    const a = askSize(k, 500_000, 'old')
    const ev = approvalEvidence(k.db, a, m.fresh) // as stored before: no newPasskeyLimit in it
    k.db.run(`UPDATE approvals SET confirmed_at = ?, method = 'passkey', evidence_json = ? WHERE id = ?`, k.clock.now(), j(ev), a.id)
    k.db.run('INSERT INTO approval_signatures (approval_id, person_id, credential_id, evidence_json, signed_at) VALUES (?, ?, ?, ?, ?)', a.id, m.member, m.fresh.id, j(ev), k.clock.now())
    expect(proofOf(k, a.id).ok).toBe(true)
  })
  it('a signature made after it records the limit applied, and is judged by it even if the recorded rate changes afterwards', () => {
    const k = makeKit({ profile: { homeCurrency: 'HKD' } }); const m = newMember(k)
    const id = signAs(k, 83_000, m)
    const rec = JSON.parse(k.db.get<{ e: string }>('SELECT evidence_json e FROM approval_signatures WHERE approval_id = ?', id)!.e)
    expect(rec.newPasskeyLimit).toEqual({ paise: 83_000, currency: 'HKD', rule: 'protective-table-1' })
    expect(proofOf(k, id).ok).toBe(true)
    const restore = useRecordedReferences({ HKD: noneRecorded('HKD') })
    try { expect(proofOf(k, id).ok).toBe(true) } finally { restore() }
  })
  it('a recorded limit is never trusted above the rupee rule\'s: a writer who records a larger one gains nothing over the old rule', () => {
    const k = makeKit({ profile: { homeCurrency: 'HKD' } }); const m = newMember(k)
    const a = askSize(k, 2_000_000, 'forged')
    const ev = { ...approvalEvidence(k.db, a, m.fresh), newPasskeyLimit: { paise: 9_999_999_999, currency: 'HKD', rule: 'r17-1' } }
    k.db.run(`UPDATE approvals SET confirmed_at = ?, method = 'passkey', evidence_json = ? WHERE id = ?`, k.clock.now(), j(ev), a.id)
    k.db.run('INSERT INTO approval_signatures (approval_id, person_id, credential_id, evidence_json, signed_at) VALUES (?, ?, ?, ?, ?)', a.id, m.member, m.fresh.id, j(ev), k.clock.now())
    expect(proofOf(k, a.id).ok).toBe(false)
  })
  it('a household cannot change its home currency after set-up, below the routes too', () => {
    const k = makeKit({ profile: { homeCurrency: 'HKD' } })
    const fields = (fn: () => unknown): Record<string, string> => { try { fn() } catch (e) { return (e as { fields?: Record<string, string> }).fields ?? {} } return {} }
    expect(fields(() => saveProfile(k.db, k.userId, { homeCurrency: 'USD' })).homeCurrency).toMatch(/cannot be changed/)
    expect(fields(() => saveProfile(k.db, k.userId, { homeCurrency: 'INR' })).homeCurrency).toMatch(/cannot be changed/)
    expect(() => saveProfile(k.db, k.userId, { homeCurrency: 'HKD', income: 1 })).not.toThrow()
    expect(getProfile(k.db, k.userId).homeCurrency).toBe('HKD')
    const r = makeKit()
    expect(fields(() => saveProfile(r.db, r.userId, { homeCurrency: 'USD' })).homeCurrency).toMatch(/cannot be changed/)
  })
})

describe('M2: a protective act never throws because a reference rate is missing', () => {
  it('with the HKD reference removed: a passkey is added and suspended, Security loads, a passkey confirms, a new passkey approves no sized request', async () => {
    const db = openDb(':memory:')
    const { personId, token } = await account(db, 'HKD')
    const restore = useRecordedReferences({ HKD: noneRecorded('HKD') })
    try {
      // adding a passkey tells the person (a sensitive event whose words carry the limit)
      const { phone, tok } = await phoneOf(db, token)
      const view = securityView(db, sessionFor(db, token, T0 + 5000)!, T0 + 5000) as { delays: { newPasskeyLimitPaise: number; newPasskeyLimitText: string } }
      expect(view.delays.newPasskeyLimitPaise).toBe(0)
      expect(view.delays.newPasskeyLimitText).toMatch(/no reference rate is recorded/)
      // closed safe: the new passkey approves nothing that has a stated size
      await expect(sign(db, personId, phone, tok, 1, T0 + 6000)).rejects.toMatchObject({ status: 409, code: 'passkey_cooling_off' })
      // a passkey's confirmation of an approval works
      const doc = JSON.stringify({ v: 2, kind: 'action', sizePaise: 5, what: 'x' })
      const a = createApproval(db, personId, { purpose: 'action', subject: 'action:p', document: doc, requiresStepUp: false }, T0 + 7000)
      expect(() => confirmApproval(db, personId, a.id, { method: 'passkey', docHash: sha256hex(doc) }, T0 + 7000)).not.toThrow()
      // suspending a passkey still works
      const owner = sessionFor(db, token, T0 + 8000)!
      expect(() => suspendPasskey(db, { ...owner, stepUpFresh: true, credentialId: null }, phone.id, T0 + 8000, db.get<{ id: string }>('SELECT id FROM recovery_codes WHERE person_id = ? AND used_at IS NULL AND replaced_at IS NULL LIMIT 1', personId)?.id)).not.toThrow()
    } finally { restore() }
  })
})
