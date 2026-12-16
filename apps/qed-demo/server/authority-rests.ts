/**
 * What rests on an approval's signature (R15, D-225 and the re-review's R-1 and R-4): the instructions in force, the commerce
 * mandates, the approved actions not yet carried out, the payments still waiting (held) and the resting orders whose
 * authority is a passkey's signature. Two questions are answered from one table:
 *
 *   restingOn(db, credentialId)   what a passkey signed and still rests on it, for the moment it is suspended, its removal
 *                                 is asked and its removal takes effect: each item with the one action, sign it again;
 *   unprovenAuthority(db, ws)     what in a workspace no longer has a signature that counts (the proof fails NOW: a passkey
 *                                 since suspended or removed, a password approval from before 20 Nov, an origin since
 *                                 changed), for Home's "needs you" and the engine's start: it stops at its next use.
 *
 * Protective instructions (a floor's protective selling, a sale if the price falls) come first: they stop too.
 */
import { approvalProofById, mandateAuthorityProof, programAuthorityProof } from './approval-proof.ts'
import { APPROVAL_USE_WITHIN_MS } from './approvals.ts'
import type { Db } from './core.ts'
import { tryReadApprovalDocument } from './document-versions.ts'
import { parse } from './core.ts'

export interface Resting { workspaceId: string; kind: 'instruction' | 'mandate' | 'action' | 'held-payment' | 'resting-order' | 'desk-order' | 'approved' | 'awaiting-signers' | 'wallet-policy'; id: string; title: string; protective: boolean; href: string; action: string; reason?: string }

const PROTECTIVE = new Set(['exit', 'floor'])
const OPEN_ACTIONS = `('planned', 'awaiting_approval', 'held', 'submitting', 'working')`
const ACTION_WORDS = 'Sign it again with the passkey you use now.'

type ActionRowLite = { id: string; user_id: string; kind: string; state: string; params_json: string; approval_id: string | null; program_id: string | null }
function actionItem(a: ActionRowLite): Resting {
  const p = parse<{ payeeName?: string; instrumentId?: string; side?: string; amount?: string; type?: string }>(a.params_json, {})
  const what = a.kind === 'payment' ? `Payment to ${p.payeeName ?? 'a payee'}` : `${p.side === 'sell' ? 'Sale' : 'Purchase'} of ${p.instrumentId ?? 'an instrument'}`
  const kind = a.state === 'held' ? 'held-payment' : a.kind === 'order' && a.state === 'working' && p.type === 'limit' ? 'resting-order' : 'action'
  return { workspaceId: a.user_id, kind, id: a.id, title: what, protective: false, href: '/activity', action: kind === 'resting-order' ? 'It is withdrawn from the market at the engine\'s next step; place it again with the passkey you use now.' : 'Approve it again with the passkey you use now.' }
}
/**
 * R3A-2: an order resting on the China and Hong Kong desk (cn-hk-desk.ts, outside the action engine). The desk checks the proof at
 * every fill, so it cannot fill once its signature no longer counts; by the desk's own rule it stays resting with the reason
 * shown, its money set aside, until the day's close or a cancel. So it is listed, with what the person can do.
 */
type DeskRow = { client_ref: string; user_id: string; side: string; instrument_id: string; meta_json: string }
const DESK_OPEN = `venue = 'paper-cnhk' AND state IN ('new', 'accepted')`
function deskItem(o: DeskRow): Resting {
  return { workspaceId: o.user_id, kind: 'desk-order', id: o.client_ref, title: `${o.side === 'sell' ? 'Sale' : 'Purchase'} of ${o.instrument_id} on the China and Hong Kong desk`, protective: false, href: '/holdings',
    action: 'It cannot fill now and stays resting, its money set aside, until the day\'s close: cancel it to free the money now, or place it again with the passkey you use now.' }
}
const sortProtectiveFirst = (xs: Resting[]): Resting[] => [...xs.filter((x) => x.protective), ...xs.filter((x) => !x.protective)]

