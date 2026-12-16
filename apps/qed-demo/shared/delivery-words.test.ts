/**
 * Review M4 (24 Nov 2026): with no delivery adapter (QED_DELIVERY=none), the pages said "Check your email" and "Confirmation
 * sent" although nothing could be sent. These are the words the server refuses with and the pages say instead: that this
 * installation cannot send, that the email way is not available here, and what to use instead (the saved codes).
 */
import { describe, expect, it } from 'vitest'
import { noDeliveryTitle, noDeliveryWords, outboxWords, SENDS_NONE } from './delivery-words.ts'

describe('words for an installation that sends no messages', () => {
  const cases = ['reset', 'recover', 'address'] as const

  it('each says what works here first (R17 H-CLEAR), that QED sends no message here, and points at the saved recovery codes', () => {
    expect(SENDS_NONE).toBe('QED sends no email or text message here')
    for (const c of cases) {
      const w = noDeliveryWords(c)
      expect(w, c).toMatch(/^(Reset a lost password with|Recover with|QED reaches you inside QED)/)
      expect(w, c).toContain(SENDS_NONE)
      expect(w, c).toMatch(/saved recovery code/)
      expect(w, c).not.toMatch(/cannot|not available/i)
      expect(noDeliveryTitle(c), c).not.toMatch(/not available|cannot/i)
    }
  })

  it('none of them says or implies that a message was sent', () => {
    for (const c of cases) expect(noDeliveryWords(c), c).not.toMatch(/\bsent\b|on its way|check your email|we emailed|was emailed/i)
  })

  it('each names the way that works here', () => {
    expect(noDeliveryWords('reset')).toBe('Reset a lost password with one of your saved recovery codes and a code from your recovery contact: QED sends no email or text message here.')
    expect(noDeliveryWords('recover')).toBe('Recover with one of your saved recovery codes and a code from your recovery contact, or the account\'s password: QED sends no email or text message here.')
    expect(noDeliveryWords('address')).toBe('QED reaches you inside QED: QED sends no email or text message here, so no address or phone number gets added. Keep your saved recovery codes: they are your way back in.')
    expect([noDeliveryTitle('reset'), noDeliveryTitle('recover'), noDeliveryTitle('address')]).toEqual(['Use your saved recovery codes', 'Use your saved recovery codes', 'QED reaches you inside QED'])
  })
})

/**
 * R13 (notifications): with the local test outbox (this build's only adapter) nothing is sent either, yet the pages said
 * "Check your email: a message is on its way to that address" and "Confirmation sent to …" above a note saying no email
 * or text message is sent from this computer. Simulated delivery is never presented as a real message: these are the
 * words the pages say for a message kept in the simulated outbox.
 */
describe('words for a message kept in the simulated outbox', () => {
  const cases = ['reset', 'recover', 'confirm'] as const

  it('none says or implies that a message was sent or is on its way, and each says where it is kept', () => {
    for (const c of cases) {
      const w = outboxWords(c, 'asha@example.com')
      expect(`${w.title} ${w.body}`, c).not.toMatch(/(?<!not )\bsent to\b|on its way|check your email|we emailed|was emailed|confirmation sent/i)
      expect(w.title, c).toMatch(/simulated outbox/i)
      expect(w.body, c).toMatch(/nothing was sent|not sent/i)
    }
  })

  it('says how long the kept link works, as the real message would, and names the address only as typed', () => {
    expect(outboxWords('reset', 'asha').body).toBe('If an account with a confirmed email address matches “asha”, the message that would go to that address is kept in the simulated outbox on this QED installation: nothing was sent. Its link works once, for 30 minutes.')
    expect(outboxWords('recover', 'asha').body).toBe('If an account with a confirmed email address matches “asha”, the recovery link that would go to that address is kept in the simulated outbox on this QED installation: nothing was sent. It works once, for an hour.')
    expect(outboxWords('confirm', 'asha@example.com')).toEqual({ title: 'Kept in the simulated outbox, not sent to asha@example.com', body: 'Open the link in the kept message, or type its code under Security and recovery: nothing was sent. The address receives your security notices once confirmed.' })
  })
})
