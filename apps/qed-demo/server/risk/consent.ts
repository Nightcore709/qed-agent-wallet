/**
 * Consent records and privacy-notice versions (R17 RISK lane, RR-7.7). A consent is a row tied to a PURPOSE and to the exact notice version (and its SHA-256)
 * the person was shown; giving and withdrawing are each a row, append-only; the state now is the newest row of a (person, purpose).
 *
 *   - No pre-ticked box: a row is written only by an act of the person, and `giveConsent` refuses a call that does not say `accept: true` for the version the
 *     person was shown (`shownVersion`).
 *   - Withdrawal is as easy as consent: both take one act (`CONSENT_STEPS`); the test holds withdrawal at no more steps than giving.
 *   - A notice that changes gets a new version and a new hash; consent given to an older version is no longer current (`needsAgain`) and the person is asked again.
 *
 * The standard it is built to: India's DPDP Rules 2025 (itemised notice and consent; withdrawal as easy as giving; most duties from about 13 May 2027; research row
 * IN-078, S51, hypothesis, read first-hand 24 Nov 2026 by an earlier lane), GDPR Articles 6 and 7 for a consent ledger (EU-030, NOT VERIFIED), UK GDPR (UK-027),
 * and the GLBA privacy notice (US-039, NOT VERIFIED). NEEDS LEGAL REVIEW everywhere: which purposes need consent at all, and whose controller QED is, are open
 * (LQ-21, W24, W43). The TEXT of each notice is the DRAFTS lane's; this file holds its version and hash, so changing the text changes the version.
 */
import { createHash } from 'node:crypto'
import { AppError, type Db, newId } from '../core.ts'

export interface Purpose { id: string; title: string; /** The one sentence the person is shown beside the box. */ statement: string; version: string; /** A person needs this to use QED at all: it is shown, but the box is never pre-ticked. */ required: boolean }

/** One act to give, one act to withdraw. */
export const CONSENT_STEPS = { give: 1, withdraw: 1 } as const

/** Draft statements: marked "needs legal review"; the DRAFTS lane replaces them through `setPurposeText`, which moves the version. */
const DRAFT = ' (Draft: needs legal review.)'
const PURPOSES = new Map<string, Purpose & { text: string }>()
const make = (id: string, title: string, statement: string, required: boolean, version: string): void => { PURPOSES.set(id, { id, title, statement: statement + DRAFT, version, required, text: statement + DRAFT }) }
make('privacy-notice', 'Privacy notice', 'I have read how QED uses my data, and I accept it.', true, 'notice-1')
make('ask-model', 'Ask sends my questions to a model', 'QED may send my questions to a language model, with payee names and handles replaced by tokens, so Ask can answer. I can turn this off and everything else still works.', false, 'ask-1')
make('product-updates', 'Updates about QED', 'QED may tell me about changes to QED.', false, 'updates-1')

export const sha256Of = (text: string): string => createHash('sha256').update(text).digest('hex')
export const purposes = (): Purpose[] => [...PURPOSES.values()].map(({ text: _t, ...p }) => p)
export const noticeHash = (purposeId: string): string => { const p = PURPOSES.get(purposeId); if (!p) throw new AppError(400, 'invalid', 'No such purpose.'); return sha256Of(`${p.id}\n${p.version}\n${p.text}`) }

/** For the DRAFTS lane: replace a purpose's text under a NEW version. The same version with different text is refused: a version is a hash of what was shown. */
export function setPurposeText(id: string, version: string, text: string): void {
  const p = PURPOSES.get(id)
  if (!p) throw new AppError(400, 'invalid', 'No such purpose.')
  if (version === p.version && text !== p.text) throw new AppError(409, 'same_version', 'Changed text needs a new version.')
  PURPOSES.set(id, { ...p, version, text, statement: text })
}

export interface ConsentRow { id: string; person_id: string; purpose: string; notice_version: string; notice_sha256: string; action: 'given' | 'withdrawn'; at: number; steps: number }

export function giveConsent(db: Db, personId: string, o: { purpose: string; accept: boolean; shownVersion: string }, now: number): ConsentRow {
  const p = PURPOSES.get(o.purpose)
  if (!p) throw new AppError(400, 'invalid', 'No such purpose.')
  if (o.accept !== true) throw new AppError(400, 'not_accepted', 'Consent is given by an act; nothing is accepted for you.')
  if (o.shownVersion !== p.version) throw new AppError(409, 'notice_changed', 'The notice has changed since you were shown it. Read the current one.')
  return write(db, personId, p, 'given', CONSENT_STEPS.give, now)
}
export function withdrawConsent(db: Db, personId: string, purpose: string, now: number): ConsentRow {
  const p = PURPOSES.get(purpose)
  if (!p) throw new AppError(400, 'invalid', 'No such purpose.')
  if (!current(db, personId, purpose)?.action || current(db, personId, purpose)!.action !== 'given') throw new AppError(409, 'not_given', 'Nothing was given for this purpose.')
  return write(db, personId, p, 'withdrawn', CONSENT_STEPS.withdraw, now)
}
function write(db: Db, personId: string, p: Purpose, action: 'given' | 'withdrawn', steps: number, now: number): ConsentRow {
  const id = newId('cns', now)
  db.tx(() => db.run('INSERT INTO consents (id, person_id, purpose, notice_version, notice_sha256, action, at, steps) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, personId, p.id, p.version, noticeHash(p.id), action, now, steps))
  return db.get<ConsentRow>('SELECT * FROM consents WHERE id = ?', id)!
}
const current = (db: Db, personId: string, purpose: string): ConsentRow | undefined => db.get<ConsentRow>('SELECT * FROM consents WHERE person_id = ? AND purpose = ? ORDER BY at DESC, id DESC LIMIT 1', personId, purpose)

export interface ConsentState { purpose: Purpose; given: boolean; version: string | null; at: number | null; /** Given to an older version: ask again. */ needsAgain: boolean }
/** Every purpose with its state for one person. A purpose never answered is NOT given: nothing is assumed. */
export function consentState(db: Db, personId: string): ConsentState[] {
  return purposes().map((purpose) => {
    const c = current(db, personId, purpose.id)
    const given = c?.action === 'given'
    return { purpose, given: given && c!.notice_sha256 === noticeHash(purpose.id), version: c?.notice_version ?? null, at: c?.at ?? null, needsAgain: given && c!.notice_sha256 !== noticeHash(purpose.id) }
  })
}
/** The question a feature asks before it does what a purpose covers. */
export const hasConsent = (db: Db, personId: string, purpose: string): boolean => consentState(db, personId).find((s) => s.purpose.id === purpose)?.given === true

/**
 * Ask's question (round 3, item 5). Ask used to need no consent at all and today's paper site has no screen that gives it, so the rule that can be kept without locking every
 * household out is: a household that WITHDREW "ask-model" (its latest record says so) is not asked for. Never answering is not withdrawing. NEEDS LEAD DECISION: opt-in once a screen gives it.
 */
export const askWithdrawn = (db: Db, personId: string): boolean => current(db, personId, 'ask-model')?.action === 'withdrawn'
