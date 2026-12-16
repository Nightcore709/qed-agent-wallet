/**
 * Exporting a case to the partner (R17 RISK lane, RR-7.3). QED does not file: the partner files (research rows IN-075, US-005, UK-003, EU-003).
 *
 * THE RULE (ADR-3 round 2, relayed by the lead on 10 Dec 2026): NO PERSONAL DATA GOES INTO AN OUTBOX ROW. A row carries references; the partner adapter
 * resolves them at send time, when it makes the call. So a case export is built from references only: the household by its opaque id, the detection date, the
 * rules that fired, and each piece of evidence by kind, reference, hash and counts. `personalDataIn` scans a document and names anything that looks like a
 * name field, an e-mail address, a phone number or a payment handle; a build that finds one refuses to write.
 *
 * WHERE IT GOES. Until the adapters framework's round 2 has merged (the outbox, where `writeOutbox` spends one approval per row), a case goes to a HELD EXPORT
 * FILE: a JSON file in a folder the operator owns, mode 0600, written once and never over an earlier one. `outboxRequestFor` already builds the request the
 * outbox will take, so the day the framework merges the write is one call. Nothing here sends anything to anyone.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { AppError, type Db, parse } from '../core.ts'
import { canonical } from '../../shared/sha256.ts'
import { caseDeadlines } from '../risk/clocks.ts'
import { RISK_TABLE_SHA256, RISK_TABLE_VERSION } from '../risk/table.ts'
import { appendEvidence, evidenceOf, getCase, verifyCase } from './cases.ts'

export const CASE_EXPORT_FORMAT = 'qed-case-export-1'

export interface CaseExport {
  format: typeof CASE_EXPORT_FORMAT
  caseId: string
  kind: string
  /** An opaque reference the partner adapter resolves at send time. Never a name, handle, e-mail or number. */
  householdRef: string
  market: string
  detectedAt: string
  ruleIds: string[]
  riskTable: { version: string; sha256: string }
  evidence: { seq: number; at: string; kind: string; ref: string; summary: unknown; hash: string }[]
  chainHead: string
  clocks: { id: string; to: string; dueAt: string | null; needsLegalReview: boolean }[]
  /** What this export is not: said in the file so a reader of it alone is not misled. */
  note: string
}

const iso = (ms: number): string => new Date(ms).toISOString()

export function buildCaseExport(db: Db, caseId: string): CaseExport {
  const c = getCase(db, caseId)
  if (!c) throw new AppError(404, 'not_found', 'No such case.')
  const v = verifyCase(db, caseId)
  if (!v.ok) throw new AppError(409, 'evidence_broken', `The evidence chain of this case does not verify (${v.problem}), so it is not exported.`)
  const doc: CaseExport = {
    format: CASE_EXPORT_FORMAT, caseId: c.id, kind: c.kind, householdRef: c.user_id, market: c.market, detectedAt: iso(c.detected_at), ruleIds: parse<string[]>(c.rule_ids_json, []),
    riskTable: { version: RISK_TABLE_VERSION, sha256: RISK_TABLE_SHA256},
    evidence: evidenceOf(db, caseId).map((e) => ({ seq: e.seq, at: iso(e.ts), kind: e.kind, ref: e.ref, summary: parse(e.summary_json, {}), hash: e.hash })),
    chainHead: v.head,
    clocks: caseDeadlines(c.market, c.detected_at).map((d) => ({ id: d.clock.id, to: d.clock.to, dueAt: d.dueAt === null ? null : iso(d.dueAt), needsLegalReview: d.clock.needsLegalReview })),
    note: 'References only. The partner resolves them. QED files nothing; the partner decides whether and what to report.',
  }
  const bad = personalDataIn(doc)
  if (bad.length) throw new AppError(500, 'personal_data_in_export', `The export would carry personal data (${bad.join('; ')}), so it was not written.`)
  return doc
}

const NAME_KEY = /^(name|display_?name|handle|e-?mail|phone|mobile|address|payee|payee_?name|beneficiary|account|iban|upi|vpa|pan|aadhaar|ssn|dob|birth)/i
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/
const PHONE = /(?<![\w-])\+?\d[\d\s().-]{8,}\d(?![\w-])/
/** Paths in a document whose key names a person or whose value looks like an e-mail, a payment handle or a phone number. */
export function personalDataIn(doc: unknown, path = '$'): string[] {
  if (typeof doc === 'string') return EMAIL.test(doc) ? [`${path} looks like an e-mail address or a payment handle`] : PHONE.test(doc) && !/^[0-9a-f]{32,}$/i.test(doc) && !/^\d{4}-\d\d-\d\d/.test(doc) ? [`${path} looks like a phone number`] : []
  if (Array.isArray(doc)) return doc.flatMap((x, i) => personalDataIn(x, `${path}[${i}]`))
  if (doc && typeof doc === 'object') return Object.entries(doc).flatMap(([k, v]) => [...(NAME_KEY.test(k) ? [`${path}.${k} is named like a personal field`] : []), ...personalDataIn(v, `${path}.${k}`)])
  return []
}

/** The request the outbox will take once the framework's round 2 has merged: references only, with the hash of the document the partner will fetch. */
export function outboxRequestFor(db: Db, caseId: string): { port: 'cases'; operation: 'report'; caseId: string; householdRef: string; documentSha256: string; chainHead: string } {
  const doc = buildCaseExport(db, caseId)
  return { port: 'cases', operation: 'report', caseId, householdRef: doc.householdRef, documentSha256: createHash('sha256').update(canonical(doc)).digest('hex'), chainHead: doc.chainHead }
}

/** Write the export to the held folder (mode 0600), once. Returns the path and the file's SHA-256. Never overwrites an earlier file. */
export function writeHeldExport(db: Db, caseId: string, dir: string, now: number): { path: string; sha256: string } {
  const doc = buildCaseExport(db, caseId)
  const text = `${JSON.stringify(doc, null, 2)}\n`
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const path = join(dir, `${caseId}-${doc.chainHead.slice(0, 12)}.json`)
  if (existsSync(path)) throw new AppError(409, 'already_exported', 'This case was already exported at this point in its evidence.')
  writeFileSync(path, text, { mode: 0o600, flag: 'wx' })
  const sha256 = createHash('sha256').update(text).digest('hex')
  db.tx(() => {
    db.run('UPDATE cases SET export_path = ?, export_head = ? WHERE id = ?', path, doc.chainHead, caseId)
    appendEvidence(db, caseId, { kind: 'export', ref: sha256, summary: { held: true, head: doc.chainHead } }, now)
  })
  return { path, sha256 }
}
