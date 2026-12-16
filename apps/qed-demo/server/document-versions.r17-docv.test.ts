/**
 * R17 DOCV (ADR-5 amendment A1, first part): ONE closed list of the versions of each signed document this build reads.
 * A version not on the list is refused BY NAME; nothing falls through to "format 1".
 *
 *   npx vitest run server/document-versions.r17-docv.test.ts --maxWorkers=2
 */
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { AppError } from './core.ts'
import { UNKNOWN_VERSIONS, named } from './document-versions.r17-docv.fixtures.ts'
import { APPROVAL_PURPOSES, approvalDocumentFamily, approvalReadProblem, readApprovalDocument, tryReadApprovalDocument, approvalDocumentFormat, DOCUMENT_FAMILIES, documentFormat, documentVersionProblem, FAMILY_NAMES } from './document-versions.ts'

describe('the closed lists', () => {
  it('names every family, each with a non-empty list of versions this build reads', () => {
    expect([...FAMILY_NAMES].sort()).toEqual(['action', 'chain-closing', 'cnhk-order', 'commerce-mandate', 'fx-conversion', 'goal-release', 'instruction', 'netting-payment', 'run-approval', 'vault-proposal', 'xb-payment'])
    for (const f of FAMILY_NAMES) expect(DOCUMENT_FAMILIES[f].reads.length).toBeGreaterThan(0)
  })

  it('the lists are exactly what the writers have ever written (git history, `v:` in each writer)', () => {
    const reads = (f: (typeof FAMILY_NAMES)[number]) => [...DOCUMENT_FAMILIES[f].reads]
    // R17 EXCHANGE (ADR-5 A1, second part): the seven families written in format 2 are written in format 3 now
    expect(reads('action')).toEqual([1, 2, 3])
    expect(reads('instruction')).toEqual([1, 2, 3])
    expect(reads('run-approval')).toEqual([1, 2, 3])
    expect(reads('goal-release')).toEqual([1, 2, 3])
    expect(reads('vault-proposal')).toEqual([1, 2, 3])
    expect(reads('fx-conversion')).toEqual([2, 3])
    expect(reads('xb-payment')).toEqual([2, 3])
    expect(reads('commerce-mandate')).toEqual([1])
    expect(reads('chain-closing')).toEqual([1])
    expect(reads('netting-payment')).toEqual(['absent'])
    expect(reads('cnhk-order')).toEqual(['absent'])
  })

  it('maps every purpose that createApproval is given in production to its family', () => {
    expect(approvalDocumentFamily('action')).toBe('action')
    expect(approvalDocumentFamily('run')).toBe('run-approval')
    expect(approvalDocumentFamily('program-version')).toBe('instruction')
    expect(approvalDocumentFamily('goal-release')).toBe('goal-release')
    expect(approvalDocumentFamily('rail')).toBe('vault-proposal')
    expect(approvalDocumentFamily('fx-conversion')).toBe('fx-conversion')
    expect(approvalDocumentFamily('xb-payment')).toBe('xb-payment')
    expect(approvalDocumentFamily('commerce-mandate')).toBe('commerce-mandate')
    expect(approvalDocumentFamily('chain-closing')).toBe('chain-closing')
    expect(approvalDocumentFamily('netting')).toBe('netting-payment')
    expect(approvalDocumentFamily('cnhk-order')).toBe('cnhk-order')
    expect(approvalDocumentFamily('something-else')).toBeNull()
    expect([...APPROVAL_PURPOSES].sort()).toEqual(['action', 'chain-closing', 'cnhk-order', 'commerce-mandate', 'fx-conversion', 'goal-release', 'netting', 'program-version', 'rail', 'run', 'xb-payment'])
  })
})

