/**
 * The evidence case format, its hashes, and its verification. Pure: no database, no service. Used by the API that
 * assembles cases (server/evidence.ts), by scripts/verify-evidence.ts, and by the judge journey.
 *
 * The verifier re-implements every definition it checks rather than importing the server's code, so that it does not
 * trust what it verifies: the receipt chain (server/receipts.ts), the approval challenge a passkey signs
 * (server/passkeys.ts approvalChallenge), the vault's terms hash (chain/terms.ts hashTerms) and its decision-record
 * chain (chain/rail/store.ts). server/evidence-verify.test.ts pins each re-implementation to the original.
 *
 * Offline it checks: every section's hash and the root; the receipt chain's links and the bodies it carries; each
 * vault decision record's hash; each signed document's hash and terms hash; each passkey signature (ES256) against
 * the recorded public key and the exact challenge it had to sign; the order of steps; and that the figures agree
 * across sections (what moved, the transactions' events, balances before and after, the ledger's postings, the
 * checks and the refusals). With an RPC endpoint, verifyOnChain re-reads every transaction receipt from the chain.
 *
 * What it cannot catch: a forger who rewrites a case and recomputes every hash produces a case that is consistent in
 * itself. Only an external anchor catches that: the chain (--rpc) for transactions, or a root or receipt-chain head
 * obtained independently (verify-evidence.ts --root, --head).
 */
import { egressFetch } from './egress.ts'
import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto'
import { canonical } from '../shared/sha256.ts'
import { decodeLog, ownAbis, RECORDED } from './event-abis.ts'
import { keccak_256 } from '@noble/hashes/sha3'
import { bytesToHex as bytesToHexN, hexToBytes as hexToBytesN } from '@noble/hashes/utils'

/**
 * The case format. v2 (D-245, R15): a transaction may say which events its receipt recorded (`eventsRecorded`), and its
 * events may name their contract; both are inside section 6, so the section's hash covers them. A v1 case has neither and
 * verifies offline exactly as before; new cases are v2.
 */
export const CASE_FORMAT = 'qed-evidence-case/v2'
export const CASE_FORMATS = ['qed-evidence-case/v1', 'qed-evidence-case/v2'] as const
export const SECTION_TITLES = {
  1: 'The owner\'s objective and the bounded authority granted earlier',
  2: 'What the model selected, and what it was given',
  3: 'The independent enforcement decision',
  4: 'Standing authority: what ran without a fresh owner signature',
  5: 'Balances, costs and consequence',
  6: 'Technical record',
  7: 'Changed inputs and the decisions they produced',
  8: 'Refusals that prevented execution',
} as const
export type SectionKey = '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8'
export const SECTION_KEYS: SectionKey[] = ['1', '2', '3', '4', '5', '6', '7', '8']

type Json = Record<string, unknown>
export interface EvidenceCase {
  format: (typeof CASE_FORMATS)[number]
  id: string
  kind: 'vault-job' | 'standing-run' | 'model-call'
  title: string
  outcome: string
  venue: 'local-chain' | 'ephemeral-chain' | 'paper' | 'none'
  workspace: string
  assembledAt: string
  sections: Record<SectionKey, Json>
  verification: Json
  redactions: { what: string; how: string; why: string }[]
  cannotProve: string[]
  hashes: { algorithm: string; sections: Record<SectionKey, string>; verification: string; redactions: string; cannotProve: string; root: string }
}
export type UnsealedCase = Omit<EvidenceCase, 'hashes'>

// ------------------------------------------------------------------------------------------------ the shapes checked
// The parts of a section the verifier reads. Everything else in a section is for people and is covered by its hash.

export interface CheckEntry { by: string; name: string; pass: boolean; detail: string; transient?: boolean; source?: { receipt?: string; step?: number; decision?: number } }
export interface StepEntry { seq: number; key: string; label: string; status: string; detail: string; at: string; data?: Json }
export interface DecisionEntry { n: number; at: string; kind: string; jobId: string | null; verdict: string; clock: unknown; approval: unknown; termsHash: string | null; record: unknown; evidenceHash: string | null; prevHash: string; hash: string }
export interface MovedEntry { what: string; asset: string; decimals: number; amount: string; from?: string; to?: string; text: string; evidence?: { tx?: string; event?: string; arg?: string; index?: number; entries?: number[] } }
export interface BalanceEntry { account: string; asset: string; decimals: number; before: string; after: string; delta: string; source: string }
export interface EntryLine { account: string; asset: string; amount: string }
export interface LedgerEntryView { seq: number; ref: string; kind: string; memo: string; lines: EntryLine[] }
/**
 * `eventsRecorded` (v2): 'release-and-qed' when the receipt recorded the events of QED's own contracts too (D-245), so
 * all of them are compared with the chain; absent or 'release' for a receipt stored before, whose QED-contract events
 * are not in the record and stay "partly compared".
 */
export interface TxEntry { hash: string; chain: 'vault' | 'ephemeral'; status: string; block: string; gasUsed: string; from: string | null; to: string | null; events: { name: string; address?: string; args?: Json; contract?: string }[]; eventsRecorded?: 'release' | 'release-and-qed' }
export interface SignatureEntry { type: 'webauthn-es256'; credential: string; publicKey: { x: string; y: string }; challenge: string; challengeIs: string; authenticatorData: string; clientDataJSON: string; signature: string; rpId: string }
export interface AuthorityInstrument { kind: string; id: string; document?: { text: string; sha256: string }; terms?: unknown; termsHash?: string; approval?: { id: string; docHash: string } | null; signatures?: SignatureEntry[] }
export interface ChainEntry { seq: number; id: string; kind: string; subject: string; ts: number; prevHash: string; hash: string; body?: unknown }

export const sha256hex = (s: string | Buffer): string => createHash('sha256').update(s).digest('hex')
/** SHA-256 of the canonical JSON (sorted keys; shared/sha256.ts), so the interface can recompute it in the browser. */
export const partHash = (v: unknown): string => sha256hex(canonical(v))
const HASHING = 'SHA-256 of the canonical JSON of each part (keys sorted, no spaces: shared/sha256.ts canonical); the root covers the envelope and every part\'s hash'

