/**
 * R15 FIN-B review of the boundary's round 4 (claude/r15-us 611e89e9, merged ae6ee87e; head 62dac8c6), 28 Nov 2026. A same-model-family
 * reviewer's tests, not the author's. Two kinds of test:
 *   D-252 (the rule the refusal must meet: judge the fills behind the PRESENT holding, since the position was last nil; any denied or
 *   unrecorded fill within it refuses; a mix refuses; where the running quantity does not reproduce the ledger balance the whole history is
 *   judged). "MUST START" tests fail now and pass on a right fix; "MUST REFUSE" tests pass now and guard RISK-161 against a wrong narrowing.
 *   LIVE-1: a figure derived from a generated price that still says or implies a real or live one, and the reverse.
 * In process, in-memory databases, scripted prices only (a CoinDCX-named book for "real", the stand-in generator for "generated"), no network.
 *
 *   npx vitest run server/boundary-r5.r15-review.test.ts --maxWorkers=1
 */
import { describe, expect, it } from 'vitest'
import { basisFor } from '../shared/price-rights.ts'
import * as require_deployment from './deployment.ts'
import { declareDeployment, deniedHoldingsReport, pricesStatement } from './deployment.ts'
import { previewAction } from './owner.ts'
import { createApproval } from './approvals.ts'
import { createAction } from './execute.ts'
import { approveWithPasskey } from './test-passkey.ts'
import { SyntheticProvider } from './synthetic.ts'
import { type Kit, makeKit, settle } from './testkit.ts'
import { ownerOrder } from './us-test-helpers.ts'

const PUBLIC = { QED_PUBLIC_ORIGIN: 'https://qed.example.test' }
const BTC = 'coindcx:BTCINR'
const verdict = (k: Kit): 'starts' | 'refused' => { try { declareDeployment(k.db, 'engine', PUBLIC, () => undefined); return 'starts' } catch { return 'refused' } }
const pos = (k: Kit, user = k.userId): bigint => BigInt(k.db.get<{ t: string }>("SELECT b.amount_text t FROM balances b JOIN accounts a ON a.id = b.account_id WHERE a.user_id = ? AND a.code = ?", user, `pos:${BTC}`)?.t ?? '0')
let n = 0
/** A real price: a book and quotes named CoinDCX (as a release-12 store, or a local review, records them). */
let again: (k: Kit) => void = () => undefined
function real(k: Kit, mid = 6_543_210): void {
  again = (kk) => real(kk, mid)
  k.market.setBook({ instrumentId: BTC, bids: [{ price: String(mid - 10), qty: '1' }], asks: [{ price: String(mid), qty: '1' }], sourceTs: k.clock.now(), recvTs: k.clock.now(), provider: 'coindcx' } as never)
  for (const [t, p] of [['bid', mid - 10], ['ask', mid]] as const) k.market.update({ instrumentId: BTC, type: t, price: String(p), sourceTs: k.clock.now(), precision: 'ms', recvTs: k.clock.now(), provider: 'coindcx' } as never)
}
/** The generator's price, as a public installation's engine makes it for a denied market. */
function generated(k: Kit): void { again = generated; const s = new SyntheticProvider(k.market, { only: new Set(['coindcx']) }); s.seedHistory(k.clock.now()); s.tick(k.clock.now()) }
async function buy(k: Kit, user = k.userId, amount = '1000000'): Promise<void> {
  again(k)
  if (user !== k.userId) { // another household: its own approval, signed with its own passkey (as the API makes one)
    const eid = `b${++n}`, params = { instrumentId: BTC, side: 'buy', type: 'market', purpose: 'manual', amount, maxSlippageBps: 300 }
    const document = JSON.stringify({ v: 1, economicId: eid, action: { kind: 'order', venue: 'paper-crypto', params } })
    const ap = createApproval(k.db, user, { purpose: 'action', subject: `action:${eid}`, document, requiresStepUp: false }, k.clock.now())
    approveWithPasskey(k.db, user, ap.id, k.clock.now())
    createAction(k.ctx, { userId: user, origin: 'owner', kind: 'order', venue: 'paper-crypto', economicId: eid, params: params as never, approvalId: ap.id })
    await settle(k, 4); k.clock.advance(60_000)
    return
  }
  ownerOrder(k, { userId: user, origin: 'owner', kind: 'order', venue: 'paper-crypto', economicId: `b${++n}`, params: { instrumentId: BTC, side: 'buy', type: 'market', purpose: 'manual', amount, maxSlippageBps: 300 } as never })
  await settle(k, 4); k.clock.advance(60_000)
  if (!k.db.get("SELECT 1 FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.client_ref = ?", `b${n}`)) throw new Error(`buy b${n} did not fill`)
}
async function sell(k: Kit, qty: bigint, user = k.userId): Promise<void> {
  again(k) // a fresh price of the same kind as the last one set, for the sale
  ownerOrder(k, { userId: user, origin: 'owner', kind: 'order', venue: 'paper-crypto', economicId: `s${++n}`, params: { instrumentId: BTC, side: 'sell', type: 'market', purpose: 'manual', qty: qty.toString(), maxSlippageBps: 300 } as never })
  await settle(k, 4); k.clock.advance(60_000)
  if (!k.db.get("SELECT 1 FROM pv_fills f JOIN pv_orders o ON o.id = f.order_id WHERE o.client_ref = ?", `s${n}`)) throw new Error(`sale s${n} did not fill`)
}
const provOf = (k: Kit) => k.db.all<{ side: string; p: string }>("SELECT f.side, json_extract(s.body_json, '$.provider') p FROM pv_fills f LEFT JOIN snapshots s ON s.id = f.snapshot_id WHERE f.user_id = ? ORDER BY f.rowid", k.userId).map((r) => `${r.side}:${r.p}`)