/** The approvals a passkey signed (as one signer of several, or on a vault's terms, included). */
export function approvalsSignedBy(db: Db, credentialId: string): string[] {
  const rows = db.all<{ id: string }>(`SELECT DISTINCT approval_id id FROM approval_signatures WHERE credential_id = ? OR instr(evidence_json, ?) > 0`, credentialId, `"credentialId":"${credentialId}"`)
  const legacy = db.all<{ id: string }>(`SELECT id FROM approvals a WHERE NOT EXISTS (SELECT 1 FROM approval_signatures s WHERE s.approval_id = a.id) AND instr(evidence_json, ?) > 0`, `"credentialId":"${credentialId}"`)
  return [...new Set([...rows, ...legacy].map((r) => r.id))]
}

/**
 * Everything still in force or waiting whose authority is a signature by this passkey. `now`, when given, leaves out a request
 * that has lapsed (an approval unused past its five minutes, a request for more signers past its expiry); without it every
 * one not used, withdrawn or completed is listed, so the list never says less than what may still rest on the passkey.
 */
export function restingOn(db: Db, credentialId: string, now?: number): Resting[] {
  return restingOnApprovals(db, approvalsSignedBy(db, credentialId), now)
}
/** R15-L4: everything in force or waiting in a workspace whose authority includes this member's signature. */
export function restingOnMember(db: Db, ws: string, personId: string, now?: number): Resting[] {
  return restingOnApprovals(db, db.all<{ id: string }>('SELECT DISTINCT s.approval_id id FROM approval_signatures s JOIN approvals a ON a.id = s.approval_id WHERE s.person_id = ? AND a.user_id = ?', personId, ws).map((r) => r.id), now)
}
type ApprovalLite = { id: string; user_id: string; purpose: string; subject: string; document: string; required_signers: number; signed: number }
/** What an approval is for, from its own document (an action says what it does) or, failing that, its purpose. */
function approvalTitle(a: ApprovalLite): string {
  const r = tryReadApprovalDocument<{ what?: unknown; title?: unknown; action?: { kind?: unknown } }>(a) // R17 DOCV: nothing is shown from a request this build cannot read
  if ('problem' in r) return 'A request made by a version of QED this one cannot read'
  const d = r.doc
  if (typeof d.what === 'string' && d.what) return d.what
  if (typeof d.title === 'string' && d.title) return d.title
  return a.purpose === 'action' ? `An approved ${d.action?.kind === 'payment' ? 'payment' : 'order'}` : `A request (${a.purpose.replace(/[-_]/g, ' ')})`
}
function restingOnApprovals(db: Db, ids: string[], now?: number): Resting[] {
  if (!ids.length) return []
  const marks = ids.map(() => '?').join(',')
  const out: Resting[] = []
  for (const p of db.all<{ id: string; user_id: string; title: string; kind: string }>(`SELECT p.id, p.user_id, p.title, p.kind FROM programs p JOIN program_versions v ON v.program_id = p.id AND v.version = p.live_version WHERE p.state IN ('active', 'paused') AND v.approval_id IN (${marks})`, ...ids)) {
    out.push({ workspaceId: p.user_id, kind: 'instruction', id: p.id, title: p.title, protective: PROTECTIVE.has(p.kind), href: `/instructions/${p.id}`, action: `${p.kind === 'exit' || p.kind === 'floor' ? 'It protects you and stops too. ' : ''}${ACTION_WORDS}` })
  }
  for (const m of db.all<{ id: string; user_id: string; version: number }>(`SELECT id, user_id, version FROM commerce_mandates WHERE state = 'active' AND approval_id IN (${marks})`, ...ids)) {
    out.push({ workspaceId: m.user_id, kind: 'mandate', id: m.id, title: `Shopping mandate, version ${m.version}`, protective: false, href: '/pay', action: ACTION_WORDS })
  }
  for (const a of db.all<ActionRowLite>(`SELECT id, user_id, kind, state, params_json, approval_id, program_id FROM actions WHERE state IN ${OPEN_ACTIONS} AND approval_id IN (${marks})`, ...ids)) out.push(actionItem(a))
  for (const o of db.all<DeskRow>(`SELECT client_ref, user_id, side, instrument_id, meta_json FROM pv_orders WHERE ${DESK_OPEN} AND json_extract(meta_json, '$.approvalId') IN (${marks})`, ...ids)) out.push(deskItem(o))
  // AR4-1: an approval given and not used yet (a payment approved and not sent: it is refused at submission once the signature no
  // longer counts), and a request this passkey signed that waits for another signer (it can no longer complete on this signature)
  const used = new Set(out.map((x) => x.id))
  const lapsedSql = now === undefined ? '' : ` AND ((a.confirmed_at IS NOT NULL AND a.confirmed_at + ${APPROVAL_USE_WITHIN_MS} >= ${Math.floor(now)}) OR (a.confirmed_at IS NULL AND a.expires_at > ${Math.floor(now)}))`
  for (const a of db.all<ApprovalLite & { confirmed_at: number | null }>(`SELECT a.id, a.user_id, a.purpose, a.subject, a.document, a.required_signers, a.confirmed_at, (SELECT COUNT(DISTINCT s.person_id) FROM approval_signatures s WHERE s.approval_id = a.id) signed
      FROM approvals a WHERE a.id IN (${marks}) AND a.consumed_at IS NULL AND a.cancelled_at IS NOT DISTINCT FROM NULL${lapsedSql}
        AND NOT EXISTS (SELECT 1 FROM actions x WHERE x.approval_id = a.id) AND NOT EXISTS (SELECT 1 FROM program_versions v WHERE v.approval_id = a.id AND v.state <> 'draft')
        AND NOT EXISTS (SELECT 1 FROM commerce_mandates m WHERE m.approval_id = a.id) AND NOT EXISTS (SELECT 1 FROM pv_orders o WHERE json_extract(o.meta_json, '$.approvalId') = a.id)`, ...ids)) {
    if (used.has(a.id)) continue
    const title = approvalTitle(a)
    out.push(a.confirmed_at !== null
      ? { workspaceId: a.user_id, kind: 'approved', id: a.id, title: `${title} (approved, not yet carried out)`, protective: false, href: '/', action: 'It is refused when it is carried out; approve it again with the passkey you use now.' }
      : { workspaceId: a.user_id, kind: 'awaiting-signers', id: a.id, title: `${title} (signed by this passkey, waiting for ${a.required_signers - a.signed} more signer${a.required_signers - a.signed === 1 ? '' : 's'})`, protective: false, href: '/', action: 'This signature no longer counts towards it; it needs signing again with the passkey you use now, as well as by the others.' })
  }
  return sortProtectiveFirst(out)
}

