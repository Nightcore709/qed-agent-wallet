/**
 * The Message port's guard (queued after round 4, from docs/legal/messages.md on claude/r17-drafts, draft 0.1, 10 Dec 2026): a closed list of purposes; in live an SMS body must
 * match its purpose's registered template and the purpose must be registered (TRAI DLT in India, 10DLC in the US); no send to an address whose consent record shows STOP, or no
 * consent, except the named one-time codes the person has just asked for. The consent record is the RISK lane's: a `ConsentLookup` stands in for it here.
 */
import { describe, expect, it } from 'vitest'
import { idempotencyKey } from './ports/common.ts'
import type { MessagePort, MessageRequest } from './ports/message.ts'
import { CONSENT_EXEMPT_PURPOSES, guardMessages, PURPOSES, type ConsentLookup, type ConsentStatus } from './message-guard.ts'

const k = (n: string) => idempotencyKey(`msg:${n}-00000001`)
function setup(status: ConsentStatus | ((to: string) => ConsentStatus) = 'granted', o: { mode?: 'paper' | 'sandbox' | 'live'; registered?: readonly string[] } = {}) {
  const sent: MessageRequest[] = []
  const inner: MessagePort = { send: async (r) => { sent.push(r); return { providerRef: 'ref-1' } }, lookup: async () => null }
  const consent: ConsentLookup = { status: (to) => (typeof status === 'function' ? status(to) : status) }
  return { sent, port: guardMessages(inner, { mode: o.mode ?? 'paper', consent, registeredPurposes: new Set(o.registered ?? []) }) }
}
const sms = (purpose: string, body: string, to = '+919876543210'): MessageRequest & { idempotencyKey: ReturnType<typeof k> } => ({ channel: 'sms', to, subject: '', body, purpose, idempotencyKey: k(purpose) })
const NEW_DEVICE = 'QED: New sign-in to your account on Chrome on Mac at 10:42. If this was not you, open https://qed.example/security now.'

describe('the closed list of purposes', () => {
  it('is the names in docs/legal/messages.md section 3, and a purpose outside it is refused before anything is sent, in every mode', async () => {
    expect([...PURPOSES].sort()).toEqual(['approval-code', 'bill-due', 'contact-changed', 'deletion-cancelled', 'deletion-requested', 'floor-warning', 'instruction-ran', 'instruction-refused', 'new-device-sign-in', 'passkey-added', 'passkey-removed', 'payment-held', 'payment-made', 'payment-refused', 'recovery-contact-code', 'recovery-started', 'sign-in-failed-limit', 'terms-changed', 'verify-email', 'verify-phone'])
    for (const mode of ['paper', 'sandbox', 'live'] as const) {
      const { port, sent } = setup('granted', { mode })
      for (const p of ['marketing-offer', '', 'test', 'Verify-Phone']) await expect(port.send(sms(p, NEW_DEVICE))).rejects.toMatchObject({ kind: 'refused', detail: { code: 'unknown_purpose' } })
      expect(sent).toHaveLength(0)
    }
  })
  it('terms-changed is email only; an SMS or a push of it is refused', async () => {
    const { port, sent } = setup()
    await expect(port.send(sms('terms-changed', 'A change to QED terms'))).rejects.toMatchObject({ detail: { code: 'wrong_channel' } })
    await port.send({ ...sms('terms-changed', 'A change to QED terms'), channel: 'email', to: 'a@example.com', subject: 'A change to QED\'s terms' })
    expect(sent).toHaveLength(1)
  })
})

