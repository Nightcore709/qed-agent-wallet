/**
 * R17 EXCHANGE, step 1: FORMAT 3 of the signed documents and a new version of the instruction's Authority (ADR-5 amendment A1,
 * second part; A5's "carried in the document"; A11's "a format 3 document is read correctly by every reader of format 2; each
 * reader refuses an unknown version").
 *
 *   - the closed lists: the seven families written in format 2 now also read 3; the other four still refuse it, by name;
 *   - the one door: a document that says it is version 3 must be one (money mode, protective amounts no higher than its table
 *     version's row, an instruction's authority of version 2), or it is refused by name, at every reader;
 *   - every writer of the seven writes format 3, with the store's money mode and the protective amounts fixed when it is made;
 *   - a format-3 document is judged by ITS OWN figures: the new-passkey limit when it is signed and when it is proven, the
 *     password-free day when it is confirmed, its money mode against the store's, its currency against the household's.
 * Formats 1 and 2 keep their meaning: server/document-readers.r17-docv.test.ts holds them, unchanged in intent.
 *
 *   npx vitest run server/document-format3.r17-exchange.test.ts --maxWorkers=1
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { addAbroadPayee, payAbroad, prepareAbroad } from './abroad.ts'
import { approvalProof } from './approval-proof.ts'
import { confirmApproval, createApproval, getApproval, PASSWORD_FREE_PAISE_PER_DAY } from './approvals.ts'
import { type AppError, istInstant, j } from './core.ts'
import { authorityV2, documentLimit, format3, FORMAT3_FAMILIES, protectiveOf, protectiveTerms } from './document-format3.ts'
import { DOCUMENT_FAMILIES, documentFormat, documentVersionProblem, type FamilyName, FAMILY_NAMES } from './document-versions.ts'
import { stepAllActions } from './execute.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import { prepareRelease, releaseSetAside } from './goals.ts'
import { storeMode } from './mode.ts'
import { previewAction, submitApprovedAction } from './owner.ts'
import { NEW_PASSKEY_LIMIT_PAISE } from './passkeys.ts'
import { activateProgram, requestProgramApproval, saveDraft } from './programs.ts'
import { driftWords, protectiveMinor } from './protective-table.ts'
import { railExecute, saveVault } from './rail.ts'
import { readiness } from './readiness.ts'
import { sha256hex } from './receipts.ts'
import { requestRunApproval, runTick, schedulerTick, triggerTick } from './runner.ts'
import { approvalEvidence, approveWithPasskey, testPasskey, testSigners } from './test-passkey.ts'
import { type Kit, makeKit } from './testkit.ts'
import type { Authority } from './types.ts'
import type { Currency } from '../shared/currency.ts'

const caught = (fn: () => unknown): AppError => { try { fn() } catch (e) { return e as AppError } throw new Error('expected a refusal') }
const caughtAsync = async (fn: () => Promise<unknown>): Promise<AppError> => { try { await fn() } catch (e) { return e as AppError } throw new Error('expected a refusal') }
const parsed = (text: string): Record<string, unknown> => JSON.parse(text) as Record<string, unknown>
/** A complete format-3 document of a family, as this build writes one (made in a paper store, for a household in `home`). */
const complete = (k: Kit, family: FamilyName, home: Currency = 'INR', extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  ...format3(k.db, home), kind: family, economicId: 'x', currency: home, ...(family === 'instruction' ? { authority: authorityV2({ maxPerRun: 1, maxPerDay: null, maxPerMonth: 1, expiresAt: 1, runMode: 'approve', noticeSec: 0, maxSlippageBps: 100, maxRuns: null }, home) } : {}), ...extra,
})

