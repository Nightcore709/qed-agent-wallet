/**
 * The ABIs an evidence case's events are decoded with when they are checked against the chain (R15 re-review F-13). No
 * hand-written signature: every ABI is read from a vendored or built artefact.
 *
 *   RECORDED  the release's contracts, in the order the wallet service decodes a receipt's logs into the events it
 *             records (chain/vendor/agent/src/chain.ts ALL_ABIS, first match wins; chain/test/clearing-evidence.test.ts
 *             holds the two lists equal). A case's events are exactly the logs these decode, in log order.
 *   OWN       QED's own contracts, whose logs the wallet service does not record as events: the owner account
 *             (chain/accounts, its READY.json artefact), the dispute escrow (chain/disputes/artifacts) and the bounty
 *             board with its test-only positive controls (chain/bounties/artifacts). Their logs are decoded so that a
 *             transaction can be checked; they are not compared with the case, because the case does not list them.
 *
 * A log neither set decodes makes its transaction "not checked", never verified.
 *
 * The decoder is the Solidity ABI's own rules for the types these events use (addresses, booleans, fixed bytes, integers,
 * bytes, strings, dynamic arrays and tuples); the event's selector is the Keccak-256 of its signature from the ABI JSON.
 * The app does not depend on viem (the chain package does); @noble/hashes is already the app's.
 */
type Abi = readonly any[]
type Param = { name: string; type: string; indexed?: boolean; components?: Param[] }
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { keccak_256 } from '@noble/hashes/sha3'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils'
import * as R from '../chain/vendor/agent/src/abi/contracts.ts'

const CHAIN = join(import.meta.dirname, '..', 'chain')
const json = (p: string): any => JSON.parse(readFileSync(join(CHAIN, p), 'utf8'))

/** The release's ABIs in the wallet service's decoding order (ALL_ABIS), by contract name. */
export const RECORDED: { contract: string; abi: Abi }[] = ([
  ['QEDVault', R.QEDVaultAbi], ['ProofEscrow', R.ProofEscrowAbi], ['MinVarianceVerifier', R.MinVarianceVerifierAbi], ['QEDClearing', R.QEDClearingAbi],
  ['TestUSD', R.TestUSDAbi], ['PrivateMinVarianceVerifier', R.PrivateMinVarianceVerifierAbi], ['OptimalityBounty', R.OptimalityBountyAbi], ['MaximalityBounty', R.MaximalityBountyAbi],
  ['QEDExecution', R.QEDExecutionAbi], ['CPMMPool', R.CPMMPoolAbi], ['ExecutionBounty', R.ExecutionBountyAbi], ['QEDTreasuryPolicy', R.QEDTreasuryPolicyAbi],
] as [string, unknown][]).map(([contract, abi]) => ({ contract, abi: abi as Abi }))

let own: { contract: string; abi: Abi }[] | null = null
/** QED's own contracts' ABIs, from their artefacts (read once; a missing artefact leaves its logs undecodable, so "not checked"). */
export function ownAbis(): { contract: string; abi: Abi }[] {
  if (own) return own
  const out: { contract: string; abi: Abi }[] = []
  const tryAdd = (contract: string, f: () => unknown) => { try { const abi = f() as Abi; if (Array.isArray(abi)) out.push({ contract, abi }) } catch { /* not built here */ } }
  tryAdd('QEDOwnerAccount', () => json(join('accounts', json(join('accounts', 'READY.json')).artifact)).abi)
  tryAdd('QEDDisputeEscrow', () => json(join('disputes', 'artifacts', 'QEDDisputeEscrow.json')).abi)
  tryAdd('QEDBountyBoard', () => json(join('bounties', 'artifacts', 'QEDBountyBoard.json')).abi)
  try { for (const [name, c] of Object.entries(json(join('bounties', 'artifacts', 'PositiveControls.json')).contracts as Record<string, { abi: Abi }>)) out.push({ contract: `${name} (test-only positive control)`, abi: c.abi }) } catch { /* not built here */ }
  own = out
  return out
}

export interface DecodedLog { contract: string; name: string; args: Record<string, unknown>; inputs: string[] }

const canonicalType = (p: Param): string => (p.type.startsWith('tuple') ? `(${(p.components ?? []).map(canonicalType).join(',')})${p.type.slice(5)}` : p.type)
const topicCache = new WeakMap<object, Map<string, { name: string; inputs: Param[] }>>()
/** An ABI's events by topic 0: keccak256("Name(type,…)"); anonymous events have none and are not decodable here. */
function eventsOf(abi: Abi): Map<string, { name: string; inputs: Param[] }> {
  let m = topicCache.get(abi)
  if (m) return m
  m = new Map()
  for (const e of abi) if (e.type === 'event' && !e.anonymous) m.set(`0x${bytesToHex(keccak_256(utf8ToBytes(`${e.name}(${(e.inputs as Param[]).map(canonicalType).join(',')})`)))}`, { name: e.name, inputs: e.inputs })
  topicCache.set(abi, m)
  return m
}
const isDynamic = (p: Param): boolean => p.type === 'bytes' || p.type === 'string' || p.type.endsWith('[]') || (p.type === 'tuple' && (p.components ?? []).some(isDynamic))
const headWords = (p: Param): number => (p.type === 'tuple' && !isDynamic(p) ? (p.components ?? []).reduce((n, c) => n + headWords(c), 0) : 1)
const ZERO = /^0*$/
/**
 * One static value from its 32-byte word, as viem gives it (bigint for integers, lower-case hex), refused unless the word is
 * a canonical encoding (R15 re-review, Info): an integer within its width, an address or a fixed-size byte string with its
 * padding all zero, a boolean 0 or 1. A malformed log is therefore not decoded, so its transaction is "not checked".
 */
