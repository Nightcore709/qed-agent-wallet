/**
 * Device records (R17 RISK lane, RR-7.2). What a BROWSER app can do about device binding and account takeover, and nothing more:
 *
 *   - A device record, bound to the passkey that opened the session (`cred:<credential id>`), or, for a session opened without a passkey, to a hash of the
 *     browser's user-agent (`ua:<sha256>`). Only the hash is kept. A person's FIRST device is the baseline and is never "new".
 *   - A new-device notice in QED, on the person's first session from a device they have not used before.
 *   - A new device is a TAKEOVER SIGNAL: for 72 hours it counts with the other signals (the rule 'signals-together', server/risk/rules.ts; round 2 dropped the step-up, since every owner payment already needs a passkey).
 *   - The session time-out: one hour idle and 24 hours in all (server/auth.ts IDLE_MS, ABSOLUTE_MS, NIST SP 800-63B-4), restated by `sessionLimits` in server/risk/routes.ts.
 *   - The failed-login cap exists: five wrong passwords lock the account for fifteen minutes (server/auth.ts).
 *
 * What only a NATIVE app could do, in plain words (research row IN-097, RBI Cyber Resilience Directions of 5 Nov 2026, read on 10 Dec 2026 by the
 * compliance lane; "needs legal review", LQ-30): a browser cannot bind the app to the phone's SIM, cannot tell whether a remote-access app (a screen-sharing
 * or remote-control tool) is running and block payments while it is, cannot attest the integrity of the app that is running, and cannot read the phone's own
 * device identifier. QED's rule on a browser is therefore: a payment from a device first seen in the last 72 hours needs a passkey, whatever the amount.
 */
import { createHash } from 'node:crypto'
import { type Db, emit, j, newId, parse } from '../core.ts'
import { RISK_WINDOWS } from './table.ts'

export interface DeviceRow { id: string; person_id: string; binding: string; credential_id: string | null; ua_hash: string; first_seen_at: number; last_seen_at: number; had_others: number; tz_json: string; notified_at: number | null }

const sha = (s: string): string => createHash('sha256').update(s).digest('hex')
export const uaHash = (ua: string | null | undefined): string => sha(`ua:${ua ?? ''}`)
export const bindingOf = (s: { credential_id: string | null; ua: string | null }): string => (s.credential_id ? `cred:${s.credential_id}` : `ua:${uaHash(s.ua)}`)


/**
 * THE DEVICE RECORD AS PERSONAL DATA (needs legal review: a device fingerprint can be personal data under GDPR and the DPDP Act; LQ-21). PURPOSE: to notice a sign-in from a device the
 * person has not used before and to ask for a passkey for the first 72 hours (account-takeover defence, RR-7.2). LEGAL BASIS: proposed as legitimate interest in security (GDPR Art 6(1)(f)) and
 * a reasonable security safeguard (DPDP s8(5)); not decided. RETENTION: a record bound to a passkey is kept while the passkey is (and goes with the person's erasure); a record bound only to a
 * hash of the user-agent is deleted 72 hours after it was last seen, which is as long as the rule that reads it needs (`pruneDevices`, run at each sign-in).
 */
export const UA_DEVICE_KEPT_MS = RISK_WINDOWS.newDeviceMs
export function pruneDevices(db: Db, now: number): number {
  // The person's FIRST device is the baseline: if its record were deleted with the rest, the next browser to sign in (an attacker's) would become the "first device" and never be new. So the earliest
  // record of a person is kept as a bare first-seen marker (no user-agent hash, no time zones, a binding no browser can match); the others are deleted.
  return db.tx(() => {
    const old = db.all<{ id: string; person_id: string; binding: string }>('SELECT id, person_id, binding FROM risk_devices WHERE credential_id IS NULL AND last_seen_at < ?', now - UA_DEVICE_KEPT_MS).filter((d) => !d.binding.startsWith('pruned:'))
    let n = 0
    for (const d of old) {
      const first = db.get<{ id: string }>('SELECT id FROM risk_devices WHERE person_id = ? ORDER BY first_seen_at, id LIMIT 1', d.person_id)?.id
      if (first === d.id) { db.run(`UPDATE risk_devices SET binding = 'pruned:' || id, ua_hash = '', tz_json = '[]' WHERE id = ?`, d.id); n++ }
      else n += db.run('DELETE FROM risk_devices WHERE id = ?', d.id).changes
    }
    return { changes: n }
  }).changes
}

export interface Observed { device: DeviceRow; isNew: boolean }

