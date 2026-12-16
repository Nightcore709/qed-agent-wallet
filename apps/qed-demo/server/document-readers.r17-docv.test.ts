/**
 * R17 DOCV (ADR-5 amendment A1, first part): EVERY reader of a signed document reads its version through the one closed list
 * (server/document-versions.ts). At each reader below, versions 4, 0, -1, "2", 2.5, null, true, [2] and {} are refused by name (R17
 * EXCHANGE: 3 is format 3 now, held in document-format3.r17-exchange.test.ts), a document that says it is format 3 and is not one is refused, and format 1 and format 2 documents are read exactly as before (the goldens
 * are what the existing tests assert and the words the readers have always used).
 *
 *   npx vitest run server/document-readers.r17-docv.test.ts --maxWorkers=2
 */
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { actionMatchesDocument, approvalProof, mandateAuthorityProof, programAuthorityProof } from './approval-proof.ts'
import { createApproval, getApproval, signApproval } from './approvals.ts'
import { payAbroad } from './abroad.ts'
import { type AppError } from './core.ts'
import { closeReplacedChain } from './chain-books.ts'
import { activateMandate } from './commerce.ts'
import { approvalDocumentFamily, DOCUMENT_FAMILIES, documentVersionProblem, type FamilyName } from './document-versions.ts'
import { format3, named, sha, stored, UNKNOWN_VERSIONS } from './document-versions.r17-docv.fixtures.ts'
import { approvedQuote } from './fx.ts'
import { releaseSetAside } from './goals.ts'
import { DEFAULT_OPENING, openHousehold } from './household.ts'
import { balance } from './ledger.ts'
import { agreeCycle, answerClaim, preparePayment, proposeClaim, proposeCycle, settleIfReady } from './netting.ts'
import { previewAction, submitApprovedAction } from './owner.ts'
import { railExecute, railSignBegin, saveVault } from './rail.ts'
import { activateProgram, requestProgramApproval, saveDraft } from './programs.ts'
import { runTick, schedulerTick } from './runner.ts'
import { approveWithPasskey, passkeySignature } from './test-passkey.ts'
import { makeKit, settle, T0 } from './testkit.ts'
import { addMember, createBusiness, type Role } from './workspaces.ts'
import type { PaymentParams } from './types.ts'

const DAY = 86_400_000
type Kit = ReturnType<typeof makeKit>
const caught = (fn: () => unknown): AppError => { try { fn() } catch (e) { return e as AppError }; throw new Error('expected a refusal') }
const caughtAsync = async (fn: () => Promise<unknown>): Promise<AppError> => { try { await fn() } catch (e) { return e as AppError }; throw new Error('expected a refusal') }
const refusedByNoVersion = (e: AppError): void => { expect(e.code).toBe('document_version_unknown'); expect(e.message).toMatch(/states no version/) }
const refusedByName = (e: AppError, family: FamilyName, v: unknown): void => {
  expect(e.code).toBe('document_version_unknown')
  expect(e.message).toContain(family)
  expect(e.message).toContain(named(v))
}
const payParams: PaymentParams = { payeeHandle: 'landlord@upi', payeeName: 'Landlord', amount: '100000', purpose: 'spend' }
/** A complete format 3 of a family as this build writes one, in a paper store for a rupee household (R17 EXCHANGE, server/document-format3.ts). */
const complete3 = (f: FamilyName): Record<string, unknown> => ({
  v: 3, kind: f, economicId: 'x', moneyMode: 'paper', protective: { table: 1, currency: 'INR', newPasskeyLimit: '1000000', stepUp: '1000000', passwordFreeDay: '1000000' },
  ...(f === 'instruction' ? { authority: { maxPerRun: 1, maxPerDay: null, maxPerMonth: 1, expiresAt: 1, runMode: 'approve', noticeSec: 0, maxSlippageBps: 100, maxRuns: null, authorityVersion: 2, currency: 'INR', worstRate: null } } : {}),
})
const actionDoc = (extra: Record<string, unknown>) => ({ economicId: 'e1', action: { kind: 'payment', venue: 'paper-rail', params: payParams }, sizePaise: 100000, ...extra })

