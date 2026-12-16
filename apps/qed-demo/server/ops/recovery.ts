/**
 * Operator-assisted account recovery (R17 OPS; decision O-5 and the owner's answer 14; RR-8.5): built, tested and audited, and SWITCHED
 * OFF in every mode until the owner sets QED_OPS_RECOVERY=on after a security and legal review. While it is off, every step below is
 * refused and no proposal of the kind can be made.
 *
 * It is today's recovery by email (server/recovery.ts) with the second proof replaced, never a new way in:
 *   1. the person asks for help from today's recovery link, in place of a saved code, a contact's code or the password. The link is
 *      spent and the person's browser keeps the finishing key, exactly as today; only the key's hash is kept here. Every device, address
 *      and recovery contact of the account is told at once;
 *   2. a NEW identity check, at the strongest tier, whose fingerprint must equal the one on record from the person's own earlier check
 *      (an account with no check on record cannot be recovered this way);
 *   3. two operators approve under four eyes (support proposes; support or compliance approves; neither a member of the household);
 *   4. today's recovery starts (server/recovery.ts openOperatorRecovery): the same wait, told to everyone, cancellable by any device or
 *      contact; then today's finishing link, with the key the person's browser kept, makes a passkey that SIGNS IN ONLY.
 * No operator ever sees a link, a code, a key or a passkey: nothing here returns one, and the proposal names only the case.
 *
 * The new identity check reaches QED through the IDENTITY lane's check flow, which calls `recordRecoveryCheck`; that flow is not on
 * claude/r14 yet, so in this build a case can be asked for (with the switch on) but never checked, and lapses after 7 days.
 */
import { AppError, bad, type Db, newId, notFound } from '../core.ts'
import { activeContacts, handleOf, RECOVERY_DELAY_MS, securityEvent } from '../passkeys.ts'
import { cancelOperatorRecovery, openOperatorRecovery, takeLinkForOperators } from '../recovery.ts'
import { appendOps } from './audit-chain.ts'
import { type Operator, requireSees } from './access.ts'
import { type CheckOutcome, OPERATOR_TIER, recordIdentityCheck, subjectOnRecord } from './identity.ts'
import type { KindDeps, KindHandler } from './kinds.ts'
import type { OpsSettings } from './roles.ts'

const DAY_MS = 86_400_000
/** How long a case waits for its identity check and its two approvals before it lapses. */
export const CASE_DAYS = 7
export type CaseState = 'asked' | 'checked' | 'opened' | 'refused' | 'lapsed'
interface CaseRow { id: string; person_id: string; secret_hash: string; state: CaseState; check_ref: string | null; why: string | null; request_id: string | null; proposal_id: string | null; asked_at: number; updated_at: number }

export const OFF_WORDS = 'Operator-assisted recovery is switched off on this installation. Only the owner turns it on, after a security and legal review.'
const off = (): AppError => new AppError(409, 'recovery_off', OFF_WORDS)

function caseRow(db: Pick<Db, 'get'>, id: string): CaseRow | undefined { return db.get<CaseRow>('SELECT * FROM ops_recoveries WHERE id = ?', id) }
/** Cases past their time, still waiting, lapse; each in the chain. */
function lapse(db: Db, now: number): void {
  for (const c of db.all<{ id: string }>(`SELECT id FROM ops_recoveries WHERE state IN ('asked', 'checked') AND asked_at < ?`, now - CASE_DAYS * DAY_MS)) {
    db.tx(() => {
      if (db.run(`UPDATE ops_recoveries SET state = 'lapsed', updated_at = ? WHERE id = ? AND state IN ('asked', 'checked')`, now, c.id).changes !== 1) return
      appendOps(db, { who: 'qed', role: 'system', action: 'recovery.lapse', subject: `recovery:${c.id}`, why: `Not checked and approved within ${CASE_DAYS} days` }, now, null)
    })
  }
}

/**
 * The owner switched operator-assisted recovery off: every recovery the operators already approved, and not yet finished, is cancelled (the
 * request, with a word to the person and every contact; the case is refused; a row in the chain). Run wherever the console meets the
 * setting; today's finishing step asks the setting itself (server/recovery.ts), so nothing waits for this. Returns how many it cancelled.
 */
