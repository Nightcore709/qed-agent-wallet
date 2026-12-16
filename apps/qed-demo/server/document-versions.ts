/**
 * The closed list of the versions of each signed document this build reads (R17 DOCV; ADR-5 amendment A1, first part).
 *
 * Before this, one reader tested `doc.v === 2` and read anything else as format 1, which means rupees: a format 3 would
 * have failed open. Now every reader of a signed document asks THIS module for the format, and it either returns a
 * format from the family's list or throws, naming the family and the version it refused. Nothing here adds a format, a
 * field or a byte to any document: the lists below are what the writers have ever written (git history, `v:` in each
 * writer), and no more.
 *
 * Only this file may compare or switch on a document's version marker: server/document-versions.r17-docv.scan.test.ts
 * fails when another file does.
 *
 * "absent" is a list entry, not a default: in a family that lists it, a document with NO `v` field is format 1; every
 * other value (null, "2", 2.5, 0, a negative, true, an array, an object) is refused like any unknown version.
 *
 * R17 EXCHANGE (ADR-5 A1, second part): format 3 (server/document-format3.ts) is on the list of the seven families whose writers
 * write it. A document that says it is version 3 must BE one: it states the store's money mode, and its protective amounts with a
 * table version this build has, each figure no higher than that version's row in that currency (never trusted above the table);
 * an instruction's authority is of version 2. One that is not is refused here, by name, at every door (format3Problem).
 */
import { AppError } from './core.ts'
import { MODES } from './mode.ts'
import { PROTECTIVE_TABLES } from './protective-table.ts'
import { sha256hex } from './receipts.ts'
import { isPaperCurrency } from '../shared/currency.ts'
import type { Authority } from './types.ts'

/** How a family marks format 1 when it writes no version field. */
export const ABSENT = 'absent' as const
type Listed = number | typeof ABSENT

export type FamilyName = 'action' | 'instruction' | 'run-approval' | 'goal-release' | 'vault-proposal' | 'fx-conversion' | 'xb-payment' | 'commerce-mandate' | 'chain-closing' | 'netting-payment' | 'cnhk-order'

interface Family {
  /** The `purpose` an approval of this family is made with (server/approvals.ts createApproval). */
  readonly purpose: string
  /** The versions this build reads, and nothing else. */
  readonly reads: readonly Listed[]
  /** The format a document with no version field is read as, where "absent" is listed. */
  readonly absentIs?: number
  /** Why the list is what it is. */
  readonly why: string
}

export const DOCUMENT_FAMILIES: { readonly [F in FamilyName]: Family } = {
  action: { purpose: 'action', reads: [1, 2, 3], why: 'owner.ts previewAction wrote `v: 1` from its first commit (c3aba8b9), `v: 2` since 766c41d1 (states its currency), and `v: 3` since R17 (format 3: the money mode and the protective amounts); no writer ever wrote an action document without `v`' },
  instruction: { purpose: 'program-version', reads: [1, 2, 3], why: 'programs.ts AuthDoc: 1 clock times in India Standard Time, 2 states its zone (R13), 3 the money mode, the protective amounts and an authority of version 2 (R17)' },
  'run-approval': { purpose: 'run', reads: [1, 2, 3], why: 'runner.ts: v 1 until 766c41d1, v 2 (currency and zone) since, v 3 (format 3) since R17' },
  'goal-release': { purpose: 'goal-release', reads: [1, 2, 3], why: 'goals.ts: v 1 until 766c41d1, v 2 (currency) since, v 3 (format 3) since R17' },
  'vault-proposal': { purpose: 'rail', reads: [1, 2, 3], why: 'rail.ts: v 1 until ec1eb1d9, v 2 (names the vault) since, v 3 (format 3) since R17; every writer states v' },
  'fx-conversion': { purpose: 'fx-conversion', reads: [2, 3], why: 'fx.ts wrote v 2 until R17 and v 3 (format 3) since; never v 1' },
  'xb-payment': { purpose: 'xb-payment', reads: [2, 3], why: 'abroad.ts wrote v 2 until R17 and v 3 (format 3) since; never v 1' },
  'commerce-mandate': { purpose: 'commerce-mandate', reads: [1], why: 'commerce.ts has only ever written v 1' },
  'chain-closing': { purpose: 'chain-closing', reads: [1], why: 'chain-books.ts has only ever written v 1' },
  'netting-payment': { purpose: 'netting', reads: [ABSENT], absentIs: 1, why: 'netting.ts writes no version field' },
  'cnhk-order': { purpose: 'cnhk-order', reads: [ABSENT], absentIs: 1, why: 'cn-hk-desk.ts writes no version field' },
}