function partsOf(c: UnsealedCase): Omit<EvidenceCase['hashes'], 'root' | 'algorithm'> {
  return {
    sections: Object.fromEntries(SECTION_KEYS.map((k) => [k, partHash(c.sections[k])])) as Record<SectionKey, string>,
    verification: partHash(c.verification), redactions: partHash(c.redactions), cannotProve: partHash(c.cannotProve),
  }
}
function rootOf(c: UnsealedCase, parts: Omit<EvidenceCase['hashes'], 'root' | 'algorithm'>): string {
  return partHash({ format: c.format, id: c.id, kind: c.kind, title: c.title, outcome: c.outcome, venue: c.venue, workspace: c.workspace, assembledAt: c.assembledAt, ...parts })
}
/** Adds the hashes: one per section, one per other part, and the root. */
export function sealCase(c: UnsealedCase): EvidenceCase {
  const { hashes: _drop, ...rest } = c as EvidenceCase
  const parts = partsOf(rest)
  return { ...rest, hashes: { algorithm: HASHING, ...parts, root: rootOf(rest, parts) } }
}

// ------------------------------------------------------------------------------------------------ re-implemented definitions

/** server/receipts.ts genesis and receiptHash. */
export const receiptGenesis = (workspace: string): string => sha256hex(`qed-receipts-v1:${workspace}`)
export const receiptHashOf = (prev: string, body: unknown): string => sha256hex(`${prev}\n${canonical(body)}`)
/** server/passkeys.ts approvalChallenge: what a passkey signs to approve one exact document. */
export const approvalChallengeHex = (approvalId: string, docHash: string): string => sha256hex(`qed/approval/v1\n${approvalId}\n${docHash}`)
/** chain/terms.ts hashTerms (its canonicalTerms equals shared canonical for JSON data). */
export const termsHashOf = (terms: unknown): string => `sha256:${partHash(terms)}`
/** chain/rail/store.ts: each decision record's hash covers the previous one and its own canonical body. */
export const decisionHashOf = (d: DecisionEntry): string =>
  sha256hex(`${d.prevHash}\n${canonical({ at: d.at, kind: d.kind, jobId: d.jobId, verdict: d.verdict, clock: d.clock ?? null, approval: d.approval ?? null, termsHash: d.termsHash ?? null, record: d.record, evidenceHash: d.evidenceHash ?? null })}`)

const b64u = (s: string): Buffer => Buffer.from(s, 'base64url')
const hexOrB64u = (s: string): Buffer => (/^0x[0-9a-fA-F]*$/.test(s) ? Buffer.from(s.slice(2), 'hex') : b64u(s))
const hex32 = (s: string): string => s.replace(/^0x/, '').toLowerCase().padStart(64, '0')

/** One WebAuthn ES256 assertion: the signature over authenticatorData ‖ SHA-256(clientDataJSON) under the public key, the challenge, the relying party, and user verification. */
export function verifyAssertion(s: SignatureEntry): string | null {
  let client: { type?: string; challenge?: string; origin?: string }
  try { client = JSON.parse(s.clientDataJSON) as typeof client } catch { return 'its clientDataJSON is not JSON' }
  if (client.type !== 'webauthn.get') return `its clientDataJSON type is ${String(client.type)}, not webauthn.get`
  const challenge = b64u(String(client.challenge ?? '')).toString('hex')
  if (challenge !== s.challenge.replace(/^0x/, '').toLowerCase()) return `it signed the challenge ${challenge.slice(0, 16)}…, not ${s.challenge.replace(/^0x/, '').slice(0, 16)}… (${s.challengeIs})`
  const auth = hexOrB64u(s.authenticatorData)
  if (auth.length < 37) return 'its authenticatorData is too short'
  if (auth.subarray(0, 32).toString('hex') !== sha256hex(s.rpId)) return `its authenticatorData is for another relying party than ${s.rpId}`
  if ((auth[32]! & 0x05) !== 0x05) return 'its authenticatorData does not show user presence and verification'
  let key
  try { key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: Buffer.from(hex32(s.publicKey.x), 'hex').toString('base64url'), y: Buffer.from(hex32(s.publicKey.y), 'hex').toString('base64url') }, format: 'jwk' }) } catch { return 'its public key is not a P-256 point' }
  const sig = hexOrB64u(s.signature)
  const data = Buffer.concat([auth, createHash('sha256').update(s.clientDataJSON, 'utf8').digest()])
  const ok = verifySignature('sha256', data, { key, dsaEncoding: sig.length === 64 ? 'ieee-p1363' : 'der' }, sig)
  return ok ? null : 'the ES256 signature does not verify against the recorded public key'
}

// ------------------------------------------------------------------------------------------------ verification

export interface Finding { ok: boolean; check: string; detail: string }
/**
 * A case's verdict against the chain (R15 F-11, F-13, F-14, F-15): verified (every log decoded and compared, and every
 * approval the owner account recorded checked against the case's own signatures), approvers-unchecked (its events agree
 * with the chain, but an Executed event's approvers were not checked: the case holds no signature for its digest), partly compared
 * (no disagreement, but events of QED's own contracts were decoded and not compared), unverified (a transaction not found
 * on this chain, or a log no ABI on file decodes), disagrees, or none (no transaction: no chain record to check).
 */
export type ChainClass = 'verified' | 'approvers-unchecked' | 'partly' | 'unverified' | 'disagrees' | 'none'
export interface VerifyResult {
  ok: boolean; failures: string[]; checks: Finding[]
  /**
   * verifyOnChain only (R15 review F-11): how many of the case's transactions the chain was asked about, how many it knew
   * (each then compared field by field), and how many it did not know. `verified` is true only when every one was
   * re-read and agreed: a transaction not found on this chain (an honest one from an ephemeral chain that no longer
   * exists, or a false one) leaves the case NOT verified against the chain.
   */
  chain?: { transactions: number; reRead: number; notFound: number; notChecked: number; partly: number; notCompared: number; verified: boolean; verdict: ChainClass; approvalsChecked?: number; approversUnchecked?: number; signaturesWithoutExecution?: number; words: string }
}

