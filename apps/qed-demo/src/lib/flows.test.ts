/**
 * Where an instruction is written and managed (lib/flows.ts): each kind's section, the addresses the page lanes link to,
 * and that the kinds no everyday section owns stay under Protect's "Your rules".
 */
import { describe, expect, it } from 'vitest'
import { composeHeading, composePath, flowHomeAt, flowOfKind, flowOfPath, instructionPath, RULES } from './flows.ts'

describe('the section an instruction belongs to', () => {
  it('comes from its own kind', () => {
    expect(['invest', 'rebalance', 'swp'].map((k) => flowOfKind(k).key)).toEqual(['grow', 'grow', 'grow'])
    expect(['goal', 'sweep', 'paydown'].map((k) => flowOfKind(k).key)).toEqual(['save', 'save', 'save'])
    expect(flowOfKind('bills').key).toBe('spend')
    expect(['exit', 'floor', 'split', '', null, undefined, 'no-such-kind'].map((k) => flowOfKind(k))).toEqual(Array(7).fill(RULES))
  })
  it('has the addresses the sections link to', () => {
    expect(composePath('invest')).toBe('/holdings/regular/new?kind=invest')
    expect(composePath('sweep', '&from=%2Fsave')).toBe('/save/auto/new?kind=sweep&from=%2Fsave')
    expect(composePath('bills')).toBe('/pay/repeat/new?kind=bills')
    expect(composePath('exit')).toBe('/instructions/new?kind=exit')
    expect(instructionPath('invest', 'prg_1')).toBe('/holdings/regular/prg_1')
    expect(instructionPath('goal', 'prg_2')).toBe('/save/auto/prg_2')
    expect(instructionPath('bills', 'prg_3')).toBe('/pay/repeat/prg_3')
    expect(instructionPath('floor', 'prg_4')).toBe('/instructions/prg_4')
  })
  it('reads the section from an address, and only from an address inside the flow', () => {
    expect(flowOfPath('/holdings/regular/new').key).toBe('grow')
    expect(flowOfPath('/holdings/regular/prg_1/amend').key).toBe('grow')
    expect(flowOfPath('/save/auto/prg_2').key).toBe('save')
    expect(flowOfPath('/pay/repeat/new').key).toBe('spend')
    // the sections' own pages are not instruction pages
    expect([ '/holdings', '/holdings/lab', '/save', '/pay', '/instructions/new', '/' ].map((p) => flowOfPath(p))).toEqual(Array(6).fill(RULES))
  })
  it('returns to the section, never to Protect, for a kind a section owns', () => {
    expect(flowOfKind('invest').home).toBe('/holdings?tab=automate')
    expect(flowOfKind('invest').back).toBe('Grow · Invest regularly')
    expect(flowOfKind('goal').home).toBe('/save')
    expect(flowOfKind('bills').home).toBe('/pay')
    expect(flowOfKind('exit').home).toBe('/instructions')
  })
  it('sends a flow\'s bare address to the section', () => {
    expect(['/holdings/regular', '/save/auto', '/pay/repeat', '/instructions', '/holdings'].map(flowHomeAt)).toEqual(['/holdings?tab=automate', '/save', '/pay', null, null])
  })
  it('names what is being set up, in the section\'s words', () => {
    expect(composeHeading('invest')).toBe('Invest regularly')
    expect(composeHeading('exit')).toBe('Sell if the price falls')
    expect(composeHeading('no-such-kind')).toBe('Write an instruction')
  })
})
