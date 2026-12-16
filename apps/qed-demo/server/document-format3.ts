/**
 * FORMAT 3 OF THE SIGNED DOCUMENTS (R17 EXCHANGE, the brief's step 1; ADR-5 amendment A1, second part, on top of its first part:
 * the closed list of versions in server/document-versions.ts).
 *
 * A format-3 document is its family's format 2 with three things more, each inside what the owner's passkey signs:
 *   - `moneyMode`: the money mode of the store it was made in (server/mode.ts storeMode). The proof refuses a format-3 document in a
 *     store of another mode (a paper document carried into a sandbox or live store by a copied database, say), by name.
 *   - `protective`: the protective amounts the approval was made under, FIXED when the document was made (A5) and carried in it:
 *     the protective table's version, the currency (the household's home currency, the one `sizePaise` counts in), and each limit in
 *     its smallest units. The proof and the signature judge the document by these, never by today's figures; the one door
 *     (document-versions.ts) refuses a figure above its table version's row, so a figure carried in a document is never trusted
 *     above the table.
 *   - for an instruction, its `authority` is of version 2 (server/types.ts Authority): it states the currency its limits count in and
 *     its worst rate (null: no kind of instruction converts money yet; the one door refuses one that names a rate until the two legs
 *     of the brief's step 5 exist to keep it).
 * Formats 1 and 2 keep their meaning: they are read and judged exactly as before (an old signature by its own record).
 *
 * The families written in format 3 are the seven that were written in format 2 (FORMAT3_FAMILIES). The four that were never written
 * in format 2 (a commerce mandate, a chain closing, a netting payment, an order on the China and Hong Kong desk) stay as they are; a
 * "version 3" of one of them is refused by the closed list. Their writers are in files other lanes are editing now
 * (server/cn-hk-desk.ts, server/netting.ts, server/commerce.ts), and none of them carries a figure a proof reads but the size.
 */
import { type Db } from './core.ts'
import { type ReadDocument, type StoredApproval, tryReadApprovalDocument } from './document-versions.ts'
import { type MoneyMode, storeMode } from './mode.ts'
import { fixedLimit, type LimitRowId, PROTECTIVE_TABLE_VERSION } from './protective-table.ts'
import type { Authority } from './types.ts'
import type { Currency } from '../shared/currency.ts'

/** The families whose writers write format 3 (every family that was written in format 2). */
export const FORMAT3_FAMILIES = ['action', 'instruction', 'run-approval', 'goal-release', 'vault-proposal', 'fx-conversion', 'xb-payment'] as const

/** The limits every format-3 document carries: the ones that decide how an approval may be given (D-064's family). */
export const PROTECTIVE_FIELDS = { newPasskeyLimit: 'new-passkey-limit', stepUp: 'step-up', passwordFreeDay: 'password-free-day' } as const satisfies Record<string, LimitRowId>
export type ProtectiveField = keyof typeof PROTECTIVE_FIELDS

/** What a format-3 document carries as `protective`: each figure in smallest units of `currency`, as decimal text. */
export interface ProtectiveTerms { table: number; currency: Currency; newPasskeyLimit: string; stepUp: string; passwordFreeDay: string }

/**
 * The protective terms of a document made now, for a household whose home currency is `home`: each limit fixed by A5's rule
 * (protective-table.ts fixedLimit). A limit that cannot be stated (no reference recorded for the currency) is written as zero, which
 * is its safe meaning (a new passkey approves nothing of a stated size; every approval asks for the password), as newPasskeyLimit
 * has always closed.
 */
export function protectiveTerms(home: Currency): ProtectiveTerms {
  const fix = (id: LimitRowId): string => fixedLimit(id, home).minor.toString()
  return { table: PROTECTIVE_TABLE_VERSION, currency: home, newPasskeyLimit: fix('new-passkey-limit'), stepUp: fix('step-up'), passwordFreeDay: fix('password-free-day') }
}

/** The head of a format-3 document, spread into the family's format-2 fields in place of `v: 2`. */
export function format3(db: Pick<Db, 'get'>, home: Currency): { v: 3; moneyMode: MoneyMode; protective: ProtectiveTerms } {
  return { v: 3, moneyMode: storeMode(db), protective: protectiveTerms(home) }
}

/** An instruction's authority as format 3 signs it (version 2): its currency, and no worst rate (no kind converts money yet). */
export function authorityV2(a: Authority, home: Currency): Authority {
  return { ...a, authorityVersion: 2, currency: home, worstRate: null }
}

// ------------------------------------------------------------------------------------------------ reading a format-3 document's own figures

type Read = ReadDocument<{ moneyMode?: unknown; protective?: ProtectiveTerms }>
const format3Of = (a: StoredApproval): Read | null => {
  const r = tryReadApprovalDocument<{ moneyMode?: unknown; protective?: ProtectiveTerms }>(a)
  return 'problem' in r || r.format !== 3 ? null : r
}
/** A format-3 document's protective terms (already checked by the one door); null for format 1 or 2, or one this build cannot read. */
export const protectiveOf = (a: StoredApproval): ProtectiveTerms | null => format3Of(a)?.doc.protective ?? null
/** One of a format-3 document's own limits, in smallest units; null for a document of format 1 or 2 (judged as before). */
export function documentLimit(a: StoredApproval, field: ProtectiveField): number | null {
  const p = protectiveOf(a)
  return p === null ? null : Number(p[field])
}

/**
 * What the proof judges a format-3 document by beyond its signature, read in the store and the household it is used in: it was made
 * for this store's money mode, and its protective amounts are in this household's home currency. Null when it holds, and for formats 1
 * and 2 (nothing of theirs changes).
 */
export function format3StoreProblem(db: Pick<Db, 'get'>, a: StoredApproval, home: Currency): string | null {
  const r = format3Of(a)
  if (r === null) return null
  const mode = storeMode(db)
  if (r.doc.moneyMode !== mode) return `it was made for ${String(r.doc.moneyMode)} money, and this installation holds ${mode} money`
  if (r.doc.protective?.currency !== home) return `its protective amounts are stated in ${String(r.doc.protective?.currency)}, not in this household's home currency (${home})`
  return null
}
