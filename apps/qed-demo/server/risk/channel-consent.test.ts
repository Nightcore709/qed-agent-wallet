/** Channel consent, STOP, the check before each send, E-SIGN, and the complaint clocks (R17 RISK lane; DRAFTS lane's messages.md 4.4, electronic-consent.md, grievance-and-complaints.md). */
import { describe, expect, it } from 'vitest'
import { makeKit, T0 } from '../testkit.ts'
import { COMPLAINT_CLOCKS, complaintDue } from './complaint-clocks.ts'
import { giveChannelConsent, handleInboundSms, hasEsign, isStopWord, mayMessage, recordEsign, STOP_WORDS, withdrawChannelConsent, withdrawEsign } from './channel-consent.ts'

const H = 'a'.repeat(64)
const give = (k: ReturnType<typeof makeKit>, stream: 'service' | 'marketing' = 'service', at = T0) => giveChannelConsent(k.db, k.userId, { channel: 'sms', stream, textVersion: 'sms-service-1', textHash: H, method: 'checkbox', device: 'd1', ip: '1.2.3.4', destination: '+919800000000' }, at)
describe('channel consent', () => {
  it('no record means no message; a given record allows it, and each check is stamped', () => {
    const k = makeKit()
    expect(mayMessage(k.db, k.userId, 'sms', 'service', T0)).toBe(false)
    give(k)
    expect(mayMessage(k.db, k.userId, 'sms', 'service', T0 + 5)).toBe(true)
    expect(k.db.get<{ last_checked_at: number }>('SELECT last_checked_at FROM channel_consents ORDER BY given_at DESC, id DESC')!.last_checked_at).toBe(T0 + 5)
    expect(mayMessage(k.db, k.userId, 'sms', 'marketing', T0)).toBe(false) // a second, separate stream
  })
  it('STOP words withdraw the sms streams of that number at once, alone and in any case; the row stays as proof; START needs a new act', () => {
    const k = makeKit(); give(k)
    expect(STOP_WORDS).toEqual(['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT'])
    expect(isStopWord(' stop ')).toBe(true); expect(isStopWord('please stop')).toBe(false)
    expect(handleInboundSms(k.db, '+910000', 'STOP', T0 + 1)).toBe(0)
    expect(handleInboundSms(k.db, '+919800000000', 'hello', T0 + 1)).toBe(0)
    expect(handleInboundSms(k.db, '+919800000000', 'Stop', T0 + 2)).toBe(1)
    expect(mayMessage(k.db, k.userId, 'sms', 'service', T0 + 3)).toBe(false)
    expect(k.db.get<{ withdrawn_at: number; withdraw_method: string; given_at: number }>('SELECT withdrawn_at, withdraw_method, given_at FROM channel_consents ORDER BY given_at, id')).toEqual({ withdrawn_at: T0 + 2, withdraw_method: 'reply-stop', given_at: T0 })
    give(k, 'service', T0 + 3)
    expect(mayMessage(k.db, k.userId, 'sms', 'service', T0 + 4)).toBe(true)
    // giving again ADDS a record: the withdrawal stays on record as it was
    const rows = k.db.all<{ withdrawn_at: number | null; withdraw_method: string | null }>('SELECT withdrawn_at, withdraw_method FROM channel_consents ORDER BY given_at, id')
    expect(rows).toHaveLength(2)
    expect(rows.filter((r) => r.withdrawn_at === T0 + 2 && r.withdraw_method === 'reply-stop')).toHaveLength(1)
  })
  it('settings also withdraw, once; a hash that is not a hash is refused', () => {
    const k = makeKit(); give(k)
    expect(withdrawChannelConsent(k.db, k.userId, 'sms', 'service', 'settings', T0 + 1)).toBe(true)
    expect(withdrawChannelConsent(k.db, k.userId, 'sms', 'service', 'settings', T0 + 2)).toBe(false)
    expect(() => giveChannelConsent(k.db, k.userId, { channel: 'email', stream: 'service', textVersion: 'v', textHash: 'x', method: 'checkbox' }, T0)).toThrowError(/hash/)
  })
})
describe('electronic consent (US)', () => {
  it('agreeing needs a passkey signature; paper is recorded as a choice; withdrawal ends it; a new text version asks again', () => {
    const k = makeKit()
    expect(() => recordEsign(k.db, k.userId, { textVersion: 'v1', textHash: H, sampleHash: 'b', choice: 'agreed' }, T0)).toThrowError(/passkey/)
    const id = recordEsign(k.db, k.userId, { textVersion: 'v1', textHash: H, sampleHash: 'b', choice: 'agreed', passkeySignatureId: 'sig1', email: 'x@y.z' }, T0)
    expect(hasEsign(k.db, k.userId, H)).toBe(true)
    expect(hasEsign(k.db, k.userId, 'c'.repeat(64))).toBe(false)
    expect(withdrawEsign(k.db, id, 'settings', T0 + 1)).toBe(true)
    expect(hasEsign(k.db, k.userId, H)).toBe(false)
    recordEsign(k.db, k.userId, { textVersion: 'v1', textHash: H, sampleHash: 'b', choice: 'paper' }, T0 + 2)
    expect(hasEsign(k.db, k.userId, H)).toBe(false)
  })
})
describe('complaint clocks', () => {
  it('are the drafts\' figures, each needing legal review', () => {
    const by = (id: string) => COMPLAINT_CLOCKS.find((c) => c.id === id)!
    expect(complaintDue(by('us.company'), T0)).toEqual({ firstBy: T0 + 15 * 86_400_000, finalBy: T0 + 60 * 86_400_000 })
    expect(complaintDue(by('in.bank-issuer'), T0).finalBy).toBeNull()
    expect(by('uk.payments').finalWithin).toEqual({ workingDays: 35 })
    expect(complaintDue(by('uk.other'), T0).firstBy).toBe(T0 + 56 * 86_400_000)
    for (const c of COMPLAINT_CLOCKS) expect(c.needsLegalReview).toBe(true)
  })
})
