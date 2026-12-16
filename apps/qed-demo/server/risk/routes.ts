/**
 * The household-facing handlers of the RISK lane (R17), for server/api.ts to mount one line each. They are the only things a household can reach of this lane, and
 * they never name a case, a rule, a threshold or a hold's reason (NO TIPPING OFF; server/cases/no-tipping-off.test.ts walks them).
 *
 *   POST /api/stop/not-me          reportNotMe       part 'stop' (it only reduces what can move)
 *   GET  /api/security/devices     devicesView       part 'security'
 *   GET  /api/data/consents        consentsView      part 'data'
 *   POST /api/data/consents        consentsAct       part 'data'  ({ purpose, accept: true, shownVersion } gives; { purpose, withdraw: true } withdraws)
 */
import { AppError, type Db } from '../core.ts'
import type { DeviceRow } from './devices.ts'
import { consentState, giveConsent, withdrawConsent } from './consent.ts'
import { ABSOLUTE_MS, IDLE_MS } from '../auth.ts'

/** What the session ends do, restated so a reader finds them with the device rules (server/auth.ts: five wrong passwords lock the account for fifteen minutes). */
export const sessionLimits = (): { idleMs: number; absoluteMs: number; failedLoginsBeforeLock: number; lockMs: number } => ({ idleMs: IDLE_MS, absoluteMs: ABSOLUTE_MS, failedLoginsBeforeLock: 5, lockMs: 15 * 60_000 })

export function devicesView(db: Db, personId: string, now: number): { devices: { id: string; firstSeen: number; lastSeen: number; boundToPasskey: boolean; newInLast3Days: boolean }[]; limits: ReturnType<typeof sessionLimits>; words: string } {
  const rows = db.all<DeviceRow>('SELECT * FROM risk_devices WHERE person_id = ? ORDER BY first_seen_at DESC', personId)
  return {
    devices: rows.map((d) => ({ id: d.id, firstSeen: d.first_seen_at, lastSeen: d.last_seen_at, boundToPasskey: d.credential_id !== null, newInLast3Days: d.had_others === 1 && now - d.first_seen_at < 72 * 3_600_000 })),
    limits: sessionLimits(),
    words: 'A payment from a device first used in the last 3 days must be approved with your passkey. A browser cannot tell whether a remote-control app is running or bind QED to your phone\'s SIM; a phone app could.',
  }
}

export const consentsView = (db: Db, personId: string): { consents: ReturnType<typeof consentState> } => ({ consents: consentState(db, personId) })

export function consentsAct(db: Db, personId: string, body: Record<string, unknown>, now: number): { consents: ReturnType<typeof consentState> } {
  const purpose = typeof body.purpose === 'string' ? body.purpose : ''
  if (body.withdraw === true) withdrawConsent(db, personId, purpose, now)
  else if (body.accept === true) giveConsent(db, personId, { purpose, accept: true, shownVersion: typeof body.shownVersion === 'string' ? body.shownVersion : '' }, now)
  else throw new AppError(400, 'invalid', 'Say whether you accept or withdraw.')
  return consentsView(db, personId)
}