/** What in this workspace is in force or waiting but no longer rests on a signature that counts, with the proof's reason. */
export function unprovenAuthority(db: Db, ws: string): Resting[] {
  const out: Resting[] = []
  for (const p of db.all<{ id: string; title: string; kind: string; live_version: number }>(`SELECT id, title, kind, live_version FROM programs WHERE user_id = ? AND state IN ('active', 'paused') AND live_version IS NOT NULL`, ws)) {
    const proof = programAuthorityProof(db, ws, p.id, p.live_version)
    if (!proof.ok) out.push({ workspaceId: ws, kind: 'instruction', id: p.id, title: p.title, protective: PROTECTIVE.has(p.kind), href: `/instructions/${p.id}`, action: `${PROTECTIVE.has(p.kind) ? 'It protects you and will stop too. ' : ''}${ACTION_WORDS}`, reason: proof.detail })
  }
  for (const m of db.all<{ id: string; version: number; per_purchase: number; per_month: number; services_json: string; approval_id: string; doc_hash: string }>(`SELECT id, version, per_purchase, per_month, services_json, approval_id, doc_hash FROM commerce_mandates WHERE user_id = ? AND state = 'active'`, ws)) {
    const proof = mandateAuthorityProof(db, ws, { approvalId: m.approval_id, docHash: m.doc_hash, perPurchase: m.per_purchase, perMonth: m.per_month, services: parse<string[]>(m.services_json, []) })
    if (!proof.ok) out.push({ workspaceId: ws, kind: 'mandate', id: m.id, title: `Shopping mandate, version ${m.version}`, protective: false, href: '/pay', action: ACTION_WORDS, reason: proof.detail })
  }
  for (const a of db.all<ActionRowLite>(`SELECT id, user_id, kind, state, params_json, approval_id, program_id FROM actions WHERE user_id = ? AND origin = 'owner' AND state IN ${OPEN_ACTIONS} AND approval_id IS NOT NULL`, ws)) {
    const proof = approvalProofById(db, ws, a.approval_id!)
    if (!proof.ok) out.push({ ...actionItem(a), reason: proof.detail })
  }
  for (const o of db.all<DeskRow>(`SELECT client_ref, user_id, side, instrument_id, meta_json FROM pv_orders WHERE user_id = ? AND ${DESK_OPEN}`, ws)) {
    const ap = parse<{ approvalId?: string }>(o.meta_json, {}).approvalId
    const proof = ap ? approvalProofById(db, ws, ap) : { ok: false, detail: 'The approval is not proven by a passkey: no approval is recorded for it.' }
    if (!proof.ok) out.push({ ...deskItem(o), reason: proof.detail })
  }
  return sortProtectiveFirst(out)
}

