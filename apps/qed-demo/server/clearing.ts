/**
 * Settle up between households on the chain (R15): the release's QEDClearing, through each household's own vault service
 * workspace (chain/rail/clearing.ts). This module only asks the vault service for exact terms; the household's passkey
 * signs them in the wallet's approval sheet (/api/vault/approvals/:id/sign/begin, /sign) and the wallet's execute route
 * sends them (/api/vault/proposals/:id/execute), as for every other on-chain action.
 *
 *   claim    as creditor: "@handle owes us X for Y", signed by our passkey; no debt yet. A household that has not
 *            joined joins in the same approval, accepting the clearing house's terms (review F-2): never by opening a page
 *   accept   as debtor: accept a claim addressed to us (joining in the same approval if needed); the contract records
 *            the debt with us as the debtor
 *   net      ask for the maximal netting of every open debt; QED computes it, the contract checks it; nothing moves
 *   pay      as debtor: pay what remains of one debt from the vault's free funds
 *   leave    stop taking part, only with nothing open (owner, a fresh passkey past its cool-off)
 *
 * Which is which: server/netting.ts is PAPER record-keeping between workspaces (claims both sides agree, a cycle with a
 * fingerprint, each payer signing a paper record); it moves nothing and no chain checks it. This module is the
 * proof-checked contract on the local test chain, with valueless test rupees (tINR). The two are not merged: a paper
 * netting never becomes a chain obligation, and a chain obligation never appears in the paper books.
 *
 * Counterparties are named as the work directory names them: by the handle a household was addressed by (RISK-071).
 * A handle that does not exist and one without a blockchain wallet get the same answer.
 */
import { AppError, audit, bad, type Db, refused } from './core.ts'
import { type Asker, at, must, mustVault, proposeOnRail, type RailCfg, vaultOf } from './rail.ts'

type Json = Record<string, unknown>
const KEY = /^[A-Za-z0-9-]{8,80}$/
const CLAIM_HASH = /^0x[0-9a-f]{64}$/
const OBLIGATION = /^\d{1,12}$/
const AMOUNT = /^\d{1,7}(\.\d{1,2})?$/

export const PAPER_WORDS = 'Two different things settle debts between households here. Settle up (this page) runs on the local test chain: each debt is accepted with the debtor\'s passkey, and the clearing contract itself checks every netting before it cancels anything, so nobody has to trust QED\'s arithmetic. Paper netting (on the Desk, between workspaces) is record-keeping only: it moves nothing and no contract checks it. They are kept apart: a paper netting never becomes a debt on the chain, and a debt on the chain never appears in the paper books.'

/** The workspace whose vault service workspace is `railId`, if it is on this installation. */
function wsOfRail(db: Db, railId: string | null | undefined): string | null {
  if (!railId) return null
  for (const r of db.all<{ key: string; value: string }>("SELECT key, value FROM meta WHERE key LIKE 'vault.workspace:%'")) {
    try { if ((JSON.parse(r.value) as { railId?: string }).railId === railId) return r.key.slice('vault.workspace:'.length) } catch { /* not a vault record */ }
  }
  return null
}
const handleOf = (db: Db, ws: string | null): string => {
  const h = ws ? db.get<{ handle: string }>('SELECT handle FROM users WHERE id = ?', ws)?.handle : undefined
  return h ? `@${h}` : 'a household of this installation'
}
/** Two workspaces have (or had) a member in common (R7 D1, D7 A-ID): a debt between them is one person's money. */
const linked = (db: Db, a: string, b: string): boolean => !!db.get('SELECT 1 FROM memberships x JOIN memberships y ON y.person_id = x.person_id WHERE x.workspace_id = ? AND y.workspace_id = ? LIMIT 1', a, b)

export const NOT_OFFERED = 'Settle up is not offered on this installation. Its clearing house has fixed limits (64 households and 128 open debts for everyone) that cannot be kept from filling where anyone may sign up, so whoever runs this installation has turned it off. Debts between households can still be kept on paper.'
type Offer = RailCfg & { settleUp?: boolean }
/** Whether this installation offers Settle up (QED_SETTLE_UP, read once at start; on unless set to off). */
export const offered = (cfg: { settleUp?: boolean }): boolean => cfg.settleUp !== false
export function requireOffered(cfg: { settleUp?: boolean }): void { if (!offered(cfg)) throw new AppError(404, 'not_offered', NOT_OFFERED) }
const LEFT_KEY = (ws: string) => `clearing.left:${ws}`
export const LEFT_WORDS = 'This household left Settle up. Leaving is permanent on this clearing house: its place is not given back, and no household can ask it for money there.'
/** R15 review F-9: switched off, nothing new; what is already owed can still be paid, read and left. */
export const CLOSED_WORDS = 'Settle up is closed on this installation: nothing new can be asked for, accepted or netted. You can still see your open debts, pay what you owe here, and leave.'
/**
 * GET /api/clearing/offer: for the links to Settle up (Spend, Earn): offered here, whether this household has left, and,
 * when it is switched off, whether this household is still a member that may pay or leave (the vault service is asked
 * only then).
 */
