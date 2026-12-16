/**
 * R17 G-STEPUP (14 Dec 2026): the refusal of a passkey in its cool-off said its times in India's zone for every household and its
 * wait as "0 hours" when the test installation shortens it to seconds. It says the times in the household's own zone and the wait
 * in hours, minutes or seconds (resume-words.ts durationWords), as the resume sheet's refusal does. Nothing here allows more.
 */
import { describe, expect, it, vi } from 'vitest'
vi.hoisted(() => { process.env.QED_COOL_OFF_SEC = '6' })
import { createApproval } from './approvals.ts'
import { sessionFor } from './auth.ts'
import { openDb } from './core.ts'
import { DEFAULT_OPENING, openHousehold } from './household.ts'
import { beginAddPasskey, beginLogin, beginReauth, beginSignup, finishAddPasskey, finishLogin, finishReauth, finishSignup, type RelyingParty, approvalChallenge } from './passkeys.ts'
import { signApproval } from './approvals.ts'
import { seedRegistry } from './registry.ts'
import { sha256hex } from './receipts.ts'
import { SoftAuthenticator } from './softauthn.ts'
import { whenIn } from '../shared/zone.ts'

const RP: RelyingParty = { id: 'localhost', name: 'QED', origins: ['http://localhost:5175'] }
const META = { ip: '127.0.0.1', ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) test' }
const T0 = Date.UTC(2026, 10, 20, 10, 0)

describe('a passkey in its cool-off is refused in the household\'s own words', () => {
  it('times in the household\'s zone, and a wait of seconds is never "0 hours"', async () => {
    const db = openDb(':memory:')
    seedRegistry(db, { presentation: true })
    const laptop = new SoftAuthenticator({ origin: RP.origins[0]! })
    const b0 = await beginSignup(db, RP, { handle: 'asha', displayName: 'Asha' }, META.ip, T0)
    const r = await finishSignup(db, RP, { challengeId: b0.challengeId, response: laptop.create(b0.options as never) }, META, T0)
    openHousehold(db, r.personId, DEFAULT_OPENING, { homeCurrency: 'USD', timeZone: 'America/New_York' }, T0)
    const phone = new SoftAuthenticator({ origin: RP.origins[0]! })
    const s = sessionFor(db, r.session.token, T0 + 1000)!
    const add = await beginAddPasskey(db, RP, s, T0 + 1000)
    await finishAddPasskey(db, RP, s, { challengeId: add.challengeId, response: phone.create(add.options as never), passkeyName: 'Phone' }, META.ua, T0 + 1000)
    const bl = await beginLogin(db, RP, T0 + 2000)
    const tok = (await finishLogin(db, RP, { challengeId: bl.challengeId, response: phone.get(bl.options as never) }, META, T0 + 2000)).token
    const now = T0 + 4000
    const document = JSON.stringify({ v: 1, kind: 'payment', sizePaise: 1_000_001, what: 'pay' })
    const a = createApproval(db, r.personId, { purpose: 'action', subject: 'action:zone', document }, now)
    const sess = sessionFor(db, tok, now)!
    const b = await beginReauth(db, RP, r.personId, 'approval', approvalChallenge(a.id, a.doc_hash), { approvalId: a.id, docHash: a.doc_hash }, now)
    const response = phone.get(b.options as never) as { response: { authenticatorData: string; clientDataJSON: string; signature: string } }
    const v = await finishReauth(db, RP, sess, 'approval', { challengeId: b.challengeId, response }, now)
    const evidence = { credentialId: v.credential.id, challenge: v.challenge, authenticatorData: response.response.authenticatorData, clientDataJSON: response.response.clientDataJSON, signature: response.response.signature }
    const err = await Promise.resolve().then(() => signApproval(db, r.personId, a.id, { personId: r.personId, role: 'owner', credentialId: v.credential.id, evidence, sessionHash: sess.sessionHash }, sha256hex(document), now)).catch((e) => e as Error)
    expect(err).toMatchObject({ status: 409, code: 'passkey_cooling_off' })
    const words = (err as Error).message
    expect(words).toContain(whenIn(T0 + 1000, 'America/New_York'))
    expect(words).not.toMatch(/ IST\b/)
    expect(words).not.toContain('0 hours')
    expect(words).toContain('waits 6 seconds')
  })
})
