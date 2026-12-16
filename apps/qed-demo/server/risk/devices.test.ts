/**
 * Device records bound to the passkey, the new-device notice and the place rule (R17 RISK lane, RR-7.2). What a browser can do, and nothing it cannot.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeKit, T0 } from '../testkit.ts'
import { bindingOf, deviceOfSession, uaHash, isNewDevice, observeSession, placeChanged, pruneDevices } from './devices.ts'
import { devicesView, sessionLimits } from './routes.ts'

const H = 3_600_000
type Kit = ReturnType<typeof makeKit>
const session = (k: Kit, id: string, at: number, o: { cred?: string | null; ua?: string } = {}): string => {
  k.db.run('INSERT INTO sessions (id_hash, user_id, created_at, last_seen_at, expires_at, csrf, ua, credential_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, k.userId, at, at, at + 86_400_000, 'c', o.ua ?? 'UA-1', o.cred ?? null)
  return id
}

describe('device records', () => {
  it('the first device is the baseline: it is recorded, never "new", and nobody is told', () => {
    const k = makeKit(); session(k, 's1', T0, { cred: 'cred-A' })
    const o = observeSession(k.db, 's1', T0)!
    expect(o.isNew).toBe(false)
    expect(o.device).toMatchObject({ binding: 'cred:cred-A', credential_id: 'cred-A', had_others: 0 })
    expect(k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM notices WHERE kind = 'new-device'`)!.n).toBe(0)
    expect(isNewDevice(o.device, T0 + H)).toBe(false)
  })
  it('a second device is new for 72 hours: a notice in QED, and the rule that a payment from it needs a passkey', () => {
    const k = makeKit(); session(k, 's1', T0 - 30 * 24 * H, { cred: 'cred-A' }); observeSession(k.db, 's1', T0 - 30 * 24 * H)
    session(k, 's2', T0, { cred: 'cred-B' })
    const o = observeSession(k.db, 's2', T0)!
    expect(o.isNew).toBe(true)
    expect(isNewDevice(o.device, T0 + 71 * H)).toBe(true)
    expect(isNewDevice(o.device, T0 + 72 * H)).toBe(false)
    const n = k.db.all<{ title: string; body: string }>(`SELECT title, body FROM notices WHERE kind = 'new-device'`)
    expect(n).toHaveLength(1)
    expect(n[0]!.body).toMatch(/passkey/)
    expect(JSON.stringify(n)).not.toMatch(/suspic|case|fraud/i)
  })
  it('is idempotent: the same passkey is the same device, and a second look does not tell again', () => {
    const k = makeKit(); session(k, 's1', T0 - 9 * 24 * H, { cred: 'cred-A' }); observeSession(k.db, 's1', T0 - 9 * 24 * H)
    session(k, 's2', T0, { cred: 'cred-B' }); observeSession(k.db, 's2', T0); observeSession(k.db, 's2', T0 + H)
    session(k, 's3', T0 + 2 * H, { cred: 'cred-B' }); observeSession(k.db, 's3', T0 + 2 * H)
    expect(k.db.get<{ n: number }>('SELECT COUNT(*) n FROM risk_devices')!.n).toBe(2)
    expect(k.db.get<{ n: number }>(`SELECT COUNT(*) n FROM notices WHERE kind = 'new-device'`)!.n).toBe(1)
  })
  it('a session without a passkey is bound to a hash of the browser\'s user-agent, and the string itself is never kept', () => {
    const k = makeKit(); session(k, 's1', T0, { ua: 'Mozilla/5.0 (Secret Phone)' })
    const d = observeSession(k.db, 's1', T0)!.device
    expect(d.binding).toMatch(/^ua:[0-9a-f]{64}$/)
    expect(JSON.stringify(d)).not.toContain('Secret Phone')
    expect(bindingOf({ credential_id: null, ua: 'Mozilla/5.0 (Secret Phone)' })).toBe(d.binding)
  })
  it('an unknown session records nothing and invents nothing', () => {
    const k = makeKit()
    expect(observeSession(k.db, 'nope', T0)).toBeNull()
    expect(deviceOfSession(k.db, 'nope')).toBeNull()
    expect(deviceOfSession(k.db, null)).toBeNull()
  })
  it('a place the browser reports that none of the other devices has reported: changed; no report at all: not changed', () => {
    const k = makeKit()
    session(k, 's1', T0 - 5 * 24 * H, { cred: 'cred-A' }); observeSession(k.db, 's1', T0 - 5 * 24 * H, 'Asia/Kolkata')
    session(k, 's2', T0, { cred: 'cred-B' }); const d = observeSession(k.db, 's2', T0, 'Europe/Berlin')!.device
    expect(placeChanged(k.db, d, T0 + H)).toBe(true)
    session(k, 's3', T0, { cred: 'cred-C' }); const same = observeSession(k.db, 's3', T0, 'Asia/Kolkata')!.device
    expect(placeChanged(k.db, same, T0 + H)).toBe(false)
    session(k, 's4', T0, { cred: 'cred-D' }); const silent = observeSession(k.db, 's4', T0)!.device
    expect(placeChanged(k.db, silent, T0 + H)).toBe(false)
  })
  it('the person sees their devices and the session limits in plain words, and the words say what only a native app could do', () => {
    const k = makeKit(); session(k, 's1', T0, { cred: 'cred-A' }); observeSession(k.db, 's1', T0)
    const v = devicesView(k.db, k.userId, T0)
    expect(v.devices).toHaveLength(1)
    expect(v.limits).toEqual({ idleMs: 3_600_000, absoluteMs: 86_400_000, failedLoginsBeforeLock: 5, lockMs: 900_000 })
    expect(v.words).toMatch(/remote-control app/)
    expect(v.words).toMatch(/SIM/)
    expect(sessionLimits().failedLoginsBeforeLock).toBe(5)
  })
})

describe('the hook at sign-in', () => {
  it('a session opened with a password and one opened with a passkey each record their device, in the code that opens them', () => {
    for (const f of ['auth.ts', 'passkeys.ts']) expect(readFileSync(join(import.meta.dirname, '..', f), 'utf8'), f).toMatch(/observeSession\(db, sha256hex\(token\), now\)/)
  })
})

describe('retention of a device record', () => {
  it('pruning never makes an attacker\'s browser the "first device": the person\'s first-seen is kept, without the user-agent hash', () => {
    const k = makeKit()
    session(k, 's1', T0, { ua: 'UA-A' }); observeSession(k.db, 's1', T0)
    const later = T0 + 10 * 24 * H
    session(k, 's2', later, { ua: 'UA-ATTACKER' })
    const seen = observeSession(k.db, 's2', later)! // observeSession prunes the 10-day-old record first
    expect(seen.isNew).toBe(true)
    expect(k.db.all<{ ua_hash: string }>('SELECT ua_hash FROM risk_devices').map((r) => r.ua_hash)).not.toContain(uaHash('UA-A'))
  })
  it('a record bound only to a user-agent hash is deleted 72 hours after it was last seen; one bound to a passkey stays with the passkey', () => {
    const k = makeKit()
    session(k, 's1', T0, { ua: 'UA-A' }); observeSession(k.db, 's1', T0)
    session(k, 's2', T0 - 1, { cred: 'cred-P' }); observeSession(k.db, 's2', T0) // the passkey device was seen first
    expect(pruneDevices(k.db, T0 + 72 * H)).toBe(0)
    expect(pruneDevices(k.db, T0 + 72 * H + 1)).toBe(1)
    // the passkey-bound record is the person's first, so it is the baseline that stays; the user-agent one is gone (the test above covers a first device that is itself pruned)
    expect(k.db.all<{ binding: string }>('SELECT binding FROM risk_devices')).toEqual([{ binding: 'cred:cred-P' }])
  })
})