export const FAMILY_NAMES = Object.keys(DOCUMENT_FAMILIES) as FamilyName[]

const BY_PURPOSE = new Map<string, FamilyName>(FAMILY_NAMES.map((f) => [DOCUMENT_FAMILIES[f].purpose, f]))
/** The ONE closed list of approval purposes this build reads (one per family). */
export const APPROVAL_PURPOSES: readonly string[] = FAMILY_NAMES.map((f) => DOCUMENT_FAMILIES[f].purpose)
/** The family of the document an approval made for this purpose holds, or null for a purpose this build does not read. */
export const approvalDocumentFamily = (purpose: string): FamilyName | null => BY_PURPOSE.get(purpose) ?? null

const show = (v: unknown): string => { try { const t = JSON.stringify(v); return t === undefined ? String(v) : t.length > 40 ? `${t.slice(0, 40)}…` : t } catch { return 'a value that cannot be shown' } }
const listText = (f: Family): string => f.reads.map((r) => (r === ABSENT ? 'no version field' : String(r))).join(', ')
const article = (w: string): string => (/^[aeiou]/i.test(w) ? 'An' : 'A')
/** What a person is told: the request was made by a version of QED this one cannot read; signing cannot help. */
const CANNOT = 'It cannot be signed or run here.'

type Judged = { format: number; doc: Record<string, unknown>; problem?: undefined } | { format?: undefined; doc?: undefined; problem: string }
function judge(family: FamilyName, document: unknown): Judged {
  const f = DOCUMENT_FAMILIES[family]
  let doc = document
  if (typeof doc === 'string') { try { doc = JSON.parse(doc) as unknown } catch { return { problem: `${article(family)} ${family} request is not readable text, so its version cannot be read: it was made by a version of QED this one cannot read. ${CANNOT}` } } }
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) return { problem: `${article(family)} ${family} request must be an object; it is ${show(doc)}, so its version cannot be read: it was made by a version of QED this one cannot read. ${CANNOT}` }
  const obj = doc as Record<string, unknown>
  if (!Object.hasOwn(obj, 'v')) return f.reads.includes(ABSENT) ? { format: f.absentIs!, doc: obj } : { problem: `${article(family)} ${family} request states no version (this one reads ${listText(f)}): it was made by a version of QED this one cannot read. ${CANNOT}` }
  const v = obj.v
  if (typeof v === 'number' && Number.isInteger(v) && (f.reads as readonly unknown[]).includes(v)) {
    const incomplete = v === 3 ? format3Problem(family, obj) : null
    return incomplete === null ? { format: v, doc: obj } : { problem: `${article(family)} ${family} request of version 3 was made by a version of QED this one cannot read: ${incomplete}. ${CANNOT}` }
  }
  return { problem: `${article(family)} ${family} request of version ${show(v)} was made by a version of QED this one cannot read (this one reads ${listText(f)}). ${CANNOT}` }
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)

// ------------------------------------------------------------------------------------------------ an instruction's authority (R17 EXCHANGE, review M2)

/**
 * THE closed list of the versions of an instruction's Authority (server/types.ts) this build reads, and the ONE door from its stored
 * text (program_versions.authority_json, or the authority inside an instruction's document) to an object. Version 1 states no
 * `authorityVersion` and none of version 2's fields; version 2 states `authorityVersion: 2`, its `currency` (one this build holds) and
 * its `worstRate`, which is null until two legs exist (the brief's step 5): one that names a rate is refused. Anything else is refused BY
 * NAME, never read as version 1. server/authority-door.r17-exchange.scan.test.ts fails when another file parses authority_json itself.
 */
