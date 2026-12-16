/**
 * Cases, their hash-chained evidence, their export and their closing (R17 RISK lane, RR-7.3).
 */
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { makeKit, T0 } from '../testkit.ts'
import { appendEvidence, closeCase, evidenceOf, openCase, verifyCase } from './cases.ts'
import { installFakeConsole } from './four-eyes-fake.ts'
import { actionHash, setFourEyesVerifier } from './four-eyes.ts'
import { buildCaseExport, outboxRequestFor, personalDataIn, writeHeldExport } from './export.ts'
import { dropTrigger } from '../pg-sql.fixtures.ts'

afterEach(() => setFourEyesVerifier(null))
const open = (k: ReturnType<typeof makeKit>, subject = 'act_1') => openCase(k.db, { userId: k.userId, kind: 'suspicion', ruleIds: ['velocity-day-sum', 'new-payee'], subject: { kind: 'payment', id: subject }, openedBy: 'rule', now: T0 })

describe('a case and its evidence chain', () => {
  it('is opened once for one subject, with a detection date and the household\'s market (India unless it declared another)', () => {
    const k = makeKit(); const c = open(k)
    expect(open(k).id).toBe(c.id)
    expect(c).toMatchObject({ kind: 'suspicion', state: 'open', detected_at: T0, market: 'IN', opened_by: 'rule' })
    expect(JSON.parse(c.rule_ids_json)).toEqual(['new-payee', 'velocity-day-sum'])
  })
  it('chains each piece of evidence to the one before it, and verifies', () => {
    const k = makeKit(); const c = open(k)
    appendEvidence(k.db, c.id, { kind: 'assessment', ref: 'rsk_1', summary: { outcome: 'operator' } }, T0 + 1)
    appendEvidence(k.db, c.id, { kind: 'payment', ref: 'act_1' }, T0 + 2)
    const rows = evidenceOf(k.db, c.id)
    expect(rows.map((r) => r.seq)).toEqual([1, 2])
    expect(rows[1]!.prev_hash).toBe(rows[0]!.hash)
    expect(verifyCase(k.db, c.id)).toMatchObject({ ok: true, count: 2, head: rows[1]!.hash })
  })
  it('evidence cannot be changed or deleted, and a row altered behind the triggers breaks the chain at that row', () => {
    const k = makeKit(); const c = open(k)
    appendEvidence(k.db, c.id, { kind: 'payment', ref: 'act_1' }, T0 + 1); appendEvidence(k.db, c.id, { kind: 'note', ref: 'n' }, T0 + 2)
    expect(() => k.db.run('UPDATE case_evidence SET ref = ? WHERE case_id = ?', 'x', c.id)).toThrowError(/append-only/)
    expect(() => k.db.run('DELETE FROM case_evidence WHERE case_id = ?', c.id)).toThrowError(/append-only/)
    dropTrigger(k.db, 'case_evidence_no_update')
    k.db.run('UPDATE case_evidence SET ref = ? WHERE case_id = ? AND seq = 1', 'forged', c.id)
    expect(verifyCase(k.db, c.id)).toMatchObject({ ok: false, problem: 'evidence 1 was changed' })
  })
  it('what a case was opened on never changes, a case is never deleted, and a closed case is not reopened', () => {
    const k = makeKit(); const c = open(k)
    expect(() => k.db.run('UPDATE cases SET detected_at = 1 WHERE id = ?', c.id)).toThrowError(/never changes/)
    expect(() => k.db.run('DELETE FROM cases WHERE id = ?', c.id)).toThrowError(/kept/)
    const fc0 = installFakeConsole(); const h0 = actionHash('case.close', c.id, k.userId); fc0.sign('op_a', h0); fc0.sign('op_b', h0)
    closeCase(k.db, c.id, { actionHash: h0, proposer: 'op_a', approver: 'op_b' }, T0 + 5)
    expect(() => k.db.run(`UPDATE cases SET state = 'open' WHERE id = ?`, c.id)).toThrowError(/stays closed/)
  })
  it('closing needs two operators over this case\'s hash; the household\'s own person cannot be one', () => {
    const k = makeKit(); const c = open(k)
    const ok = { actionHash: actionHash('case.close', c.id, k.userId), proposer: 'op_a', approver: 'op_b' }
    expect(() => closeCase(k.db, c.id, ok, T0)).toThrowError(/No operator console/)
    const fc = installFakeConsole()
    expect(() => closeCase(k.db, c.id, { ...ok, approver: 'op_a' }, T0)).toThrowError(/two different/)
    expect(() => closeCase(k.db, c.id, { ...ok, approver: k.userId }, T0)).toThrowError(/own household/)
    // a MEMBER of the household (a person, not the workspace's id) is no operator of it either (round 3)
    k.db.run(`INSERT INTO users (id, handle, display_name, pw_hash, created_at, kind) VALUES ('usr_member', 'usr_member', 'Member', '!', ?, 'person') ON CONFLICT DO NOTHING`, T0)
    k.db.run(`INSERT INTO memberships (workspace_id, person_id, role, created_at) VALUES (?, 'usr_member', 'owner', ?) ON CONFLICT DO NOTHING`, k.userId, T0)
    fc.sign('usr_member', ok.actionHash); fc.sign('op_a', ok.actionHash)
    expect(() => closeCase(k.db, c.id, { ...ok, approver: 'usr_member' }, T0)).toThrowError(/own household/)
    expect(() => closeCase(k.db, c.id, { ...ok, actionHash: actionHash('case.close', 'other', k.userId) }, T0)).toThrowError(/different action/)
    fc.sign('op_a', ok.actionHash)
    expect(() => closeCase(k.db, c.id, ok, T0)).toThrowError(/not proven/) // only one of the two signed
    fc.sign('op_b', ok.actionHash)
    const closed = closeCase(k.db, c.id, ok, T0 + 9)
    expect(closed).toMatchObject({ state: 'closed', closed_at: T0 + 9 })
    expect(JSON.parse(closed.closed_by_json!)).toEqual({ proposer: 'op_a', approver: 'op_b' })
    expect(verifyCase(k.db, c.id).ok).toBe(true)
  })
})

