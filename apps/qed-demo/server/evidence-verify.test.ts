/**
 * Verification of evidence cases (server/evidence-verify.ts): its independent re-implementations pinned to the code
 * they re-implement, a passkey assertion checked as a verifier would, and tampering caught: an amount, a refusal, a hash
 * and the order of records, each by its section hash and, after a forger recomputes every hash, by internal consistency
 * or an anchor. The vault half uses a case recorded by the judge journey on its isolated stack (server/evidence-fixture.ts).
 */
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { hashTerms } from '../chain/terms.ts'
import { ask, draftProposals, viaScript } from './ai.ts'
import { confirmApproval } from './approvals.ts'
import { loadConfig } from './core.ts'
import { assembleCase } from './evidence.ts'
import { approvalChallengeHex, chainCounts, chainDisagreements, decisionHashOf, type EvidenceCase, partHash, receiptGenesis, receiptHashOf, sealCase, termsHashOf, verifyAssertion, verifyCase, verifyOnChain } from './evidence-verify.ts'
import { changeAmount, dropRefusal, reorderSteps, reseal, swapHash } from './evidence-tamper.ts'
import { RECORDED } from './evidence-fixture.ts'
import { keccak_256 } from '@noble/hashes/sha3'
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils'
import { stepAllActions } from './execute.ts'
import { approvalChallenge } from './passkeys.ts'
import { activateProgram, requestProgramApproval, saveDraft } from './programs.ts'
import { genesis, receiptHash, sha256hex } from './receipts.ts'
import { runTick, schedulerTick, triggerTick } from './runner.ts'
import { SoftAuthenticator } from './softauthn.ts'
import { makeKit, type Kit } from './testkit.ts'
import { canonical } from '../shared/sha256.ts'
import { approveWithPasskey } from './test-passkey.ts'

const REPLIES = join(import.meta.dirname, '..', 'evidence', '20261122-judge-journey', 'scripted-double-replies.json')
type J = Record<string, any>

describe('the verifier\'s own definitions are the server\'s', () => {
  it('receipt chain, approval challenge, terms hash and the vault\'s decision records', () => {
    const body = { what: 'Buy ₹500 of Bitcoin', checks: [{ name: 'within-run-limit', ok: true }], n: 3 }
    expect(receiptGenesis('usr_x')).toBe(genesis('usr_x'))
    expect(receiptHashOf('ab'.repeat(32), body)).toBe(receiptHash('ab'.repeat(32), body))
    expect(approvalChallengeHex('apr_1', 'cd'.repeat(32))).toBe(Buffer.from(approvalChallenge('apr_1', 'cd'.repeat(32))).toString('hex'))
    const terms = { kind: 'policy', chainId: 31337, policy: { targetFree: '10000000', nonce: 'rail-policy-1' }, toSign: [{ digest: `0x${'01'.repeat(32)}`, threshold: 1 }] }
    expect(termsHashOf(terms)).toBe(hashTerms(terms))
    // The vault service wrote these records and their hashes; recomputing them here is the pin.
    const ds = RECORDED.decisions as Parameters<typeof decisionHashOf>[0][]
    expect(ds.length).toBeGreaterThan(2)
    for (const d of ds) expect(decisionHashOf(d)).toBe(d.hash)
  })
  it('a part\'s hash is SHA-256 of shared/sha256.ts canonical JSON, so the interface can recompute it', () => {
    const v = { b: [1, { d: 'x', c: null }], a: '₹' }
    expect(partHash(v)).toBe(createHash('sha256').update(canonical(v)).digest('hex'))
  })
})