describe('D-252, MUST REFUSE (RISK-161: no generated price under what a real price bought)', () => {
  it('a real lot, a generated lot, a sale smaller than the first lot: real-priced units are still held', async () => {
    const k = makeKit()
    real(k); await buy(k); const first = pos(k)
    generated(k); await buy(k)
    await sell(k, first / 2n)
    expect(provOf(k)).toEqual(['buy:coindcx', 'buy:synthetic', 'sell:synthetic'])
    expect(verdict(k)).toBe('refused')
  }, 60_000)
  it('a real lot, a generated lot, a sale larger than the first lot (FIFO would say the real one is gone): a mix within the present holding still refuses', async () => {
    const k = makeKit()
    real(k); await buy(k); const first = pos(k)
    generated(k); await buy(k)
    await sell(k, first + 1n)
    expect(pos(k) > 0n).toBe(true)
    expect(verdict(k)).toBe('refused')
  }, 60_000)
  it('a real buy sold down to the smallest quantity the venue trades: that much bought at a real price is held', async () => {
    const k = makeKit()
    real(k); await buy(k)
    await sell(k, pos(k) - 1n) // all but one unit: the venue's step leaves the smallest quantity it trades
    expect(pos(k) > 0n && pos(k) <= 1000n, `left ${pos(k)}`).toBe(true)
    expect(verdict(k)).toBe('refused')
  }, 60_000)
  it('closed and reopened, the last opening at a real price (generated, nil, real): refused', async () => {
    const k = makeKit()
    generated(k); await buy(k); await sell(k, pos(k))
    expect(pos(k)).toBe(0n)
    real(k); await buy(k)
    expect(verdict(k)).toBe('refused')
  }, 60_000)
  it('a held real-priced lot whose snapshot the purge (or anyone) removed is unrecorded: refused', async () => {
    const k = makeKit()
    real(k); await buy(k)
    k.db.run("DELETE FROM snapshots WHERE id IN (SELECT snapshot_id FROM pv_fills WHERE user_id = ?)", k.userId) // harness write: what a purge of snapshots would leave
    expect(verdict(k)).toBe('refused')
  }, 60_000)
  it('the running quantity does not reproduce the ledger (units on the books that no fill explains): the whole history is judged, and a real fill in it refuses', async () => {
    const k = makeKit()
    real(k); await buy(k); await sell(k, pos(k))
    generated(k); await buy(k)
    // one unit more on the position than the fills explain (harness write, labelled: a restore, an import or a bug could leave it)
    k.db.run("UPDATE balances SET amount = CAST(amount_text AS BIGINT) + 1, amount_text = CAST(CAST(amount_text AS BIGINT) + 1 AS TEXT) WHERE account_id = (SELECT id FROM accounts WHERE user_id = ? AND code = ?)", k.userId, `pos:${BTC}`)
    expect(verdict(k)).toBe('refused')
  }, 60_000)
  it('two households, one instrument: the one holding a real-priced lot is named; the other\'s generated holding is not', async () => {
    const k = makeKit()
    k.db.run("INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES ('usr_two', 'two', 'Two', 'x', ?)", k.clock.now())
    const { openHousehold, DEFAULT_OPENING } = await import('./household.ts')
    openHousehold(k.db, 'usr_two', DEFAULT_OPENING, {}, k.clock.now())
    real(k); await buy(k)
    generated(k); await buy(k, 'usr_two')
    const r = deniedHoldingsReport(k.db, PUBLIC)
    expect({ households: r.households, verdict: verdict(k) }).toEqual({ households: 1, verdict: 'refused' })
  }, 60_000)
})