describe('submitApprovedAction (the owner\'s order or payment)', () => {
  const approved = (k: Kit, doc: Record<string, unknown>) => stored(k, 'action', doc, { subject: `action:${String(doc.economicId)}`, sign: true })
  const actions = (k: ReturnType<typeof makeKit>) => Number(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM actions')!.n)

  for (const [label, v] of UNKNOWN_VERSIONS) {
    it(`refuses version ${label} by name, creating nothing (it was read as rupees before)`, () => {
      const k = makeKit()
      const ap = approved(k, actionDoc({ v, currency: 'USD', kind: 'action' }))
      refusedByName(caught(() => submitApprovedAction(k.ctx, k.userId, ap.id)), 'action', v)
      expect(actions(k)).toBe(0)
    })
  }
  it('refuses a format 3 shape, in a rupee household and in another currency\'s', () => {
    for (const profile of [{}, { homeCurrency: 'GBP' as const }]) {
      const k = makeKit({ profile })
      const ap = approved(k, format3({ ...actionDoc({}), v: 2, kind: 'action', currency: profile.homeCurrency ?? 'INR', instrumentId: 'iso4217:INR' }))
      refusedByName(caught(() => submitApprovedAction(k.ctx, k.userId, ap.id)), 'action', 3)
      expect(actions(k)).toBe(0)
    }
  })
  it('the version is read before the approval is looked at any further: an unconfirmed one is refused by name too', () => {
    const k = makeKit()
    const ap = stored(k, 'action', actionDoc({ v: 3 }), { subject: 'action:e1' })
    refusedByName(caught(() => submitApprovedAction(k.ctx, k.userId, ap.id)), 'action', 3)
  })

  it('GOLDEN format 1 (v: 1, rupees): a rupee household\'s payment is made; the action is the one the document describes', () => {
    const k = makeKit()
    const ap = approved(k, actionDoc({ v: 1 }))
    const a = submitApprovedAction(k.ctx, k.userId, ap.id)
    expect([a.kind, a.venue, a.economic_id, a.state]).toEqual(['payment', 'paper-rail', 'e1', 'planned'])
    expect(actions(k)).toBe(1)
  })
  it('a document with no version field is refused by name (no writer ever wrote an action without v: review m5)', () => {
    const k = makeKit()
    refusedByNoVersion(caught(() => submitApprovedAction(k.ctx, k.userId, approved(k, actionDoc({})).id)))
    expect(actions(k)).toBe(0)
  })
  it('integrity first (review m7): a tampered action reports corruption (500), not an unknown version (422)', () => {
    const k = makeKit()
    const ap = approved(k, actionDoc({ v: 2, currency: 'INR' }))
    k.db.run('UPDATE approvals SET document = ? WHERE id = ?', JSON.stringify(actionDoc({ v: 3 })), ap.id)
    const e = caught(() => submitApprovedAction(k.ctx, k.userId, ap.id))
    expect([e.status, e.code]).toEqual([500, 'approval_corrupt'])
  })
  it('GOLDEN format 1 in another currency\'s household: still read as rupees, so refused in the same words as before', () => {
    const k = makeKit({ profile: { homeCurrency: 'GBP' } })
    const e = caught(() => submitApprovedAction(k.ctx, k.userId, approved(k, actionDoc({ v: 1 })).id))
    expect([e.status, e.code, e.message]).toEqual([409, 'approval_mismatch', 'That approval states figures in a currency other than your home currency. Nothing was done.'])
  })
  it('GOLDEN format 2: states its currency, which must be the household\'s (or the foreign leg\'s); its thresholds\' too', () => {
    const k = makeKit({ profile: { homeCurrency: 'GBP' } })
    expect(submitApprovedAction(k.ctx, k.userId, approved(k, actionDoc({ v: 2, currency: 'GBP', thresholds: { currency: 'GBP' } })).id).economic_id).toBe('e1')
    const k2 = makeKit({ profile: { homeCurrency: 'GBP' } })
    expect(submitApprovedAction(k2.ctx, k2.userId, approved(k2, actionDoc({ v: 2, currency: 'USD', foreign: { currency: 'USD' }, thresholds: { currency: 'GBP' } })).id).economic_id).toBe('e1')
    const k3 = makeKit({ profile: { homeCurrency: 'GBP' } })
    const e = caught(() => submitApprovedAction(k3.ctx, k3.userId, approved(k3, actionDoc({ v: 2, currency: 'INR' })).id))
    expect([e.code, e.message]).toEqual(['approval_mismatch', 'That approval states figures in a currency other than your home currency. Nothing was done.'])
    const k4 = makeKit({ profile: { homeCurrency: 'GBP' } })
    expect(caught(() => submitApprovedAction(k4.ctx, k4.userId, approved(k4, actionDoc({ v: 2, currency: 'GBP', thresholds: { currency: 'INR' } })).id)).code).toBe('approval_mismatch')
  })
  it('GOLDEN: the document the API itself prepares (previewAction) is v 3 (R17 EXCHANGE: format 3) and is read and carried out', async () => {
    const k = makeKit()
    k.db.run('INSERT INTO payees (id, user_id, name, handle, category, created_at) VALUES (?, ?, ?, ?, ?, ?)', 'pye_landlord', k.userId, 'Landlord', 'landlord@upi', 'rent', k.clock.now() - 30 * DAY)
    const pv = await previewAction(k.ctx, k.userId, { kind: 'payment', purpose: 'spend', payeeId: 'pye_landlord', amount: 100_000 })
    const row = getApproval(k.db, k.userId, pv.approvalId!)!
    expect((JSON.parse(row.document) as { v: number; currency: string }).v).toBe(3)
    expect((JSON.parse(row.document) as { currency: string }).currency).toBe('INR')
    approveWithPasskey(k.db, k.userId, row.id, k.clock.now())
    expect(submitApprovedAction(k.ctx, k.userId, row.id).kind).toBe('payment')
  })
})

describe('approvalProof (every purpose: the engine\'s, the desks\', the vault\'s, the mandate\'s check of a signed document)', () => {
  const proofOf = (purpose: string, doc: Record<string, unknown>) => {
    const k = makeKit()
    const ap = stored(k, purpose, doc, { sign: true })
    return { proof: approvalProof(k.db, getApproval(k.db, k.userId, ap.id)!), hash: sha(JSON.stringify(doc)) }
  }
  for (const f of Object.keys(DOCUMENT_FAMILIES) as FamilyName[]) {
    const fam = DOCUMENT_FAMILIES[f]
    for (const r of fam.reads) {
      it(`GOLDEN ${f} ${r === 'absent' ? 'with no version field' : `v ${r}`}: proven as before`, () => {
        // R17 EXCHANGE: a format 3 is complete (its money mode and protective amounts; an instruction's authority of version 2), or it is not a format 3
        const { proof, hash } = proofOf(fam.purpose, r === 'absent' ? { kind: f, economicId: 'x' } : r === 3 ? complete3(f) : { v: r, kind: f, economicId: 'x' })
        expect(proof).toEqual({ ok: true, detail: `Signed with a passkey over these exact terms (${hash.slice(0, 12)}…)` })
      })
    }
    for (const [label, v] of UNKNOWN_VERSIONS) {
      it(`${f}: version ${label} is not proven, and the reason names it`, () => {
        const { proof } = proofOf(fam.purpose, { v, kind: f, economicId: 'x' })
        expect(proof.ok).toBe(false)
        expect(proof.detail).toMatch(/^The approval is not proven by a passkey: /)
        expect(proof.detail).toContain(f)
        expect(proof.detail).toContain(named(v))
      })
    }
    it(`${f}: a format 3 shape is not proven`, () => {
      const { proof } = proofOf(fam.purpose, format3({ v: 2, kind: f, economicId: 'x', currency: 'USD' }))
      expect(proof.ok).toBe(false)
      expect(proof.detail).toContain('3')
    })
  }
  it('a format 1 document (v: 1) is refused for a family that never wrote one', () => {
    expect(proofOf('fx-conversion', { v: 1 }).proof.ok).toBe(false)
  })
  it('a purpose this build does not read is not proven, by name (review M2), whatever its version', () => {
    for (const v of [1, 2, 3]) {
      const { proof } = proofOf('fx', { v, a: 1 })
      expect(proof.ok).toBe(false)
      expect(proof.detail).toContain('"fx"')
    }
  })
  it('integrity first (review m7): a tampered document is "stored terms do not match", not an unknown version', () => {
    const k = makeKit(); const doc = JSON.stringify({ v: 2, kind: 'fx-conversion' })
    const ap = createApproval(k.db, k.userId, { purpose: 'fx-conversion', subject: 'fx:t', document: doc, requiresStepUp: false }, k.clock.now())
    approveWithPasskey(k.db, k.userId, ap.id, k.clock.now())
    k.db.run('UPDATE approvals SET document = ? WHERE id = ?', JSON.stringify({ v: 3 }), ap.id)
    expect(approvalProof(k.db, getApproval(k.db, k.userId, ap.id)!).detail).toContain('the stored terms do not match their fingerprint')
  })
})

describe('actionMatchesDocument (the engine\'s check that the action it is sending is the one the document describes)', () => {
  const act = { kind: 'payment', venue: 'paper-rail', params: payParams, economic_id: 'e1' }
  it('GOLDEN: format 1 and 2 match as before; a changed action does not', () => {
    for (const doc of [actionDoc({ v: 1 }), actionDoc({ v: 2, currency: 'INR' })]) expect(actionMatchesDocument(JSON.stringify(doc), act)).toBe(true)
    expect(actionMatchesDocument(JSON.stringify(actionDoc({ v: 2 })), { ...act, economic_id: 'e2' })).toBe(false)
  })
  for (const [label, v] of UNKNOWN_VERSIONS) it(`version ${label} matches nothing`, () => expect(actionMatchesDocument(JSON.stringify(actionDoc({ v })), act), label).toBe(false))
  it('a document with no version matches nothing', () => expect(actionMatchesDocument(JSON.stringify(actionDoc({})), act)).toBe(false))
  it('a format 3 shape matches nothing', () => expect(actionMatchesDocument(JSON.stringify(format3(actionDoc({ v: 2 }))), act)).toBe(false))
})

describe('programAuthorityProof and the engine\'s load of an instruction (runner liveVersion)', () => {
  /** An instruction in force; then its signed document rewritten as another version, with every hash made consistent (a signature over it is made again). */
  function inForce(v: unknown | 'keep') {
    const k = makeKit(); k.btc(6_600_000)
    const d = saveDraft(k.ctx, k.userId, { kind: 'invest', params: { instrumentId: 'coindcx:BTCINR', amount: 100_000, schedule: { type: 'every', minutes: 2 } }, authority: { expiresAt: k.clock.now() + 30 * DAY, runMode: 'auto', maxPerRun: 100_000, maxPerMonth: 5_000_000, maxPerDay: null, noticeSec: 0, maxSlippageBps: 100, maxRuns: null } })
    const req = requestProgramApproval(k.ctx, k.userId, d.programId, ['schedule-over-limit'])
    if (v !== 'keep') {
      const row = k.db.get<{ document: string }>('SELECT document FROM program_versions WHERE program_id = ? AND version = ?', d.programId, d.version)!
      const doc = { ...(JSON.parse(row.document) as Record<string, unknown>), v }
      const text = JSON.stringify(doc), h = sha(text)
      k.db.run('UPDATE program_versions SET document = ?, content_hash = ? WHERE program_id = ? AND version = ?', text, h, d.programId, d.version)
      k.db.run('UPDATE approvals SET document = ?, doc_hash = ? WHERE id = ?', text, h, req.approvalId)
    }
    approveWithPasskey(k.db, k.userId, req.approvalId, k.clock.now())
    return { k, d, req }
  }
  it('GOLDEN: formats 1 and 2 are put in force, proven, and run', async () => {
    for (const v of ['keep', 1, 2] as const) {
      const { k, d, req } = inForce(v)
      activateProgram(k.ctx, k.userId, d.programId, req.approvalId)
      expect(programAuthorityProof(k.db, k.userId, d.programId, d.version).ok, String(v)).toBe(true)
      for (let i = 0; i < 6; i++) { k.clock.advance(30_000); k.btc(6_600_000); schedulerTick(k.ctx); runTick(k.ctx); await settle(k, 1); runTick(k.ctx) }
      expect(Number(k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM actions WHERE program_id = ? AND state = 'done'`, d.programId)!.n), String(v)).toBeGreaterThanOrEqual(1)
    }
  })
  for (const [label, v] of UNKNOWN_VERSIONS) {
    it(`version ${label}: not put in force, not proven, never run, and the owner is told by name`, async () => {
      const { k, d, req } = inForce('keep')
      activateProgram(k.ctx, k.userId, d.programId, req.approvalId)
      // the signed document (and its approval) is then of a version this build does not read
      const row = k.db.get<{ document: string }>('SELECT document FROM program_versions WHERE program_id = ? AND version = ?', d.programId, d.version)!
      const text = JSON.stringify({ ...(JSON.parse(row.document) as Record<string, unknown>), v }), h = sha(text)
      k.db.run('UPDATE program_versions SET document = ?, content_hash = ? WHERE program_id = ?', text, h, d.programId)
      k.db.run('UPDATE approvals SET document = ?, doc_hash = ? WHERE id = ?', text, h, req.approvalId)
      const p = programAuthorityProof(k.db, k.userId, d.programId, d.version)
      expect(p.ok).toBe(false)
      expect(p.detail).toContain('instruction')
      expect(p.detail).toContain(named(v))
      for (let i = 0; i < 6; i++) { k.clock.advance(30_000); k.btc(6_600_000); schedulerTick(k.ctx); runTick(k.ctx); await settle(k, 1); runTick(k.ctx) }
      expect(Number(k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM actions WHERE program_id = ?`, d.programId)!.n)).toBe(0)
      const note = k.db.get<{ title: string; body: string }>(`SELECT title, body FROM notices WHERE kind = 'program-terms-differ'`)
      expect(note?.title).toMatch(/version this build does not read/)
      expect(note?.body).toContain(named(v))
    })
  }
})

