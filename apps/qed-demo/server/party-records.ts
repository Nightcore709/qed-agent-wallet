/**
 * Deletable records of the people and accounts a call names (R17, round 3). An outbox row is kept for good, so it holds `party:<id>` and never a name, an
 * e-mail, a phone, an address, a date of birth or an account number. The record is sealed for its person (records.ts sealFor), belongs to a household, and goes
 * with the person's data (TABLES: party_records, onDelete 'delete'). The worker resolves a reference at send time and never logs what it finds. A record that is
 * deleted leaves the row readable and the call unsendable: `resolveParties` throws `PartyGone`.
 */
import { type Db, newId, parse } from './core.ts'
import { openFor, sealFor } from './records.ts'
import { isPartyRef, type Party, type PartyRef } from './ports/common.ts'

export class PartyGone extends Error { constructor() { super('A record this call names was deleted, so it cannot be sent.'); this.name = 'PartyGone' } }
export type PartyInput = Partial<Party> & { name: string }

export function savePartyRecord(db: Db, userId: string, kind: string, p: PartyInput, now: number): PartyRef {
  const id = newId('prt', now).replace(/[^A-Za-z0-9_]/g, '')
  const full: Party = { name: p.name, accountRef: p.accountRef ?? '', institution: p.institution ?? null, country: p.country ?? null, email: p.email ?? null, phone: p.phone ?? null, dateOfBirth: p.dateOfBirth ?? null }
  db.tx(() => db.run('INSERT INTO party_records (id, user_id, kind, sealed, created_at) VALUES (?, ?, ?, ?, ?)', id, userId, kind.slice(0, 40), sealFor(db, userId, JSON.stringify(full), now), now))
  return `party:${id}` as PartyRef
}

/** The household's own record, or null when it is deleted or is not this household's. */
export function readPartyRecord(db: Db, userId: string, ref: string): Party | null {
  if (!isPartyRef(ref)) return null
  const r = db.get<{ sealed: string; deleted_at: number | null }>('SELECT sealed, deleted_at FROM party_records WHERE id = ? AND user_id = ?', ref.slice('party:'.length), userId)
  if (!r || r.deleted_at !== null) return null
  const text = openFor(db, userId, r.sealed)
  return text === null ? null : parse<Party | null>(text, null)
}

/** Delete the record (the person's erasure does this for every record; one may also be deleted alone). */
export function deletePartyRecord(db: Db, userId: string, ref: string, now: number): boolean {
  return db.tx(() => db.run('UPDATE party_records SET sealed = ?, deleted_at = ? WHERE id = ? AND user_id = ?', '', now, ref.slice('party:'.length), userId).changes) > 0
}

/** The request with each `party:` reference replaced by its record. Throws PartyGone when any is deleted or not this household's. Never logs. */
export function resolveParties(db: Db, userId: string, v: unknown): unknown {
  if (isPartyRef(v)) { const p = readPartyRecord(db, userId, v); if (!p) throw new PartyGone(); return p }
  if (Array.isArray(v)) return v.map((x) => resolveParties(db, userId, x))
  if (typeof v === 'object' && v !== null && !('minor' in v)) return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, resolveParties(db, userId, x)]))
  return v
}

/** Whether a JSON text anywhere holds a person's own data rather than a reference: used by writeOutbox to refuse a request that carries it. */
const PERSONAL_KEYS = /^(name|fullName|legalName|holderName|email|phone|mobile|address|street|city|postcode|dateOfBirth|dob|accountNumber|accountRef|iban|pan|aadhaar|taxId|ssn|payee|beneficiary|originator|subject|personRef|payerRef|payeeRef|vpa|payeeName|beneficiaryName)$/i
export function personalFieldIn(v: unknown, path = ''): string | null {
  if (Array.isArray(v)) { for (const x of v) { const f = personalFieldIn(x, path); if (f) return f }; return null }
  if (typeof v === 'object' && v !== null) {
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (PERSONAL_KEYS.test(k) && !isPartyRef(x)) return `${path}${k}`
      const f = personalFieldIn(x, `${path}${k}.`); if (f) return f
    }
  }
  return null
}
