import { createApproval, getApproval } from './approvals.ts'
import { approvalDocumentFamily, DOCUMENT_FAMILIES, documentVersionProblem } from './document-versions.ts'
import { sha256hex } from './receipts.ts'
import { approveWithPasskey } from './test-passkey.ts'
import type { Kit } from './testkit.ts'

/** Shared by the R17 DOCV tests: the values a document's `v` must never be read as, and a format 3 shaped as format 2 plus more. */
/**
 * Every value that is not a version this build reads, as a JSON document could carry it. R17 EXCHANGE: format 3 now exists for seven
 * families (server/document-format3.ts), so the future version these tests stand for is 4; a "version 3" that is not complete, and a
 * version 3 of the four families never written in format 2, are refused by name in document-format3.r17-exchange.test.ts.
 */
export const UNKNOWN_VERSIONS: [string, unknown][] = [
  ['4', 4], ['0', 0], ['-1', -1], ['the string "2"', '2'], ['2.5', 2.5], ['null', null], ['true', true], ['false', false], ['[2]', [2]], ['{}', {}], ['the string "1"', '1'], ['99', 99],
]
/** The text a refusal must carry to name a version. */
export const named = (v: unknown): string => JSON.stringify(v)
/** A document that says it is version 3 but is not one this build writes (no money mode; a protective block naming no table it has): refused by name (R17 EXCHANGE). */
export const format3 = (format2: Record<string, unknown>): Record<string, unknown> => ({ ...format2, v: 3, protective: { table: 'v1', sizePaise: 1 }, worstRate: '1.00000000', authorityVersion: 2 })

export const sha = sha256hex
/**
 * An approval as a writer of the database could leave one. A document of a version this build cannot read can never be created or SIGNED
 * through the code (review M1), so it is made readable, signed if asked, and then its document is replaced, with a hash that matches it.
 */
export function stored(k: Kit, purpose: string, doc: Record<string, unknown>, o: { subject?: string; sign?: boolean } = {}) {
  const fam = approvalDocumentFamily(purpose)
  const readable = fam !== null && documentVersionProblem(fam, doc) === null
  const first = fam === null ? undefined : DOCUMENT_FAMILIES[fam].reads.find((r) => r !== 'absent')
  const { v: _v, ...rest } = doc
  const good = readable ? doc : first === undefined ? rest : { ...rest, v: first }
  const subject = o.subject ?? `${purpose}:x`
  if (fam === null) {  // a purpose this build does not read cannot be created either: written straight into the table
    const text = JSON.stringify(doc), id = `apr_raw_${purpose}`
    k.db.run('INSERT INTO approvals (id, user_id, purpose, subject, document, doc_hash, nonce, requires_stepup, created_at, expires_at, required_signers, confirmed_at, method, evidence_json) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 1, ?, ?, ?)', id, k.userId, purpose, subject, text, sha(text), 'n', k.clock.now(), k.clock.now() + 600_000, k.clock.now(), 'passkey', '{}')
    return getApproval(k.db, k.userId, id)!
  }
  const ap = createApproval(k.db, k.userId, { purpose, subject, document: JSON.stringify(good), requiresStepUp: false }, k.clock.now())
  if (o.sign) approveWithPasskey(k.db, k.userId, ap.id, k.clock.now())
  if (!readable) { const t = JSON.stringify(doc); k.db.run('UPDATE approvals SET document = ?, doc_hash = ? WHERE id = ?', t, sha(t), ap.id) }
  return getApproval(k.db, k.userId, ap.id)!
}