const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : [])
const big = (v: unknown): bigint | null => { try { return typeof v === 'string' || typeof v === 'number' || typeof v === 'bigint' ? BigInt(v) : null } catch { return null } }
const TX = /0x[0-9a-fA-F]{64}/g
const short = (h: string): string => `${h.slice(0, 10)}…`

export function verifyCase(c: EvidenceCase, anchors: { root?: string; head?: string } = {}): VerifyResult {
  const checks: Finding[] = []
  const add = (check: string, ok: boolean, detail: string): void => { checks.push({ ok, check, detail }) }
  const fail = (check: string, detail: string): void => add(check, false, detail)
  const S = (k: SectionKey): Json => (c.sections?.[k] ?? {}) as Json
  const name = (k: SectionKey): string => `section ${k} (${SECTION_TITLES[k]})`

  // ---- structure
  if (!(CASE_FORMATS as readonly string[]).includes(String(c.format))) fail('format', `format is ${String(c.format)}, not one of ${CASE_FORMATS.join(', ')}`)
  const missing = SECTION_KEYS.filter((k) => !c.sections || typeof c.sections[k] !== 'object' || c.sections[k] === null)
  const extra = Object.keys(c.sections ?? {}).filter((k) => !SECTION_KEYS.includes(k as SectionKey))
  if (missing.length || extra.length) fail('sections', `${missing.length ? `missing section${missing.length === 1 ? '' : 's'} ${missing.join(', ')}` : ''}${missing.length && extra.length ? '; ' : ''}${extra.length ? `unexpected section${extra.length === 1 ? '' : 's'} ${extra.join(', ')}` : ''}`)
  if (!c.hashes?.sections) { fail('hashes', 'the case carries no hashes'); return done(checks) }

  // ---- hashes
  for (const k of SECTION_KEYS) {
    if (missing.includes(k)) continue
    const got = partHash(c.sections[k])
    add(`hash of section ${k}`, got === c.hashes.sections[k], got === c.hashes.sections[k] ? got : `${name(k)} hash mismatch: stated ${short(String(c.hashes.sections[k]))}, computed ${short(got)}`)
  }
  for (const part of ['verification', 'redactions', 'cannotProve'] as const) {
    const got = partHash(c[part])
    add(`hash of ${part}`, got === c.hashes[part], got === c.hashes[part] ? got : `${part} hash mismatch: stated ${short(String(c.hashes[part]))}, computed ${short(got)}`)
  }
  const parts = { sections: c.hashes.sections, verification: c.hashes.verification, redactions: c.hashes.redactions, cannotProve: c.hashes.cannotProve }
  const root = partHash({ format: c.format, id: c.id, kind: c.kind, title: c.title, outcome: c.outcome, venue: c.venue, workspace: c.workspace, assembledAt: c.assembledAt, ...parts })
  add('root hash', root === c.hashes.root, root === c.hashes.root ? root : `root hash mismatch: stated ${short(String(c.hashes.root))}, computed ${short(root)}`)
  // An anchor is compared by eye with a root kept elsewhere: both are printed whole.
  if (anchors.root) add('root against the anchor', anchors.root === c.hashes.root, anchors.root === c.hashes.root ? 'equal' : `the case's root ${c.hashes.root} is not the anchored root ${anchors.root}`)

  // ---- the wallet's receipt chain
  const rc = (c.verification?.receiptChain ?? null) as { genesis?: string; server?: { ok?: boolean; count?: number; head?: string }; entries?: ChainEntry[] } | null
  const chainById = new Map<string, ChainEntry>()
  if (rc) {
    const entries = arr<ChainEntry>(rc.entries)
    const genesis = receiptGenesis(c.workspace)
    if (rc.genesis !== genesis) fail('receipt chain genesis', `the stated genesis ${short(String(rc.genesis))} is not SHA-256("qed-receipts-v1:${c.workspace}") = ${short(genesis)}`)
    let prev = genesis, bad = 0
    entries.forEach((e, i) => {
      chainById.set(e.id, e)
      if (e.seq !== i + 1) { fail('receipt chain order', `receipt chain: entry ${i + 1} has seq ${e.seq} (missing or reordered receipts)`); bad++ }
      if (e.prevHash !== prev) { fail('receipt chain links', `receipt chain: receipt #${e.seq} names ${short(e.prevHash)} as its predecessor, but the receipt before it hashes to ${short(prev)}`); bad++ }
      if (e.body !== undefined && receiptHashOf(e.prevHash, e.body) !== e.hash) { fail('receipt bodies', `receipt chain: the body of receipt #${e.seq} (${e.id}) does not hash to its recorded hash ${short(e.hash)}`); bad++ }
      prev = e.hash
    })
    if (rc.server?.count === entries.length && rc.server.head && rc.server.head !== prev) { fail('receipt chain head', `receipt chain: its last receipt hashes to ${short(prev)}, but the head stated by the server is ${short(rc.server.head)}`); bad++ }
    if (anchors.head && entries.length) add('receipt chain against the anchor', entries.some((e) => e.hash === anchors.head) || prev === anchors.head, `the anchored head ${anchors.head} ${entries.some((e) => e.hash === anchors.head) ? 'is in' : 'is not in'} this case's receipt chain`)
    if (rc.server && rc.server.ok !== true) fail('receipt chain (server)', 'the server reported the receipt chain broken when the case was assembled')
    if (!bad) add('receipt chain', true, `${entries.length} receipt${entries.length === 1 ? '' : 's'} linked from the genesis; ${entries.filter((e) => e.body !== undefined).length} bodies re-hashed`)
  }

  // ---- the snapshot the model was sent, when the call kept it (N-009): it hashes to the context hash recorded with the call
  const sent = ((S('2').sent ?? {}) as Json)
  if (sent.data !== undefined && typeof sent.snapshotSha256 === 'string') {
    const got = sha256hex(JSON.stringify(sent.data))
    add('snapshot sent to the model', got === sent.snapshotSha256, got === sent.snapshotSha256 ? `DATA, as sent, hashes to the recorded context hash ${short(got)}` : `section 2: the snapshot sent to the model hashes to ${short(got)}, not the context hash recorded with the call ${short(sent.snapshotSha256)}`)
  }

  // ---- signed authority: documents, terms, passkeys
  for (const inst of arr<AuthorityInstrument>(S('1').instruments)) {
    if (inst.document) {
      const got = sha256hex(inst.document.text)
      add(`document of ${inst.kind} ${inst.id}`, got === inst.document.sha256, got === inst.document.sha256 ? got : `section 1: the signed document of ${inst.kind} ${inst.id} hashes to ${short(got)}, not the stated ${short(inst.document.sha256)}`)
      if (inst.approval && inst.approval.docHash !== inst.document.sha256) fail(`approval of ${inst.kind} ${inst.id}`, `section 1: approval ${inst.approval.id} was given for document ${short(inst.approval.docHash)}, not for ${short(inst.document.sha256)}`)
    }
    if (inst.terms !== undefined && inst.termsHash) {
      const got = termsHashOf(inst.terms)
      add(`terms of ${inst.kind} ${inst.id}`, got === inst.termsHash, got === inst.termsHash ? got : `section 1: the terms of ${inst.kind} ${inst.id} hash to ${got.slice(0, 17)}…, not the stated ${inst.termsHash.slice(0, 17)}…`)
    }
    for (const [i, s] of arr<SignatureEntry>(inst.signatures).entries()) {
      const why = verifyAssertion(s)
      add(`passkey signature ${i + 1} on ${inst.kind} ${inst.id}`, why === null, why === null ? `ES256 by ${s.credential} over ${s.challengeIs}` : `section 1: passkey signature ${i + 1} on ${inst.kind} ${inst.id}: ${why}`)
      if (inst.approval && s.challengeIs.startsWith('approval') && s.challenge.replace(/^0x/, '') !== approvalChallengeHex(inst.approval.id, inst.approval.docHash)) fail(`challenge of signature ${i + 1} on ${inst.kind} ${inst.id}`, `section 1: signature ${i + 1} on ${inst.kind} ${inst.id} signed a challenge that is not SHA-256("qed/approval/v1\\n${inst.approval.id}\\n<document hash>")`)
      if (s.challengeIs.startsWith('owner-account digest')) {
        const digests = arr<{ digest?: string }>((inst.terms as { toSign?: unknown } | undefined)?.toSign).map((t) => String(t.digest).toLowerCase())
        if (!digests.includes(s.challenge.toLowerCase())) fail(`challenge of signature ${i + 1} on ${inst.kind} ${inst.id}`, `section 1: signature ${i + 1} on ${inst.kind} ${inst.id} signed ${short(s.challenge)}, which is not one of the digests its terms list for the chain`)
      }
    }
  }

  // ---- the vault's decision records
  const decisions = [...arr<DecisionEntry>(S('3').decisionRecords), ...arr<DecisionEntry>(S('1').decisionRecords)]
  const seenN = new Set<number>()
  for (const d of decisions) {
    if (seenN.has(d.n)) continue
    seenN.add(d.n)
    const got = decisionHashOf(d)
    if (got !== d.hash) fail('vault decision records', `vault decision record #${d.n} (${d.kind}, ${d.verdict}) does not hash to its recorded hash ${short(d.hash)}`)
  }
  if (decisions.length && checks.every((x) => x.check !== 'vault decision records')) add('vault decision records', true, `${seenN.size} record${seenN.size === 1 ? '' : 's'} re-hashed`)

  // ---- steps in order
  const steps = arr<StepEntry>(S('3').steps)
  for (let i = 1; i < steps.length; i++) {
    const a = steps[i - 1]!, b = steps[i]!
    if (b.seq !== a.seq + 1) fail('step order', `section 3: step "${b.key}" has seq ${b.seq} after seq ${a.seq} (steps missing or reordered)`)
    else if (Date.parse(b.at) < Date.parse(a.at)) fail('step order', `section 3: step "${b.key}" (seq ${b.seq}) is dated ${b.at}, before step "${a.key}" at ${a.at}`)
  }
  if (steps.length && !checks.some((x) => x.check === 'step order')) add('step order', true, `${steps.length} steps in sequence`)

  // ---- checks, refusals and the outcome agree
  const s3checks = arr<CheckEntry>(S('3').checks)
  const failing = s3checks.filter((x) => !x.pass)
  const refusedHere = arr<{ check: string }>(S('8').thisCase)
  const executed = S('5').executed === true
  if (c.outcome === 'executed') {
    if (failing.length) fail('outcome and checks', `the case says executed, but section 3 records ${failing.length} failed check${failing.length === 1 ? '' : 's'} (${failing.map((x) => x.name).join(', ')})`)
    if (!executed) fail('outcome and balances', 'the case says executed, but section 5 says nothing was executed')
  }
  if (c.outcome === 'refused' || c.outcome === 'reverted' || c.outcome === 'failed' || c.outcome === 'invalid') {
    if (!failing.length) fail('outcome and checks', `the case says ${c.outcome}, but section 3 records no failed check`)
    if (executed && c.outcome !== 'reverted') fail('outcome and balances', `the case says ${c.outcome}, but section 5 says it was executed`)
  }
  const names = (xs: { name?: string; check?: string }[]) => xs.map((x) => String(x.name ?? x.check)).sort().join(', ')
  if (names(failing) !== names(refusedHere)) fail('refusals', `section 8 lists ${refusedHere.length} refusal${refusedHere.length === 1 ? '' : 's'} for this case (${names(refusedHere) || 'none'}), but section 3 records ${failing.length} failed check${failing.length === 1 ? '' : 's'} (${names(failing) || 'none'})`)
  for (const st of steps.filter((x) => x.status === 'refused' || x.status === 'reverted')) {
    if (!failing.some((x) => x.source?.step === st.seq)) fail('refusals', `section 3: step "${st.key}" (seq ${st.seq}) was ${st.status}, but no failed check records it`)
  }
  for (const d of arr<DecisionEntry>(S('3').decisionRecords)) if (d.verdict === 'REFUSED' && c.outcome === 'executed') fail('outcome and decisions', `vault decision record #${d.n} (${d.kind}) is REFUSED, but the case says executed`)
  // A paper action's checks are also in its receipt, inside the hash chain.
  for (const x of s3checks.filter((y) => y.source?.receipt)) {
    const e = chainById.get(x.source!.receipt!)
    const body = e?.body as { decision?: { checks?: { name: string; ok: boolean; detail: string }[] } } | undefined
    if (!e || !body) { fail('checks against receipts', `section 3: check "${x.name}" cites receipt ${x.source!.receipt}, which this case's receipt chain does not carry`); continue }
    const r = body.decision?.checks?.find((y) => y.name === x.name)
    if (!r || r.ok !== x.pass || r.detail !== x.detail) fail('checks against receipts', `section 3: check "${x.name}" (${x.pass ? 'passed' : 'failed'}) differs from the receipt ${e.id}, which records it as ${r ? `${r.ok ? 'passed' : 'failed'}: ${r.detail}` : 'absent'}`)
  }
  for (const e of chainById.values()) {
    const body = e.body as { decision?: { checks?: { name: string; ok: boolean }[] } } | undefined
    if (!body?.decision?.checks || !s3checks.some((x) => x.source?.receipt === e.id)) continue
    for (const r of body.decision.checks) if (!s3checks.some((x) => x.source?.receipt === e.id && x.name === r.name)) fail('checks against receipts', `receipt ${e.id} records the check "${r.name}" (${r.ok ? 'passed' : 'failed'}), which section 3 leaves out`)
  }

  // ---- receipts cited by section 5 are the chain's own
  for (const r of arr<{ id: string; hash: string | null; seq: number | null }>(S('5').receipts)) {
    const e = chainById.get(r.id)
    if (!e) fail('receipts', `section 5 cites receipt ${r.id}, which this case's receipt chain does not carry`)
    else if (e.hash !== r.hash || e.seq !== r.seq) fail('receipts', `section 5 cites receipt ${r.id} as #${String(r.seq)} with hash ${short(String(r.hash))}, but the chain has #${e.seq} with hash ${short(e.hash)}`)
  }

  // ---- transactions: every hash accounted for, the same everywhere
  const txs = arr<TxEntry>(S('6').transactions)
  const listed = new Set(txs.map((t) => t.hash.toLowerCase()))
  const mentioned = new Set<string>()
  for (const st of steps) for (const h of JSON.stringify(st.data ?? {}).match(TX) ?? []) if (st.data && (st.data as Json).hash === h) mentioned.add(h.toLowerCase())
  for (const m of arr<MovedEntry>(S('5').moved)) if (m.evidence?.tx) mentioned.add(m.evidence.tx.toLowerCase())
  for (const h of mentioned) if (!listed.has(h)) fail('transactions', `a transaction ${short(h)} recorded in sections 3 or 5 is not in section 6's transactions`)
  for (const t of txs) if (t.chain === 'vault' && !mentioned.has(t.hash.toLowerCase()) && !steps.some((st) => JSON.stringify(st).toLowerCase().includes(t.hash.toLowerCase()))) fail('transactions', `section 6 lists transaction ${short(t.hash)}, which no step of section 3 produced`)

  // ---- figures: what moved, against the transactions' events and the ledger
  const entries = arr<LedgerEntryView>(S('5').entries)
  for (const m of arr<MovedEntry>(S('5').moved)) {
    if (big(m.amount) === null) { fail('figures', `section 5: "${m.what}" has no amount`); continue }
    if (m.evidence?.tx && m.evidence.event && m.evidence.arg) {
      const t = txs.find((x) => x.hash.toLowerCase() === m.evidence!.tx!.toLowerCase())
      const ev = m.evidence.index !== undefined ? (t?.events[m.evidence.index]?.name === m.evidence.event ? t.events[m.evidence.index] : undefined) : t?.events.find((e) => e.name === m.evidence!.event)
      const v = ev?.args?.[m.evidence.arg]
      if (!t || !ev || String(v) !== m.amount) fail('figures', `section 5: ${m.what} is ${m.amount}, but the ${m.evidence.event} event of transaction ${short(m.evidence.tx)} records ${m.evidence.arg} = ${v === undefined ? 'nothing' : String(v)}`)
    }
    if (m.evidence?.entries?.length) {
      const account = m.from ?? m.to
      const got = m.evidence.entries.map((n) => entries.find((x) => x.seq === n)).flatMap((e) => e?.lines.filter((l) => l.account === account && l.asset === m.asset) ?? []).reduce((s, l) => s + (big(l.amount) ?? 0n), 0n)
      const abs = got < 0n ? -got : got
      if (abs !== big(m.amount)) fail('figures', `section 5: ${m.what} is ${m.amount}, but ledger entr${m.evidence.entries.length === 1 ? 'y' : 'ies'} #${m.evidence.entries.join(', #')} move ${got} in ${String(account)}`)
    }
  }
  for (const e of entries) {
    const per = new Map<string, bigint>()
    for (const l of e.lines) per.set(l.asset, (per.get(l.asset) ?? 0n) + (big(l.amount) ?? 0n))
    for (const [asset, s] of per) if (s !== 0n) fail('ledger', `section 5: ledger entry #${e.seq} (${e.kind}) does not balance in ${asset}: its lines sum to ${s}`)
  }
  for (const b of arr<BalanceEntry>(S('5').balances)) {
    const before = big(b.before), after = big(b.after), delta = big(b.delta)
    if (before === null || after === null || delta === null || after - before !== delta) { fail('balances', `section 5: ${b.account} goes from ${b.before} to ${b.after}, which is not the stated change of ${b.delta}`); continue }
    if (b.source === 'ledger' && entries.length) {
      const sum = entries.flatMap((e) => e.lines).filter((l) => l.account === b.account && l.asset === b.asset).reduce((s, l) => s + (big(l.amount) ?? 0n), 0n)
      if (sum !== delta && -sum !== delta) fail('balances', `section 5: ${b.account} changes by ${b.delta}, but this case's ledger entries move ${sum} in it`)
    }
  }
  const costs = (S('5').costs ?? null) as { ledgerAgrees?: boolean; cashBooked?: string; cashExpected?: string } | null
  if (costs && costs.ledgerAgrees === true && costs.cashBooked !== costs.cashExpected) fail('costs', `section 5: the costs say the ledger agrees, but it booked ${String(costs.cashBooked)} against ${String(costs.cashExpected)} expected`)
  if (!checks.some((x) => !x.ok && ['figures', 'ledger', 'balances', 'costs'].includes(x.check)) && (arr(S('5').moved).length || entries.length || arr(S('5').balances).length)) add('figures', true, `${arr(S('5').moved).length} amounts, ${entries.length} ledger entries and ${arr(S('5').balances).length} balances agree`)

  return done(checks)
}
function done(checks: Finding[]): VerifyResult { const failures = checks.filter((x) => !x.ok).map((x) => x.detail); return { ok: failures.length === 0, failures, checks } }