describe('D-252, MUST START (a public installation\'s own practice trades never refuse its restart)', () => {
  it('closed and reopened several times (real, nil, generated, nil, generated): only the present holding is judged, and it is generated', async () => {
    const k = makeKit()
    real(k); await buy(k); await sell(k, pos(k))
    generated(k); await buy(k); await sell(k, pos(k))
    expect(pos(k)).toBe(0n)
    await buy(k)
    expect(provOf(k).slice(0, 2)).toEqual(['buy:coindcx', 'sell:coindcx'])
    expect(verdict(k)).toBe('starts')
  }, 60_000)
  it('the real fills\' snapshots removed after the position closed: the present generated holding alone is judged', async () => {
    const k = makeKit()
    real(k); await buy(k); await sell(k, pos(k))
    k.db.run("DELETE FROM snapshots WHERE id IN (SELECT snapshot_id FROM pv_fills WHERE user_id = ?)", k.userId) // harness write, labelled
    generated(k); await buy(k)
    expect(verdict(k)).toBe('starts')
  }, 60_000)
})

describe('LIVE-1 and the price sentence (round 4)', () => {
  it('FINDING LV1 (Low): a figure whose provider is unknown or unrecorded is not called live (basisFor)', () => {
    expect({ unknown: basisFor('mystery-feed'), none: basisFor(null), missing: basisFor(undefined) }).toEqual({ unknown: expect.not.stringMatching(/^live$/), none: expect.not.stringMatching(/^live$/), missing: expect.not.stringMatching(/^live$/) })
  })
  it('FINDING LV2 (Medium): on a public installation whose CoinDCX market is generated, the order sheet neither names CoinDCX\'s book nor calls it presentation mode', async () => {
    const k = makeKit(); generated(k)
    const was = { ...process.env }; Object.assign(process.env, PUBLIC)
    try {
      const sheet = await previewAction(k.ctx, k.userId, { kind: 'order', instrumentId: BTC, side: 'buy', type: 'market', amount: 500_000 })
      const text = JSON.stringify(sheet.lines ?? sheet)
      expect({ namesCoindcxBook: /CoinDCX's order book/.test(text), saysPresentation: /presentation mode/.test(text), basis: (sheet.lines as { label: string; basis: string }[]).find((l) => /Buyers offer/.test(l.label))?.basis }).toEqual({ namesCoindcxBook: false, saysPresentation: false, basis: 'generated' })
    } finally { process.env = was }
  })
  it('FINDING LV3 (Low): the sentence: presentation says generated; a public installation with a denied market says mixed; a local review, and a public one with every MARKET provider permitted, say real (recorded reference and research sources are not generated prices)', () => {
    const all = Object.fromEntries(['COINDCX', 'AMFI', 'MFAPI_HISTORY', 'BINANCE', 'COINBASE', 'FRANKFURTER', 'NYFED', 'FINNHUB'].map((p) => [`QED_PROVIDER_PERMISSION_${p}`, 'approved']))
    const { deniedProviders, boundaryContextFrom } = require_deployment
    console.log(`LV denied with every permission: ${[...deniedProviders(boundaryContextFrom({ ...PUBLIC, ...all }))].join(', ')}`)
    // R17 H-PUBFIX2 (M1): a public address with no permission recorded denies every market, so its sentence is generated; one permission makes it mixed
    expect([pricesStatement(true, {}).kind, pricesStatement(false, PUBLIC).kind, pricesStatement(false, { ...PUBLIC, QED_PROVIDER_PERMISSION_COINBASE: 'approved' }).kind, pricesStatement(false, {}).kind, pricesStatement(false, { ...PUBLIC, ...all }).kind]).toEqual(['generated', 'generated', 'mixed', 'real', 'real'])
  })
})
