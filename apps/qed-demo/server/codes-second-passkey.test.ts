/**
 * When saved codes are made (R15). The FIRST usable device makes them (finishSignup; finishAddPasskey with no usable passkey,
 * not a reset's sign-in-only one). D-224: the SECOND usable device makes a fresh set too, but only when the account has no
 * unused code and the passkey that confirmed it could have made them itself at that instant; otherwise none. Once an account
 * has two usable passkeys and no unused code, nobody can make codes at once (regenerateRecoveryCodes 'codes_none').
 *
 *   npx vitest run server/codes-second-passkey.test.ts --maxWorkers=1
 */
import { describe, expect, it } from 'vitest'
import { sessionFor } from './auth.ts'
import { type Db, openDb } from './core.ts'
import { beginAddPasskey, beginLogin, beginSignup, finishAddPasskey, finishLogin, finishSignup, type RelyingParty, regenerateRecoveryCodes } from './passkeys.ts'
import { seedRegistry } from './registry.ts'
import { SoftAuthenticator } from './softauthn.ts'

const RP: RelyingParty = { id: 'localhost', name: 'QED', origins: ['http://localhost:5175'] }
const META = { ip: '127.0.0.1', ua: 'Mozilla/5.0 test' }
const T0 = Date.UTC(2026, 10, 28, 6, 0)
const codes = (db: Db, id: string) => db.get<{ n: number }>('SELECT COUNT(*) n FROM recovery_codes WHERE person_id = ? AND used_at IS NULL AND replaced_at IS NULL', id)!.n
async function signedIn(db: Db, auth: SoftAuthenticator, now: number) {
  const b = await beginLogin(db, RP, now)
  const n = await finishLogin(db, RP, { challengeId: b.challengeId, response: auth.get(b.options as never) }, META, now)
  return sessionFor(db, n.token, now)!
}

const first = async (db: Db, handle: string, now = T0) => {
  const auth = new SoftAuthenticator({ origin: RP.origins[0]! })
  const b = await beginSignup(db, RP, { handle, displayName: handle }, '10.94.0.1', now)
  const r = await finishSignup(db, RP, { challengeId: b.challengeId, response: auth.create(b.options as never) }, META, now)
  return { auth, id: r.personId, codes: r.recoveryCodes }
}
const add = async (db: Db, by: SoftAuthenticator, now: number) => {
  const s = await signedIn(db, by, now)
  const auth = new SoftAuthenticator({ origin: RP.origins[0]! })
  const a = await beginAddPasskey(db, RP, s, now)
  return { auth, s, made: await finishAddPasskey(db, RP, s, { challengeId: a.challengeId, response: auth.create(a.options as never) }, META.ua, now) }
}
const notices = (db: Db, id: string, kind: string) => db.all('SELECT 1 FROM notices WHERE user_id = ? AND subject = ?', id, kind).length

describe('when saved codes are made', () => {
  it('the first device makes ten; a second passkey added while unused codes remain makes none (nobody\'s codes are replaced)', async () => {
    const db = openDb(':memory:'); seedRegistry(db, { presentation: true })
    const o = await first(db, 'question-four')
    expect([o.codes.length, codes(db, o.id)]).toEqual([10, 10])
    const { made } = await add(db, o.auth, T0 + 1000)
    expect(made.recoveryCodes).toBeUndefined()
    expect(codes(db, o.id)).toBe(10)
  })

  it('D-224: a second passkey added to an account with no unused code makes a fresh set, shown once to that session, told on every channel', async () => {
    const db = openDb(':memory:'); seedRegistry(db, { presentation: true })
    const o = await first(db, 'second-device')
    db.run('UPDATE recovery_codes SET used_at = ? WHERE person_id = ?', T0 + 500, o.id) // every code used
    const { made, s } = await add(db, o.auth, T0 + 1000)
    expect(made.recoveryCodes?.length).toBe(10)
    expect(codes(db, o.id)).toBe(10)
    expect(db.get<{ d: string }>(`SELECT detail_json d FROM security_events WHERE person_id = ? AND kind = 'recovery-codes-made' ORDER BY ts DESC LIMIT 1`, o.id)!.d).toMatch(/second-device/)
    expect(notices(db, o.id, 'recovery-codes-made')).toBe(1)
    // after that the old rule holds: two usable passkeys, the codes unused now, so new ones need one of them
    expect(() => regenerateRecoveryCodes(db, s, T0 + 2000)).toThrow(/saved recovery codes/)
  })

  it('D-224 does not make codes for a third passkey; with two passkeys and none unused nobody can', async () => {
    const db = openDb(':memory:'); seedRegistry(db, { presentation: true })
    const o = await first(db, 'third-device')
    const two = await add(db, o.auth, T0 + 1000) // codes remain: none made
    db.run('UPDATE recovery_codes SET used_at = ? WHERE person_id = ?', T0 + 1500, o.id)
    const three = await add(db, o.auth, T0 + 2000) // two usable already: not the second device
    expect(three.made.recoveryCodes).toBeUndefined()
    expect(() => regenerateRecoveryCodes(db, three.s, T0 + 3000)).toThrow(/no unused saved codes and more than one usable passkey/)
    void two
  })
})