export function cancelOpenedWhenOff(db: Db, settings: OpsSettings, now: number): number {
  if (settings.recovery) return 0
  let n = 0
  for (const c of db.all<CaseRow>(`SELECT * FROM ops_recoveries WHERE state = 'opened'`).filter((x) => x.request_id !== null)) {
    db.tx(() => {
      if (!cancelOperatorRecovery(db, c.request_id!, now)) return
      db.run(`UPDATE ops_recoveries SET state = 'refused', why = ?, updated_at = ? WHERE id = ? AND state = 'opened'`, 'the owner switched operator-assisted recovery off, and the recovery that had been approved was cancelled', now, c.id)
      appendOps(db, { who: 'qed', role: 'system', action: 'recovery.cancel', subject: `recovery:${c.id}`, why: 'Operator-assisted recovery was switched off: the approved recovery was cancelled' }, now, null)
      n++
    })
  }
  return n
}

/**
 * Step 1, the person's (signed out, with today's recovery link). Returns the case's reference and the finishing key, which the browser
 * keeps; no operator ever sees either.
 */
export function askForHelp(db: Db, settings: OpsSettings, token: unknown, ip: string, now: number): { reference: string; finishKey: string; next: string } {
  if (!settings.recovery) { cancelOpenedWhenOff(db, settings, now); throw off() }
  lapse(db, now)
  return db.tx(() => {
    const t = takeLinkForOperators(db, token, ip, now)
    if (db.get(`SELECT 1 FROM ops_recoveries WHERE person_id = ? AND state IN ('asked', 'checked')`, t.personId)) throw new AppError(409, 'help_already_asked', 'Help with this account\'s recovery was already asked for. Finish the identity check it asked for, or wait for it to lapse.')
    const id = newId('orc', now)
    db.run(`INSERT INTO ops_recoveries (id, person_id, secret_hash, state, asked_at, updated_at) VALUES (?, ?, ?, 'asked', ?, ?)`, id, t.personId, t.secretHash, now, now)
    securityEvent(db, t.personId, 'recovery-help-asked', { reference: id }, now)
    for (const c of activeContacts(db, t.personId, now)) securityEvent(db, c, 'contact-recovery-help-asked', { for: handleOf(db, t.personId) }, now)
    appendOps(db, { who: 'qed', role: 'system', action: 'recovery.ask', subject: `recovery:${id}`, why: 'A person asked for help from a recovery link', data: { person: t.personId } }, now, ip)
    return { reference: id, finishKey: t.finishKey, next: 'Next: a new identity check. If it matches the check on record, two of QED\'s operators review it. Then the usual recovery wait starts, and every device and contact of the account is told. Keep this browser: it holds the key that finishes the recovery.' }
  })
}

/** Step 2: the new identity check's outcome, written by the identity flow (and by tests). It is compared with the one on record. */
export function recordRecoveryCheck(db: Db, caseId: string, o: CheckOutcome, now: number): { state: CaseState; why: string | null } {
  lapse(db, now)
  const c = caseRow(db, caseId)
  if (!c) throw notFound('That recovery case')
  if (c.state !== 'asked') throw new AppError(409, 'not_waiting', `That recovery case is ${c.state}, not waiting for an identity check.`)
  return db.tx(() => {
    const rec = recordIdentityCheck(db, c.person_id, 'recovery', o, now)
    const onRecord = subjectOnRecord(db, c.person_id, c.asked_at)
    const why = onRecord === null ? 'there is no earlier identity check on record for this account to compare with'
      : o.state !== 'verified' ? `the new identity check is ${o.state}`
        : o.tier !== OPERATOR_TIER ? 'the new identity check did not include a document and a liveness check'
          : rec.subject === null ? 'the new identity check gave no verified name and date of birth'
            : rec.subject !== onRecord ? 'the new identity check is of another person than the check on record' : null
    const state: CaseState = why === null ? 'checked' : 'refused'
    db.run('UPDATE ops_recoveries SET state = ?, check_ref = ?, why = ?, updated_at = ? WHERE id = ? AND state = ?', state, o.checkRef.slice(0, 120), why, now, c.id, 'asked')
    appendOps(db, { who: 'qed', role: 'system', action: state === 'checked' ? 'recovery.check-passed' : 'recovery.check-failed', subject: `recovery:${c.id}`, why: why ?? 'The new identity check matches the one on record' }, now, null)
    return { state, why }
  })
}

