/**
 * The value contract's two pure halves (ADR-4 decision 3, amendment A2): what a PostgreSQL value becomes in JavaScript,
 * and what a JavaScript value may be bound to. No database here: server/db-value-contract.test.ts runs the same contract
 * through both engines.
 */
import { describe, expect, it } from 'vitest'
import { DbValueRefused } from './db-errors.ts'
import { decodeValue, encodeParam, OID } from './db-values.ts'

const col = { name: 'v', bigAmount: false }
const refusal = (fn: () => unknown): string => {
  try { fn() } catch (e) { if (e instanceof DbValueRefused) return e.reason; if (e instanceof RangeError) return (e as RangeError & { code?: string }).code ?? 'RangeError'; throw e }
  return 'not refused'
}
const dec = (text: string, oid: number, exact = false, bigAmount = false): unknown => decodeValue(text, oid, { name: 'v', bigAmount }, exact)

describe('what a PostgreSQL value becomes', () => {
  it('a 64-bit integer is a number inside the safe range and an ERR_OUT_OF_RANGE error outside it', () => {
    expect(dec('0', OID.int8)).toBe(0)
    expect(dec('9007199254740991', OID.int8)).toBe(Number.MAX_SAFE_INTEGER)
    expect(dec('-9007199254740991', OID.int8)).toBe(Number.MIN_SAFE_INTEGER)
    expect(refusal(() => dec('9007199254740992', OID.int8))).toBe('ERR_OUT_OF_RANGE')
    expect(refusal(() => dec('-9007199254740992', OID.int8))).toBe('ERR_OUT_OF_RANGE')
    expect(refusal(() => dec('9223372036854775807', OID.int8))).toBe('ERR_OUT_OF_RANGE')
    expect(() => dec('9007199254740993', OID.int8)).toThrow('Value is too large to be represented as a JavaScript number: 9007199254740993')
    expect(dec('7', OID.int4)).toBe(7)
    expect(dec('-32768', OID.int2)).toBe(-32768)
  })

  it('the named amount columns are bigint through the exact reader, and only there', () => {
    expect(dec('9223372036854775807', OID.int8, true, true)).toBe(9223372036854775807n)
    expect(dec('5', OID.int8, true, true)).toBe(5n)
    // the exact reader does not turn every integer into a bigint: only the named columns
    expect(dec('5', OID.int8, true, false)).toBe(5)
    expect(refusal(() => dec('9007199254740992', OID.int8, true, false))).toBe('ERR_OUT_OF_RANGE')
    // and a plain read of a named column follows the rule of every other integer
    expect(dec('5', OID.int8, false, true)).toBe(5)
    expect(refusal(() => dec('9223372036854775807', OID.int8, false, true))).toBe('ERR_OUT_OF_RANGE')
  })

  it('a whole numeric (what SUM over 64-bit integers returns) follows the integer rule; any other numeric is refused', () => {
    expect(dec('12', OID.numeric)).toBe(12)
    expect(dec('-3', OID.numeric)).toBe(-3)
    expect(refusal(() => dec('9007199254740992', OID.numeric))).toBe('ERR_OUT_OF_RANGE')
    expect(refusal(() => dec('1.5', OID.numeric))).toBe('fractional-numeric')
    expect(refusal(() => dec('2.0000000000000000', OID.numeric))).toBe('fractional-numeric')
    expect(refusal(() => dec('NaN', OID.numeric))).toBe('fractional-numeric')
  })

  it('a flag is the integer 1 or 0, never true or false', () => {
    expect(dec('t', OID.bool)).toBe(1)
    expect(dec('f', OID.bool)).toBe(0)
  })

  it('a real number, text and a blob keep their JavaScript types', () => {
    expect(dec('0.1', OID.float8)).toBe(0.1)
    expect(dec('-2.5e-300', OID.float8)).toBe(-2.5e-300)
    expect(Object.is(dec('-0', OID.float8), -0)).toBe(true)
    expect(dec('Infinity', OID.float8)).toBe(Infinity)
    expect(dec('-Infinity', OID.float8)).toBe(-Infinity)
    expect(dec('NaN', OID.float8)).toBeNaN()
    for (const oid of [OID.text, OID.varchar, OID.bpchar, OID.name, OID.unknown]) expect(dec('', oid)).toBe('')
    expect(dec('0010', OID.text)).toBe('0010')
    expect(dec('héllo ✓ 你好', OID.text)).toBe('héllo ✓ 你好')
    const bytes = dec('\\x0001ff', OID.bytea)
    expect(bytes).toBeInstanceOf(Uint8Array)
    expect((bytes as Uint8Array).constructor).toBe(Uint8Array)
    expect([...(bytes as Uint8Array)]).toEqual([0, 1, 255])
    expect([...(dec('\\x', OID.bytea) as Uint8Array)]).toEqual([])
    expect(refusal(() => dec('abc', OID.bytea))).toBe('bytes-not-hex')
  })

  it('a type outside the contract is refused by name, never passed through as text', () => {
    for (const oid of [OID.json, OID.jsonb, OID.float4, OID.void, 1114 /* timestamp */, 1184 /* timestamptz */, 1082 /* date */, 2950 /* uuid */, 1007 /* int4[] */, 1560 /* bit */]) {
      expect(refusal(() => dec('x', oid)), String(oid)).toBe('type-outside-contract')
    }
    expect(() => decodeValue('x', 1184, col, false)).toThrow(/Column "v" has PostgreSQL type 1184/)
  })
})

