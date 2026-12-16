/**
 * R17 K-FIX-UI: the final walk of H18 (QA-H18, 16 Dec 02:17 IST), its Minors F2, F4, F5, F7 and F9, each in the words the screen draws.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { stripFigure } from './Pay.tsx'
import { addMoneyWhy, releaseWhy } from '../ui/goal.tsx'
import { endedElsewhere } from '../app/App.tsx'
import { cardGain } from './Holdings.tsx'
import { investedWords } from './UsReturns.tsx'
import { outcome } from './Record.tsx'
import type { ActionView } from '../lib/types.ts'

type SessionInfo = NonNullable<Parameters<typeof endedElsewhere>[0]>

describe('F2: the pinned bar of a refused amount', () => {
  it('says it cannot be paid, never ₹0.00; an amount that can be paid shows its figure', () => {
    expect(stripFigure(0, 'The most you can pay is ₹7,38,500.00.', true)).toBe('Cannot be paid')
    expect(stripFigure(250_000, null, true)).toMatch(/^₹2,500\.00$/)
    expect(stripFigure(0, null, false)).toMatch(/^₹0\.00$/) // nothing typed yet
  })
})

describe('F4: an amount typed but not readable says why', () => {
  it('"-50" asks for an amount above zero; letters ask for figures; nothing typed asks how much', () => {
    expect(addMoneyWhy(null, '-50')).toBe('Enter an amount above zero.')
    expect(addMoneyWhy(null, '0')).toBe('Enter an amount above zero.')
    expect(addMoneyWhy(null, 'fifty')).toBe('Enter the amount in figures, such as 5,000.')
    expect(addMoneyWhy(null, '')).toBe('Enter how much to add.')
    expect(addMoneyWhy(null)).toBe('Enter how much to add.')
    expect(addMoneyWhy(5_000)).toBeNull()
    expect(releaseWhy(null, 100_000, '-50')).toBe('Enter an amount above zero.')
    expect(releaseWhy(null, 100_000, '')).toBe('Enter how much to release.')
  })
})

describe('F5: a tab of an example ended in another tab', () => {
  const example = { authenticated: true, example: { endsAt: 1 } } as unknown as SessionInfo
  it('goes to the page that says the example ended once it sees it is signed out; otherwise it stays', () => {
    expect(endedElsewhere(example, { authenticated: false })).toBe('/?ended=example')
    expect(endedElsewhere(example, { authenticated: true })).toBeNull()
    expect(endedElsewhere({ authenticated: true } as SessionInfo, { authenticated: false })).toBeNull()
    expect(endedElsewhere(null, { authenticated: false })).toBeNull()
  })
})

describe('F7: a holding card says its gain or loss, in its own currency\'s words', () => {
  it('the card\'s line is the "Since bought" figure; none when it has no cost to show', () => {
    expect(cardGain(-897, 5_000_000, false)).toEqual({ text: '−₹8.97 (−0.02%) since bought', tone: 'loss' })
    expect(cardGain(12_345, 1_000_000, false)).toEqual({ text: '+₹123.45 (+1.23%) since bought', tone: 'gain' })
    expect(cardGain(null, 0, false)).toBeNull()
    expect(cardGain(100, 1_000, true)).toBeNull()
  })
  it('a rupee share says rupees, a US share dollars', () => {
    expect(investedWords('INR')).toBe('on the rupees still invested')
    expect(investedWords('USD')).toBe('on the dollars still invested')
  })
})

describe('F9: the example approves with one tap and has no passkey', () => {
  const goal = { id: 'act_1', kind: 'payment', state: 'done', params: { purpose: 'goal', payeeName: 'Holiday in Kerala' }, result: { movedPaise: 1_000_000 }, createdAt: 0, updatedAt: 0 } as unknown as ActionView
  it('money set aside for a goal is released with one tap in the example, with a passkey otherwise', () => {
    expect(outcome(goal, 0, false, true)).toMatch(/only you can release it \(in the example, with one tap\)\.$/)
    expect(outcome(goal, 0, false, true)).not.toMatch(/passkey/)
    expect(outcome(goal, 0, false, false)).toMatch(/only you can release it, with your passkey\.$/)
  })
  it('a composer\'s accepted points are written into what the example approves, not a document a passkey signs', () => {
    const s = readFileSync(join(import.meta.dirname, 'Compose.tsx'), 'utf8')
    expect(s).toContain("{example ? 'What you accept is written into the instruction the example approves with one tap.' : 'What you accept is written into the document your passkey signs.'}")
  })
})