export const AUTHORITY_VERSIONS: readonly Listed[] = [ABSENT, 2]
type AuthorityJudged = { version: 1 | 2; authority: Authority; problem?: undefined } | { version?: undefined; authority?: undefined; problem: string }
function judgeAuthority(raw: unknown): AuthorityJudged {
  let a = raw
  if (typeof a === 'string') { try { a = JSON.parse(a) as unknown } catch { return { problem: `An instruction's limits are not readable text, so their version cannot be read: they were made by a version of QED this one cannot read. ${CANNOT}` } } }
  if (!isObject(a)) return { problem: `An instruction's limits must be an object; they are ${show(a)}, so their version cannot be read. ${CANNOT}` }
  if (!Object.hasOwn(a, 'authorityVersion')) {
    if (Object.hasOwn(a, 'currency') || Object.hasOwn(a, 'worstRate')) return { problem: `An instruction's limits state a currency or a worst rate but no version (this one reads no version field, or 2). ${CANNOT}` }
    return { version: 1, authority: a as unknown as Authority }
  }
  const v = a.authorityVersion
  if (v !== 2) return { problem: `An instruction's limits of version ${show(v)} were made by a version of QED this one cannot read (this one reads no version field, or 2). ${CANNOT}` }
  if (!isPaperCurrency(a.currency)) return { problem: `An instruction's limits of version 2 state their currency as ${show(a.currency)}, which is not a currency this build holds. ${CANNOT}` }
  if (a.worstRate !== null) return { problem: `An instruction's limits of version 2 name a worst rate, and no instruction converts money yet. ${CANNOT}` }
  return { version: 2, authority: a as unknown as Authority }
}
/** An instruction's authority, read through the one door, or an AppError naming the version refused. */
export function readAuthority(text: unknown): Authority {
  const r = judgeAuthority(text)
  if (r.problem !== undefined) throw new AppError(422, 'authority_version_unknown', r.problem)
  return r.authority
}
/** The same as a verdict (never throws). */
export function tryReadAuthority(text: unknown): Authority | { problem: string } {
  const r = judgeAuthority(text)
  return r.problem !== undefined ? { problem: r.problem } : r.authority
}
/** For the readers that took "no authority" from a text they could not read (parse(..., null)): null, now also for a version refused. */
export const authorityOrNull = (text: unknown): Authority | null => judgeAuthority(text).authority ?? null
/** The version of an authority already read through the door. */
export const authorityVersionOf = (text: unknown): 1 | 2 | null => judgeAuthority(text).version ?? null
/** Smallest units as format 3 writes them: decimal text of a whole number, no sign, no leading zero, at most eighteen digits. */
const MINOR_TEXT = /^(0|[1-9][0-9]{0,17})$/
const FORMAT3_LIMITS = { newPasskeyLimit: 'new-passkey-limit', stepUp: 'step-up', passwordFreeDay: 'password-free-day' } as const
/**
 * Why a document that says it is version 3 is not one this build wrote, or null (R17 EXCHANGE, ADR-5 A1): the fields format 3 adds
 * must be there and be what this build writes. The protective figures are held to their table version's row in their currency: a
 * figure above it is refused, so a document can never carry a limit looser than the table (A5). The checks that need the store and
 * the household (its money mode is the store's; its currency is the household's) are the proof's (document-format3.ts).
 */
function format3Problem(family: FamilyName, doc: Record<string, unknown>): string | null {
  if (!(MODES as readonly unknown[]).includes(doc.moneyMode)) return `it states no money mode (${show(doc.moneyMode)})`
  const p = doc.protective
  if (!isObject(p)) return 'it carries no protective amounts'
  const table = typeof p.table === 'number' && Number.isSafeInteger(p.table) && Object.hasOwn(PROTECTIVE_TABLES, p.table) ? PROTECTIVE_TABLES[p.table] : undefined
  if (!table) return `its protective amounts name table version ${show(p.table)}, which this build does not have`
  if (!isPaperCurrency(p.currency)) return `its protective amounts are in ${show(p.currency)}, which is not a currency this build holds`
  for (const [field, row] of Object.entries(FORMAT3_LIMITS)) {
    const text = p[field]
    if (typeof text !== 'string' || !MINOR_TEXT.test(text)) return `its protective amount "${field}" is ${show(text)}, not a whole number of smallest units`
    if (BigInt(text) > table.rows[row].figures[p.currency]) return `its protective amount "${field}" (${text}) is above table ${table.version}'s ${row} in ${p.currency} (${table.rows[row].figures[p.currency]})`
  }
  if (family === 'instruction') {
    const a = doc.authority
    if (!isObject(a)) return 'it carries no authority'
    if (a.authorityVersion !== 2) return `its authority is of version ${show(a.authorityVersion)}, and a version 3 instruction's is of version 2`
    if (a.currency !== p.currency) return `its authority states its limits in ${show(a.currency)}, not in ${p.currency}, the currency of its protective amounts`
    if (a.worstRate !== null) return 'its authority names a worst rate, and no instruction converts money yet'
    const read = judgeAuthority(a) // the one door for an authority (review M2): what is checked here is what every reader reads
    if (read.problem !== undefined) return read.problem.replace(/\.?\s*It cannot be signed or run here\.$/, '')
  }
  return null
}
const refuse = (problem: string): AppError => new AppError(422, 'document_version_unknown', problem)

