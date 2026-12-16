/**
 * What a person is told when Resume is refused (R17 G-RESUME, 14 Dec 2026). The owner paused QED and could not resume it:
 * the status sheet trusted a confirmation it had read minutes earlier and sent Resume without asking for the passkey, so the
 * server's "Confirm with your passkey to continue." came back with no prompt behind it, every time (src/app/App.tsx QedStatus,
 * fixed in src/ui/resume-qed.tsx). A passkey in its cool-off was told the time in India's zone and offered no way to use the
 * older passkey; a session after a recovery was sent to a passkey prompt its device could not answer.
 *
 * The decision stays requireSettled's (server/api.ts): a fresh confirmation by a passkey that can approve and is past its
 * cool-off. Nothing here allows anything. `resumeRefusal` takes the refusal requireSettled threw and says it for the person who
 * pressed Resume: that QED is still paused, why, until when in the household's own zone, and the way that works now. The way
 * travels in the refusal's fields, for the sheet to offer as a control: `resumeWay`, and `older: '1'` when a passkey of the
 * person's past its cool-off can resume QED now.
 *
 * A cool-off holds only a passkey added while the account had another (passkeys.ts finishAddPasskey); a session after a
 * recovery or a password reset is held by its passkey's authority, which signs in only until it is restored.
 */
import type { Session } from './auth.ts'
import { AppError, type Db } from './core.ts'
import { householdZone } from './household.ts'
import { approvingCredentials, COOL_OFF_MS, coolingOffUntil, hasPasskey, PROTECTION_DELAY_MS, settledCredentials } from './passkeys.ts'
import { DEFAULT_ZONE, isZone, whenIn } from '../shared/zone.ts'

/** A length of time in words, in hours, minutes or seconds (a test installation shortens the delays to seconds). */
export function durationWords(ms: number): string {
  const [n, unit] = ms >= 3600_000 ? [Math.round(ms / 3600_000), 'hour'] : ms >= 60_000 ? [Math.round(ms / 60_000), 'minute'] : [Math.max(1, Math.round(ms / 1000)), 'second']
  return `${n} ${unit}${n === 1 ? '' : 's'}`
}

/** The way that works now, as the sheet offers it. */
export type ResumeWay = 'confirm' | 'add-passkey' | 'older-passkey' | 'wait' | 'ask-authority' | 'authority-asked'

const OLDER_NOW = 'your browser offers it on this device, or from another device of yours'

/**
 * The refusal of POST /api/stop/clear, said for the person: `e` is what requireSettled threw. Anything it does not know is
 * returned unchanged. `workspaceId`: the household the request acts for (its zone tells the times).
 */
