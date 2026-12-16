/**
 * R17 LEDGER lane, ADR-2 decision 1 and A1, through two of the seven flows that bypass the action engine, end to end: a
 * conversion at the exchange desk (booked at once, the desk the counterparty, every cash leg at the paper bank) and a payment
 * abroad from rupees (opened when paid, its money in transit on the route, booked when credited on its value date). The
 * register agrees with the payment abroad's own record, and the house books agree with the households' books.
 */
import { describe, expect, it } from 'vitest'
import { abroadTick, addAbroadPayee, payAbroad, prepareAbroad } from './abroad.ts'
import { convertApproved, prepareConversion } from './fx.ts'
import { projectHouseBooks, verifyHouseBooks } from './house-books.ts'
import { currentState, eventsOf, movementByKey, verifyRegister } from './movements.ts'
import { registerAgreement } from './register-agreement.ts'
import { makeKit } from './testkit.ts'
import { approveWithPasskey } from './test-passkey.ts'

/** Wednesday 25 Nov 2026, 10:30 IST: an India business day, before the cut-off (as server/abroad.test.ts). */
const T1 = Date.parse('2026-11-25T05:00:00Z')

describe('flows outside the action engine, through the register', () => {
  it('a conversion at the exchange desk: one booked movement, its cash legs at the paper bank, the desk the counterparty', () => {
    const k = makeKit({ start: T1 })
    const q = prepareConversion(k.ctx, k.userId, { sell: 'INR', buy: 'USD', amount: '1000.00', fixed: 'buy' })
    approveWithPasskey(k.db, k.userId, q.approvalId, k.clock.now())
    convertApproved(k.ctx, k.userId, q.approvalId)
    const m = k.db.get<{ id: string; counterparty: string; source: string; kind: string }>(`SELECT id, counterparty, source, kind FROM movements WHERE kind = 'conversion'`)!
    expect(m).toMatchObject({ counterparty: 'paper-fx-desk', source: 'desk:fx', kind: 'conversion' })
    expect(currentState(k.db, m.id)).toBe('booked')
    const legs = JSON.parse(eventsOf(k.db, m.id)[0]!.legs_json) as { holder: string; asset: string; amount: string }[]
    expect(legs.every((l) => l.holder === 'paper-bank')).toBe(true)
    expect(legs.find((l) => l.asset === 'USD')!.amount).toBe('100000')
    expect(verifyRegister(k.db)).toEqual([])
    projectHouseBooks(k.db, k.clock.now())
    expect(verifyHouseBooks(k.db, k.clock.now())).toEqual([])
  })
  it('a payment abroad from rupees: opened when paid (in transit on the route), booked when credited; the register agrees with its record', () => {
    const k = makeKit({ start: T1 })
    const p = addAbroadPayee(k.db, k.userId, { name: 'Anita Rao', country: 'US', currency: 'USD', routing: '021000021', account: '123456789' }, k.clock.now())
    const pv = prepareAbroad(k.ctx, k.userId, { payeeId: p.id, amount: '1000.00', purpose: 'family', from: 'INR' })
    approveWithPasskey(k.db, k.userId, pv.approvalId, k.clock.now())
    const paid = payAbroad(k.ctx, k.userId, pv.approvalId)
    const m = movementByKey(k.db, k.userId, 'desk:abroad', `xb:${paid.id}`)!
    expect(m).toMatchObject({ kind: 'abroad-payment', counterparty: 'paper-abroad', approval_id: pv.approvalId })
    expect(currentState(k.db, m.id)).toBe('opened')
    expect(JSON.parse(eventsOf(k.db, m.id)[0]!.legs_json)).toEqual(expect.arrayContaining([expect.objectContaining({ holder: 'transit:abroad', asset: 'USD', amount: '100000' })]))
    expect(registerAgreement(k.db)).toEqual([])
    k.clock.set(Date.parse('2026-11-26T05:00:00Z')) // the value date has begun in New York
    abroadTick(k.ctx); abroadTick(k.ctx)
    expect(currentState(k.db, m.id)).toBe('booked')
    expect(registerAgreement(k.db)).toEqual([])
    expect(verifyRegister(k.db)).toEqual([])
    projectHouseBooks(k.db, k.clock.now())
    expect(verifyHouseBooks(k.db, k.clock.now())).toEqual([])
  })
})
