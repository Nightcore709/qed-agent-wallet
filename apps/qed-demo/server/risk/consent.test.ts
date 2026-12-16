/**
 * Consent records and notice versions (R17 RISK lane, RR-7.7): tied to the notice version, never pre-ticked, withdrawn as easily as given, append-only.
 */
import { describe, expect, it } from 'vitest'
import { makeKit, T0 } from '../testkit.ts'
import { CONSENT_STEPS, consentState, giveConsent, hasConsent, noticeHash, purposes, setPurposeText, withdrawConsent } from './consent.ts'
import { consentsAct, consentsView } from './routes.ts'

describe('consent records', () => {
  it('nothing is given until the person acts: every purpose reads "not given", and a purpose never answered is not consent', () => {
    const k = makeKit()
    expect(consentState(k.db, k.userId).every((s) => !s.given && s.version === null)).toBe(true)
    expect(hasConsent(k.db, k.userId, 'ask-model')).toBe(false)
  })
  it('giving needs an explicit accept for the version shown; a missing or false accept, or an old version, writes nothing', () => {
    const k = makeKit()
    expect(() => giveConsent(k.db, k.userId, { purpose: 'ask-model', accept: false, shownVersion: 'ask-1' }, T0)).toThrowError(/by an act/)
    expect(() => giveConsent(k.db, k.userId, { purpose: 'ask-model', accept: undefined as never, shownVersion: 'ask-1' }, T0)).toThrowError(/by an act/)
    expect(() => giveConsent(k.db, k.userId, { purpose: 'ask-model', accept: true, shownVersion: 'ask-0' }, T0)).toThrowError(/has changed/)
    expect(() => giveConsent(k.db, k.userId, { purpose: 'nope', accept: true, shownVersion: 'x' }, T0)).toThrowError(/No such purpose/)
    expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM consents')!.n).toBe(0)
  })
  it('a given consent records the purpose, the version and the hash of exactly what was shown', () => {
    const k = makeKit()
    const row = giveConsent(k.db, k.userId, { purpose: 'ask-model', accept: true, shownVersion: 'ask-1' }, T0)
    expect(row).toMatchObject({ purpose: 'ask-model', notice_version: 'ask-1', notice_sha256: noticeHash('ask-model'), action: 'given', steps: 1 })
    expect(hasConsent(k.db, k.userId, 'ask-model')).toBe(true)
  })
  it('withdrawal is as easy as giving: one act each, withdrawing works at once, and it needs something given', () => {
    const k = makeKit()
    expect(CONSENT_STEPS.withdraw).toBeLessThanOrEqual(CONSENT_STEPS.give)
    expect(() => withdrawConsent(k.db, k.userId, 'ask-model', T0)).toThrowError(/Nothing was given/)
    giveConsent(k.db, k.userId, { purpose: 'ask-model', accept: true, shownVersion: 'ask-1' }, T0)
    const w = withdrawConsent(k.db, k.userId, 'ask-model', T0 + 1000)
    expect(w).toMatchObject({ action: 'withdrawn', steps: CONSENT_STEPS.withdraw })
    expect(hasConsent(k.db, k.userId, 'ask-model')).toBe(false)
    giveConsent(k.db, k.userId, { purpose: 'ask-model', accept: true, shownVersion: 'ask-1' }, T0 + 2000)
    expect(hasConsent(k.db, k.userId, 'ask-model')).toBe(true)
  })
  it('a notice that changes is a new version and a new hash: consent to the old one is no longer current, and the person is asked again', () => {
    const k = makeKit()
    giveConsent(k.db, k.userId, { purpose: 'product-updates', accept: true, shownVersion: 'updates-1' }, T0)
    const before = noticeHash('product-updates')
    expect(() => setPurposeText('product-updates', 'updates-1', 'different words')).toThrowError(/new version/)
    setPurposeText('product-updates', 'updates-2', 'QED may tell me about changes to QED, and about new features.')
    expect(noticeHash('product-updates')).not.toBe(before)
    const s = consentState(k.db, k.userId).find((x) => x.purpose.id === 'product-updates')!
    expect(s).toMatchObject({ given: false, needsAgain: true, version: 'updates-1' })
    expect(() => giveConsent(k.db, k.userId, { purpose: 'product-updates', accept: true, shownVersion: 'updates-1' }, T0 + 1)).toThrowError(/has changed/)
    giveConsent(k.db, k.userId, { purpose: 'product-updates', accept: true, shownVersion: 'updates-2' }, T0 + 2)
    expect(hasConsent(k.db, k.userId, 'product-updates')).toBe(true)
    setPurposeText('product-updates', 'updates-1', 'QED may tell me about changes to QED. (Draft: needs legal review.)') // put back for the other tests in this file
  })
  it('records are append-only, and every statement is marked a draft that needs legal review', () => {
    const k = makeKit()
    const r = giveConsent(k.db, k.userId, { purpose: 'privacy-notice', accept: true, shownVersion: 'notice-1' }, T0)
    expect(() => k.db.run('UPDATE consents SET action = ? WHERE id = ?', 'withdrawn', r.id)).toThrowError(/append-only/)
    for (const p of purposes()) expect(p.statement).toMatch(/needs legal review/)
  })
  it('over the routes: the person reads the state, gives with an act, withdraws with an act, and a body that says neither is refused', () => {
    const k = makeKit()
    expect(consentsView(k.db, k.userId).consents.length).toBe(purposes().length)
    expect(consentsAct(k.db, k.userId, { purpose: 'ask-model', accept: true, shownVersion: 'ask-1' }, T0).consents.find((c) => c.purpose.id === 'ask-model')!.given).toBe(true)
    expect(consentsAct(k.db, k.userId, { purpose: 'ask-model', withdraw: true }, T0 + 1).consents.find((c) => c.purpose.id === 'ask-model')!.given).toBe(false)
    expect(() => consentsAct(k.db, k.userId, { purpose: 'ask-model' }, T0 + 2)).toThrowError(/accept or withdraw/)
  })
})