describe('the closed lists (A1): format 3 for the seven families written in format 2, and for no other', () => {
  it('the seven read 3 as well; fx-conversion and xb-payment still never read 1', () => {
    expect([...FORMAT3_FAMILIES].sort()).toEqual(['action', 'fx-conversion', 'goal-release', 'instruction', 'run-approval', 'vault-proposal', 'xb-payment'])
    for (const f of ['action', 'instruction', 'run-approval', 'goal-release', 'vault-proposal'] as const) expect([...DOCUMENT_FAMILIES[f].reads], f).toEqual([1, 2, 3])
    for (const f of ['fx-conversion', 'xb-payment'] as const) expect([...DOCUMENT_FAMILIES[f].reads], f).toEqual([2, 3])
  })
  it('the four never written in format 2 refuse a version 3 by name, as before', () => {
    const k = makeKit()
    for (const f of FAMILY_NAMES.filter((x) => !(FORMAT3_FAMILIES as readonly string[]).includes(x))) {
      expect(documentVersionProblem(f, complete(k, f)), f).toMatch(new RegExp(`${f} request of version 3 was made by a version of QED this one cannot read \\(this one reads`))
    }
  })
  it('a version 4 is refused by every family, by name', () => {
    for (const f of FAMILY_NAMES) expect(() => documentFormat(f, { v: 4 }), f).toThrow(new RegExp(`${f} request of version 4`))
  })
})

