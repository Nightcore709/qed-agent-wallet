/**
 * R17 K-FIX (tonight's walks on H15, QA-JOURNEYS m9 and QA-MONEY F8): Back to a paid bill's link opened Spend with nothing chosen and no
 * word of the bill; and the summary showed ₹0.00 beside an amount it refused, its reason only under the field.
 */
import { describe, expect, it } from 'vitest'
import { askedBillNote, summaryFigure } from './Pay.tsx'

const bill = (id: string, state: string) => ({ id, state, payee_name: 'BESCOM Electricity', due_at: Date.parse('2026-12-18T04:30:00Z'), action_id: state === 'paid' ? 'act_1' : null })

describe('a bill asked for in the address that is no longer due', () => {
  it('says it was paid and points to its payment; nothing when the bill is still due or was never asked for', () => {
    expect(askedBillNote('b1', [bill('b1', 'paid')])).toEqual({ text: 'Your bill to BESCOM Electricity is already paid.', actionId: 'act_1' })
    expect(askedBillNote('b1', [bill('b1', 'cancelled')])).toEqual({ text: 'That bill to BESCOM Electricity is no longer due.', actionId: null })
    expect(askedBillNote('b2', [bill('b1', 'paid')])).toEqual({ text: 'That bill is no longer on record.', actionId: null })
    expect(askedBillNote('b1', [bill('b1', 'due')])).toBeNull()
    expect(askedBillNote(null, [bill('b1', 'paid')])).toBeNull()
  })
})

describe('the summary\'s figure', () => {
  it('shows the amount that leaves; for a typed amount it refuses, its reason, never ₹0.00', () => {
    expect(summaryFigure(250_000, null, true)).toEqual({ refused: null, amount: 250_000 })
    expect(summaryFigure(0, 'The most you can pay is ₹7,38,500.00.', true)).toEqual({ refused: 'The most you can pay is ₹7,38,500.00.', amount: null })
    expect(summaryFigure(0, null, false)).toEqual({ refused: null, amount: 0 })
  })
})