describe('mandateAuthorityProof (a commerce mandate in force)', () => {
  const mandate = (v: unknown) => {
    const k = makeKit()
    const a = stored(k, 'commerce-mandate', { v, kind: 'commerce-mandate', economicId: 'cmd_t', terms: { perPurchase: 5000, perMonth: 9000, services: ['sim-alpha'], days: 30 } }, { subject: 'commerce-mandate:cmd_t', sign: true })
    return mandateAuthorityProof(k.db, k.userId, { approvalId: a.id, docHash: a.doc_hash, perPurchase: 5000, perMonth: 9000, services: ['sim-alpha'] })
  }
  it('GOLDEN: format 1 is proven as before', () => expect(mandate(1).ok).toBe(true))
  for (const [label, v] of UNKNOWN_VERSIONS) it(`version ${label} is refused by name`, () => { const p = mandate(v); expect(p.ok).toBe(false); expect(p.detail).toContain(named(v)); expect(p.detail).toContain('commerce-mandate') })
})

describe('the readers that act on a stored approval: fx, payments abroad, goal release, vault, mandate, chain closing, netting', () => {
  const make = (k: Kit, purpose: string, doc: Record<string, unknown>, subject = `${purpose}:x`, sign = false) => stored(k, purpose, doc, { subject, sign })

  describe('approvedQuote (fx conversion; payments abroad read it too)', () => {
    for (const [label, v] of UNKNOWN_VERSIONS) it(`version ${label}`, () => {
      const k = makeKit(); const ap = make(k, 'fx-conversion', { v, quote: { expiresAt: k.clock.now() + 1000 } }, undefined, true)
      refusedByName(caught(() => approvedQuote(k.db, k.userId, ap.id, 'fx-conversion', k.clock.now(), 'Asia/Kolkata')), 'fx-conversion', v)
    })
    it('GOLDEN format 2 is read as before (the quote\'s own expiry still refuses)', () => {
      const k = makeKit(); const ap = make(k, 'fx-conversion', { v: 2, quote: { expiresAt: k.clock.now() + 1000 } }, undefined, true)
      expect(approvedQuote(k.db, k.userId, ap.id, 'fx-conversion', k.clock.now(), 'Asia/Kolkata').subject).toBe('fx-conversion:x')
      expect(caught(() => approvedQuote(k.db, k.userId, ap.id, 'fx-conversion', k.clock.now() + 5000, 'Asia/Kolkata')).code).toBe('quote_expired')
    })
  })

  describe('payAbroad', () => {
    for (const [label, v] of UNKNOWN_VERSIONS) it(`version ${label}`, () => {
      const k = makeKit(); const ap = make(k, 'xb-payment', { v }, undefined, true)
      refusedByName(caught(() => payAbroad(k.ctx, k.userId, ap.id)), 'xb-payment', v)
    })
    it('GOLDEN format 2 goes on to the checks it always made (unconfirmed: approve first)', () => {
      const k = makeKit(); const ap = make(k, 'xb-payment', { v: 2 })
      expect(caught(() => payAbroad(k.ctx, k.userId, ap.id)).message).toBe('Approve the payment with your passkey first.')
    })
  })

  describe('releaseSetAside (goal release)', () => {
    for (const [label, v] of UNKNOWN_VERSIONS) it(`version ${label}`, () => {
      const k = makeKit(); const ap = make(k, 'goal-release', { v, kind: 'goal-release' }, undefined, true)
      refusedByName(caught(() => releaseSetAside(k.ctx, k.userId, 'gl_x', ap.id)), 'goal-release', v)
    })
    for (const v of [1, 2]) it(`GOLDEN format ${v} goes on to the checks it always made`, () => {
      const k = makeKit(); const ap = make(k, 'goal-release', { v, kind: 'goal-release' })
      expect(caught(() => releaseSetAside(k.ctx, k.userId, 'gl_x', ap.id)).message).toBe('Confirm the approval with your passkey first.')
    })
  })

  describe('the vault\'s approval (railSignBegin, railExecute)', () => {
    const vaultKit = () => {
      const k = makeKit()
      const rpIdHash = `0x${createHash('sha256').update('localhost').digest('hex')}`
      saveVault(k.db, k.userId, { railId: 'w1', request: { workspaceId: 'w1', owner: { signers: [], threshold: 1 }, rpIdHash, origin: 'http://localhost:5175' } } as never)
      const who = { workspaceId: k.userId, personId: k.userId, role: 'owner' as Role, session: { sessionHash: 'x' } as never }
      return { k, who }
    }
    for (const [label, v] of UNKNOWN_VERSIONS) it(`version ${label}`, async () => {
      const { k, who } = vaultKit(); const ap = make(k, 'rail', { v, kind: 'vault-proposal', vault: 'w1', proposalId: 'prop-0001', terms: { toSign: [{ kind: 'execute', digest: `0x${'ab'.repeat(32)}`, threshold: 1 }] } }, 'rail:prop-0001')
      refusedByName(await caughtAsync(() => railSignBegin(k.db, {} as never, who, ap.id, k.clock.now())), 'vault-proposal', v)
      refusedByName(await caughtAsync(() => railExecute({} as never, k.db, who, 'prop-0001', ap.id, k.clock.now())), 'vault-proposal', v)
    })
    for (const v of [1, 2]) it(`GOLDEN format ${v} is read as before (it reaches the subject check)`, async () => {
      const { k, who } = vaultKit(); const ap = make(k, 'rail', { v, vault: 'w1', proposalId: 'prop-0001', terms: {} }, 'rail:other')
      const e = await caughtAsync(() => railExecute({} as never, k.db, who, 'prop-0001', ap.id, k.clock.now()))
      expect([e.status, e.message]).toEqual([404, 'That approval was not found.'])
    })
  })

  describe('activateMandate', () => {
    for (const [label, v] of UNKNOWN_VERSIONS) it(`version ${label}`, () => {
      const k = makeKit(); const ap = make(k, 'commerce-mandate', { v, economicId: 'cmd_t', terms: { perPurchase: 5000, perMonth: 9000, services: ['sim-alpha'], days: 30 } })
      refusedByName(caught(() => activateMandate(k.ctx, k.userId, ap.id)), 'commerce-mandate', v)
    })
    it('GOLDEN format 1 is read as before (a document with no terms is corrupt)', () => {
      const k = makeKit(); const ap = make(k, 'commerce-mandate', { v: 1 })
      expect([caught(() => activateMandate(k.ctx, k.userId, ap.id)).code]).toEqual(['approval_corrupt'])
    })
  })

  describe('closeReplacedChain', () => {
    for (const [label, v] of UNKNOWN_VERSIONS) it(`version ${label}`, async () => {
      const k = makeKit(); const ap = make(k, 'chain-closing', { v, kind: 'chain-closing', previewDigest: '0x00' })
      refusedByName(await caughtAsync(() => closeReplacedChain({} as never, k.db, k.userId, k.userId, ap.id, k.clock.now())), 'chain-closing', v)
    })
    it('GOLDEN format 1 is read as before (it needs a passkey)', async () => {
      const k = makeKit(); const ap = make(k, 'chain-closing', { v: 1, kind: 'chain-closing' })
      expect((await caughtAsync(() => closeReplacedChain({} as never, k.db, k.userId, k.userId, ap.id, k.clock.now()))).code).toBe('passkey_required')
    })
  })

  describe('settleIfReady (netting): the payer\'s signed payment', () => {
    const LAKH = 10_000_000
    function cycle(rewrite: ((doc: Record<string, unknown>) => Record<string, unknown>) | null, when: 'before' | 'after' = 'after') {
      const k = makeKit({ user: false }); const db = k.db
      const person = (handle: string) => { const id = `usr_${handle}`; db.run(`INSERT INTO users (id, handle, display_name, pw_hash, created_at, kind) VALUES (?, ?, ?, '!', ?, 'person')`, id, handle, handle, T0); db.run(`INSERT INTO memberships (workspace_id, person_id, role, created_at) VALUES (?, ?, 'owner', ?)`, id, id, T0); return id }
      const asha = person('asha'), ravi = person('ravi'), meera = person('meera'), zoya = person('zoya')
      const biz = (name: string, by: string) => { const id = createBusiness(db, by, name, T0); openHousehold(db, id, DEFAULT_OPENING, {}, T0); return { id, code: db.get<{ handle: string }>('SELECT handle FROM users WHERE id = ?', id)!.handle } }
      const A = biz('Asha Traders', asha), B = biz('Ravi Exports', ravi); biz('Zoya Mills', zoya)
      addMember(db, B.id, { personId: ravi, role: 'owner' }, 'meera', 'approver', T0); void meera
      const own = (p: string) => ({ personId: p, role: 'owner' as Role })
      const c = proposeClaim(db, A.id, own(asha), { counterparty: B.code, direction: 'owed-to-me', amountPaise: 3 * LAKH, memo: 'Invoice 14' }, T0)
      answerClaim(db, B.id, own(ravi), c.id, true, T0 + 1)
      const cy = proposeCycle(db, A.id, own(asha), [B.code], T0 + 10)
      agreeCycle(db, B.id, own(ravi), cy.id, cy.fingerprint, T0 + 12)
      const p = preparePayment(db, B.id, own(ravi), cy.id, T0 + 14)
      const rewriteNow = (): string => {
        const row = db.get<{ document: string }>('SELECT document FROM approvals WHERE id = ?', p.approvalId)!
        const text = JSON.stringify(rewrite!(JSON.parse(row.document) as Record<string, unknown>)), h = sha(text)
        db.run('UPDATE approvals SET document = ?, doc_hash = ? WHERE id = ?', text, h, p.approvalId)
        return h
      }
      const sign = (docHash: string) => signApproval(db, B.id, p.approvalId, passkeySignature(db, B.id, p.approvalId, ravi, 'owner', T0 + 15), docHash, T0 + 15)
      // a document of an unknown version can never be SIGNED (review M1: the test used to sign one), so it is made after the signature, as a writer of the database could
      if (when === 'before') { const h = rewrite ? rewriteNow() : p.docHash; if (rewrite) return { db, A, B, cy, p, sign: () => sign(h) }; sign(h) }
      else { sign(p.docHash); if (rewrite) rewriteNow() }
      return { db, A, B, cy, p, sign: () => undefined as unknown }
    }
    it('GOLDEN: the document carries no version field, and a cycle settles once, as before', () => {
      const w = cycle(null)
      expect('v' in (JSON.parse(w.db.get<{ document: string }>('SELECT document FROM approvals WHERE id = ?', w.p.approvalId)!.document) as object)).toBe(false)
      const before = balance(w.db, w.A.id, 'bank')
      expect(settleIfReady(w.db, w.A.id, w.cy.id, T0 + 16)).toEqual({ settled: true, reason: null })
      expect(balance(w.db, w.A.id, 'bank')).toBe(before + BigInt(3 * LAKH))
    })
    it('a netting payment of an unknown version cannot be signed at all (review M1)', () => {
      const w = cycle((d) => ({ ...d, v: 3 }), 'before')
      refusedByName(caught(() => w.sign()), 'netting-payment', 3)
    })
    it('a row of another purpose cannot stand in for a netting payment (review m6)', () => {
      const w = cycle(null)
      w.db.run(`UPDATE approvals SET purpose = 'goal-release', consumed_at = NULL WHERE id = ?`, w.p.approvalId)
      const r = settleIfReady(w.db, w.A.id, w.cy.id, T0 + 16)
      expect([r.settled, r.reason]).toEqual([false, 'That approval was given for something else.'])
    })
    for (const [label, v] of UNKNOWN_VERSIONS) it(`version ${label}: nothing is settled and the reason names it`, () => {
      const w = cycle((d) => ({ ...d, v }))
      const before = balance(w.db, w.A.id, 'bank')
      const r = settleIfReady(w.db, w.A.id, w.cy.id, T0 + 16)
      expect(r.settled).toBe(false)
      expect(r.reason).toContain('netting-payment')
      expect(r.reason).toContain(named(v))
      expect(balance(w.db, w.A.id, 'bank')).toBe(before)
      expect(w.db.get<{ state: string }>('SELECT state FROM netting_cycles WHERE id = ?', w.cy.id)!.state).toBe('open')
    })
  })
})