/** Why this document's version is refused, or null where it is read. For readers that answer with a verdict and do not throw. */
export const documentVersionProblem = (family: FamilyName, document: unknown): string | null => judge(family, document).problem ?? null

/** The format of a document of this family, or an AppError naming the family and the version refused. */
export function documentFormat(family: FamilyName, document: unknown): number {
  const r = judge(family, document)
  if (r.problem !== undefined) throw refuse(r.problem)
  return r.format
}

/** A stored document, read: its family, its format, and the document itself, already checked. */
export interface ReadDocument<T = Record<string, unknown>> { family: FamilyName; format: number; doc: T }

/**
 * THE ONE DOOR from a stored document's text to an object (server/document-versions.r17-docv.scan.test.ts fails on any other
 * `JSON.parse` or `parse` of a stored document). The version is checked here, so no reader sees a document it cannot read.
 * For text that is not an approval's (a stored instruction version's own document, say) and whose integrity the caller checks.
 */
export function readDocument<T = Record<string, unknown>>(family: FamilyName, text: unknown): ReadDocument<T> {
  const r = judge(family, text)
  if (r.problem !== undefined) throw refuse(r.problem)
  return { family, format: r.format, doc: r.doc as T }
}
/** The same as a verdict (never throws). */
export function tryReadDocument<T = Record<string, unknown>>(family: FamilyName, text: unknown): ReadDocument<T> | { problem: string } {
  const r = judge(family, text)
  return r.problem !== undefined ? { problem: r.problem } : { family, format: r.format, doc: r.doc as T }
}

export interface StoredApproval { purpose: string; document: string; doc_hash?: string }
const unknownPurpose = (purpose: string): string => `A request for "${purpose}" was made by a version of QED this one cannot read (this one reads ${APPROVAL_PURPOSES.join(', ')}). ${CANNOT}`

/** Why a stored approval is not read, or null: INTEGRITY first (the stored hash), then PURPOSE, then VERSION. */
export function approvalReadProblem(a: StoredApproval): { code: 'approval_corrupt' | 'document_version_unknown'; problem: string } | null {
  if (a.doc_hash !== undefined && sha256hex(a.document) !== a.doc_hash) return { code: 'approval_corrupt', problem: 'The stored document does not match its hash. Nothing was done.' }
  const family = approvalDocumentFamily(a.purpose)
  if (family === null) return { code: 'document_version_unknown', problem: unknownPurpose(a.purpose) }
  const p = judge(family, a.document).problem
  return p === undefined ? null : { code: 'document_version_unknown', problem: p }
}

/** The ONE door for an approval's document: integrity, purpose and version are checked, then the document is returned. */
export function readApprovalDocument<T = Record<string, unknown>>(a: StoredApproval): ReadDocument<T> {
  const bad = approvalReadProblem(a)
  if (bad) throw bad.code === 'approval_corrupt' ? new AppError(500, 'approval_corrupt', bad.problem) : refuse(bad.problem)
  const family = approvalDocumentFamily(a.purpose)!
  return readDocument<T>(family, a.document)
}
/** The same as a verdict (never throws). */
export function tryReadApprovalDocument<T = Record<string, unknown>>(a: StoredApproval): ReadDocument<T> | { problem: string } {
  const bad = approvalReadProblem(a)
  return bad ? { problem: bad.problem } : readDocument<T>(approvalDocumentFamily(a.purpose)!, a.document)
}
/** Why the approval's document is not read (purpose, then version; no integrity: for readers that have checked the hash), or null. */
export function approvalDocumentProblem(purpose: string, document: unknown): string | null {
  const family = approvalDocumentFamily(purpose)
  return family === null ? unknownPurpose(purpose) : judge(family, document).problem ?? null
}
/** The format of an approval's document: purpose, then version; throws. (No integrity check: the caller has made it.) */
export function approvalDocumentFormat(purpose: string, document: unknown): number {
  const family = approvalDocumentFamily(purpose)
  if (family === null) throw refuse(unknownPurpose(purpose))
  return documentFormat(family, document)
}