describe('the one door (document-versions.ts): a document that says it is version 3 must be one', () => {
  const k = makeKit()
  for (const f of FORMAT3_FAMILIES) {
    it(`${f}: a complete format 3 is read as format 3`, () => expect(documentFormat(f, complete(k, f))).toBe(3))
  }
  const cases: [string, (d: Record<string, unknown>) => Record<string, unknown>, RegExp][] = [
    ['no money mode', ({ moneyMode: _m, ...d }) => d, /states no money mode/],
    ['a money mode that is not one', (d) => ({ ...d, moneyMode: 'demo' }), /states no money mode \("demo"\)/],
    ['no protective amounts', ({ protective: _p, ...d }) => d, /carries no protective amounts/],
    ['a table version this build does not have', (d) => ({ ...d, protective: { ...(d.protective as object), table: 3 } }), /table version 3, which this build does not have/],
    ['a table version given as text', (d) => ({ ...d, protective: { ...(d.protective as object), table: '1' } }), /table version "1"/],
    ['a currency not held', (d) => ({ ...d, protective: { ...(d.protective as object), currency: 'KWD' } }), /in "KWD", which is not a currency/],
    ['a figure that is not a whole number of smallest units', (d) => ({ ...d, protective: { ...(d.protective as object), stepUp: '100.5' } }), /"stepUp" is "100.5"/],
    ['a figure given as a number', (d) => ({ ...d, protective: { ...(d.protective as object), newPasskeyLimit: 1000 } }), /"newPasskeyLimit" is 1000/],
    ['a figure with a leading zero', (d) => ({ ...d, protective: { ...(d.protective as object), passwordFreeDay: '01' } }), /"passwordFreeDay" is "01"/],
    ['a figure above its table version\'s row (never trusted above the table)', (d) => ({ ...d, protective: { ...(d.protective as object), newPasskeyLimit: '1000001' } }), /"newPasskeyLimit" \(1000001\) is above table 2's new-passkey-limit in INR \(1000000\)/],
  ]
  for (const [what, change, why] of cases) {
    it(`refused, by name, at every family: ${what}`, () => {
      for (const f of FORMAT3_FAMILIES) {
        const p = documentVersionProblem(f, change(complete(k, f)))
        expect(p, f).toMatch(new RegExp(`^An? ${f} request of version 3 was made by a version of QED this one cannot read: `))
        expect(p, f).toMatch(why)
        expect(p, f).toMatch(/It cannot be signed or run here\.$/)
        expect(p, f).not.toMatch(/approve (it )?again|with (your|a) passkey/i) // signing again cannot help (the field name newPasskeyLimit is a name, not advice)
      }
    })
  }
  it('a figure exactly at the row is read; one below it (a set that gave less) is read too', () => {
    const d = complete(k, 'action', 'USD')
    expect(documentFormat('action', { ...d, protective: { ...(d.protective as object), newPasskeyLimit: '10000' } })).toBe(3)
    expect(documentFormat('action', { ...d, protective: { ...(d.protective as object), newPasskeyLimit: '9000' } })).toBe(3)
    expect(documentVersionProblem('action', { ...d, protective: { ...(d.protective as object), newPasskeyLimit: '10001' } })).toMatch(/above table 2's new-passkey-limit in USD \(10000\)/)
  })
  it('R17 G-RATES: a document made under table version 1, before the change of reference set, is still read, and still held to version 1\'s rows', () => {
    const d = complete(k, 'action', 'USD')
    const under1 = { ...d, protective: { ...(d.protective as object), table: 1 } }
    expect(documentFormat('action', under1)).toBe(3)
    expect(documentVersionProblem('action', under1)).toBeNull()
    expect(documentVersionProblem('action', { ...under1, protective: { ...under1.protective, newPasskeyLimit: '10001' } })).toMatch(/above table 1's new-passkey-limit in USD \(10000\)/)
  })
  it('an instruction of version 3 carries an authority of version 2: its currency, and no worst rate yet', () => {
    const d = complete(k, 'instruction', 'EUR'), a = d.authority as Authority
    expect(documentFormat('instruction', d)).toBe(3)
    expect(documentVersionProblem('instruction', { ...d, authority: { ...a, authorityVersion: undefined } })).toMatch(/its authority is of version undefined, and a version 3 instruction's is of version 2/)
    expect(documentVersionProblem('instruction', { ...d, authority: { ...a, currency: 'USD' } })).toMatch(/its authority states its limits in "USD", not in EUR/)
    expect(documentVersionProblem('instruction', { ...d, authority: { ...a, worstRate: { sell: 'EUR', buy: 'USD', line: '0.950000000', bandBps: 100 } } })).toMatch(/names a worst rate, and no instruction converts money yet/)
    expect(documentVersionProblem('instruction', { ...d, authority: undefined })).toMatch(/carries no authority/)
  })
})

describe('every writer of the seven writes format 3: the store\'s money mode and the protective amounts fixed as it is made', () => {
  const expectFormat3 = (k: Kit, text: string, home: Currency): Record<string, unknown> => {
    const d = parsed(text)
    expect(documentFormat('action', { ...d, kind: 'action' })).toBe(3)
    expect(d.moneyMode).toBe(storeMode(k.db))
    expect(d.protective).toEqual(protectiveTerms(home))
    expect(d.protective).toEqual({ table: 2, currency: home, newPasskeyLimit: String(protectiveMinor('new-passkey-limit', home)), stepUp: String(protectiveMinor('step-up', home)), passwordFreeDay: String(protectiveMinor('password-free-day', home)) })
    return d
  }
  const payee = (k: Kit) => k.db.run('INSERT INTO payees (id, user_id, name, handle, category, created_at) VALUES (?, ?, ?, ?, ?, ?)', 'pye_landlord', k.userId, 'Landlord', 'landlord@upi', 'rent', k.clock.now() - 30 * 86_400_000)

  it('an order or payment (owner.ts previewAction), in rupees and in dirhams: its thresholds are the protective figures', async () => {
    for (const home of ['INR', 'AED'] as const) {
      const k = makeKit(home === 'INR' ? {} : { profile: { homeCurrency: home } })
      payee(k)
      const pv = await previewAction(k.ctx, k.userId, { kind: 'payment', purpose: 'spend', payeeId: 'pye_landlord', amount: 10_000 })
      const d = expectFormat3(k, pv.document, home)
      const t = d.thresholds as { currency: string; stepUp: number; passwordFreeDaily: number }
      const p = d.protective as { stepUp: string; passwordFreeDay: string }
      expect([t.currency, String(t.stepUp), String(t.passwordFreeDaily)]).toEqual([home, p.stepUp, p.passwordFreeDay])
      expect(protectiveOf(getApproval(k.db, k.userId, pv.approvalId)!)).toEqual(protectiveTerms(home))
    }
    // a dirham household's step-up is the table's AED 350.00 (a tenth tighter: its rate is synthetic), not today's 390.00
    expect(protectiveMinor('step-up', 'AED')).toBe(35_000n)
  })
  it('an instruction (programs.ts buildDraft and requestProgramApproval): an authority of version 2, signed and stored alike', () => {
    for (const home of ['INR', 'USD'] as const) {
      const k = makeKit(home === 'INR' ? {} : { profile: { homeCurrency: home } })
      const d = saveDraft(k.ctx, k.userId, { kind: 'goal', params: { name: 'Holiday', target: 500_000, date: '2027-03-31' }, authority: {} })
      const req = requestProgramApproval(k.ctx, k.userId, d.programId, ['schedule-over-limit'])
      const ap = getApproval(k.db, k.userId, req.approvalId)!
      const doc = parsed(ap.document)
      expect(documentFormat('instruction', doc)).toBe(3)
      expect(doc.moneyMode).toBe('paper')
      expect(doc.protective).toEqual(protectiveTerms(home))
      expect(doc.authority).toMatchObject({ authorityVersion: 2, currency: home, worstRate: null })
      const stored = k.db.get<{ authority_json: string }>('SELECT authority_json FROM program_versions WHERE program_id = ? AND version = ?', d.programId, req.version)!
      expect(JSON.parse(stored.authority_json)).toEqual(doc.authority)
      approveWithPasskey(k.db, k.userId, req.approvalId, k.clock.now())
      expect(() => activateProgram(k.ctx, k.userId, d.programId, req.approvalId)).not.toThrow()
    }
  })
  it('a run waiting for approval (runner.ts) and a release from a goal\'s set-aside (goals.ts)', async () => {
    const k = makeKit()
    const d = saveDraft(k.ctx, k.userId, { kind: 'goal', params: { name: 'Holiday in Goa', target: 5_000_000, date: '2027-03-31' }, authority: {} })
    const req = requestProgramApproval(k.ctx, k.userId, d.programId, ['schedule-over-limit'])
    approveWithPasskey(k.db, k.userId, req.approvalId, k.clock.now())
    activateProgram(k.ctx, k.userId, d.programId, req.approvalId)
    k.clock.advance(istInstant('2026-12-02', '10:00') + 1000 - k.clock.now())
    for (let i = 0; i < 2; i++) { schedulerTick(k.ctx); triggerTick(k.ctx); runTick(k.ctx); await stepAllActions(k.ctx); await k.venues.rail.tick(); await stepAllActions(k.ctx); runTick(k.ctx) }
    const run = k.db.get<{ id: string }>(`SELECT id FROM runs WHERE program_id = ? AND state = 'awaiting_approval'`, d.programId)!
    const r = requestRunApproval(k.ctx, k.userId, run.id)
    expectFormat3(k, r.document, 'INR')
    approveWithPasskey(k.db, k.userId, r.approvalId, k.clock.now())
    for (let i = 0; i < 2; i++) { runTick(k.ctx); await stepAllActions(k.ctx); await k.venues.rail.tick(); await stepAllActions(k.ctx); runTick(k.ctx) }
    const rel = prepareRelease(k.ctx, k.userId, d.programId, {})
    expectFormat3(k, rel.document, 'INR')
  })
  it('a conversion at the paper desk (fx.ts prepareConversion) and a payment abroad (abroad.ts prepareAbroad)', () => {
    const k = makeKit({ start: Date.parse('2026-11-25T05:00:00Z') }) // a week after the recorded references were observed
    const fx = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', fixed: 'buy', amount: '10.00' })
    expectFormat3(k, fx.document, 'INR')
    const p = addAbroadPayee(k.db, k.userId, { name: 'Anita Rao', country: 'US', currency: 'USD', routing: '021000021', account: '123456789' }, k.clock.now())
    const xb = prepareAbroad(k.ctx, k.userId, { payeeId: p.id, amount: '10.00', purpose: 'family', from: 'INR' })
    expectFormat3(k, xb.document, 'INR')
  })
})

describe('a format-3 document is judged by its own figures (A1, A5)', () => {
  /** A member of the workspace whose passkey is in its first 24 hours. */
  const fresh = (k: Kit) => {
    const member = testSigners(k.db, k.userId, 1, k.clock.now())[0]!
    const auth = testPasskey(k.db, member, k.clock.now(), { fresh: true, addedAt: k.clock.now() - 3_600_000 })
    k.db.run('UPDATE webauthn_credentials SET cool_off_until = ? WHERE id = ?', k.clock.now() + 82_800_000, auth.id)
    return { member, auth }
  }
  const ask = (k: Kit, doc: Record<string, unknown>, tag: string) => createApproval(k.db, k.userId, { purpose: 'action', subject: `action:${tag}`, document: JSON.stringify(doc), requiresStepUp: false }, k.clock.now())

  it('a new passkey signs a format-3 request up to the limit IN THE DOCUMENT, not today\'s figure, and the proof holds it so', () => {
    const k = makeKit(), m = fresh(k)
    const own = (limit: string, size: number, tag: string) => { const d = complete(k, 'action'); return ask(k, { ...d, protective: { ...(d.protective as object), newPasskeyLimit: limit }, sizePaise: size }, tag) }
    // the document was made under a limit lower than the table's 10,000 rupees (a set that gave less): it is held to that
    const over = own('600000', 600_001, 'over')
    expect(caught(() => approveWithPasskey(k.db, k.userId, over.id, k.clock.now(), { personId: m.member, role: 'approver', auth: m.auth })).code).toBe('passkey_cooling_off')
    const at = own('600000', 600_000, 'at')
    approveWithPasskey(k.db, k.userId, at.id, k.clock.now(), { personId: m.member, role: 'approver', auth: m.auth })
    const ev = JSON.parse(k.db.get<{ e: string }>('SELECT evidence_json e FROM approval_signatures WHERE approval_id = ?', at.id)!.e) as { newPasskeyLimit: unknown }
    expect(ev.newPasskeyLimit).toEqual({ paise: 600_000, currency: 'INR', rule: 'document-format-3' })
    expect(approvalProof(k.db, getApproval(k.db, k.userId, at.id)!).ok).toBe(true)
    expect(documentLimit(getApproval(k.db, k.userId, at.id)!, 'newPasskeyLimit')).toBe(600_000)
  })
  it('the proof judges by the document\'s limit even when the signature\'s record says more (a writer of the database gains nothing)', () => {
    const k = makeKit(), m = fresh(k)
    const d = complete(k, 'action')
    const a = ask(k, { ...d, protective: { ...(d.protective as object), newPasskeyLimit: '500000' }, sizePaise: 700_000 }, 'forged')
    const ev = { ...approvalEvidence(k.db, a, m.auth), newPasskeyLimit: { paise: NEW_PASSKEY_LIMIT_PAISE, currency: 'INR', rule: 'protective-table-1' } }
    k.db.run(`UPDATE approvals SET confirmed_at = ?, method = 'passkey', evidence_json = ? WHERE id = ?`, k.clock.now(), j(ev), a.id)
    k.db.run('INSERT INTO approval_signatures (approval_id, person_id, credential_id, evidence_json, signed_at) VALUES (?, ?, ?, ?, ?)', a.id, m.member, m.auth.id, j(ev), k.clock.now())
    const p = approvalProof(k.db, getApproval(k.db, k.userId, a.id)!)
    expect(p.ok).toBe(false)
    expect(p.detail).toMatch(/first 24 hours and this is above what a new passkey may approve/)
  })
  /** A signature written straight into the tables, as a writer of the database could leave one (the API would not take it). */
  const signedAnyway = (k: Kit, id: string) => {
    const a = getApproval(k.db, k.userId, id)!, auth = testPasskey(k.db, k.userId, k.clock.now()), ev = approvalEvidence(k.db, a, auth)
    k.db.run(`UPDATE approvals SET confirmed_at = ?, method = 'passkey', evidence_json = ? WHERE id = ?`, k.clock.now(), j(ev), id)
    k.db.run('INSERT INTO approval_signatures (approval_id, person_id, credential_id, evidence_json, signed_at) VALUES (?, ?, ?, ?, ?)', id, k.userId, auth.id, j(ev), k.clock.now())
    return getApproval(k.db, k.userId, id)!
  }
  it('a format-3 document made for another money mode is not signed here, and not proven here, by name', () => {
    const k = makeKit()
    const a = ask(k, { ...complete(k, 'action'), moneyMode: 'sandbox' }, 'mode')
    const e = caught(() => approveWithPasskey(k.db, k.userId, a.id, k.clock.now()))
    expect([e.status, e.code, e.message]).toEqual([409, 'approval_mismatch', 'That request cannot be signed here: it was made for sandbox money, and this installation holds paper money. Nothing was approved.'])
    expect(approvalProof(k.db, signedAnyway(k, a.id))).toEqual({ ok: false, detail: 'The approval is not proven by a passkey: it was made for sandbox money, and this installation holds paper money. Nothing is done on it; approve it again with your passkey.' })
  })
  it('a format-3 document whose protective amounts are in another currency than the household\'s is not signed, and not proven', () => {
    const k = makeKit({ profile: { homeCurrency: 'GBP' } })
    const a = ask(k, complete(k, 'action', 'USD'), 'ccy')
    expect(caught(() => approveWithPasskey(k.db, k.userId, a.id, k.clock.now())).message).toMatch(/cannot be signed here: its protective amounts are stated in USD, not in this household's home currency \(GBP\)/)
    expect(approvalProof(k.db, signedAnyway(k, a.id)).detail).toMatch(/protective amounts are stated in USD, not in this household's home currency \(GBP\)/)
  })
  it('the password-free day of a format-3 order is the document\'s own figure', () => {
    const k = makeKit()
    const d = complete(k, 'action')
    const small = { ...d, protective: { ...(d.protective as object), passwordFreeDay: '100000' } } // 1,000 rupees, fixed in the document
    const a = createApproval(k.db, k.userId, { purpose: 'action', subject: 'action:pf', document: JSON.stringify({ ...small, sizePaise: 150_000 }), requiresStepUp: false }, k.clock.now())
    const e = caught(() => confirmApproval(k.db, k.userId, a.id, { method: 'session', docHash: a.doc_hash }, k.clock.now()))
    expect([e.status, e.code]).toEqual([401, 'stepup_required'])
    expect(e.message).toMatch(/reaches ₹1,000/)
    // a format-2 order of the same size is judged by the table's figure, as before (10,000 rupees)
    const f2 = createApproval(k.db, k.userId, { purpose: 'action', subject: 'action:pf2', document: JSON.stringify({ v: 2, kind: 'action', currency: 'INR', sizePaise: 150_000 }), requiresStepUp: false }, k.clock.now())
    expect(() => confirmApproval(k.db, k.userId, f2.id, { method: 'session', docHash: f2.doc_hash }, k.clock.now())).not.toThrow()
    expect(PASSWORD_FREE_PAISE_PER_DAY).toBe(1_000_000)
  })
  it('an owner\'s order of format 3 is read as format 2 is: its stated currency must be the household\'s', () => {
    const params = { payeeHandle: 'landlord@upi', payeeName: 'Landlord', amount: '100000', purpose: 'spend' }
    const k = makeKit({ profile: { homeCurrency: 'GBP' } })
    const ok = ask(k, { ...complete(k, 'action', 'GBP'), economicId: 'e1', thresholds: { currency: 'GBP' }, action: { kind: 'payment', venue: 'paper-rail', params } }, 'e1')
    approveWithPasskey(k.db, k.userId, ok.id, k.clock.now())
    expect(submitApprovedAction(k.ctx, k.userId, ok.id).economic_id).toBe('e1')
    const bad = ask(k, { ...complete(k, 'action', 'GBP'), currency: 'INR', economicId: 'e2', action: { kind: 'payment', venue: 'paper-rail', params } }, 'e2')
    approveWithPasskey(k.db, k.userId, bad.id, k.clock.now())
    expect(caught(() => submitApprovedAction(k.ctx, k.userId, bad.id)).code).toBe('approval_mismatch')
  })
  it('a format-3 request that is not complete cannot be made, signed or proven: refused by name before anything', async () => {
    const k = makeKit()
    const { protective: _p, ...bare } = complete(k, 'action')
    expect(caught(() => ask(k, bare, 'bare')).code).toBe('document_version_unknown')
    // as a writer of the database could leave one: made complete, then its document replaced (its hash made to match)
    const a = ask(k, complete(k, 'action'), 'swap')
    const t = JSON.stringify(bare)
    k.db.run('UPDATE approvals SET document = ?, doc_hash = ? WHERE id = ?', t, sha256hex(t), a.id)
    expect(caught(() => approveWithPasskey(k.db, k.userId, a.id, k.clock.now())).code).toBe('document_version_unknown')
    expect(approvalProof(k.db, { ...getApproval(k.db, k.userId, a.id)!, confirmed_at: k.clock.now(), method: 'passkey' }).detail).toMatch(/action request of version 3 was made by a version of QED this one cannot read: it carries no protective amounts/)
    void caughtAsync
  })
})

describe('format 3 end to end (review m7): made by the writer, signed, and carried out by the readers of format 2', () => {
  const T = Date.parse('2026-11-25T05:00:00Z') // a week after the recorded references were observed
  it('an FX conversion: quoted in format 3, signed, converted once (the same approval again returns the same fill)', () => {
    const k = makeKit({ start: T })
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', fixed: 'buy', amount: '10.00' })
    expect(documentFormat('fx-conversion', parsed(q.document))).toBe(3)
    approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now())
    const fill = convertApproved(k.ctx, k.userId, q.approvalId)
    expect([fill.duplicate, fill.buyText]).toEqual([false, 'USD 10.00'])
    expect(convertApproved(k.ctx, k.userId, q.approvalId).duplicate).toBe(true)
  })
  it('a payment abroad: prepared in format 3, signed, sent on its route', () => {
    const k = makeKit({ start: T })
    const p = addAbroadPayee(k.db, k.userId, { name: 'Anita Rao', country: 'US', currency: 'USD', routing: '021000021', account: '123456789' }, k.clock.now())
    const xb = prepareAbroad(k.ctx, k.userId, { payeeId: p.id, amount: '10.00', purpose: 'family', from: 'INR' })
    expect(documentFormat('xb-payment', parsed(xb.document))).toBe(3)
    approveWithPasskey(k.db, k.userId, xb.approvalId, k.clock.now())
    expect(payAbroad(k.ctx, k.userId, xb.approvalId).state).toBe('in_transit')
  })
  it('a run of a goal\'s instruction and a release from its set-aside: each requested in format 3, signed and carried out', async () => {
    const k = makeKit()
    const d = saveDraft(k.ctx, k.userId, { kind: 'goal', params: { name: 'Holiday in Goa', target: 5_000_000, date: '2027-03-31' }, authority: {} })
    const req = requestProgramApproval(k.ctx, k.userId, d.programId, ['schedule-over-limit'])
    approveWithPasskey(k.db, k.userId, req.approvalId, k.clock.now())
    activateProgram(k.ctx, k.userId, d.programId, req.approvalId)
    k.clock.advance(istInstant('2026-12-02', '10:00') + 1000 - k.clock.now())
    const cycle = async () => { schedulerTick(k.ctx); triggerTick(k.ctx); runTick(k.ctx); await stepAllActions(k.ctx); await k.venues.rail.tick(); await stepAllActions(k.ctx); runTick(k.ctx) }
    await cycle(); await cycle()
    const run = k.db.get<{ id: string }>(`SELECT id FROM runs WHERE program_id = ? AND state = 'awaiting_approval'`, d.programId)!
    const r = requestRunApproval(k.ctx, k.userId, run.id)
    expect(documentFormat('run-approval', parsed(r.document))).toBe(3)
    approveWithPasskey(k.db, k.userId, r.approvalId, k.clock.now())
    await cycle(); await cycle()
    expect(k.db.get<{ state: string }>('SELECT state FROM runs WHERE id = ?', run.id)!.state).toBe('done')
    const rel = prepareRelease(k.ctx, k.userId, d.programId, {})
    expect(documentFormat('goal-release', parsed(rel.document))).toBe(3)
    approveWithPasskey(k.db, k.userId, rel.approvalId, k.clock.now())
    expect(releaseSetAside(k.ctx, k.userId, d.programId, rel.approvalId)).toEqual({ released: 1_250_000, setAside: 0 })
  })
  it('a vault proposal of format 3 is read by the vault\'s reader as format 2 is (it reaches the same check); proposing, signing and carrying one out against the vault service: server/rail.test.ts, whose proposals are format 3 now', async () => {
    const k = makeKit()
    const rpIdHash = `0x${createHash('sha256').update('localhost').digest('hex')}`
    saveVault(k.db, k.userId, { railId: 'w1', request: { workspaceId: 'w1', owner: { signers: [], threshold: 1 }, rpIdHash, origin: 'http://localhost:5175' } } as never)
    const who = { workspaceId: k.userId, personId: k.userId, role: 'owner' as const, session: { sessionHash: 'x' } as never }
    const doc = { ...format3(k.db, 'INR'), kind: 'vault-proposal', vault: 'w1', proposalId: 'prop-0001', terms: {} }
    const ap = createApproval(k.db, k.userId, { purpose: 'rail', subject: 'rail:other', document: JSON.stringify(doc), requiresStepUp: false }, k.clock.now())
    const e = await caughtAsync(() => railExecute({} as never, k.db, who, 'prop-0001', ap.id, k.clock.now()))
    expect([e.status, e.message]).toEqual([404, 'That approval was not found.'])
  })
})

describe('one step-up figure, wherever it is asked (review m1): the run\'s is the table\'s row, as the owner\'s own order is', () => {
  it('in a pound household and a dirham household, the run document, the order document and the table name one figure', async () => {
    for (const home of ['GBP', 'AED'] as const) {
      const k = makeKit({ profile: { homeCurrency: home } })
      k.db.run('INSERT INTO payees (id, user_id, name, handle, category, created_at) VALUES (?, ?, ?, ?, ?, ?)', 'pye_l', k.userId, 'Landlord', 'landlord@upi', 'rent', k.clock.now() - 30 * 86_400_000)
      const pv = await previewAction(k.ctx, k.userId, { kind: 'payment', purpose: 'spend', payeeId: 'pye_l', amount: 100 })
      const order = parsed(pv.document) as { thresholds: { stepUp: number }; protective: { stepUp: string } }
      expect([String(order.thresholds.stepUp), order.protective.stepUp]).toEqual([String(protectiveMinor('step-up', home)), String(protectiveMinor('step-up', home))])
    }
  })
  it('a run in a pound household above GBP 81.00 asks for the password (the raw count meant GBP 10,000.00); one below does not', async () => {
    const runOf = async (target: number) => {
      const k = makeKit({ profile: { homeCurrency: 'GBP' } })
      const d = saveDraft(k.ctx, k.userId, { kind: 'goal', params: { name: 'Holiday', target, date: '2027-03-31' }, authority: {} })
      const req = requestProgramApproval(k.ctx, k.userId, d.programId, ['schedule-over-limit'])
      approveWithPasskey(k.db, k.userId, req.approvalId, k.clock.now())
      activateProgram(k.ctx, k.userId, d.programId, req.approvalId)
      k.clock.advance(istInstant('2026-12-02', '10:00') + 1000 - k.clock.now())
      for (let i = 0; i < 2; i++) { schedulerTick(k.ctx); triggerTick(k.ctx); runTick(k.ctx); await stepAllActions(k.ctx); await k.venues.rail.tick(); await stepAllActions(k.ctx); runTick(k.ctx) }
      const run = k.db.get<{ id: string }>(`SELECT id FROM runs WHERE program_id = ? AND state = 'awaiting_approval'`, d.programId)!
      const r = requestRunApproval(k.ctx, k.userId, run.id)
      return { r, stepUp: Number((parsed(r.document).protective as { stepUp: string }).stepUp) }
    }
    const big = await runOf(500_000) // GBP 5,000.00 in four contributions of GBP 1,250.00
    expect([big.stepUp, big.r.requiresStepUp]).toEqual([8_100, true])
    const small = await runOf(20_000) // GBP 200.00 in four of GBP 50.00
    expect([small.stepUp, small.r.requiresStepUp]).toEqual([8_100, false])
  })
})

describe('the readiness page carries the protective table\'s band test, in plain words (ADR-5 decision 9; review m7)', () => {
  it('at the recorded references nothing has drifted, and the line says so without naming a provider', () => {
    const v = readiness() as { protective?: { table: number; drifted: unknown[]; words: string } }
    expect(v.protective).toMatchObject({ table: 2, drifted: [] }) // version 2, at the ECB's set (R17 G-RATES)
    expect(v.protective!.words).toMatch(/^Every protective amount \(table version 2, worked out on 2026-12-14 at the recorded reference rates\) is within its band/)
    expect(v.protective!.words).not.toMatch(/FBIL|RBI|ECB|HKMA|Frankfurter|https?:/)
  })
  it('a drift is named, row and currency, with what it needs', () => {
    expect(driftWords([{ row: 'least-goal', currency: 'USD', figure: 110n, rule: 120n, step: 10n, why: 'below', exact: '2000/17' }])).toBe('One protective amount has drifted outside its band at today\'s reference rates (least goal in USD): a new version of the table is needed before it is used again.')
  })
})
