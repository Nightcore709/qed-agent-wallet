/**
 * The banking adapters through the REAL outbox and worker (ADR-3 section 3): a payment is a row written in the flow's transaction with the owner's
 * approval, the worker re-proves it, makes the call over HTTP against the simulator, and an in-doubt call is settled by asking. This is the proof that the
 * adapters' flags, classifications and lookups do what the worker assumes, provider by provider.
 *
 * DEPENDS ON THE FRAMEWORK'S BINDING: the rows are approved under the `action` purpose's binding (server/outbox.ts), and the framework's round 2 (one approval, one payment; a
 * withdrawn approval pays nothing) changes what an approval must carry. When round 2 lands this file is updated to it; it writes rows only to prove the adapters, never to wire a flow.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { outboundFor } from './outbound.ts'
import { ADAPTERS } from './registry.generated.ts'
import type { AdapterModule } from './types.ts'
import { keyOfApproval, outboxRow, toRequestJson, writeMovement } from '../outbox.ts'
import { LOOKUP_EVERY_MS, OutboxWorker } from '../outbox-worker.ts'
import { ensureAccount } from '../ledger.ts'
import { savePartyRecord } from '../party-records.ts'
import { type Kit, makeKit } from '../testkit.ts'
import type { SimHost } from '../../sim/host.ts'
import { BANK_ACCOUNT, type ColumnSim } from '../../sim/column-bank/index.ts'
import { fiatAmount } from './banking-support.ts'
import { simHostWithAll } from './test-support.ts'

/** ONE clock for the adapter, the simulator, the outbox rows and the worker: a fixed date, so the 30-day idempotency window is the same everywhere (and no test depends on the day it runs). */
const NOW = Date.UTC(2026, 11, 10, 6, 0, 0)
let seq = 0
interface Rig { kit: Kit; host: SimHost; worker: OutboxWorker; mod: AdapterModule; row: (o?: { amountMinor?: bigint; venue?: string; kind?: string; docAmountMinor?: bigint }) => string }
const rigs: Rig[] = []
afterEach(async () => { while (rigs.length) await rigs.pop()!.host.close() })

async function rig(providerId: string, settings: Record<string, string>): Promise<Rig> {
  const kit = makeKit({ start: NOW })
  const host = await simHostWithAll()
  for (const sp of [providerId]) (host.provider(sp) as unknown as { now: () => number }).now = () => NOW
  const mod = ADAPTERS[providerId]!
  const baseUrl = host.urlOf(providerId)
  const worker = new OutboxWorker({
    db: kit.db, mode: 'paper', adapters: { [providerId]: mod }, instance: `wrk_bank_${++seq}`, clock: () => NOW,
    build: (m) => m.create({ baseUrl, secret: null, transport: outboundFor(providerId, 'simulator', baseUrl), now: () => NOW, settings }),
  })
  /** An approval for one payout and the movement beside it, as a flow makes them: the payee is a `party:` reference, the entry and the row are one transaction. */
  const row: Rig['row'] = (o = {}) => {
    const n = ++seq, economicId = `eco_bank_${n}`
    const amountMinor = o.amountMinor ?? 25_000n
    const payee = savePartyRecord(kit.db, kit.userId, 'payee', { name: 'Asha Rao', accountRef: '121000248:123456789' }, NOW)
    const request = (m: bigint) => ({ rail: 'ach', amount: fiatAmount('USD', m), payee, purpose: 'rent', valueDate: null })
    const document = JSON.stringify({ v: 1, economicId, action: { kind: `payments.${o.kind ?? 'payout'}`, venue: o.venue ?? providerId, params: toRequestJson(request(o.docAmountMinor ?? amountMinor)) } })
    const approvalId = kit.approveOwner(`action:${economicId}`, document)
    ensureAccount(kit.db, kit.userId, 'clear:pay:USD', 'clearing', 'USD', 'US dollars paid out, on their way', false)
    ensureAccount(kit.db, kit.userId, 'eq:opening:USD', 'equity', 'USD', 'US dollars, opening', false)
    return kit.db.tx(() => writeMovement(kit.db, { userId: kit.userId, port: 'payments', provider: providerId, operation: 'payout', request: request(amountMinor), authority: { kind: 'approval', approvalId }, economicId,
      entry: { userId: kit.userId, ts: NOW, kind: 'spend', ref: `payout:${economicId}`, memo: 'payout', lines: [{ account: 'clear:pay:USD', amount: amountMinor }, { account: 'eq:opening:USD', amount: -amountMinor }] } }, NOW).id)
  }
  const r: Rig = { kit, host, worker, mod, row }
  rigs.push(r)
  return r
}