describe('documentFormat', () => {
  it('reads the formats it knows, to the same number as before', () => {
    expect(documentFormat('action', { v: 1 })).toBe(1)
    expect(documentFormat('action', { v: 2 })).toBe(2)
    expect(documentFormat('instruction', { v: 2 })).toBe(2)
    expect(documentFormat('fx-conversion', { v: 2 })).toBe(2)
    expect(documentFormat('commerce-mandate', { v: 1 })).toBe(1)
    expect(documentFormat('netting-payment', { kind: 'netting-payment' })).toBe(1)
  })

  for (const f of FAMILY_NAMES) {
    for (const [label, v] of UNKNOWN_VERSIONS) {
      it(`${f}: refuses version ${label} by name`, () => {
        const doc = { v, kind: 'x', currency: 'USD' }
        let err: unknown
        try { documentFormat(f, doc) } catch (e) { err = e }
        expect(err).toBeInstanceOf(AppError)
        const e = err as AppError
        expect(e.code).toBe('document_version_unknown')
        expect(e.message).toContain(f)
        expect(e.message).toContain(named(v))
        expect(documentVersionProblem(f, doc)).toContain(named(v))
      })
    }
    it(`${f}: refuses a format 3 shape (format 2 and more fields, v: 3)`, () => {
      expect(() => documentFormat(f, { v: 3, kind: f, currency: 'USD', thresholds: { currency: 'USD' }, protective: { table: 1 }, foreign: { currency: 'USD' } })).toThrow(/3/)
    })
    it(`${f}: refuses what is not an object, naming it`, () => {
      for (const d of [null, [], 'text', 7]) expect(() => documentFormat(f, d)).toThrow(AppError)
    })
  }

  it('a version present on a family whose format 1 is "no version field" is refused, including v: 1', () => {
    expect(() => documentFormat('netting-payment', { v: 1 })).toThrow(/netting-payment.*1/)
    expect(() => documentFormat('cnhk-order', { v: 2 })).toThrow(/cnhk-order.*2/)
  })

  it('versions not on a family\'s list are refused though another family reads them', () => {
    expect(() => documentFormat('fx-conversion', { v: 1 })).toThrow(/fx-conversion.*1/)
    expect(() => documentFormat('commerce-mandate', { v: 2 })).toThrow(/commerce-mandate.*2/)
  })

  it('a document given as text is parsed; text that is not JSON is refused', () => {
    expect(documentFormat('action', '{"v":2}')).toBe(2)
    expect(() => documentFormat('action', '{"v":3}')).toThrow(/3/)
    expect(() => documentFormat('action', 'not json')).toThrow(AppError)
  })

  it('a null-prototype or inherited "v" is not read: only the document\'s own field counts', () => {
    const o = Object.create({ v: 2 }) as object
    expect(() => documentFormat('fx-conversion', o)).toThrow(AppError)
  })
})

describe('no "no field" entry without a writer (review m5)', () => {
  it('only the netting payment and the China and Hong Kong order list "absent", and each names the writer that writes no field', () => {
    const absent = FAMILY_NAMES.filter((f) => (DOCUMENT_FAMILIES[f].reads as readonly unknown[]).includes('absent'))
    expect(absent.sort()).toEqual(['cnhk-order', 'netting-payment'])
    expect(DOCUMENT_FAMILIES['netting-payment'].why).toContain('netting.ts')
    expect(DOCUMENT_FAMILIES['cnhk-order'].why).toContain('cn-hk-desk.ts')
  })
  it('an action or vault document with no version is refused (every writer has stated v since its first commit)', () => {
    expect(() => documentFormat('action', { economicId: 'x' })).toThrow(/action request states no version/)
    expect(() => documentFormat('vault-proposal', { terms: {} })).toThrow(/vault-proposal request states no version/)
  })
})

describe('an unknown purpose is refused by name, everywhere (review M2)', () => {
  it('through every door', () => {
    const doc = JSON.stringify({ v: 1 })
    expect(() => approvalDocumentFormat('fx', doc)).toThrow(/"fx"/)
    expect(() => readApprovalDocument({ purpose: 'fx', document: doc })).toThrow(/"fx"/)
    expect(tryReadApprovalDocument({ purpose: 'fx', document: doc })).toMatchObject({ problem: expect.stringContaining('"fx"') })
    expect(approvalReadProblem({ purpose: 'fx', document: doc })).toMatchObject({ code: 'document_version_unknown' })
  })
})

describe('order and words (review m7)', () => {
  const doc = JSON.stringify({ v: 3 })
  it('integrity first: a tampered document reports corruption (500), even when its version is unknown', () => {
    const e = (() => { try { readApprovalDocument({ purpose: 'action', document: doc, doc_hash: 'f'.repeat(64) }) } catch (x) { return x as AppError } return null })()
    expect([e?.status, e?.code]).toEqual([500, 'approval_corrupt'])
  })
  it('then purpose and version, by name; the document is returned only when all hold', () => {
    const text = JSON.stringify({ v: 2, economicId: 'e' })
    const ok = readApprovalDocument({ purpose: 'action', document: text, doc_hash: createHash('sha256').update(text).digest('hex') })
    expect([ok.family, ok.format, ok.doc.economicId]).toEqual(['action', 2, 'e'])
  })
  it('says "An action" and "An instruction", and never tells a person to approve again with a passkey', () => {
    const msgs = [documentVersionProblem('action', { v: 3 }), documentVersionProblem('instruction', { v: 3 }), documentVersionProblem('fx-conversion', { v: 3 })] as string[]
    expect(msgs[0]).toMatch(/^An action request of version 3 was made by a version of QED this one cannot read/)
    expect(msgs[1]).toMatch(/^An instruction request of version 3/)
    expect(msgs[2]).toMatch(/^A fx-conversion request of version 3/)
    for (const m of msgs) { expect(m).toContain('It cannot be signed or run here.'); expect(m).not.toMatch(/passkey|approve again/i) }
  })
})
