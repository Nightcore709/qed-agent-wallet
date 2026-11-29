/**
 * R15 FIN-B independent review (28 Nov 2026), items 4 and 5, the server's part: the time-lock asymmetry of the household's
 * protections and of passkey removal (strengthening at once, weakening after the full delay, cancellable, never undoing a
 * later strengthening, the clock edges), and the three Medium recovery findings the R14 mandate names (SECURITY.md 8j (a),
 * (c), (d)). A same-model-family reviewer's tests, not the author's; a failing test is a finding and is left failing.
 * The chain's part of items 4 and 5 is chain/accounts/test/R15Review.t.sol.
 *
 * In process, on an in-memory database, with a fake time passed to every call.
 *
 *   npx vitest run server/timelock-recovery.r15-review.test.ts --maxWorkers=1
 *
 * QED_R15_SEED=1 applies a pending loosening one millisecond early (a seeded fault) to show the edge check can fail.
 */
import { describe, expect, it } from 'vitest'
import { sessionFor } from './auth.ts'
import { type Db, openDb } from './core.ts'
import { configureDelivery } from './delivery.ts'
import { DEFAULT_OPENING, getProfile, openHousehold } from './household.ts'
import { changeProfile } from './loosening.ts'
import {
  acceptContact, applyDueChanges, beginAddPasskey, beginLogin, beginSignup, cancelScheduledChange, cancelScheduledChangeWithCode, COOL_OFF_MS,
  finishAddPasskey, finishLogin, finishSignup, nominateContact, PROTECTION_DELAY_MS, type RelyingParty, regenerateRecoveryCodesWithCode, removeContact,
  removePasskeyWithCode, removePassword, scheduleRemovePasskey, signUpWithPassword, suspendPasskeyWithCode,
} from './passkeys.ts'
import { addAddress, confirmAddressByLink, removeAddress } from './recovery.ts'
import { seedRegistry } from './registry.ts'
import { SoftAuthenticator } from './softauthn.ts'

configureDelivery({ delivery: 'outbox', linkOrigin: 'http://localhost:5175' })
const SEED = process.env.QED_R15_SEED === '1'
const RP: RelyingParty = { id: 'localhost', name: 'QED', origins: ['http://localhost:5175'] }
const META = { ip: '127.0.0.1', ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) test' }
const T0 = Date.UTC(2026, 10, 28, 6, 0)
const D = PROTECTION_DELAY_MS

let ip = 0
async function person(db: Db, handle: string, now = T0) {
  const auth = new SoftAuthenticator({ origin: RP.origins[0]! })
  const b = await beginSignup(db, RP, { handle, displayName: handle }, `10.91.0.${++ip}`, now)
  const r = await finishSignup(db, RP, { challengeId: b.challengeId, response: auth.create(b.options as never) }, META, now)
  return { auth, id: r.personId, codes: r.recoveryCodes }
}
/** A session opened now with this passkey (a passkey sign-in is a fresh confirmation by it for five minutes). */
async function signedIn(db: Db, auth: SoftAuthenticator, now: number) {
  const b = await beginLogin(db, RP, now)
  const n = await finishLogin(db, RP, { challengeId: b.challengeId, response: auth.get(b.options as never) }, META, now)
  return (at = now) => sessionFor(db, n.token, at)!
}
async function secondPasskey(db: Db, withAuth: SoftAuthenticator, now: number) {
  const s = (await signedIn(db, withAuth, now))()
  const auth = new SoftAuthenticator({ origin: RP.origins[0]! })
  const b = await beginAddPasskey(db, RP, s, now)
  const cred = await finishAddPasskey(db, RP, s, { challengeId: b.challengeId, response: auth.create(b.options as never) }, META.ua, now)
  return { auth, id: cred.id }
}
const pending = (db: Db, id: string) => db.all<{ id: string; kind: string }>('SELECT id, kind FROM scheduled_changes WHERE person_id = ? AND cancelled_at IS NULL AND applied_at IS NULL ORDER BY requested_at', id)
const unused = (db: Db, id: string) => db.get<{ n: number }>('SELECT COUNT(*) n FROM recovery_codes WHERE person_id = ? AND used_at IS NULL AND replaced_at IS NULL', id)!.n
const apply = (db: Db, at: number) => applyDueChanges(db, SEED ? at + 1 : at)