export interface CaseView { id: string; person: string; handle: string; state: CaseState; why: string | null; askedAt: number; updatedAt: number; lapsesAt: number | null; requestId: string | null }
/** What an operator sees of the cases: never the key, a link or a code. */
export function recoveryCases(db: Db, op: Operator, settings: OpsSettings, now: number): { recovery: 'on' | 'off'; words: string | null; cases: CaseView[] } {
  requireSees(op, 'recovery')
  lapse(db, now)
  cancelOpenedWhenOff(db, settings, now)
  const rows = db.all<CaseRow>('SELECT * FROM ops_recoveries ORDER BY asked_at DESC, id DESC LIMIT 100')
  return {
    recovery: settings.recovery ? 'on' : 'off', words: settings.recovery ? null : OFF_WORDS,
    cases: rows.map((c) => ({ id: c.id, person: c.person_id, handle: handleOf(db, c.person_id), state: c.state, why: c.why, askedAt: c.asked_at, updatedAt: c.updated_at, lapsesAt: c.state === 'asked' || c.state === 'checked' ? c.asked_at + CASE_DAYS * DAY_MS : null, requestId: c.request_id })),
  }
}

const caseTarget = (target: string): string => {
  const m = /^recovery:([A-Za-z0-9_.-]{1,80})$/.exec(target)
  if (!m) throw bad('Name the recovery case: recovery:<reference>.', { target: 'recovery:<reference>' })
  return m[1]!
}
const hours = Math.round(RECOVERY_DELAY_MS / 3_600_000)

/** Step 3 and 4, as a four-eyes kind: approved by a second operator, it starts today's recovery with the person's own finishing key. */
export const ASSISTED_RECOVERY: KindHandler = {
  available: (_db: Db, deps: KindDeps) => (deps.settings.recovery ? null : OFF_WORDS),
  validate(db, deps, target, _params, now) {
    if (!deps.settings.recovery) throw off()
    const id = caseTarget(target)
    const c = caseRow(db, id)
    if (!c) throw notFound('That recovery case')
    if ((c.state === 'asked' || c.state === 'checked') && c.asked_at < now - CASE_DAYS * DAY_MS) throw new AppError(409, 'lapsed', `That case was not checked and approved within ${CASE_DAYS} days, so it lapsed.`)
    if (c.state !== 'checked') throw new AppError(409, 'not_checked', c.state === 'asked' ? 'That case\'s new identity check has not passed yet.' : `That case is ${c.state}.`)
    return { target: `recovery:${c.id}`, params: {}, summary: `Let @${handleOf(db, c.person_id)} back in: today's recovery starts, every device and contact is told, and after the ${hours}-hour wait a new passkey that signs in only can be made.`, concerned: c.person_id, about: null }
  },
  apply(db, deps, p, now) {
    if (!deps.settings.recovery) throw off()
    const c = caseRow(db, caseTarget(p.target))
    if (!c || c.state !== 'checked') throw new AppError(409, 'not_checked', 'That case is no longer waiting for approval.')
    const r = db.tx(() => {
      const opened = openOperatorRecovery(db, c.person_id, c.secret_hash, now)
      if (db.run(`UPDATE ops_recoveries SET state = 'opened', request_id = ?, proposal_id = ?, updated_at = ? WHERE id = ? AND state = 'checked'`, opened.requestId, p.id, now, c.id).changes !== 1) throw new AppError(409, 'not_checked', 'That case changed meanwhile.')
      return opened
    })
    return `The recovery of @${handleOf(db, c.person_id)} has started. It can be finished from ${new Date(r.availableAt).toISOString().slice(0, 16).replace('T', ' ')} UTC, and every device and contact of the account is told now.`
  },
}
