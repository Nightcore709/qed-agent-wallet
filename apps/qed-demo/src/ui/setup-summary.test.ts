import { describe, expect, it } from 'vitest'
import { setupFigure, setupHeroWait } from './setup-summary.ts'

// R17 DELTA-G D-02: set-up's summary shows no figure (no "₹0") before a home currency is chosen.
describe('setupFigure (D-02)', () => {
  const money = (x: number) => `₹${x}`
  it('shows no figure before a currency is chosen', () => {
    expect(setupFigure('', 0, money)).toBe('—')
  })
  it('shows the figure once one is', () => {
    expect(setupFigure('USD', 1200, money)).toBe('₹1200')
  })
})

// R17 I-MINOR: the hero figure is never a bare dash; before a currency it says what fills it.
describe('setupHeroWait (I-MINOR)', () => {
  it('says what fills the figure until a currency is chosen, and nothing after', () => {
    expect(setupHeroWait('')).toBe('Choose your home currency and this figure fills in.')
    expect(setupHeroWait('USD')).toBeNull()
  })
})