function staticValue(type: string, w: string): unknown {
  if (w.length !== 64 || !/^[0-9a-f]{64}$/.test(w)) throw new Error('bad word')
  if (type === 'address') { if (!ZERO.test(w.slice(0, 24))) throw new Error('address with high bytes'); return `0x${w.slice(24)}` }
  if (type === 'bool') { const b = BigInt(`0x${w}`); if (b > 1n) throw new Error('bad bool'); return b === 1n }
  const fb = /^bytes(\d+)$/.exec(type)
  if (fb) { const n = Number(fb[1]); if (n < 1 || n > 32 || !ZERO.test(w.slice(n * 2))) throw new Error('bytesN padding'); return `0x${w.slice(0, n * 2)}` }
  const ui = /^uint(\d*)$/.exec(type)
  if (ui) { const bits = BigInt(ui[1] || 256), v = BigInt(`0x${w}`); if (v >= 1n << bits) throw new Error('uint out of width'); return v }
  const si = /^int(\d*)$/.exec(type)
  if (si) { const bits = BigInt(si[1] || 256), raw = BigInt(`0x${w}`), v = raw >= 1n << 255n ? raw - (1n << 256n) : raw; if (v >= 1n << (bits - 1n) || v < -(1n << (bits - 1n))) throw new Error('int out of width'); return v }
  throw new Error(`type ${type}`)
}
/** The encoding being read: the data's hex, and the furthest position any part of the value reached (to refuse trailing data). */
interface Cursor { d: string; end: number }
function wordAt(c: Cursor, pos: number): string {
  const w = c.d.slice(pos, pos + 64)
  if (w.length !== 64) throw new Error('short data')
  if (pos + 64 > c.end) c.end = pos + 64
  return w
}
/** An offset or a length: a whole number of bytes that fits the data. */
function count(w: string, c: Cursor, multipleOf32: boolean): number {
  const v = BigInt(`0x${w}`)
  if (v > BigInt(c.d.length / 2) || (multipleOf32 && v % 32n !== 0n)) throw new Error('offset or length out of the data')
  return Number(v)
}
/** The value of `p` whose head is word `at` of the region starting at `base` (positions in hex characters of the data). */
function decodeAt(p: Param, c: Cursor, base: number, at: number): unknown {
  const head = base + at * 64
  if (p.type.endsWith('[]')) return decodeArray({ ...p, type: p.type.slice(0, -2) }, c, base + count(wordAt(c, head), c, true) * 2)
  if (p.type === 'bytes' || p.type === 'string') {
    const start = base + count(wordAt(c, head), c, true) * 2, len = count(wordAt(c, start), c, false)
    const padded = Math.ceil(len / 32) * 64, all = c.d.slice(start + 64, start + 64 + padded)
    if (all.length !== padded || !ZERO.test(all.slice(len * 2))) throw new Error('bytes padding')
    if (start + 64 + padded > c.end) c.end = start + 64 + padded
    const body = all.slice(0, len * 2)
    return p.type === 'bytes' ? `0x${body}` : Buffer.from(body, 'hex').toString('utf8')
  }
  if (p.type === 'tuple') return decodeTuple(p.components ?? [], c, isDynamic(p) ? base + count(wordAt(c, head), c, true) * 2 : head)
  return staticValue(p.type, wordAt(c, head))
}
function decodeTuple(cs: Param[], c: Cursor, base: number): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  let at = 0
  for (const x of cs) { out[x.name] = decodeAt(x, c, base, at); at += headWords(x) }
  return out
}
function decodeArray(el: Param, c: Cursor, base: number): unknown[] {
  const n = count(wordAt(c, base), c, false), out: unknown[] = []
  let at = 0
  for (let i = 0; i < n; i++) { out.push(decodeAt(el, c, base + 64, at)); at += headWords(el) }
  return out
}
/** The first ABI of `set` with an event of this log's topic 0 that decodes it exactly (as the wallet service decodes), or null. */
export function decodeLog(set: { contract: string; abi: Abi }[], log: { topics: string[]; data: string }): DecodedLog | null {
  const t0 = (log.topics[0] ?? '').toLowerCase()
  for (const { contract, abi } of set) {
    const e = eventsOf(abi).get(t0)
    if (!e) continue
    try {
      const indexed = e.inputs.filter((i) => i.indexed), plain = e.inputs.filter((i) => !i.indexed)
      if (log.topics.length !== indexed.length + 1) continue
      const data = log.data.replace(/^0x/, '').toLowerCase()
      if (data.length % 64) continue
      const cur: Cursor = { d: data, end: 0 }
      const fromData = decodeTuple(plain, cur, 0)
      // trailing data: bytes past the encoding of the event's fields make the log malformed
      if (cur.end !== data.length) continue
      const args: Record<string, unknown> = {}
      let ti = 1
      for (const i of e.inputs) args[i.name] = i.indexed ? staticValue(i.type, log.topics[ti++]!.replace(/^0x/, '').toLowerCase()) : fromData[i.name]
      return { contract, name: e.name, args, inputs: e.inputs.map((i) => i.name) }
    } catch { /* the next ABI */ }
  }
  return null
}

/** Every event the release's contracts can emit, with the ABI it is decoded with (for the report and the tests). */
export function recordedEvents(): { contract: string; event: string; fields: string[] }[] {
  return RECORDED.flatMap(({ contract, abi }) => abi.filter((x: any) => x.type === 'event').map((e: any) => ({ contract, event: e.name as string, fields: ((e.inputs ?? []) as Param[]).map((i) => i.name) })))
}
