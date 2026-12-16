/** R17 I-MINOR 2: the add-a-payee form starts empty; the United States and dollars are QED's suggestion, never filled in. */
import { describe, expect, it } from 'vitest'
import { abroadStart } from './Abroad.tsx'

const v = { countries: [{ code: 'DE' }, { code: 'US' }], routes: [{ currency: 'EUR' }, { currency: 'USD' }] }

describe('Abroad: a new payee form', () => {
  it('starts with no country and no currency, and suggests the United States and USD', () => {
    const s = abroadStart(v)
    expect(s.form).toEqual({ name: '', country: '', currency: '', account: '', routing: '', bank: '' })
    expect(s.suggest).toEqual({ country: 'US', currency: 'USD' })
  })
  it('suggests nothing that the server does not offer', () => {
    expect(abroadStart({ countries: [{ code: 'DE' }], routes: [{ currency: 'EUR' }] }).suggest).toEqual({ country: null, currency: null })
  })
})