describe('what a JavaScript value may be bound to', () => {
  const enc = (v: unknown, oid: number): unknown => { const r = encodeParam(v, oid, 1); return Buffer.isBuffer(r) ? `bytes:${r.toString('hex')}` : r }

  it('NULL, and what SQLite also writes as NULL, for any type', () => {
    for (const oid of [OID.int8, OID.text, OID.bytea, OID.float8, 1184]) {
      expect(enc(null, oid)).toBeNull()
      expect(enc(undefined, oid)).toBeNull()
      expect(enc(Number.NaN, oid)).toBeNull()   // node:sqlite binds NaN as NULL (measured on 26.12.0 and 26.13.1)
    }
  })

  it('a number for an integer must be whole; nothing is rounded', () => {
    expect(enc(5, OID.int8)).toBe('5')
    expect(enc(-0, OID.int8)).toBe('0')
    expect(enc(2 ** 53, OID.int8)).toBe('9007199254740992')
    expect(enc(1765000000000, OID.int8)).toBe('1765000000000')
    expect(enc(7, OID.int4)).toBe('7')
    expect(refusal(() => enc(5.5, OID.int8))).toBe('fraction-for-integer')
    expect(refusal(() => enc(Infinity, OID.int8))).toBe('fraction-for-integer')
    expect(refusal(() => enc(1e21, OID.int8))).toBe('integer-out-of-range')
  })

  it('a number for a real is its shortest exact text', () => {
    expect(enc(0.1, OID.float8)).toBe('0.1')
    expect(enc(5, OID.float8)).toBe('5')
    expect(enc(-0, OID.float8)).toBe('-0')
    expect(enc(1e21, OID.float8)).toBe('1e+21')
    expect(enc(Infinity, OID.float8)).toBe('Infinity')
    expect(enc(-Infinity, OID.float8)).toBe('-Infinity')
    expect(enc(2.5, OID.numeric)).toBe('2.5')
  })

  it('a bigint is an exact integer', () => {
    expect(enc(9223372036854775807n, OID.int8)).toBe('9223372036854775807')
    expect(enc(-5n, OID.numeric)).toBe('-5')
    expect(enc(5n, OID.text)).toBe('5')          // SQLite stores the text '5' for a bigint in a TEXT column
    expect(enc(5n, OID.float8)).toBe('5')
    expect(refusal(() => enc(2n ** 53n + 1n, OID.float8))).toBe('bigint-for-real')
  })

  it('a flag given as true or false is the integer 1 or 0, as node:sqlite writes it', () => {
    expect(enc(true, OID.int8)).toBe('1')
    expect(enc(false, OID.int8)).toBe('0')
  })

  it('text is sent as it is, and the server reads it for the type it must be', () => {
    expect(enc('', OID.text)).toBe('')
    expect(enc('12', OID.int8)).toBe('12')
    expect(enc('340282366920938463463374607431768211455', OID.numeric)).toBe('340282366920938463463374607431768211455')
    expect(enc('héllo ✓', OID.varchar)).toBe('héllo ✓')
    expect(enc('2.5', OID.float8)).toBe('2.5')
  })

  it('a blob is bytes for a bytea and for nothing else', () => {
    expect(enc(new Uint8Array([0, 1, 255]), OID.bytea)).toBe('bytes:0001ff')
    expect(enc(Buffer.from([7]), OID.bytea)).toBe('bytes:07')
    expect(enc(new Uint8Array([]), OID.bytea)).toBe('bytes:')
    const view = new Uint8Array([9, 8, 7, 6]).subarray(1, 3)
    expect(enc(view, OID.bytea)).toBe('bytes:0807')
    expect(refusal(() => enc(new Uint8Array([65]), OID.text))).toBe('bytes-for-text')
    expect(refusal(() => enc(new Uint8Array([1]), OID.int8))).toBe('bytes-for-number')
    expect(refusal(() => enc('x', OID.bytea))).toBe('text-for-bytes')
    expect(refusal(() => enc(5, OID.bytea))).toBe('number-for-bytes')
  })

  it('a number where the statement gives the parameter a text type is refused: "5" + 1 must never become "51"', () => {
    expect(refusal(() => enc(5, OID.text))).toBe('number-for-text')
    expect(refusal(() => enc(5, OID.unknown))).toBe('number-for-text')
    expect(refusal(() => enc(2.5, OID.varchar))).toBe('number-for-text')
    expect(refusal(() => enc(true, OID.text))).toBe('number-for-text')
  })

  it('a boolean parameter, a type outside the contract and an object are refused', () => {
    expect(refusal(() => enc(1, OID.bool))).toBe('value-for-boolean')
    expect(refusal(() => enc('t', OID.bool))).toBe('value-for-boolean')
    expect(refusal(() => enc('2026-12-10', 1184))).toBe('type-outside-contract')
    expect(refusal(() => enc('{}', OID.jsonb))).toBe('type-outside-contract')
    expect(refusal(() => enc({}, OID.text))).toBe('unbindable')
    expect(refusal(() => enc([1], OID.int8))).toBe('unbindable')
    expect(refusal(() => enc(new Date(0), OID.int8))).toBe('unbindable')
    expect(refusal(() => enc(Symbol('x'), OID.text))).toBe('unbindable')
    expect(() => encodeParam(5, OID.text, 3)).toThrow(/^Parameter 3: /)
  })
})