describe('a passkey assertion, checked as a verifier would', () => {
  const challenge = sha256hex('qed/approval/v1\napr_test\n' + 'ef'.repeat(32))
  const auth = new SoftAuthenticator({ origin: 'http://localhost:5175' })
  const a = auth.get({ challenge: Buffer.from(challenge, 'hex').toString('base64url') }) as { response: { authenticatorData: string; clientDataJSON: string; signature: string } }
  const entry = { type: 'webauthn-es256' as const, credential: 'sha256:test', publicKey: { x: `0x${auth.x.toString('hex')}`, y: `0x${auth.y.toString('hex')}` }, challenge: `0x${challenge}`, challengeIs: 'approval challenge', authenticatorData: a.response.authenticatorData, clientDataJSON: Buffer.from(a.response.clientDataJSON, 'base64url').toString('utf8'), signature: a.response.signature, rpId: 'localhost' }
  it('verifies over the exact challenge, relying party and user verification', () => { expect(verifyAssertion(entry)).toBeNull() })
  it('refuses another challenge, another key, another relying party, or a changed signature', () => {
    expect(verifyAssertion({ ...entry, challenge: `0x${'00'.repeat(32)}` })).toMatch(/signed the challenge/)
    const other = new SoftAuthenticator({ origin: 'http://localhost:5175' })
    expect(verifyAssertion({ ...entry, publicKey: { x: `0x${other.x.toString('hex')}`, y: `0x${other.y.toString('hex')}` } })).toMatch(/does not verify/)
    expect(verifyAssertion({ ...entry, rpId: 'evil.example' })).toMatch(/another relying party/)
    const sig = Buffer.from(entry.signature, 'base64url'); sig.writeUInt8(sig.readUInt8(sig.length - 1) ^ 1, sig.length - 1)
    expect(verifyAssertion({ ...entry, signature: sig.toString('base64url') })).toMatch(/does not verify/)
  })
  it('the recorded vault signatures of the journey verify, each over a digest its terms list', () => {
    const c = RECORDED.tick as EvidenceCase
    const sigs = (c.sections['1'] as J).instruments.flatMap((i: J) => i.signatures)
    expect(sigs.length).toBeGreaterThanOrEqual(2)
    for (const s of sigs) expect(verifyAssertion(s)).toBeNull()
  })
})

// ------------------------------------------------------------------------------------------------ a paper case, tampered