// ------------------------------------------------------------------------------------------------ against the chain

type Rpc = (method: string, params: unknown[]) => Promise<unknown>
export function jsonRpc(url: string, fetchFn: typeof fetch = (u, i) => egressFetch('evidence-rpc', u as string, i)): Rpc {
  let id = 0
  return async (method, params) => {
    const res = await fetchFn(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }), signal: AbortSignal.timeout(10_000) })
    const j = (await res.json()) as { result?: unknown; error?: { message?: string } }
    if (j.error) throw new Error(`${method}: ${j.error.message ?? 'error'}`)
    return j.result
  }
}
/** A value as the 32-byte word a log would carry it in, or null for a value that is not one word (a struct, a list). */
function word(v: unknown): string | null {
  if (typeof v === 'boolean') return (v ? 1n : 0n).toString(16).padStart(64, '0')
  if (typeof v === 'number' && Number.isInteger(v)) return BigInt(v).toString(16).padStart(64, '0')
  if (typeof v !== 'string') return null
  if (/^-?\d+$/.test(v)) { const n = BigInt(v); return (n < 0n ? (1n << 256n) + n : n).toString(16).padStart(64, '0') }
  if (/^0x[0-9a-fA-F]{40}$/.test(v) || /^0x[0-9a-fA-F]{64}$/.test(v)) return hex32(v)
  return null
}