/** The plain list said in a notice and in the history: titles only, protective first. */
export function restingWords(items: Resting[]): string {
  if (!items.length) return 'Nothing else rests on it.'
  return `These rested on its signature and stop until you sign them again with the passkey you use now: ${items.map((x) => `${x.title}${x.protective ? ' (it protects you, and stops too)' : ''}`).join('; ')}.`
}

/**
 * R3A-5 (b): why an instruction in force no longer runs, in plain words, with when it stopped; null while its signature counts.
 * "Stopped on <date>: the passkey that signed it was suspended" (or removed; or the member who signed it can no longer approve;
 * or it was approved before passkeys, by password).
 */
export function stoppedOf(db: Db, ws: string, programId: string, version: number): { at: number | null; reason: string; detail: string } | null {
  const proof = programAuthorityProof(db, ws, programId, version)
  if (proof.ok) return null
  const v = db.get<{ approval_id: string | null }>('SELECT approval_id FROM program_versions WHERE program_id = ? AND version = ?', programId, version)
  const creds = v?.approval_id ? db.all<{ suspended_at: number | null; removed_at: number | null }>(`SELECT c.suspended_at, c.removed_at FROM approval_signatures s JOIN webauthn_credentials c ON c.id = s.credential_id WHERE s.approval_id = ?`, v.approval_id) : []
  const times = creds.flatMap((c) => [c.suspended_at, c.removed_at]).filter((t): t is number => typeof t === 'number')
  const d = proof.detail
  const reason = /since been suspended/.test(d) ? 'the passkey that signed it was suspended'
    : /since been removed/.test(d) ? 'the passkey that signed it was removed'
      : /member who can no longer approve/.test(d) ? 'the member who signed it can no longer approve for this workspace'
        : /authority for this workspace was interrupted/.test(d) ? 'the member who signed it lost their authority to approve here after signing'
        : /"password"|"recent-password"/.test(d) ? 'it was approved with a password, before approvals needed a passkey'
          : /"session"|no passkey assertion|not on record/.test(d) ? 'it was confirmed without a passkey'
          : /not an origin QED accepts|another relying party/.test(d) ? 'it was signed at an address QED no longer serves'
            : 'its approval no longer counts'
  return { at: times.length ? Math.min(...times) : null, reason, detail: d }
}
