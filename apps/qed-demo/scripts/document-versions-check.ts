/**
 * R17 DOCV (review N1): a READ-ONLY check of stored data against the closed lists of signed-document versions
 * (server/document-versions.ts). It opens the database read-only, reads every stored approval and every stored instruction version, and
 * reports each group this build would refuse: where it is, the purpose or family, the reason (an unknown purpose, a version that is not
 * on the list, a document that no longer matches its hash) and how many. It never prints a document's content, only a version's
 * number or its type. Exit 0: nothing would be refused. Exit 1: something would. Exit 2: it could not run.
 *
 *   node scripts/document-versions-check.ts <path to a COPY of the database>
 *
 * Run it on a copy of production before any release that carries a change to the lists (docs/DEPLOY.md, section 7).
 */
import { DatabaseSync } from 'node:sqlite'
import { approvalDocumentFamily, approvalReadProblem, tryReadDocument } from '../server/document-versions.ts'

export interface Finding { where: 'approvals' | 'program_versions'; purpose: string; reason: string; count: number }

/** What may be said about a refused version: its number, or only its type. */
const versionWord = (text: string): string => {
  try {
    const v = (JSON.parse(text) as { v?: unknown } | null)?.v
    return typeof v === 'number' && Number.isFinite(v) ? `version ${v}` : v === undefined ? 'no version field' : `a version of type ${Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v}`
  } catch { return 'not readable text' }
}

export function documentVersionFindings(db: DatabaseSync): Finding[] {
  const groups = new Map<string, Finding>()
  const note = (where: Finding['where'], purpose: string, reason: string): void => {
    const key = `${where}|${purpose}|${reason}`, g = groups.get(key)
    if (g) g.count++; else groups.set(key, { where, purpose, reason, count: 1 })
  }
  for (const r of db.prepare('SELECT purpose, document, doc_hash FROM approvals').all() as { purpose: string; document: string; doc_hash: string }[]) {
    const bad = approvalReadProblem(r)
    if (!bad) continue
    note('approvals', approvalDocumentFamily(r.purpose) === null ? `(unknown purpose: ${r.purpose.slice(0, 40)})` : r.purpose, bad.code === 'approval_corrupt' ? 'the document does not match its hash' : approvalDocumentFamily(r.purpose) === null ? 'a purpose this build does not read' : versionWord(r.document))
  }
  for (const r of db.prepare('SELECT document FROM program_versions').all() as { document: string }[]) {
    if ('problem' in tryReadDocument('instruction', r.document)) note('program_versions', 'instruction', versionWord(r.document))
  }
  return [...groups.values()].sort((a, b) => `${a.where}${a.purpose}${a.reason}`.localeCompare(`${b.where}${b.purpose}${b.reason}`))
}

/** Runs the check on a database file; returns the exit code and the lines to print. */
export function runCheck(path: string | undefined): { code: number; lines: string[] } {
  if (!path) return { code: 2, lines: ['usage: node scripts/document-versions-check.ts <path to a COPY of the database>'] }
  let db: DatabaseSync
  try { db = new DatabaseSync(path, { readOnly: true, timeout: 5000 }) } catch (e) { return { code: 2, lines: [`could not open ${path} read-only: ${(e as Error).message}`] } }
  try {
    const found = documentVersionFindings(db)
    if (!found.length) return { code: 0, lines: ['every stored document is of a version this build reads'] }
    return { code: 1, lines: [...found.map((f) => `${f.where}  ${f.purpose}  ${f.reason}  x${f.count}`), `${found.reduce((n, f) => n + f.count, 0)} stored document(s) this build would refuse. Do not release until each group is understood.`] }
  } catch (e) { return { code: 2, lines: [`could not read ${path}: ${(e as Error).message}`] } } finally { db.close() }
}

if (import.meta.main) {
  const r = runCheck(process.argv[2])
  for (const l of r.lines) console.log(l)
  process.exit(r.code)
}