async function household(db: Db) {
  seedRegistry(db, { presentation: true })
  const asha = await person(db, 'asha')
  openHousehold(db, asha.id, DEFAULT_OPENING, {}, T0)
  return asha
}
const by = (db: Db, s: ReturnType<typeof sessionFor>, personId: string) => ({ personId, workspaceId: personId, fresh: !!s?.stepUpFresh })

describe('R15 review, item 4: strengthening at once, weakening after the full delay', () => {
  it('TL1: a lower floor waits exactly the protection delay: not one millisecond before, and at the instant it is due', async () => {
    const db = openDb(':memory:'); const asha = await household(db)
    const line = getProfile(db, asha.id).line
    const s = (await signedIn(db, asha.auth, T0))()
    const r = changeProfile(db, by(db, s, asha.id), { line: line - 100_000 }, T0)
    expect([r.waiting?.effectiveAt, getProfile(db, asha.id).line]).toEqual([T0 + D, line])
    apply(db, T0 + D - 1)
    expect(getProfile(db, asha.id).line).toBe(line)
    applyDueChanges(db, T0 + D)
    expect(getProfile(db, asha.id).line).toBe(line - 100_000)
  })

  it('TL2: a strengthening made while a weakening waits is not undone when the weakening falls due', async () => {
    const db = openDb(':memory:'); const asha = await household(db)
    const p0 = getProfile(db, asha.id)
    const s = (await signedIn(db, asha.auth, T0))()
    changeProfile(db, by(db, s, asha.id), { line: p0.line - 100_000, lateDays: Math.max(0, p0.lateDays - 1) }, T0)
    // an hour later, from a session that is no longer fresh, the floor is raised above where it was (a tightening needs no confirmation)
    const later = changeProfile(db, { personId: asha.id, workspaceId: asha.id, fresh: false }, { line: p0.line + 200_000 }, T0 + 3600_000)
    expect([later.deferred, getProfile(db, asha.id).line]).toEqual([false, p0.line + 200_000])
    applyDueChanges(db, T0 + D + 3600_000)
    const p1 = getProfile(db, asha.id)
    // the raised floor stands; the other part of the waiting change (lateDays) still applies as asked, at its own time
    expect(p1.line).toBe(p0.line + 200_000)
    expect(p1.lateDays).toBe(Math.max(0, p0.lateDays - 1))
  })

  it('TL3: a waiting weakening cancelled by a passkey never applies; a weakening asked without a fresh confirmation is refused', async () => {
    const db = openDb(':memory:'); const asha = await household(db)
    const line = getProfile(db, asha.id).line
    expect(() => changeProfile(db, { personId: asha.id, workspaceId: asha.id, fresh: false }, { line: line - 1 }, T0)).toThrow(/Confirm with your passkey/)
    const s = (await signedIn(db, asha.auth, T0))()
    const r = changeProfile(db, by(db, s, asha.id), { line: line - 100_000 }, T0)
    cancelScheduledChange(db, (await signedIn(db, asha.auth, T0 + 60_000))(), r.waiting!.id, T0 + 60_000)
    applyDueChanges(db, T0 + 10 * D)
    expect(getProfile(db, asha.id).line).toBe(line)
  })

  it('TL4: removing another passkey waits the delay to the millisecond; a passkey in its cool-off cannot ask for it', async () => {
    const db = openDb(':memory:'); const asha = await household(db)
    const phone = await secondPasskey(db, asha.auth, T0)
    // the phone, in its first 24 hours, cannot ask to remove the laptop
    const ps = (await signedIn(db, phone.auth, T0 + 1000))()
    expect(() => scheduleRemovePasskey(db, ps, asha.auth.id, T0 + 1000)).toThrow(/cannot remove another passkey/)
    // after its cool-off the laptop asks to remove the phone without a code: scheduled, applied at exactly the delay
    const at = T0 + COOL_OFF_MS + 1
    const r = scheduleRemovePasskey(db, (await signedIn(db, asha.auth, at))(), phone.id, at)
    expect(r.effectiveAt).toBe(at + D)
    apply(db, at + D - 1)
    expect(db.get<{ r: number | null }>('SELECT removed_at r FROM webauthn_credentials WHERE id = ?', phone.id)!.r).toBeNull()
    applyDueChanges(db, at + D)
    expect(db.get<{ r: number | null }>('SELECT removed_at r FROM webauthn_credentials WHERE id = ?', phone.id)!.r).toBe(at + D)
  })
})