export async function clearingOffer(cfg: Offer, db: Db, ws: string): Promise<Json> {
  const left = !!db.get('SELECT 1 FROM meta WHERE key = ?', LEFT_KEY(ws))
  if (offered(cfg)) return { offered: true, left, leftWords: LEFT_WORDS }
  const v = vaultOf(db, ws)
  if (!v || left) return { offered: false, left, leftWords: LEFT_WORDS }
  const c = await must(cfg, 'GET', at(v, '/clearing')).catch(() => null)
  return { offered: false, left, leftWords: LEFT_WORDS, closed: c?.member === true && c?.left !== true, closedWords: CLOSED_WORDS }
}

/** GET /api/clearing: the household's part of the clearing house, its counterparties named by handle. */
export async function clearingView(cfg: Offer, db: Db, who: Asker): Promise<Json> {
  const v = vaultOf(db, who.workspaceId)
  if (!offered(cfg) && !v) return { offered: false, available: false, reason: NOT_OFFERED, paper: PAPER_WORDS }
  if (!v) return { available: false, reason: 'Settle up runs through the blockchain wallet, which this household has not set up yet.', paper: PAPER_WORDS }
  const c = await must(cfg, 'GET', at(v, '/clearing'))
  // remembered for the links elsewhere, so they can say so without asking the vault service
  if (c.left === true) db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING', LEFT_KEY(who.workspaceId), String(Date.now()))
  const obligations = ((c.obligations ?? []) as Json[]).map(({ counterpartyWorkspace, ...o }) => ({ ...o, counterpartyName: handleOf(db, wsOfRail(db, counterpartyWorkspace as string | null)) }))
  const claim = (k: Json, side: 'creditorWorkspace' | 'debtorWorkspace') => { const { creditorWorkspace: _c, debtorWorkspace: _d, ...rest } = k; return { ...rest, otherName: handleOf(db, wsOfRail(db, k[side] as string | null)) } }
  const claims = (c.claims ?? { incoming: [], outgoing: [] }) as { incoming: Json[]; outgoing: Json[] }
  // switched off: a household that never joined sees that it is not offered; a member sees what it owes, to pay or leave
  if (!offered(cfg)) {
    if (c.member !== true || c.left === true) return { offered: false, available: false, reason: NOT_OFFERED, paper: PAPER_WORDS, ...(c.left === true ? { left: true, leftWords: LEFT_WORDS } : {}) }
    return { ...c, offered: false, closed: true, closedWords: CLOSED_WORDS, available: true, leftWords: LEFT_WORDS, obligations, claims: { incoming: [], outgoing: [] }, preview: null, paper: PAPER_WORDS }
  }
  return { offered: true, available: true, leftWords: LEFT_WORDS, ...c, obligations, claims: { incoming: claims.incoming.map((k) => claim(k, 'creditorWorkspace')), outgoing: claims.outgoing.map((k) => claim(k, 'debtorWorkspace')) }, paper: PAPER_WORDS }
}

const shown = (action: string, extra: Json = {}): Json => ({ clearing: { action, ...extra } })

