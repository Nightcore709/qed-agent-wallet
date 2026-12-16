/**
 * The value contract on the Postgres side (R17, ADR-4 decision 3 with amendment A2): the one place that says what a
 * PostgreSQL value becomes in JavaScript and what a JavaScript value may be bound to. It is written against what
 * node:sqlite does today (measured on Node 26.12.0 and 26.13.1; docs/handoff/r17/pg-readings.md, part d), so that a call
 * site receives the same value, of the same type, from either engine. Anything it has no rule for is refused by name:
 * nothing is converted by guess, nothing is rounded, and a number never comes back as a string.
 *
 * The client's own type parsing is switched off (server/pg-worker.ts): every value arrives here as the server's text.
 * Session settings that decide that text are pinned at connect (server/db-limits.ts SESSION_PINS).
 */
import { DbValueRefused, outOfRange } from './db-errors.ts'

/** PostgreSQL's built-in type OIDs (pg_type.dat; stable across versions). */
export const OID = {
  bool: 16, bytea: 17, char: 18, name: 19, int8: 20, int2: 21, int4: 23, text: 25, oid: 26, json: 114,
  float4: 700, float8: 701, unknown: 705, bpchar: 1042, varchar: 1043, numeric: 1700, void: 2278, jsonb: 3802,
} as const

const INTEGER = new Set<number>([OID.int8, OID.int4, OID.int2, OID.oid])
const TEXT = new Set<number>([OID.text, OID.varchar, OID.bpchar, OID.name, OID.char, OID.unknown])

export type DbValue = number | bigint | string | Uint8Array | null
/** What decodeValue needs to know of a result column: its name for a message, and whether it is a named amount column. */
export interface ColumnInfo { name: string; bigAmount: boolean }

const WHOLE = /^-?\d+$/
/** node:sqlite's own words for an INTEGER it will not return as a number, so that the error is the same on both engines. */
function integer(text: string): number {
  const n = Number(text)
  if (!Number.isSafeInteger(n)) throw outOfRange(`Value is too large to be represented as a JavaScript number: ${text}`)
  return n
}

/**
 * A value as the server sent it (text format), by its type. `exact` is the exact reader (exactAll): in it, and only in
 * it, a named amount column is a bigint. NULL never reaches here: it is null whatever its type.
 */
export function decodeValue(text: string, oid: number, column: ColumnInfo, exact: boolean): Exclude<DbValue, null> {
  switch (oid) {
    case OID.int8: return exact && column.bigAmount ? BigInt(text) : integer(text)
    case OID.int4: case OID.int2: case OID.oid: return Number(text)
    case OID.float8: return Number(text)
    case OID.bool: return text === 't' ? 1 : 0
    case OID.numeric:
      // SUM over 64-bit integers is numeric in PostgreSQL and INTEGER in SQLite: a whole one follows the integer rule
      if (WHOLE.test(text)) return integer(text)
      throw new DbValueRefused('fractional-numeric', `Column "${column.name}" is a numeric that is not a whole number (${text.slice(0, 40)}): the contract has no exact JavaScript value for it. Cast it in the statement to the type that is meant.`)
    case OID.bytea: {
      if (!text.startsWith('\\x') || text.length % 2 !== 0 || /[^0-9a-f]/i.test(text.slice(2))) throw new DbValueRefused('bytes-not-hex', `Column "${column.name}" is a bytea that did not arrive as hexadecimal: bytea_output must be hex.`)
      const bytes = new Uint8Array((text.length - 2) / 2)
      for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(text.slice(2 + i * 2, 4 + i * 2), 16)
      return bytes
    }
  }
  if (TEXT.has(oid)) return text
  throw new DbValueRefused('type-outside-contract', `Column "${column.name}" has PostgreSQL type ${oid}, which the value contract has no rule for (server/db-values.ts). Cast it in the statement, or give the contract a rule and a test.`)
}

const kindOf = (oid: number): 'integer' | 'real' | 'numeric' | 'text' | 'bytes' | 'boolean' | 'other' =>
  INTEGER.has(oid) ? 'integer' : oid === OID.float8 || oid === OID.float4 ? 'real' : oid === OID.numeric ? 'numeric' : TEXT.has(oid) ? 'text' : oid === OID.bytea ? 'bytes' : oid === OID.bool ? 'boolean' : 'other'

/**
 * A JavaScript value for one parameter, whose type the server inferred from the statement (`oid`). Returns the text the
 * server will read for that type, a Buffer for a bytea, or null. `index` counts from 1, for the message.
 */
export function encodeParam(value: unknown, oid: number, index: number): string | Buffer | null {
  const refuse = (reason: string, what: string): never => { throw new DbValueRefused(reason, `Parameter ${index}: ${what}`) }
  if (value === null || value === undefined) return null
  if (typeof value === 'boolean') value = value ? 1 : 0   // node:sqlite writes a boolean as the INTEGER 1 or 0
  if (typeof value === 'number' && Number.isNaN(value)) return null   // node:sqlite writes NaN as NULL
  const kind = kindOf(oid)
  if (typeof value !== 'number' && typeof value !== 'bigint' && typeof value !== 'string' && !ArrayBuffer.isView(value)) return refuse('unbindable', `a ${value === null ? 'null' : typeof value} cannot be bound. Bind a number, a bigint, a string, bytes or null.`)
  if (kind === 'other') return refuse('type-outside-contract', `the statement gives it PostgreSQL type ${oid}, which the value contract has no rule for (server/db-values.ts).`)
  if (kind === 'boolean') return refuse('value-for-boolean', 'the statement uses it as a truth value. A flag is the integer 0 or 1: compare it (? <> 0) instead.')
  if (ArrayBuffer.isView(value)) {
    if (kind === 'bytes') return Buffer.from(value.buffer, value.byteOffset, value.byteLength)
    return refuse(kind === 'text' ? 'bytes-for-text' : 'bytes-for-number', `bytes were bound where the statement expects ${kind === 'text' ? 'text' : 'a number'}.`)
  }
  if (kind === 'bytes') return refuse(typeof value === 'string' ? 'text-for-bytes' : 'number-for-bytes', `a ${typeof value} was bound where the statement expects bytes.`)
  if (typeof value === 'string') {
    if (value.includes('\0')) return refuse('nul-in-text', 'the text holds a NUL character, which PostgreSQL cannot store and the wire would cut at.')
    return value   // the server reads it for the type it must be, exactly, or refuses it
  }
  if (typeof value === 'bigint') {
    if (kind === 'real' && (value > 9007199254740992n || value < -9007199254740992n)) return refuse('bigint-for-real', `the bigint ${value} cannot be held exactly by a real number.`)
    return value.toString()
  }
  // a number
  if (kind === 'text') return refuse('number-for-text', 'a number was bound where the statement gives the parameter a text type (PostgreSQL types a parameter with nothing to compare it with as text). Cast it, CAST(? AS BIGINT) or CAST(? AS DOUBLE PRECISION), or bind a string.')
  if (kind === 'integer') {
    if (!Number.isInteger(value)) return refuse('fraction-for-integer', `${value} was bound where the statement expects a whole number.`)
    if (Math.abs(value) >= 1e21) return refuse('integer-out-of-range', `${value} is too large for an integer.`)
    return String(value === 0 ? 0 : value)   // -0 is 0
  }
  return Object.is(value, -0) ? '-0' : String(value)   // real and numeric: the shortest text that reads back as the same double
}