/** A decoded or recorded value as one comparable string: numbers in decimal, hex lower-case, arrays and structs element by element. */
function norm(v: unknown): string {
  if (v === undefined || v === null) return String(v)
  if (typeof v === 'bigint') return v.toString()
  if (typeof v === 'number') return Number.isInteger(v) ? BigInt(v).toString() : String(v)
  if (typeof v === 'string') return /^-?\d+$/.test(v) ? BigInt(v).toString() : v.toLowerCase()
  if (typeof v === 'boolean') return String(v)
  if (Array.isArray(v)) return `[${v.map(norm).join(',')}]`
  if (typeof v === 'object') return `{${Object.entries(v as Record<string, unknown>).map(([k, x]) => `${k}:${norm(x)}`).join(',')}}`
  return String(v)
}
const hexNo0x = (v: unknown): string => String(v ?? '').toLowerCase().replace(/^0x/, '')
/** Every owner-account passkey signature in a case (wherever its section puts it), with the signer id the account derives from its key. */
function ownerSignatures(c: EvidenceCase): { digest: string; signerId: string }[] {
  const out: { digest: string; signerId: string }[] = []
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) { for (const x of v) walk(x); return }
    if (!v || typeof v !== 'object') return
    const o = v as Record<string, unknown>
    if (o.type === 'webauthn-es256' && typeof o.challengeIs === 'string' && o.challengeIs.startsWith('owner-account') && o.publicKey && typeof o.challenge === 'string') {
      const k = o.publicKey as { x: string; y: string }
      out.push({ digest: hexNo0x(o.challenge), signerId: bytesToHexN(keccak_256(hexToBytesN(`${hexNo0x(k.x).padStart(64, '0')}${hexNo0x(k.y).padStart(64, '0')}`))) })
      return
    }
    for (const x of Object.values(o)) walk(x)
  }
  walk(c.sections)
  return out
}
/** What the chain contradicts (a different status, block, address, gas, event figure or chain id), as against a transaction it does not hold. */
export const chainDisagreements = (r: VerifyResult): Finding[] => r.checks.filter((x) => !x.ok && !/not found on this chain|: not checked:/.test(x.detail))
/** One line for a report: how much of a case the chain confirmed (verifyOnChain's own words). */
export const chainWords = (r: VerifyResult | null): string => (r?.chain ? r.chain.words : 'no chain record to check')
/** The three counts every report gives (D-244): verified, partly compared, and not found or not checked; plus disagreements and cases with no chain record. */
export function chainCounts(rs: (VerifyResult | null | undefined)[]): { verified: number; approversUnchecked: number; partly: number; unverified: number; disagrees: number; none: number; words: string } {
  const n = (k: ChainClass) => rs.filter((r) => (r?.chain?.verdict ?? 'none') === k).length
  const c = { verified: n('verified'), approversUnchecked: n('approvers-unchecked'), partly: n('partly'), unverified: n('unverified'), disagrees: n('disagrees'), none: n('none') }
  return { ...c, words: `verified against the chain ${c.verified}; events agree but who approved was not checked ${c.approversUnchecked}; partly compared (events of QED's own contracts not compared) ${c.partly}; not found or not checked ${c.unverified}; disagreeing ${c.disagrees}; no chain record to check ${c.none}` }
}