export function resumeRefusal(db: Db, s: Session, workspaceId: string, now: number, e: unknown): unknown {
  if (!(e instanceof AppError)) return e
  // the refusal always reaches the person: if its words cannot be made, the plain refusal goes as it was
  try { return worded(db, s, workspaceId, now, e) } catch { return e }
}
/** The household's zone, or India's when what is stored is not one this build knows (a time is then still told, in a named zone). */
const zoneFor = (db: Db, workspaceId: string): string => { const z = householdZone(db, workspaceId); return isZone(z) ? z : DEFAULT_ZONE }
function worded(db: Db, s: Session, workspaceId: string, now: number, e: AppError): AppError {
  const zone = zoneFor(db, workspaceId)
  const at = (ms: number): string => whenIn(ms, zone)
  const older = settledCredentials(db, s.userId, now)
  if (e.code === 'stepup_required') {
    if (!hasPasskey(db, s.userId)) return new AppError(401, 'stepup_required', 'QED is still paused. Resuming needs a passkey, and this account has none yet. Add one under Security and recovery: your first passkey resumes QED at once.', { resumeWay: 'add-passkey' })
    return new AppError(401, 'stepup_required', 'Confirm with your passkey to resume QED. QED stays paused until you do.', { resumeWay: 'confirm' })
  }
  if (e.code === 'passkey_cooling_off' && s.confirmedBy) {
    const c = db.get<{ name: string; created_at: number }>('SELECT name, created_at FROM webauthn_credentials WHERE id = ?', s.confirmedBy)
    const until = coolingOffUntil(db, s.confirmedBy, now)
    if (!c || until === null) return e
    const why = `QED is still paused. ${c.name} was added to your account on ${at(c.created_at)}, after your first passkey, so it cannot resume QED until ${at(until)}: a passkey added to an account waits ${durationWords(COOL_OFF_MS)} first, so that someone who adds one cannot undo your pause.`
    if (!older.length) return new AppError(409, 'passkey_cooling_off', `${why} Resume with it from ${at(until)}. Until then QED stays paused.`, { resumeWay: 'wait' })
    const name = older.length === 1 ? `, ${older[0]!.name}` : ''
    return new AppError(409, 'passkey_cooling_off', `${why} Resume now with your older passkey${name}: ${OLDER_NOW}. Or resume with ${c.name} from ${at(until)}.`, { resumeWay: 'older-passkey', older: '1' })
  }
  if (e.code === 'authority_restricted') {
    // the passkey this session signed in with when it signs in only; else (a password session) the account's newest such passkey
    const c = db.get<{ id: string; name: string; created_at: number; authority_reason: string | null }>(`SELECT id, name, created_at, authority_reason FROM webauthn_credentials
      WHERE person_id = ? AND removed_at IS NULL AND suspended_at IS NULL AND authority = 'signin' ORDER BY (id = ?) DESC, created_at DESC LIMIT 1`, s.userId, s.credentialId ?? '')
    if (!c) return e
    const reset = c.authority_reason === 'after-password-reset', on = at(c.created_at)
    const who = s.credentialId === c.id
      ? (reset ? `You signed in with a passkey that was added after a password reset, on ${on}.` : `You signed in with a passkey that a recovery added on ${on}.`)
      : (reset ? `Your passkey ${c.name} was added after a password reset, on ${on}.` : `Your passkey ${c.name} was added by a recovery on ${on}.`)
    const why = `QED is still paused. ${who} It signs you in, but it cannot resume QED until it can approve, so that someone who gets into your account this way cannot undo your pause.`
    const asked = db.get<{ effective_at: number }>(`SELECT effective_at FROM scheduled_changes WHERE person_id = ? AND kind = 'restore-authority' AND subject = ? AND cancelled_at IS NULL AND applied_at IS NULL ORDER BY requested_at DESC LIMIT 1`, s.userId, c.id)
    const until = asked
      ? ` It can approve from ${at(asked.effective_at)}, unless the request is stopped: resume QED then.`
      : ` Ask for approval authority under Security and recovery: it is given ${durationWords(PROTECTION_DELAY_MS)} after you ask (from ${at(now + PROTECTION_DELAY_MS)} if you ask now), unless the request is stopped.`
    const orNow = older.length ? ` Or resume now with an older passkey of yours that can approve, if you still have one: ${OLDER_NOW}.` : ''
    return new AppError(409, 'authority_restricted', why + until + orNow, { resumeWay: asked ? 'authority-asked' : 'ask-authority', ...(older.length ? { older: '1' } : {}) })
  }
  return e
}

/**
 * For a confirmation offered only to the passkeys past their cool-off (the way a held passkey is offered): their ids. Undefined
 * when the person has no passkey that can approve (the confirmation then answers as it always has, with its own refusal). With
 * some, but every one in its cool-off, the refusal says until when the first of them can.
 */
export function settledPasskeyIds(db: Db, personId: string, workspaceId: string, now: number): string[] | undefined {
  const all = approvingCredentials(db, personId)
  if (!all.length) return undefined
  const settled = settledCredentials(db, personId, now)
  if (settled.length) return settled.map((c) => c.id)
  const first = Math.min(...all.map((c) => coolingOffUntil(db, c.id, now) ?? now))
  throw new AppError(409, 'passkey_cooling_off', `Every passkey of yours that can approve was added in the last ${durationWords(COOL_OFF_MS)}, so none can do this yet. The first can from ${whenIn(first, zoneFor(db, workspaceId))}.`, { resumeWay: 'wait' })
}
