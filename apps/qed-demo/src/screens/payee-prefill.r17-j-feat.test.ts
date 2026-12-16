/**
 * R17 round J, J-FEAT: a search on Spend that finds no payee leads to adding one, with what was typed already in the form
 * (src/screens/payee-prefill.ts): as the name, or as the payment address when it is one.
 */
import { describe, expect, it } from 'vitest'
import { prefillFromSearch } from './payee-prefill.ts'

describe('what a search that found no payee puts in the form for adding one', () => {
  it('puts a name in the name, spaces tidied', () => {
    expect(prefillFromSearch('  Ravi   Kumar ')).toEqual({ name: 'Ravi Kumar', handle: '' })
  })

  it('puts a payment address in the address', () => {
    expect(prefillFromSearch('ravi.kumar@okaxis')).toEqual({ name: '', handle: 'ravi.kumar@okaxis' })
    expect(prefillFromSearch(' 9876543210@upi ')).toEqual({ name: '', handle: '9876543210@upi' })
  })

  it('takes words with an @ among them as a name, not an address', () => {
    expect(prefillFromSearch('Ravi @ home')).toEqual({ name: 'Ravi @ home', handle: '' })
  })

  it('keeps each within its field\'s length (a name 60, an address 80)', () => {
    expect(prefillFromSearch('a'.repeat(70))!.name).toHaveLength(60)
    expect(prefillFromSearch(`${'b'.repeat(90)}@upi`)!.handle).toHaveLength(80)
  })

  it('offers nothing for a search of spaces', () => {
    expect(prefillFromSearch('   ')).toBeNull()
  })
})
