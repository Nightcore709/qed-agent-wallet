/**
 * Consent to be messaged, and the US electronic-consent record (R17 RISK lane, RR-7.7 and RR-1.19). Built to the fields of the DRAFTS lane's docs/legal/messages.md section 4.4
 * and docs/legal/electronic-consent.md (branch claude/r17-drafts, head 7c1369e8, read 10 Dec 2026; drafts marked "needs legal review"; legal sources are theirs, not re-read here).
 *
 *   - One record per person, channel (sms, email, push) and stream (service, marketing). Giving writes the words' version and hash, the act, device, address as given.
 *   - Withdrawal is recorded the moment it is received, by a STOP word, a switch in settings, a link or support. The row stays as proof.
 *   - `mayMessage` is the check made before EACH send: it stamps lastCheckedAt and a withdrawn or absent record blocks the send. Security codes and alerts are the service stream.
 *   - STOP words: STOP, STOPALL, UNSUBSCRIBE, CANCEL, END, QUIT (section 3.6). A reply that is one of them, alone, withdraws the sms stream of the number it came from.
 *   - E-SIGN: `recordEsign` keeps the version and hash of the text and of the sample paper shown, the choice, the time, device, the passkey signature id, the email and phone then.
 */
import { AppError, type Db, newId } from '../core.ts'

export const STOP_WORDS: readonly string[] = ['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT']
export const isStopWord = (reply: string): boolean => STOP_WORDS.includes(reply.trim().toUpperCase())
export type Channel = 'sms' | 'email' | 'push'
export type Stream = 'service' | 'marketing'

export interface ChannelConsent { id: string; person_id: string; channel: Channel; stream: Stream; text_version: string; text_hash: string; given_at: number; method: string; device: string | null; ip: string | null; destination: string | null; withdrawn_at: number | null; withdraw_method: string | null; last_checked_at: number | null }

const newest = (db: Db, personId: string, channel: Channel, stream: Stream): ChannelConsent | undefined => db.get<ChannelConsent>('SELECT * FROM channel_consents WHERE person_id = ? AND channel = ? AND stream = ? ORDER BY given_at DESC, id DESC LIMIT 1', personId, channel, stream)

/** APPEND-ONLY: giving again adds a record. An earlier withdrawal stays on record as it was; the state now is the newest row. */
export function giveChannelConsent(db: Db, personId: string, o: { channel: Channel; stream: Stream; textVersion: string; textHash: string; method: 'checkbox' | 'reply-start' | 'browser-permission'; device?: string; ip?: string; destination?: string }, now: number): ChannelConsent {
  if (!/^[0-9a-f]{64}$/.test(o.textHash)) throw new AppError(400, 'invalid', 'A consent names the exact words shown, by hash.')
  const id = newId('chc', now)
  db.tx(() => db.run('INSERT INTO channel_consents (id, person_id, channel, stream, text_version, text_hash, given_at, method, device, ip, destination) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', id, personId, o.channel, o.stream, o.textVersion, o.textHash, now, o.method, o.device ?? null, o.ip ?? null, o.destination ?? null))
  return db.get<ChannelConsent>('SELECT * FROM channel_consents WHERE id = ?', id)!
}

export function withdrawChannelConsent(db: Db, personId: string, channel: Channel, stream: Stream, method: 'reply-stop' | 'settings' | 'link' | 'support', now: number): boolean {
  const c = newest(db, personId, channel, stream)
  if (!c || c.withdrawn_at !== null) return false
  return db.tx(() => db.run('UPDATE channel_consents SET withdrawn_at = ?, withdraw_method = ? WHERE id = ? AND withdrawn_at IS NULL', now, method, c.id)).changes > 0
}

/** An inbound text from a number: a STOP word withdraws the newest consent of every sms stream given for that number, at once. Returns how many were withdrawn. */
export function handleInboundSms(db: Db, from: string, body: string, now: number): number {
  if (!isStopWord(body)) return 0
  const rows = db.all<ChannelConsent>('SELECT * FROM channel_consents WHERE channel = ? AND destination = ? ORDER BY given_at DESC, id DESC', 'sms', from)
  const seen = new Set<string>(); let n = 0
  for (const r of rows) { if (seen.has(`${r.person_id}|${r.stream}`)) continue; seen.add(`${r.person_id}|${r.stream}`); if (r.withdrawn_at === null && withdrawChannelConsent(db, r.person_id, 'sms', r.stream, 'reply-stop', now)) n++ }
  return n
}

/** The check before each send. True only with a given, unwithdrawn newest record; stamps lastCheckedAt either way when a record exists. */
export function mayMessage(db: Db, personId: string, channel: Channel, stream: Stream, now: number): boolean {
  const c = newest(db, personId, channel, stream)
  if (!c) return false
  db.tx(() => db.run('UPDATE channel_consents SET last_checked_at = ? WHERE id = ?', now, c.id))
  return c.withdrawn_at === null
}

export function recordEsign(db: Db, personId: string, o: { textVersion: string; textHash: string; sampleHash: string; choice: 'agreed' | 'paper'; device?: string; passkeySignatureId?: string; email?: string; phone?: string }, now: number): string {
  if (o.choice === 'agreed' && !o.passkeySignatureId) throw new AppError(400, 'invalid', 'Agreeing is confirmed with a passkey: no signature, no agreement.')
  const id = newId('esn', now)
  db.tx(() => db.run('INSERT INTO esign_consents (id, person_id, text_version, text_hash, sample_hash, choice, at, device, passkey_signature_id, email, phone) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', id, personId, o.textVersion, o.textHash, o.sampleHash, o.choice, now, o.device ?? null, o.passkeySignatureId ?? null, o.email ?? null, o.phone ?? null))
  return id
}
export const withdrawEsign = (db: Db, id: string, method: string, now: number): boolean => db.tx(() => db.run('UPDATE esign_consents SET withdrawn_at = ?, withdraw_method = ? WHERE id = ? AND withdrawn_at IS NULL', now, method, id)).changes > 0
/** Whether the person has an agreement to papers on screen in force, for the text version now current. */
export const hasEsign = (db: Db, personId: string, textHash: string): boolean => db.all<{ choice: string; text_hash: string; withdrawn_at: number | null }>('SELECT choice, text_hash, withdrawn_at FROM esign_consents WHERE person_id = ? ORDER BY at DESC, id DESC', personId).slice(0, 1).some((r) => r.choice === 'agreed' && r.text_hash === textHash && r.withdrawn_at === null)