describe('R15 review, item 5: recovery alternatives under a stolen passkey (SECURITY.md 8j)', () => {
  /** An account with a password, a first passkey and its codes, an accepted contact and a confirmed address, all made at T0. */
  async function fullAccount(db: Db) {
    const made = await signUpWithPassword(db, { handle: 'meera', password: 'a long enough pass phrase', displayName: 'Meera' }, { ip: '10.92.0.1', ua: META.ua }, T0)
    const typed = sessionFor(db, made.session.token, T0)!
    const owner = new SoftAuthenticator({ origin: RP.origins[0]! })
    const b = await beginAddPasskey(db, RP, typed, T0)
    const cred = await finishAddPasskey(db, RP, typed, { challengeId: b.challengeId, response: owner.create(b.options as never) }, META.ua, T0)
    const ravi = await person(db, 'meera-ravi')
    const { linkId } = nominateContact(db, (await signedIn(db, owner, T0))(), 'meera-ravi', T0)
    acceptContact(db, (await signedIn(db, ravi.auth, T0))(), linkId, T0)
    const os = (await signedIn(db, owner, T0))()
    const { id: emailId } = addAddress(db, os, 'email', 'meera@example.test', T0)
    const token = /\/verify-email#token=([A-Za-z0-9_-]+)/.exec(db.get<{ body: string }>('SELECT body FROM outbound_messages WHERE to_address = ? ORDER BY rowid DESC LIMIT 1', 'meera@example.test')!.body)![1]!
    confirmAddressByLink(db, token, META.ip, T0 + 1)
    // the thief's copy: a passkey of the owner's (a synced one, or a second device) that is past its cool-off
    const thief = await secondPasskey(db, owner, T0)
    return { id: made.personId, owner, codes: cred.recoveryCodes!, linkId, emailId, thief, ravi }
  }
  const T = T0 + D + COOL_OFF_MS + 60_000 // the contact is active, the thief's passkey settled

  it('8j (c), mitigated in release 12: one stolen passkey cannot remove several ways back in at once; each waits and a saved code cancels it', async () => {
    const db = openDb(':memory:'); seedRegistry(db, { presentation: true })
    const m = await fullAccount(db)
    const ts = (await signedIn(db, m.thief.auth, T))()
    const asked = [removeContact(db, ts, m.linkId, T), removePassword(db, ts, META.ip, T), removeAddress(db, ts, m.emailId, T)]
    expect(asked.map((r) => 'scheduled' in r && r.scheduled)).toEqual([true, true, true])
    applyDueChanges(db, T + D - 1)
    // nothing has gone: the contact, the password and the address are all still there
    expect(db.get<{ r: number | null }>('SELECT removed_at r FROM recovery_contacts WHERE id = ?', m.linkId)!.r).toBeNull()
    expect(db.get<{ h: string }>('SELECT pw_hash h FROM users WHERE id = ?', m.id)!.h.startsWith('scrypt$')).toBe(true)
    expect(db.get<{ r: number | null }>('SELECT removed_at r FROM contact_points WHERE id = ?', m.emailId)!.r).toBeNull()
    // the owner, from a password session, with one saved code, cancels each
    const os = (await signedIn(db, m.owner, T + 60_000))()
    for (const c of pending(db, m.id)) await cancelScheduledChangeWithCode(db, os, c.id, m.codes[0], T + 60_000)
    applyDueChanges(db, T + 10 * D)
    expect(db.get<{ r: number | null }>('SELECT removed_at r FROM recovery_contacts WHERE id = ?', m.linkId)!.r).toBeNull()
    expect(db.get<{ r: number | null }>('SELECT removed_at r FROM contact_points WHERE id = ?', m.emailId)!.r).toBeNull()
  })

  it('H2 holds: a stolen passkey without a saved code suspends no passkey of the owner\'s, makes no codes and removes none at once', async () => {
    const db = openDb(':memory:'); seedRegistry(db, { presentation: true })
    const m = await fullAccount(db)
    const ts = (await signedIn(db, m.thief.auth, T))()
    await expect(suspendPasskeyWithCode(db, ts, m.owner.id, undefined, T)).rejects.toMatchObject({ code: 'code_needed' })
    await expect(regenerateRecoveryCodesWithCode(db, ts, undefined, T)).rejects.toMatchObject({ code: 'code_needed' })
    const r = await removePasskeyWithCode(db, ts, m.owner.id, undefined, T)
    expect(r.removed).toBeUndefined()
    expect(db.get<{ s: number | null; r: number | null }>('SELECT suspended_at s, removed_at r FROM webauthn_credentials WHERE id = ?', m.owner.id)).toEqual({ s: null, r: null })
    expect(unused(db, m.id)).toBe(10)
  })

  // Restated 28 Nov after D-214 (contact-backed removal not built in R15): 8j (d) is a documented limit, so this is a PIN of
  // it. It fails if the rule changes without its words, or the words without the rule. The owner's question of whether to
  // change the rule is Q-110 (docs/research/qed-qa-reliability/20261128-r15-d212-design-review.md).
  it('8j (d), pinned: the documented limit and what Security says in that state and the states beside it', async () => {
    const { suspendWords, EVICTION_LIMIT_WORDS } = await import('../src/screens/Security.tsx')
    const usableOf = (db: Db, id: string) => db.get<{ n: number }>('SELECT COUNT(*) n FROM webauthn_credentials WHERE person_id = ? AND removed_at IS NULL AND suspended_at IS NULL', id)!.n
    // the words the screen shows where passkeys are managed, for each state
    expect(EVICTION_LIMIT_WORDS).toMatch(/unused saved code suspends a passkey at once/i)
    expect(EVICTION_LIMIT_WORDS).toMatch(/passkey you remove can cancel its own removal/i)
    expect(EVICTION_LIMIT_WORDS).toMatch(/any of your passkeys can cancel a recovery/i)

    // state A: unused codes, two usable passkeys. Suspension at once spends one code.
    {
      const db = openDb(':memory:'); seedRegistry(db, { presentation: true })
      const m = await fullAccount(db)
      expect(suspendWords(unused(db, m.id), usableOf(db, m.id))).toMatch(/suspended at once with one of your saved codes\.$/)
      await suspendPasskeyWithCode(db, (await signedIn(db, m.owner, T))(), m.thief.id, m.codes[0], T)
      expect([db.get<{ s: number | null }>('SELECT suspended_at s FROM webauthn_credentials WHERE id = ?', m.thief.id)!.s, unused(db, m.id)]).toEqual([T, 9])
    }

    // state B: no unused code, two usable passkeys. The removed passkey cancels its own removal; nobody can make codes;
    // any passkey cancels a recovery (started here while a code was still unused, then every code used).
    {
      const db = openDb(':memory:'); seedRegistry(db, { presentation: true })
      const m = await fullAccount(db)
      const { issueContactCode, startRecovery, cancelRecovery } = await import('./passkeys.ts')
      const rs = (await signedIn(db, m.ravi.auth, T))()
      const cc = issueContactCode(db, rs, m.linkId, T)
      const rec = await startRecovery(db, { handle: 'meera', code: m.codes[0], contactCode: cc.code }, '10.93.0.1', T)
      db.run('UPDATE recovery_codes SET used_at = ? WHERE person_id = ? AND used_at IS NULL', T + 1, m.id) // every code used (harness write, labelled)
      expect([unused(db, m.id), usableOf(db, m.id)]).toEqual([0, 2])
      expect(suspendWords(0, 2)).toMatch(/none can be suspended at once, a passkey you remove can cancel its own removal, and new codes cannot be made at once: a stolen passkey cannot be put out/)
      const os = (await signedIn(db, m.owner, T + 1000))()
      await expect(suspendPasskeyWithCode(db, os, m.thief.id, undefined, T + 1000)).rejects.toMatchObject({ code: 'code_needed' })
      await expect(regenerateRecoveryCodesWithCode(db, os, undefined, T + 1000)).rejects.toMatchObject({ code: 'codes_none' })
      const removal = await removePasskeyWithCode(db, os, m.thief.id, undefined, T + 1000)
      const ts = (await signedIn(db, m.thief.auth, T + 2000))()
      cancelScheduledChange(db, ts, removal.changeId!, T + 2000) // the passkey being removed cancels its own removal
      cancelRecovery(db, ts, rec.requestId, T + 2000) // and any passkey cancels a recovery
      applyDueChanges(db, T + 2 * D)
      expect(db.get<{ s: number | null; r: number | null }>('SELECT suspended_at s, removed_at r FROM webauthn_credentials WHERE id = ?', m.thief.id)).toEqual({ s: null, r: null })
      expect(db.get<{ c: number | null }>('SELECT cancelled_at c FROM recovery_requests WHERE id = ?', rec.requestId)!.c).toBe(T + 2000)
    }

    // state C: no unused code, one usable passkey. Codes can be made now, and the screen says so.
    {
      const db = openDb(':memory:'); seedRegistry(db, { presentation: true })
      const asha = await person(db, 'asha-c')
      db.run('UPDATE recovery_codes SET used_at = ? WHERE person_id = ?', T0 + 1, asha.id) // every code used (harness write, labelled)
      expect(suspendWords(0, usableOf(db, asha.id))).toMatch(/make new ones under Recovery now, which is possible while only one passkey can sign for you/)
      const fresh = await regenerateRecoveryCodesWithCode(db, (await signedIn(db, asha.auth, T))(), undefined, T)
      expect(fresh).toHaveLength(10)
    }

    // state C, the second passkey (D-224, merged at 0b762eee): no unused code and one usable passkey, and the person adds a
    // second device instead of making codes first. That device brings a fresh set, because the confirming passkey could have
    // made them at that instant; after it, state B's rule holds (two usable passkeys and, once these are used, nobody can).
    {
      const db = openDb(':memory:'); seedRegistry(db, { presentation: true })
      const asha = await person(db, 'asha-c2')
      db.run('UPDATE recovery_codes SET used_at = ? WHERE person_id = ?', T0 + 1, asha.id) // every code used (harness write, labelled)
      expect([unused(db, asha.id), usableOf(db, asha.id)]).toEqual([0, 1])
      const s = (await signedIn(db, asha.auth, T))()
      const auth = new SoftAuthenticator({ origin: RP.origins[0]! })
      const b = await beginAddPasskey(db, RP, s, T)
      const made = await finishAddPasskey(db, RP, s, { challengeId: b.challengeId, response: auth.create(b.options as never) }, META.ua, T) as { id: string; recoveryCodes?: string[] }
      expect(made.recoveryCodes).toHaveLength(10)
      expect([unused(db, asha.id), usableOf(db, asha.id)]).toEqual([10, 2])
      // the codes it made are real: one of them suspends the new device at once from the first (state A again)
      await suspendPasskeyWithCode(db, (await signedIn(db, asha.auth, T + 1000))(), made.id, made.recoveryCodes![0]!, T + 1000).catch((e: unknown) => { throw new Error(`a code made with the second device did not suspend it: ${String(e)}`) })
      expect(unused(db, asha.id)).toBe(9)
    }
  }, 120_000)
})