/**
 * Re-read EVERY transaction listed in section 6 and compare status, block, addresses, gas and each event's figures
 * (R15 review F-11). The case's own label ("vault" or "ephemeral") is the case's claim, not the verifier's licence: a
 * transaction the chain knows is compared whatever its label, and one it does not know is reported as not found on this
 * chain, which leaves the case not verified against the chain. Nothing is skipped.
 */
export async function verifyOnChain(c: EvidenceCase, rpc: string | Rpc): Promise<VerifyResult> {
  const call = typeof rpc === 'string' ? jsonRpc(rpc) : rpc
  const checks: Finding[] = []
  const add = (check: string, ok: boolean, detail: string): void => { checks.push({ ok, check, detail }) }
  const s6 = (c.sections?.['6'] ?? {}) as { chain?: { chainId?: number }; transactions?: TxEntry[] }
  const txs = arr<TxEntry>(s6.transactions)
  // a case with no transaction has no chain verdict: never "verified" (R15 re-review, the reviewer's Info item)
  if (!txs.length) { add('transactions', true, 'no chain record to check'); return { ...done(checks), chain: { transactions: 0, reRead: 0, notFound: 0, notChecked: 0, partly: 0, notCompared: 0, verified: false, verdict: 'none', words: 'no chain record to check' } } }
  try {
    const chainId = Number(BigInt(String(await call('eth_chainId', []))))
    add('chain id', chainId === s6.chain?.chainId, chainId === s6.chain?.chainId ? `chain ${chainId}` : `the RPC endpoint serves chain ${chainId}; the case is for chain ${String(s6.chain?.chainId)}`)
  } catch (e) { add('chain id', false, `the RPC endpoint did not answer: ${(e as Error).message}`); return done(checks) }
  let reRead = 0, notFound = 0, notChecked = 0, partly = 0, notCompared = 0
  // R15 F-17: why each transaction was not checked, so the words give the reason that applies
  const notCheckedWhy = new Set<string>()
  // D-245 (3): the owner account's Executed events the chain recorded, for the approval check below
  const executed: { digest: string; approvers: string[]; tx: string; emitter: string }[] = []
  for (const t of txs) {
    const r = (await call('eth_getTransactionReceipt', [t.hash]).catch(() => null)) as { status?: string; blockNumber?: string; from?: string; to?: string; gasUsed?: string; logs?: { address: string; topics: string[]; data: string }[] } | null
    if (!r) { notFound++; add(`transaction ${short(t.hash)}`, false, `the chain has no receipt for transaction ${short(t.hash)}: not found on this chain${t.chain !== 'vault' ? ' (the case says it ran on an ephemeral chain; that cannot be checked here)' : ''}`); continue }
    reRead++
    const diffs: string[] = []
    const status = r.status === '0x1' ? 'success' : 'reverted'
    if (status !== t.status) diffs.push(`status ${status}, recorded ${t.status}`)
    if (BigInt(r.blockNumber ?? '0x0').toString() !== t.block) diffs.push(`block ${BigInt(r.blockNumber ?? '0x0')}, recorded ${t.block}`)
    if (t.from && r.from?.toLowerCase() !== t.from.toLowerCase()) diffs.push(`from ${String(r.from)}, recorded ${t.from}`)
    if (t.to && r.to?.toLowerCase() !== t.to.toLowerCase()) diffs.push(`to ${String(r.to)}, recorded ${t.to}`)
    if (BigInt(r.gasUsed ?? '0x0').toString() !== t.gasUsed) diffs.push(`gas ${BigInt(r.gasUsed ?? '0x0')}, recorded ${t.gasUsed}`)
    // R15 re-review F-13: every log decoded with the contract's own ABI and compared with the case's events by name, field
    // for field, one for one and in order; a log no ABI on file decodes makes the transaction "not checked"
    const rec: { contract: string; name: string; address: string; args: Record<string, unknown>; inputs: string[] }[] = []
    const unknown: string[] = []
    let ownLogs = 0
    const ownNames: string[] = []
    // D-245: a receipt that records QED's own contracts' events is compared on all of them, in log order
    const full = t.eventsRecorded === 'release-and-qed'
    for (const l of r.logs ?? []) {
      const d = decodeLog(RECORDED, l)
      if (d) { rec.push({ ...d, address: l.address }); continue }
      const o = decodeLog(ownAbis(), l)
      if (o && full) { rec.push({ ...o, address: l.address }); continue }
      if (o) { ownLogs++; ownNames.push(`${o.contract}.${o.name}`); continue }
      unknown.push(l.address)
    }
    if (unknown.length) { notChecked++; notCheckedWhy.add('a log no ABI on file decodes'); add(`transaction ${short(t.hash)}`, false, `transaction ${short(t.hash)}: not checked: ${unknown.length} of its logs (from ${[...new Set(unknown.map(short))].join(', ')}) come from a contract whose ABI is not on file`); continue }
    const listed = t.events ?? []
    for (const x of rec) if (x.contract === 'QEDOwnerAccount' && x.name === 'Executed') executed.push({ digest: hexNo0x(x.args.digest), approvers: (x.args.approvers as unknown[] ?? []).map(hexNo0x), tx: t.hash, emitter: x.address.toLowerCase() })
    if (listed.length !== rec.length) diffs.push(`its logs carry ${rec.length} event${rec.length === 1 ? '' : 's'} ${full ? '' : 'of the release\'s contracts '}(${rec.map((x) => x.name).join(', ') || 'none'}); the case lists ${listed.length} (${listed.map((x) => x.name).join(', ') || 'none'})`)
    let compared = 0
    for (let i = 0; i < Math.min(listed.length, rec.length); i++) {
      const ev = listed[i]!, lg = rec[i]!
      const where = `event ${i + 1} (${lg.contract}.${lg.name})`
      if (ev.name !== lg.name) { diffs.push(`${where}: the case names it ${ev.name}`); continue }
      if (full && ev.contract !== lg.contract) diffs.push(`${where}: decoded as ${lg.contract}'s, the case says ${ev.contract ?? 'no contract'}'s`)
      if (!ev.address || ev.address.toLowerCase() !== lg.address.toLowerCase()) diffs.push(`${where}: emitted by ${short(lg.address)}, the case says ${ev.address ? short(ev.address) : 'no contract'}`)
      const got = Object.keys(ev.args ?? {})
      // the same field names (an object's key order means nothing: the recorder lists indexed fields first), each value by name
      if ([...got].sort().join(',') !== [...lg.inputs].sort().join(',')) diffs.push(`${where}: its fields are ${lg.inputs.join(', ')}; the case lists ${got.join(', ') || 'none'}`)
      for (const k of lg.inputs) {
        if (norm(ev.args?.[k]) !== norm(lg.args[k])) diffs.push(`${where}.${k}: ${norm(lg.args[k])} on the chain, ${norm(ev.args?.[k])} in the case`)
        compared++
      }
    }
    if (diffs.length) { add(`transaction ${short(t.hash)}`, false, `transaction ${short(t.hash)} on chain: ${diffs.join('; ')}`); continue }
    // R15 re-review F-14 (D-244): verified only when every log was decoded AND compared; events of QED's own contracts are
    // decoded but are not in the case's record, so a transaction that has them is only partly compared
    if (ownLogs) { partly++; notCompared += ownLogs; add(`transaction ${short(t.hash)}`, true, `transaction ${short(t.hash)}: re-read on this chain: ${rec.length} event${rec.length === 1 ? '' : 's'} of the release's contracts match field by field; ${ownLogs} event${ownLogs === 1 ? '' : 's'} of QED's own contracts (${[...new Set(ownNames)].join(', ')}) ${ownLogs === 1 ? 'was' : 'were'} not compared: partly compared (recorded before QED kept its own contracts' events)`); continue }
    add(`transaction ${short(t.hash)}`, true, `${status} in block ${t.block}; from, to and gas agree; ${rec.length} event${rec.length === 1 ? '' : 's'} match their logs one for one, ${compared} field${compared === 1 ? '' : 's'} compared by name`)
  }
  // D-245 (3): the passkey that signed is a signer the chain recorded. Each owner-account signature in the case (its challenge
  // is the account's digest) must belong to an approver of the Executed event for that digest, and each approver the chain
  // recorded for a digest the case signed must be one of the case's passkeys. The signer id is keccak256(abi.encode(x, y)).
  const sigs = ownerSignatures(c)
  let approvalsChecked = 0, approversUnchecked = 0
  // R15 F-16: an Executed event must come from the case's own owner account, checked here so the chain check does not rely
  // on the offline one
  const own = String(((c.sections?.['6'] ?? {}) as { ownerAccount?: { address?: string | null } }).ownerAccount?.address ?? '').toLowerCase()
  for (const ex of executed) {
    if (!own) { notChecked++; notCheckedWhy.add('the case does not name its owner account'); add(`approval on ${short(ex.tx)}`, false, `transaction ${short(ex.tx)}: not checked: the case does not name its owner account, so the Executed event of ${short(ex.emitter)} cannot be held to it`); continue }
    if (ex.emitter !== own) { add(`approval on ${short(ex.tx)}`, false, `transaction ${short(ex.tx)} on chain: its Executed event comes from ${short(ex.emitter)}, not from this case's owner account ${short(own)}`); continue }
    const mine = sigs.filter((g) => g.digest === ex.digest)
    // R15 F-15: an execution whose approvers the case holds no signature for is never "verified": who approved was not checked
    if (!mine.length) {
      if (ex.approvers.length) { approversUnchecked++; add(`approval on ${short(ex.tx)}`, true, `transaction ${short(ex.tx)}: its events agree with the chain; who approved was not checked: the case holds no signature for digest ${short(`0x${ex.digest}`)}, which the owner account executed with ${ex.approvers.length} approver${ex.approvers.length === 1 ? '' : 's'}`) }
      continue
    }
    const ids = mine.map((g) => g.signerId)
    const stray = ex.approvers.filter((a) => !ids.includes(a)), missing = ids.filter((i) => !ex.approvers.includes(i))
    approvalsChecked += mine.length
    add(`approval on ${short(ex.tx)}`, !stray.length && !missing.length, !stray.length && !missing.length ? `the ${mine.length} passkey${mine.length === 1 ? '' : 's'} that signed digest ${short(`0x${ex.digest}`)} ${mine.length === 1 ? 'is' : 'are'} the approver${ex.approvers.length === 1 ? '' : 's'} the owner account recorded` : `transaction ${short(ex.tx)} on chain: the owner account recorded approvers ${ex.approvers.map((a) => short(`0x${a}`)).join(', ') || 'none'} for digest ${short(`0x${ex.digest}`)}; the case's passkeys are ${ids.map((a) => short(`0x${a}`)).join(', ')}`)
  }
  // R15 reviewer's reading: a signature for a digest no Executed event of this case carries is reported, never passed over
  // (an ERC-1271 signature, a mandate's or a quote's, is checked by the contract that reads it, not executed)
  const executedDigests = new Set(executed.map((x) => x.digest))
  const unexecuted = sigs.filter((g) => !executedDigests.has(g.digest)).length
  const out = done(checks)
  const verified = out.ok && notFound === 0 && notChecked === 0 && partly === 0 && approversUnchecked === 0
  const disagree = chainDisagreements(out).length > 0
  const verdict: ChainClass = disagree ? 'disagrees' : notFound || notChecked ? 'unverified' : partly ? 'partly' : approversUnchecked ? 'approvers-unchecked' : 'verified'
  const tail = verdict === 'verified' ? ': verified against the chain (every event decoded and compared field by field)' : verdict === 'disagrees' ? ': they disagree with the case' : verdict === 'approvers-unchecked' ? `: its events agree with the chain; who approved was not checked: the case holds no signature for ${approversUnchecked} execution${approversUnchecked === 1 ? '' : 's'} the owner account recorded with approvers, so NOT verified against the chain` : verdict === 'partly' ? `: partly compared (${notCompared} event${notCompared === 1 ? '' : 's'} of QED's own contracts ${notCompared === 1 ? 'was' : 'were'} not compared: recorded before QED kept its own contracts' events), so NOT verified against the chain` : ': NOT verified against the chain'
  return { ...out, chain: { transactions: txs.length, reRead, notFound, notChecked, partly, notCompared, verified, verdict, approvalsChecked, approversUnchecked, signaturesWithoutExecution: unexecuted, words: `${reRead} of ${txs.length} transaction${txs.length === 1 ? '' : 's'} re-read on this chain${notFound ? `, ${notFound} not found on it` : ''}${approvalsChecked ? `; ${approvalsChecked} passkey signature${approvalsChecked === 1 ? '' : 's'} checked against the approvers the owner account recorded` : ''}${unexecuted ? `; ${unexecuted} owner-account signature${unexecuted === 1 ? '' : 's'} in the case for a digest the chain shows no execution for (an ERC-1271 signature is checked by the contract that reads it)` : ''}${notChecked ? `, ${notChecked} not checked (${[...notCheckedWhy].join('; ')})` : ''}${tail}` } }
}