/** POST /api/clearing/claims { debtor: "@handle", amount: "10.12", dueInDays, memo } */
export async function claimClearing(cfg: Offer, db: Db, who: Asker, raw: unknown, now: number): Promise<Json> {
  requireOffered(cfg)
  const b = (raw ?? {}) as Json
  if (typeof b !== 'object' || Object.keys(b).some((k) => !['debtor', 'amount', 'dueInDays', 'memo'].includes(k))) throw bad('A claim is { debtor, amount, dueInDays, memo }.')
  const handle = typeof b.debtor === 'string' ? b.debtor.trim().toLowerCase().replace(/^@/, '').slice(0, 40) : ''
  if (!handle) throw bad('Name the household that owes you by its handle, for example @asha.')
  if (typeof b.amount !== 'string' || !AMOUNT.test(b.amount.trim()) || Number(b.amount) <= 0) throw bad('The amount is in test rupees, more than 0, with at most two decimals, for example 10.12.')
  const days = Number(b.dueInDays)
  if (!Number.isInteger(days) || days < 0 || days > 365) throw bad('Say in how many days it is due: a whole number from 0 to 365.')
  const memo = typeof b.memo === 'string' ? b.memo.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120) : ''
  if (!memo) throw bad('Say what the money is for, in a few words.')
  mustVault(db, who.workspaceId)
  const other = db.get<{ id: string }>(`SELECT id FROM users WHERE handle = ? AND kind = 'person'`, handle)
  if (other?.id === who.workspaceId) throw new AppError(422, 'self_obligation', 'A household cannot owe itself. Name another household.')
  const ov = other ? vaultOf(db, other.id) : null
  if (!other || !ov) throw refused('debtor_unavailable', 'No household with a blockchain wallet can be asked under that handle. Check the handle with them, or keep the debt on paper.')
  if (linked(db, who.workspaceId, other.id)) throw refused('same_principal', 'That household shares a member with this one: a debt between them is one person\'s money, and netting it would only cancel money with itself, so it is refused.')
  const view = await must(cfg, 'GET', at(ov, ''))
  const out = await proposeOnRail(cfg, db, who, 'clearing-claim', { debtor: String(view.ownerAccount), amount: b.amount.trim(), dueInDays: days, memo }, now, shown('claim', { debtor: `@${handle}` }))
  audit(db, now, who.workspaceId, 'owner', 'clearing.claim', String((out.proposal as Json).id), {})
  return out
}

/** POST /api/clearing/claims/:hash/accept: the debtor accepts a claim addressed to it, exactly as signed. */
export async function acceptClearingClaim(cfg: Offer, db: Db, who: Asker, claimHash: string, now: number): Promise<Json> {
  requireOffered(cfg)
  if (!CLAIM_HASH.test(claimHash)) throw bad('A claim is named by its hash.')
  const v = mustVault(db, who.workspaceId)
  const c = await must(cfg, 'GET', at(v, '/clearing'))
  const k = (((c.claims as Json | undefined)?.incoming ?? []) as Json[]).find((x) => x.claimHash === claimHash)
  if (!k) throw new AppError(404, 'not_found', 'No claim waiting for this household has that hash.')
  const out = await proposeOnRail(cfg, db, who, 'clearing-issue', { claim: k.claim, signature: k.signature }, now, shown('accept', { creditor: handleOf(db, wsOfRail(db, k.creditorWorkspace as string | null)) }))
  audit(db, now, who.workspaceId, 'owner', 'clearing.accept', String((out.proposal as Json).id), { claimHash })
  return out
}

/** POST /api/clearing/obligations/:id/pay */
export async function payClearing(cfg: RailCfg, db: Db, who: Asker, id: string, now: number): Promise<Json> {
  if (!OBLIGATION.test(id) || id === '0') throw bad('A debt is named by its number.')
  mustVault(db, who.workspaceId)
  const out = await proposeOnRail(cfg, db, who, 'clearing-pay', { obligationId: id }, now, shown('pay', { obligation: id }))
  audit(db, now, who.workspaceId, 'owner', 'clearing.pay', String((out.proposal as Json).id), { obligation: id })
  return out
}

/** POST /api/clearing/leave */
export async function leaveClearing(cfg: RailCfg, db: Db, who: Asker, now: number): Promise<Json> {
  mustVault(db, who.workspaceId)
  const out = await proposeOnRail(cfg, db, who, 'clearing-leave', {}, now, shown('leave'))
  audit(db, now, who.workspaceId, 'owner', 'clearing.leave', String((out.proposal as Json).id), {})
  return out
}

/** POST /api/clearing/net { key }: no passkey; the contract checks the netting, and anyone may submit one it accepts. */
export async function netClearing(cfg: Offer, db: Db, who: Asker, raw: unknown, now: number): Promise<Json> {
  requireOffered(cfg)
  const key = typeof (raw as Json | null)?.key === 'string' && KEY.test((raw as Json).key as string) ? ((raw as Json).key as string) : ''
  if (!key) throw bad('The request is missing its key.')
  const v = mustVault(db, who.workspaceId)
  const accepted = await must(cfg, 'POST', at(v, '/clearing/net'), {}, { 'Idempotency-Key': `ui-${key}` })
  audit(db, now, who.workspaceId, 'owner', 'clearing.net', String(accepted.jobId), {})
  return { jobId: accepted.jobId, kind: accepted.kind, status: accepted.status, duplicate: accepted.duplicate ?? false }
}