/**
 * Record the device a session was opened from (idempotent). Called when a session starts (the one-line hook for server/auth.ts and server/passkeys.ts)
 * and, as a net, before a payment is planned, so a session that started before the hook existed is still seen. `tz` is the time zone the BROWSER reported,
 * if it reported one; QED works out no place from an address. Returns null when the session is unknown (nothing is invented).
 */
export function observeSession(db: Db, sessionIdHash: string, now: number, tz?: string | null): Observed | null {
  const s = db.get<{ user_id: string; created_at: number; credential_id: string | null; ua: string | null }>('SELECT user_id, created_at, credential_id, ua FROM sessions WHERE id_hash = ?', sessionIdHash)
  if (!s) return null
  pruneDevices(db, now)
  return db.tx(() => {
    const binding = bindingOf(s)
    let row = db.get<DeviceRow>('SELECT * FROM risk_devices WHERE person_id = ? AND binding = ?', s.user_id, binding)
    let isNew = false
    if (!row) {
      const others = (db.get<{ n: number }>('SELECT COUNT(*) n FROM risk_devices WHERE person_id = ?', s.user_id)?.n ?? 0) > 0
      const id = newId('dev', now)
      db.run('INSERT INTO risk_devices (id, person_id, binding, credential_id, ua_hash, first_seen_at, last_seen_at, had_others, tz_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        id, s.user_id, binding, s.credential_id, uaHash(s.ua), s.created_at, now, others ? 1 : 0, j(tz ? [tz.slice(0, 64)] : []))
      row = db.get<DeviceRow>('SELECT * FROM risk_devices WHERE id = ?', id)!
      isNew = others
      if (others) {
        // In QED only, and in words that say nothing about why they matter beyond what the person can do about it (the same words for a phone and a laptop).
        const title = 'You signed in from a device QED has not seen before'
        if (db.run('INSERT INTO notices (id, user_id, ts, level, kind, title, body, subject, dedupe) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING', newId('ntc', now), s.user_id, now, 'warning', 'new-device', title, 'For its first 3 days, a payment from it must be approved with your passkey. If this was not you, end the other sessions under Security and recovery, and tell support.', id, `new-device:${id}`).changes > 0) emit(db, now, s.user_id, 'notice', { kind: 'new-device', level: 'warning', title })
        db.run('UPDATE risk_devices SET notified_at = ? WHERE id = ?', now, id)
        row = db.get<DeviceRow>('SELECT * FROM risk_devices WHERE id = ?', id)!
      }
    } else {
      const zones = parse<string[]>(row.tz_json, [])
      const next = tz && !zones.includes(tz.slice(0, 64)) ? [...zones, tz.slice(0, 64)].slice(-8) : zones
      db.run('UPDATE risk_devices SET last_seen_at = ?, tz_json = ? WHERE id = ?', Math.max(row.last_seen_at, now), j(next), row.id)
      row = db.get<DeviceRow>('SELECT * FROM risk_devices WHERE id = ?', row.id)!
    }
    return { device: row, isNew }
  })
}

/** The device of a session, read only (nothing written): null when the session or its record is not there. */
export function deviceOfSession(db: Db, sessionIdHash: string | null | undefined): DeviceRow | null {
  if (!sessionIdHash) return null
  const s = db.get<{ user_id: string; credential_id: string | null; ua: string | null }>('SELECT user_id, credential_id, ua FROM sessions WHERE id_hash = ?', sessionIdHash)
  return s ? db.get<DeviceRow>('SELECT * FROM risk_devices WHERE person_id = ? AND binding = ?', s.user_id, bindingOf(s)) ?? null : null
}

/** Whether a device counts as new at `now`: it was first seen in the last 72 hours and the person had another device before it. */
export const isNewDevice = (d: DeviceRow | null, now: number): boolean => !!d && d.had_others === 1 && now - d.first_seen_at < RISK_WINDOWS.newDeviceMs

/**
 * The browser reports a place (a time zone) it has not reported in the last 30 days, while the person's other devices have reported another: true. With no
 * report from this device, or none from any other, false: a browser that says nothing gives QED nothing to compare.
 */
export function placeChanged(db: Db, d: DeviceRow | null, now: number): boolean {
  if (!d) return false
  const mine = parse<string[]>(d.tz_json, [])
  if (!mine.length) return false
  const latest = mine[mine.length - 1]!
  const others = db.all<DeviceRow>('SELECT * FROM risk_devices WHERE person_id = ? AND id <> ? AND last_seen_at >= ?', d.person_id, d.id, now - RISK_WINDOWS.locationMs)
  const theirs = others.flatMap((o) => parse<string[]>(o.tz_json, []))
  return theirs.length > 0 && !theirs.includes(latest) && now - d.first_seen_at < RISK_WINDOWS.locationMs
}