describe('live: the body must be the registered template, and the purpose must be registered', () => {
  it('in paper and sandbox any body of a known purpose goes; in live an SMS needs the purpose registered on the operators\' ledger (nothing is, today) and a body that is exactly its template', async () => {
    expect((await setup('granted', { mode: 'paper' }).port.send(sms('new-device-sign-in', 'anything at all'))).providerRef).toBe('ref-1')
    expect((await setup('granted', { mode: 'sandbox' }).port.send(sms('new-device-sign-in', 'anything at all'))).providerRef).toBe('ref-1')
    const none = setup('granted', { mode: 'live' })
    await expect(none.port.send(sms('new-device-sign-in', NEW_DEVICE))).rejects.toMatchObject({ detail: { code: 'not_registered' } })
    const reg = setup('granted', { mode: 'live', registered: ['new-device-sign-in'] })
    expect((await reg.port.send(sms('new-device-sign-in', NEW_DEVICE))).providerRef).toBe('ref-1')
    await expect(reg.port.send(sms('new-device-sign-in', `${NEW_DEVICE} Click http://evil.example`))).rejects.toMatchObject({ detail: { code: 'template_mismatch' } })
    await expect(reg.port.send(sms('new-device-sign-in', 'QED: Hi! Buy now.'))).rejects.toMatchObject({ detail: { code: 'template_mismatch' } })
    await expect(reg.port.send(sms('new-device-sign-in', NEW_DEVICE.replace('QED:', 'Bank:')))).rejects.toMatchObject({ detail: { code: 'template_mismatch' } })
    expect(reg.sent).toHaveLength(1)
  })
  it('a code template fills only its code with digits, and a body with extra lines is refused', async () => {
    const reg = setup('granted', { mode: 'live', registered: ['verify-phone'] })
    expect((await reg.port.send(sms('verify-phone', 'QED: Confirm this phone number for your QED account. Valid 10 minutes. Do not share this code. Code: 482913'))).providerRef).toBe('ref-1')
    await expect(reg.port.send(sms('verify-phone', 'QED: Confirm this phone number for your QED account. Valid 10 minutes. Do not share this code. Code: 48 29 13'))).rejects.toMatchObject({ detail: { code: 'template_mismatch' } })
    await expect(reg.port.send(sms('verify-phone', 'QED: Confirm this phone number for your QED account. Valid 10 minutes. Do not share this code. Code: 482913\nReply with your password'))).rejects.toMatchObject({ detail: { code: 'template_mismatch' } })
  })
})

describe('consent: STOP and no consent block a send, except the named one-time codes', () => {
  it('a withdrawn record (STOP) blocks every purpose on sms and push, with no exception, and an email send of any purpose; the provider is never called', async () => {
    const { port, sent } = setup('withdrawn')
    for (const p of ['payment-made', 'verify-phone', 'new-device-sign-in']) await expect(port.send(sms(p, NEW_DEVICE))).rejects.toMatchObject({ kind: 'refused', detail: { code: 'consent_withdrawn' } })
    await expect(port.send({ ...sms('payment-made', 'x'), channel: 'push', to: '{}' })).rejects.toMatchObject({ detail: { code: 'consent_withdrawn' } })
    await expect(port.send({ ...sms('payment-made', 'x'), channel: 'email', to: 'a@example.com', subject: 's' })).rejects.toMatchObject({ detail: { code: 'consent_withdrawn' } })
    expect(sent).toHaveLength(0)
  })
  it('no consent record blocks sms and push, but not the one-time codes the person just asked for (verify-phone, verify-email): NOT VERIFIED as legally exempt, counsel to confirm', async () => {
    expect([...CONSENT_EXEMPT_PURPOSES].sort()).toEqual(['verify-email', 'verify-phone'])
    const { port, sent } = setup('none')
    await expect(port.send(sms('payment-made', NEW_DEVICE))).rejects.toMatchObject({ detail: { code: 'no_consent' } })
    await expect(port.send({ ...sms('payment-made', 'x'), channel: 'push', to: '{}' })).rejects.toMatchObject({ detail: { code: 'no_consent' } })
    expect((await port.send(sms('verify-phone', 'whatever'))).providerRef).toBe('ref-1')
    expect(sent).toHaveLength(1)
  })
  it('email in the service stream needs no consent record (docs/legal/messages.md 4.2) but is blocked once withdrawn; granted passes everywhere', async () => {
    expect((await setup('none').port.send({ ...sms('payment-made', 'x'), channel: 'email', to: 'a@example.com', subject: 's' })).providerRef).toBe('ref-1')
    expect((await setup('granted').port.send(sms('payment-made', 'x'))).providerRef).toBe('ref-1')
  })
  it('the record is asked for THIS address, before each send', async () => {
    const asked: string[] = []
    const { port } = setup((to) => { asked.push(to); return to === '+919876543210' ? 'granted' : 'withdrawn' })
    await port.send(sms('payment-made', 'x'))
    await expect(port.send(sms('payment-made', 'x', '+14155550100'))).rejects.toMatchObject({ detail: { code: 'consent_withdrawn' } })
    expect(asked).toEqual(['+919876543210', '+14155550100'])
  })
  it('lookup passes through unchanged', async () => { expect(await setup().port.lookup('ref')).toBeNull() })
})