describe('the export: references only, to a held file, never to a household', () => {
  it('holds the household by its opaque id, the rules, the evidence by reference and hash, the chain head and the market\'s clocks, and no personal data', () => {
    const k = makeKit(); k.db.run(`UPDATE users SET display_name = 'Meera Iyer' WHERE id = ?`, k.userId)
    const c = open(k); appendEvidence(k.db, c.id, { kind: 'payment', ref: 'act_1', summary: { purpose: 'spend' } }, T0 + 1)
    const doc = buildCaseExport(k.db, c.id)
    expect(doc).toMatchObject({ format: 'qed-case-export-1', caseId: c.id, householdRef: k.userId, market: 'IN', ruleIds: ['new-payee', 'velocity-day-sum'] })
    expect(doc.evidence).toHaveLength(1)
    expect(doc.clocks.map((x) => x.id)).toEqual(['in.fiu-suspicious'])
    expect(personalDataIn(doc)).toEqual([])
    expect(JSON.stringify(doc)).not.toContain('Meera')
  })
  it('personalDataIn catches a name field, an e-mail, a payment handle and a phone number', () => {
    expect(personalDataIn({ payeeName: 'x' })).toHaveLength(1)
    expect(personalDataIn({ a: 'write to meera@example.com' })).toHaveLength(1)
    expect(personalDataIn({ a: 'pay ravi@okbank' })).toHaveLength(1)
    expect(personalDataIn({ a: 'call +91 98765 43210' })).toHaveLength(1)
    expect(personalDataIn({ at: '2026-12-10T10:00:00.000Z', hash: 'a'.repeat(64), id: 'case_01ABCDEF' })).toEqual([])
  })
  it('an evidence summary that carried a name stops the export: it is not written', () => {
    const k = makeKit(); const c = open(k)
    appendEvidence(k.db, c.id, { kind: 'note', ref: 'n', summary: { beneficiary: 'Someone' } }, T0 + 1)
    expect(() => buildCaseExport(k.db, c.id)).toThrowError(/personal data/)
  })
  it('a broken evidence chain is not exported', () => {
    const k = makeKit(); const c = open(k); appendEvidence(k.db, c.id, { kind: 'payment', ref: 'a' }, T0 + 1)
    dropTrigger(k.db, 'case_evidence_no_update'); k.db.run('UPDATE case_evidence SET kind = ? WHERE case_id = ?', 'x', c.id)
    expect(() => buildCaseExport(k.db, c.id)).toThrowError(/does not verify/)
  })
  it('goes to a held file with mode 0600, once, and records its hash as evidence; the outbox request the framework will take has references only', () => {
    const k = makeKit(); const c = open(k); appendEvidence(k.db, c.id, { kind: 'payment', ref: 'act_1' }, T0 + 1)
    const dir = mkdtempSync(join(tmpdir(), 'qed-held-'))
    try {
      const req = outboxRequestFor(k.db, c.id)
      expect(personalDataIn(req)).toEqual([])
      expect(req).toMatchObject({ port: 'cases', operation: 'report', householdRef: k.userId })
      const w = writeHeldExport(k.db, c.id, dir, T0 + 2)
      expect(statSync(w.path).mode & 0o777).toBe(0o600)
      expect(JSON.parse(readFileSync(w.path, 'utf8')).caseId).toBe(c.id)
      // a later export is of a later chain head (the export itself is evidence): a second file, and the first is never overwritten
      const first = readFileSync(w.path, 'utf8')
      const again = writeHeldExport(k.db, c.id, dir, T0 + 3)
      expect(again.path).not.toBe(w.path)
      expect(readFileSync(w.path, 'utf8')).toBe(first)
      expect(evidenceOf(k.db, c.id).find((e) => e.kind === 'export')).toMatchObject({ ref: w.sha256 })
      expect(verifyCase(k.db, c.id).ok).toBe(true)
      expect(k.db.get<{ export_path: string }>('SELECT export_path FROM cases WHERE id = ?', c.id)!.export_path).toBe(again.path) // the latest export
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