describe('Column through the outbox and worker', () => {
  it('an approved payout is sent once with the row\'s derived key and recorded with Column\'s own id', async () => {
    const r = await rig('column-bank', { bankAccountId: BANK_ACCOUNT })
    const sim = r.host.provider<ColumnSim>('column-bank'); sim.balance = 1_000_000
    const id = r.row()
    const rep = await r.worker.runOnce(NOW)
    expect(rep).toMatchObject({ claimed: 1, accepted: 1 })
    const row = outboxRow(r.kit.db, id)!
    expect(row).toMatchObject({ state: 'accepted' }); expect(row.provider_ref).toMatch(/^acht_/)
    expect(sim.transfers).toHaveLength(1); expect(sim.transfers[0]!.idempotency_key).toBe(row.idempotency_key); expect(row.idempotency_key).toBe(keyOfApproval(row.approval_id!))
  })
  it('a connection cut after Column acted is in doubt, and the worker ASKS (the echoed key in the transfer list): settled, with no second payment', async () => {
    const r = await rig('column-bank', { bankAccountId: BANK_ACCOUNT })
    const sim = r.host.provider<ColumnSim>('column-bank'); sim.balance = 1_000_000
    const id = r.row()
    r.host.fault('column-bank', { kind: 'drop-after' })
    const first = await r.worker.runOnce(NOW)
    expect(first.inDoubt).toBe(1); expect(outboxRow(r.kit.db, id)!.state).toBe('in_doubt')
    const second = await r.worker.runOnce(NOW + LOOKUP_EVERY_MS + 1)
    expect(second.settled).toBe(1)
    expect(outboxRow(r.kit.db, id)).toMatchObject({ state: 'settled', settled_by: 'lookup' })
    expect(sim.transfers).toHaveLength(1)
  })
  it('a call Column never received (cut before it read the request) is a definite not found: the SAME key is sent again inside the idempotency window, once', async () => {
    const r = await rig('column-bank', { bankAccountId: BANK_ACCOUNT })
    const sim = r.host.provider<ColumnSim>('column-bank'); sim.balance = 1_000_000
    const id = r.row()
    r.host.fault('column-bank', { kind: 'refuse-before' })
    await r.worker.runOnce(NOW)
    expect(sim.transfers).toHaveLength(0)
    expect(outboxRow(r.kit.db, id)!.state).toBe('in_doubt')
    await r.worker.runOnce(NOW + LOOKUP_EVERY_MS + 1)   // asks: not found -> pending again
    expect(outboxRow(r.kit.db, id)!.state).toBe('pending')
    await r.worker.runOnce(NOW + LOOKUP_EVERY_MS + 2)
    expect(outboxRow(r.kit.db, id)!.state).toBe('accepted')
    expect(sim.transfers).toHaveLength(1)
  })
  it('an approval that names another provider, another operation or another amount authorises nothing: the row is not even written, and no call is made', async () => {
    const r = await rig('column-bank', { bankAccountId: BANK_ACCOUNT })
    const sim = r.host.provider<ColumnSim>('column-bank'); sim.balance = 1_000_000
    for (const o of [{ venue: 'other' }, { kind: 'collect' }, { docAmountMinor: 99_000n }]) expect(() => r.row(o), JSON.stringify(o, (_k, v) => (typeof v === 'bigint' ? String(v) : v))).toThrow()
    expect(r.kit.db.get('SELECT 1 FROM outbox')).toBeUndefined()
    expect((await r.worker.runOnce(NOW)).claimed).toBe(0); expect(sim.transfers).toHaveLength(0)
  })
  it('Column\'s refusal (an insufficient balance) is final: failed, and not tried again', async () => {
    const r = await rig('column-bank', { bankAccountId: BANK_ACCOUNT })
    const sim = r.host.provider<ColumnSim>('column-bank'); sim.balance = 5
    const id = r.row()
    await r.worker.runOnce(NOW); await r.worker.runOnce(NOW + 10 * 60_000)
    expect(outboxRow(r.kit.db, id)!.state).toBe('failed'); expect(sim.transfers).toHaveLength(0)
  })
})