async function cycle(k: Kit): Promise<void> {
  k.btc(6_600_000)
  schedulerTick(k.ctx); triggerTick(k.ctx); runTick(k.ctx)
  await stepAllActions(k.ctx)
  await k.venues.crypto.tick(); await k.venues.funds.tick(); await k.venues.rail.tick()
  await stepAllActions(k.ctx)
  runTick(k.ctx)
}
describe('tampering with a paper run\'s case', () => {
  let c: EvidenceCase
  beforeAll(async () => {
    const k = makeKit(); k.btc(6_600_000)
    const r = await ask(k.ctx, loadConfig({}), k.userId, k.userId, { question: 'Buy ₹500 of Bitcoin for me every minute, at most 2 times, and never more than ₹1,000 this month.' }, viaScript(REPLIES))
    const programId = draftProposals(k.ctx, k.userId, [r.proposals[0]!.id]).drafted[0]!.programId
    // a model's draft is "ask me each time" (A3/D2); the owner chooses "on its own" before signing
    const v = k.db.get<{ params_json: string; authority_json: string }>('SELECT params_json, authority_json FROM program_versions WHERE program_id = ? ORDER BY version DESC LIMIT 1', programId)!
    saveDraft(k.ctx, k.userId, { programId, params: JSON.parse(v.params_json), authority: { ...JSON.parse(v.authority_json), runMode: 'auto' } })
    const req = requestProgramApproval(k.ctx, k.userId, programId, ['schedule-over-limit'])
    approveWithPasskey(k.db, k.userId, req.approvalId, k.clock.now())
    activateProgram(k.ctx, k.userId, programId, req.approvalId)
    for (let t = 0; t < 150_000; t += 5000) { k.clock.advance(5000); await cycle(k) }
    const second = k.db.all<{ id: string }>(`SELECT id FROM runs WHERE program_id = ? AND state = 'done' ORDER BY due_at`, programId)[1]!
    c = await assembleCase({ db: k.db, workspaceId: k.userId, vault: null, now: k.clock.now(), ctx: k.ctx }, `run.${second.id}`)
  })
  it('as assembled, it verifies', () => { expect(verifyCase(c)).toMatchObject({ ok: true, failures: [] }) })
  it('an amount changed: caught by section 5\'s hash, and after resealing by the ledger\'s entries', () => {
    const t = changeAmount(c)!
    expect(verifyCase(t.case).failures[0]).toMatch(/^section 5 \(Balances, costs and consequence\) hash mismatch: stated [0-9a-f]{10}…, computed [0-9a-f]{10}…$/)
    expect(verifyCase(reseal(t.case)).failures).toEqual([expect.stringMatching(/^section 5: paid for Bitcoin in rupees, fee included is \d+, but ledger entry #\d+ move -\d+ in bank$/)])
  })
  it('a receipt\'s hash swapped: caught by section 5\'s hash, and after resealing against the receipt chain', () => {
    const t = swapHash(c)!
    expect(verifyCase(t.case).failures[0]).toMatch(/^section 5 .* hash mismatch/)
    expect(verifyCase(reseal(t.case)).failures[0]).toMatch(/^section 5 cites receipt rcp_\w+ as #2 with hash ababababab…, but the chain has #2 with hash [0-9a-f]{10}…$/)
  })
  it('two receipts reordered: caught by the hash of the verification part, and after resealing by the chain\'s order and links', () => {
    const t = reorderSteps(c)!
    expect(verifyCase(t.case).failures[0]).toMatch(/^verification hash mismatch/)
    const f = verifyCase(reseal(t.case)).failures
    expect(f[0]).toBe('receipt chain: entry 1 has seq 2 (missing or reordered receipts)')
    expect(f).toContain('receipt chain: entry 2 has seq 1 (missing or reordered receipts)')
  })
  it('a check dropped from section 3: after resealing, the receipt in the chain still records it', () => {
    const t = JSON.parse(JSON.stringify(c)) as EvidenceCase
    ;(t.sections['3'] as J).checks = (t.sections['3'] as J).checks.filter((x: J) => x.name !== 'within-month-limit')
    expect(verifyCase(reseal(t)).failures).toEqual([expect.stringMatching(/^receipt rcp_\w+ records the check "within-month-limit" \(passed\), which section 3 leaves out$/)])
  })
  it('a resealed forgery passes alone, but not against an independently obtained root or receipt-chain head', () => {
    const forged = reseal(changeAmount(c)!.case)
    expect(verifyCase(forged, { root: c.hashes.root }).failures).toContain(`the case's root ${forged.hashes.root} is not the anchored root ${c.hashes.root}`)
    const rc = c.verification.receiptChain as J
    expect(verifyCase(c, { head: rc.server.head }).ok).toBe(true)
    expect(verifyCase(c, { head: 'ff'.repeat(32) }).failures[0]).toBe(`the anchored head ${'ff'.repeat(32)} is not in this case's receipt chain`)
  })
  it('a missing section, or a ninth, is named', () => {
    const t = JSON.parse(JSON.stringify(c)) as J
    delete t.sections['7']; t.sections['9'] = {}
    expect(verifyCase(t as EvidenceCase).failures[0]).toBe('missing section 7; unexpected section 9')
  })
})

// ------------------------------------------------------------------------------------------------ a vault case, tampered

describe('tampering with a vault case recorded on the judge journey\'s chain', () => {
  const c = RECORDED.tick as EvidenceCase
  const chain = RECORDED.chain as { chainId: string; receipts: Record<string, J> }
  const rpc = (receipts: Record<string, J>) => async (method: string, params: unknown[]): Promise<unknown> => method === 'eth_chainId' ? chain.chainId : method === 'eth_getTransactionReceipt' ? receipts[String(params[0])] ?? null : null
  it('as recorded, it verifies offline and against the chain\'s own receipt', async () => {
    expect(verifyCase(c)).toMatchObject({ ok: true, failures: [] })
    const on = await verifyOnChain(c, rpc(chain.receipts))
    expect(on.ok).toBe(true)
    expect(on.checks.find((x) => x.check.startsWith('transaction'))?.detail).toMatch(/success in block \d+; from, to and gas agree; \d+ events? match their logs one for one, \d+ fields? compared by name/)
  })
  it('an amount changed: caught by its hash; resealed, by the transaction\'s BestExecution event', () => {
    const t = changeAmount(c)!
    expect(verifyCase(t.case).failures[0]).toMatch(/^section 5 .* hash mismatch/)
    expect(verifyCase(reseal(t.case)).failures[0]).toMatch(/^section 5: tINR converted from the treasury \(step \d+\) is 25001, but the BestExecution event of transaction 0x[0-9a-f]{8}… records amountIn = 25000$/)
  })
  it('the transaction hash swapped: caught by its hash; resealed, because no step produced it', () => {
    const t = swapHash(c)!
    expect(verifyCase(t.case).failures[0]).toMatch(/^section 6 \(Technical record\) hash mismatch/)
    const f = verifyCase(reseal(t.case)).failures.join(' | ')
    expect(f).toMatch(/a transaction 0x[0-9a-f]{8}… recorded in sections 3 or 5 is not in section 6's transactions/)
  })
  it('steps reordered: caught by its hash; resealed, by their sequence', () => {
    const t = reorderSteps(c)!
    expect(verifyCase(t.case).failures[0]).toMatch(/^section 3 \(The independent enforcement decision\) hash mismatch/)
    expect(verifyCase(reseal(t.case)).failures[0]).toMatch(/^section 3: step "\w+" has seq \d+ after seq \d+ \(steps missing or reordered\)$/)
  })
  it('a related refusal dropped from section 8 is caught by the section\'s hash', () => {
    const t = dropRefusal(c)!
    expect(t.what).toMatch(/related refusal/)
    expect(verifyCase(t.case).failures[0]).toMatch(/^section 8 \(Refusals that prevented execution\) hash mismatch/)
  })
  it('a resealed forgery that changes an event\'s figure in both places is caught by the chain', async () => {
    const t = JSON.parse(JSON.stringify(c)) as EvidenceCase
    const tx = (t.sections['6'] as J).transactions[0]
    const be = tx.events.find((e: J) => e.name === 'BestExecution')
    be.args.amountOut = String(BigInt(be.args.amountOut) - 1n)
    for (const m of (t.sections['5'] as J).moved) if (m.evidence?.arg === 'amountOut') m.amount = be.args.amountOut
    const forged = reseal(t)
    expect(verifyCase(forged).ok).toBe(true)
    const on = await verifyOnChain(forged, rpc(chain.receipts))
    expect(on.failures[0]).toMatch(/^transaction 0x[0-9a-f]{8}… on chain: event \d+ \(QEDExecution\.BestExecution\)\.amountOut: \d+ on the chain, \d+ in the case/)
  })
  it('a receipt the chain does not have, or a different block, is named', async () => {
    expect((await verifyOnChain(c, rpc({}))).failures[0]).toMatch(/^the chain has no receipt for transaction 0x/)
    const h = Object.keys(chain.receipts)[0]!
    const moved = { ...chain.receipts, [h]: { ...chain.receipts[h], blockNumber: '0x1' } }
    expect((await verifyOnChain(c, rpc(moved))).failures[0]).toMatch(/block 1, recorded \d+/)
  })
  // R15 review F-11: the case's "ephemeral" label is its claim, not a licence to skip the chain
  it('F-11: a forged case that relabels a real transaction "ephemeral" with a false status and is re-sealed fails against the chain', async () => {
    const t = JSON.parse(JSON.stringify(c)) as EvidenceCase
    const tx = (t.sections['6'] as J).transactions[0]
    tx.chain = 'ephemeral'; tx.status = tx.status === 'success' ? 'reverted' : 'success'
    const forged = reseal(t)
    const on = await verifyOnChain(forged, rpc(chain.receipts))
    expect(on.ok).toBe(false)
    expect(on.failures.join(' | ')).toMatch(/on chain: status success, recorded reverted|on chain: status reverted, recorded success/)
    expect(on.chain).toMatchObject({ reRead: 1, notFound: 0, verified: false })
  })
  it('F-11: an honest case on a live chain is verified with every transaction re-read', async () => {
    const on = await verifyOnChain(c, rpc(chain.receipts))
    const n = ((c.sections['6'] as J).transactions as unknown[]).length
    expect(on.chain).toMatchObject({ transactions: n, reRead: n, notFound: 0, verified: true })
    expect(on.chain!.words).toMatch(new RegExp(`^${n} of ${n} transactions? re-read on this chain(; \\d+ owner-account signatures? in the case for a digest the chain shows no execution for \\(an ERC-1271 signature is checked by the contract that reads it\\))?: verified against the chain \\(every event decoded and compared field by field\\)$`))
  })
  it('F-11: an honest case whose chain is gone reports each transaction not found, and is not called verified against the chain', async () => {
    const t = JSON.parse(JSON.stringify(c)) as EvidenceCase
    for (const tx of (t.sections['6'] as J).transactions) tx.chain = 'ephemeral'
    const on = await verifyOnChain(reseal(t), rpc({}))
    const n = ((c.sections['6'] as J).transactions as unknown[]).length
    expect(on.ok).toBe(false)
    expect(on.chain).toMatchObject({ transactions: n, reRead: 0, notFound: n, verified: false })
    expect(on.chain!.words).toMatch(/NOT verified against the chain/)
    expect(on.failures[0]).toMatch(/not found on this chain \(the case says it ran on an ephemeral chain; that cannot be checked here\)/)
  })
  // R15 re-review F-13: events are decoded with each contract's own ABI and matched one for one, field by field
  const forgeOne = (mutate: (t: EvidenceCase) => void) => { const t = JSON.parse(JSON.stringify(c)) as EvidenceCase; mutate(t); return reseal(t) }
  const tx0 = (t: EvidenceCase) => (t.sections['6'] as J).transactions[0]
  it('F-13 property: any single-field change to any event of the honest case, re-sealed, fails against the chain', async () => {
    const events = tx0(c).events as J[]
    let tried = 0
    for (let i = 0; i < events.length; i++) for (const k of Object.keys(events[i]!.args ?? {})) {
      const forged = forgeOne((t) => { const a = tx0(t).events[i].args; const v = a[k]; a[k] = typeof v === 'boolean' ? !v : /^-?\d+$/.test(String(v)) ? String(BigInt(v) + 1n) : /^0x[0-9a-fA-F]{40}$/.test(String(v)) ? `0x${'ab'.repeat(20)}` : /^0x[0-9a-fA-F]+$/.test(String(v)) ? `${String(v).slice(0, -1)}${String(v).endsWith('0') ? '1' : '0'}` : `${String(v)}x` })
      const on = await verifyOnChain(forged, rpc(chain.receipts))
      expect(on.ok, `${events[i]!.name}.${k}`).toBe(false)
      expect(on.chain?.verified).toBe(false)
      tried++
    }
    expect(tried).toBeGreaterThan(20)
  })
  it('F-13: Transfer.from and Transfer.to swapped, events dropped, one added, two reordered: each fails against the chain', async () => {
    const fails = async (what: string, m: (t: EvidenceCase) => void) => { const on = await verifyOnChain(forgeOne(m), rpc(chain.receipts)); expect(on.ok, what).toBe(false); return on }
    await fails('from and to swapped', (t) => { const e = tx0(t).events.find((x: J) => x.name === 'Transfer'); [e.args.from, e.args.to] = [e.args.to, e.args.from] })
    expect((await fails('every event dropped', (t) => { tx0(t).events = [] })).failures[0]).toMatch(/its logs carry \d+ events of the release's contracts .*; the case lists 0 \(none\)/)
    await fails('one event dropped', (t) => { tx0(t).events.pop() })
    await fails('one event added', (t) => { tx0(t).events.push(JSON.parse(JSON.stringify(tx0(t).events[0]))) })
    await fails('two events reordered', (t) => { const e = tx0(t).events; [e[0], e[1]] = [e[1], e[0]] })
  })
  it('F-13: a log no ABI on file decodes leaves the transaction not checked: neither verified nor a disagreement', async () => {
    const h = tx0(c).hash as string
    const odd = { ...chain.receipts, [h]: { ...chain.receipts[h], logs: [...(chain.receipts[h]!.logs as unknown[]), { address: `0x${'cd'.repeat(20)}`, topics: [`0x${'ee'.repeat(32)}`], data: '0x' }] } }
    const on = await verifyOnChain(c, rpc(odd))
    expect(on.chain).toMatchObject({ notChecked: 1, verified: false })
    expect(on.failures[0]).toMatch(/not checked: 1 of its logs .* come from a contract whose ABI is not on file/)
    expect(chainDisagreements(on)).toEqual([])
  })
  it('F-13: a case with no transaction has no chain verdict: "no chain record to check", never verified', async () => {
    const t = JSON.parse(JSON.stringify(c)) as EvidenceCase
    ;(t.sections['6'] as J).transactions = []
    const on = await verifyOnChain(t, rpc(chain.receipts))
    expect(on.chain).toMatchObject({ transactions: 0, verified: false, words: 'no chain record to check' })
  })
  // R15 re-review F-14 (D-244): a transaction with events of QED's own contracts is partly compared, never verified
  const topic0 = (sig: string) => `0x${bytesToHex(keccak_256(utf8ToBytes(sig)))}`
  const withLog = (log: J) => { const h = tx0(c).hash as string; return { ...chain.receipts, [h]: { ...chain.receipts[h], logs: [...(chain.receipts[h]!.logs as unknown[]), log] } } }
  it('F-14: an owner account event (ChangeCancelled) in the receipt leaves the transaction partly compared: not verified, not a disagreement, counted and said', async () => {
    const on = await verifyOnChain(c, rpc(withLog({ address: `0x${'aa'.repeat(20)}`, topics: [topic0('ChangeCancelled(bytes32,bytes32)'), `0x${'11'.repeat(32)}`, `0x${'22'.repeat(32)}`], data: '0x' })))
    expect(on.ok).toBe(true)
    expect(on.chain).toMatchObject({ partly: 1, notCompared: 1, verified: false, verdict: 'partly' })
    expect(on.chain!.words).toMatch(/partly compared \(1 event of QED's own contracts was not compared: recorded before QED kept its own contracts' events\), so NOT verified against the chain/)
    expect(on.checks.find((x) => x.check.startsWith('transaction'))!.detail).toMatch(/QEDOwnerAccount\.ChangeCancelled\) was not compared: partly compared/)
    expect(chainCounts([on])).toMatchObject({ verified: 0, partly: 1, unverified: 0 })
  })
  // D-245: a receipt that records QED's own contracts' events is compared on all of them, and can be verified in full
  const ownLog = { address: `0x${'aa'.repeat(20)}`, topics: [topic0('ChangeCancelled(bytes32,bytes32)'), `0x${'11'.repeat(32)}`, `0x${'22'.repeat(32)}`], data: '0x' }
  const recordedFull = (mutate?: (events: J[]) => void) => {
    const t = JSON.parse(JSON.stringify(c)) as EvidenceCase
    t.format = 'qed-evidence-case/v2'
    const tx = tx0(t)
    tx.eventsRecorded = 'release-and-qed'
    tx.events = [...tx.events.map((e: J) => ({ ...e, contract: e.name === 'Transfer' || e.name === 'Approval' ? 'TestUSD' : e.name === 'PaymentExecuted' ? 'QEDVault' : e.name === 'BestExecution' ? 'QEDExecution' : 'CPMMPool' })), { name: 'ChangeCancelled', address: ownLog.address, contract: 'QEDOwnerAccount', args: { changeId: `0x${'11'.repeat(32)}`, bySignerId: `0x${'22'.repeat(32)}` } }]
    mutate?.(tx.events)
    return reseal(t)
  }
  it('D-245: a new receipt recording the owner account\'s event is verified against the chain in full; v2 offline verifies', async () => {
    const honest = recordedFull()
    expect(verifyCase(honest).ok).toBe(true)
    const on = await verifyOnChain(honest, rpc(withLog(ownLog)))
    expect(on.chain, on.failures.join('; ')).toMatchObject({ verified: true, verdict: 'verified', partly: 0, notCompared: 0 })
  })
  it('D-245: on the owner account\'s event too, a field changed, an event dropped, added, reordered or moved to another contract, re-sealed, fails', async () => {
    const R = rpc(withLog(ownLog))
    for (const [what, m] of [
      ['a field changed', (e: J[]) => { e[e.length - 1]!.args.bySignerId = `0x${'33'.repeat(32)}` }],
      ['two fields swapped', (e: J[]) => { const a = e[e.length - 1]!.args; [a.changeId, a.bySignerId] = [a.bySignerId, a.changeId] }],
      ['the event dropped', (e: J[]) => { e.pop() }],
      ['an event added', (e: J[]) => { e.push(JSON.parse(JSON.stringify(e[e.length - 1]!))) }],
      ['two events reordered', (e: J[]) => { const n = e.length; [e[n - 1], e[n - 2]] = [e[n - 2]!, e[n - 1]!] }],
      ['moved to another contract', (e: J[]) => { e[e.length - 1]!.contract = 'QEDDisputeEscrow' }],
    ] as [string, (e: J[]) => void][]) {
      const on = await verifyOnChain(recordedFull(m), R)
      expect(on.chain?.verdict, what).toBe('disagrees')
    }
  })
  it('D-245 (3): the passkey that signed an owner-account digest is the approver the owner account recorded; another passkey is a disagreement', async () => {
    const w = (x: string) => x.padStart(64, '0')
    const X = 'a1'.repeat(32), Y = 'b2'.repeat(32), D = 'd4'.repeat(32)
    const signer = bytesToHex(keccak_256(hexToBytes(`${X}${Y}`)))
    const exLog = { address: `0x${'aa'.repeat(20)}`, topics: [topic0('Executed(uint256,bytes32,bytes32[],uint256)'), `0x${w('07')}`, `0x${D}`], data: `0x${w('40')}${w('03')}${w('01')}${signer}` }
    const build = (key: { x: string; y: string }) => {
      const t = JSON.parse(JSON.stringify(c)) as EvidenceCase
      t.format = 'qed-evidence-case/v2'
      const tx = tx0(t)
      tx.eventsRecorded = 'release-and-qed'
      tx.events = [...tx.events.map((e: J) => ({ ...e, contract: e.name === 'Transfer' || e.name === 'Approval' ? 'TestUSD' : e.name === 'PaymentExecuted' ? 'QEDVault' : e.name === 'BestExecution' ? 'QEDExecution' : 'CPMMPool' })), { name: 'Executed', address: exLog.address, contract: 'QEDOwnerAccount', args: { nonce: '7', digest: `0x${D}`, approvers: [`0x${signer}`], callCount: '3' } }]
      ;(t.sections['1'] as J).ownerSignatureForTest = { type: 'webauthn-es256', challengeIs: 'owner-account execute digest', challenge: D, publicKey: key }
      ;(t.sections['6'] as J).ownerAccount = { ...((t.sections['6'] as J).ownerAccount ?? {}), address: exLog.address }
      return reseal(t)
    }
    const R = rpc(withLog(exLog))
    const good = await verifyOnChain(build({ x: X, y: Y }), R)
    expect(good.chain, good.failures.join('; ')).toMatchObject({ verified: true, approvalsChecked: 1 })
    expect(good.chain!.words).toMatch(/1 passkey signature checked against the approvers the owner account recorded/)
    const other = await verifyOnChain(build({ x: 'c3'.repeat(32), y: Y }), R)
    expect(other.chain?.verdict).toBe('disagrees')
    expect(other.failures.join(' | ')).toMatch(/the owner account recorded approvers 0x[0-9a-f]{8}… for digest .*; the case's passkeys are 0x[0-9a-f]{8}…/)
  })
  // D-259: F-15 (approvers never silently unchecked), F-16 (the Executed event is the case's own account's), unexecuted signatures
  const exCase = (o: { signer?: { x: string; y: string } | null; digestSigned?: string; ownerAt?: string }) => {
    const w = (x: string) => x.padStart(64, '0')
    const X = 'a1'.repeat(32), Y = 'b2'.repeat(32), D = 'd4'.repeat(32), acct = `0x${'aa'.repeat(20)}`
    const signer = bytesToHex(keccak_256(hexToBytes(`${X}${Y}`)))
    const exLog = { address: acct, topics: [topic0('Executed(uint256,bytes32,bytes32[],uint256)'), `0x${w('07')}`, `0x${D}`], data: `0x${w('40')}${w('03')}${w('01')}${signer}` }
    const t = JSON.parse(JSON.stringify(c)) as EvidenceCase
    t.format = 'qed-evidence-case/v2'
    const tx = tx0(t)
    tx.eventsRecorded = 'release-and-qed'
    tx.events = [...tx.events.map((e: J) => ({ ...e, contract: e.name === 'Transfer' || e.name === 'Approval' ? 'TestUSD' : e.name === 'PaymentExecuted' ? 'QEDVault' : e.name === 'BestExecution' ? 'QEDExecution' : 'CPMMPool' })), { name: 'Executed', address: acct, contract: 'QEDOwnerAccount', args: { nonce: '7', digest: `0x${D}`, approvers: [`0x${signer}`], callCount: '3' } }]
    if (o.signer !== null) (t.sections['1'] as J).ownerSignatureForTest = { type: 'webauthn-es256', challengeIs: 'owner-account execute digest', challenge: o.digestSigned ?? D, publicKey: o.signer ?? { x: X, y: Y } }
    ;(t.sections['6'] as J).ownerAccount = { ...((t.sections['6'] as J).ownerAccount ?? {}), address: o.ownerAt ?? acct }
    return { kase: reseal(t), R: rpc(withLog(exLog)) }
  }
  it('F-15: an execution with approvers whose signature the case does not hold (stripped and re-sealed) is "approvers not checked", counted apart, never verified', async () => {
    const { kase, R } = exCase({ signer: null })
    const on = await verifyOnChain(kase, R)
    expect(on.ok).toBe(true)
    expect(on.chain).toMatchObject({ verdict: 'approvers-unchecked', verified: false, approversUnchecked: 1, approvalsChecked: 0 })
    expect(on.chain!.words).toMatch(/its events agree with the chain; who approved was not checked: the case holds no signature for 1 execution the owner account recorded with approvers, so NOT verified against the chain/)
    expect(chainCounts([on])).toMatchObject({ verified: 0, approversUnchecked: 1 })
  })
  it('F-15: the honest cases with no signature still read verified where nothing was left unchecked: a step the operator sent (no Executed), an applied scheduled change (ChangeApplied)', async () => {
    expect((await verifyOnChain(c, rpc(chain.receipts))).chain?.verdict).toBe('verified')
    const applied = { address: `0x${'aa'.repeat(20)}`, topics: [topic0('ChangeApplied(bytes32,uint8)'), `0x${'11'.repeat(32)}`], data: `0x${'0'.repeat(63)}2` }
    const t = JSON.parse(JSON.stringify(c)) as EvidenceCase
    t.format = 'qed-evidence-case/v2'
    const tx = tx0(t)
    tx.eventsRecorded = 'release-and-qed'
    tx.events = [...tx.events.map((e: J) => ({ ...e, contract: e.name === 'Transfer' || e.name === 'Approval' ? 'TestUSD' : e.name === 'PaymentExecuted' ? 'QEDVault' : e.name === 'BestExecution' ? 'QEDExecution' : 'CPMMPool' })), { name: 'ChangeApplied', address: applied.address, contract: 'QEDOwnerAccount', args: { changeId: `0x${'11'.repeat(32)}`, kind: '2' } }]
    const on = await verifyOnChain(reseal(t), rpc(withLog(applied)))
    expect(on.chain, on.failures.join('; ')).toMatchObject({ verdict: 'verified', approversUnchecked: 0 })
  })
  it('F-16: an Executed event from another account than the case\'s own (a transplant) is a disagreement in the chain check itself', async () => {
    const { kase, R } = exCase({ ownerAt: `0x${'bb'.repeat(20)}` })
    const on = await verifyOnChain(kase, R)
    expect(on.chain?.verdict).toBe('disagrees')
    expect(on.failures.join(' | ')).toMatch(/its Executed event comes from 0x[0-9a-f]{8}…, not from this case's owner account 0x[0-9a-f]{8}…/)
  })
  it('F-17: a case that names no owner account is not checked, and its words say that reason (not the ABI one)', async () => {
    const { kase, R } = exCase({ ownerAt: '' })
    const on = await verifyOnChain(kase, R)
    expect(on.chain).toMatchObject({ verdict: 'unverified', notChecked: 1, verified: false })
    expect(on.chain!.words).toMatch(/1 not checked \(the case does not name its owner account\)/)
    expect(on.chain!.words).not.toMatch(/no ABI on file/)
  })
  it('a signature for a digest no Executed event carries is reported in the result, never passed over', async () => {
    const base = (await verifyOnChain(exCase({}).kase, exCase({}).R)).chain!.signaturesWithoutExecution!
    const { kase, R } = exCase({ digestSigned: 'e5'.repeat(32) })
    const on = await verifyOnChain(kase, R)
    expect(on.chain).toMatchObject({ signaturesWithoutExecution: base + 1, approversUnchecked: 1 })
    expect(on.chain!.words).toMatch(new RegExp(`${base + 1} owner-account signatures? in the case for a digest the chain shows no execution for`))
  })
  it('D-245: a v1 case still verifies offline exactly as before', () => {
    expect(c.format).toBe('qed-evidence-case/v1')
    expect(verifyCase(c)).toMatchObject({ ok: true, failures: [] })
  })
  it('the decoder refuses a malformed log (an address with high bytes, a uint beyond its width, trailing data): the transaction is not checked', async () => {
    const T = topic0('Transfer(address,address,uint256)'), S = topic0('Sync(uint112,uint112)'), w = (x: string) => x.padStart(64, '0')
    for (const [what, log] of [
      ['an address with high bytes', { address: `0x${'ab'.repeat(20)}`, topics: [T, `0x${'ff'.repeat(12)}${'01'.repeat(20)}`, `0x${w('02')}`], data: `0x${w('05')}` }],
      ['a uint112 beyond its width', { address: `0x${'ab'.repeat(20)}`, topics: [S], data: `0x${w((1n << 112n).toString(16))}${w('01')}` }],
      ['trailing data', { address: `0x${'ab'.repeat(20)}`, topics: [T, `0x${w('01')}`, `0x${w('02')}`], data: `0x${w('05')}${w('00')}` }],
    ] as [string, J][]) {
      const on = await verifyOnChain(c, rpc(withLog(log)))
      expect(on.chain, what).toMatchObject({ notChecked: 1, verified: false, verdict: 'unverified' })
    }
  })
  it('sealing is deterministic: the same content gives the same root', () => {
    expect(sealCase(c).hashes.root).toBe(c.hashes.root)
  })
})
