/**
 * The operator console's routes (R17 OPS): every one under /api/ops/, registered for the person (an operator acts as a person, never in a
 * household's role), in the one part `ops` (server/parts-table.ts), each declared in server/route-parts.ts. server/api.ts holds one line per
 * route that calls the handler here with the request's fields; nothing else of the console lives in api.ts.
 *
 * Every handler asks `requireOperator` first: a signed-out visitor never reaches one (the dispatcher answers 401), and a household, or a
 * person the owner did not list, is refused 403 in words that say nothing of the console's rules (server/ops/ops-routes.r17-ops.test.ts
 * walks every route). The one exception is GET /api/ops/me for a person ON the owner's list, who is told what they still lack.
 *
 * Views of personal data are rows of the operators' audit chain. A list view is recorded once per operator and view in 15 minutes (the
 * screens refresh it); a view of one household, claim or case is recorded every time, with the reason the operator typed.
 */
import type { Session } from '../auth.ts'
import type { Config, Db } from '../core.ts'
import { AppError, notFound } from '../core.ts'
import { beginReauth, finishReauth, type RelyingParty } from '../passkeys.ts'
import { storeMode } from '../mode.ts'
import type { Ctx } from '../types.ts'
import { isOperator, operators } from '../operators.ts'
import { type Operator, type OperatorDirectory, requireOperator, requireSees, standing } from './access.ts'
import { appendOps, opsAuditPage, verifyOpsAudit } from './audit-chain.ts'
import { approvalProblem, approveProposal, assertionFrom, draftProposal, opsChallenge, proposalProof, proposalRow, proposalsFor, submitProposal, viewOf, withdrawProposal } from './four-eyes.ts'
import { docOf } from './proof.ts'
import { claimDetail, claimsList, recordClaimStep } from './claims.ts'
import { lookUp, pauseHousehold } from './households.ts'
import { askForHelp, recoveryCases } from './recovery.ts'
import { approveBeginRes, approveFinish, outboxRows, proposeBegin, proposeFinish } from './outbox-console.ts'
import { operatorIdentity } from './identity.ts'
import { readiness } from '../readiness.ts'
import type { KindDeps } from './kinds.ts'
import { ACTS, allGrants, does, KINDS, type Kind, mayApprove, mayPropose, opsSettings, type OpsSettings, rolesOf, sees, VIEWS } from './roles.ts'

/** What a console route is given from the request (server/api.ts builds it). */
export interface OpsReq { ctx: Ctx; cfg: Config; db: Db; now: number; personId: string; session: Session; body: Record<string, unknown>; query: URLSearchParams; params: string[]; ip: string; rp: RelyingParty }
/** Where the console learns who is listed and enrolled, and the owner's settings. */
export interface OpsDeps { directory(cfg: Config, db: Db): OperatorDirectory; settings(): OpsSettings }

/**
 * This build's sources. The money mode's stage 2 (server/operators.ts) keeps the owner's operator list, by person id (`QED_OPERATORS` gates
 * enrolment there), and each enrolment with the passkey recorded at it. A person is listed when they are enrolled there, and their enrolment
 * is that passkey; a person with no passkey recorded is listed but not enrolled. Nothing here marks anyone verified: the identity check is
 * server/ops/identity.ts's, and without it nobody stands.
 */
export const operatorDirectory = (db: Db): OperatorDirectory => ({
  listed: (personId) => isOperator(db, personId),
  enrolment: (_db, personId) => { const o = operators(db).find((x) => x.personId === personId); return o && o.credentialId ? { credentialId: o.credentialId, enrolledAt: o.enrolledAt } : null },
})
export const BUILD_DEPS: OpsDeps = { directory: (_cfg, db) => operatorDirectory(db), settings: () => opsSettings(process.env) }

/**
 * One row for every look at a list, every time, with the page asked for. There is no spacing and no coalescing: a screen that refreshes writes
 * a row each time, and an operator paging through the log writes a row for each page (a coalescing window would let a whole log be read under one).
 */
function listed(db: Db, op: Operator, view: string, why: string, now: number, ip: string, data: Record<string, unknown> = {}): void {
  appendOps(db, { who: op.personId, role: op.roles.join('+'), action: `${view}.list`, subject: null, why, data }, now, ip)
}

export function opsHandlers(d: OpsDeps = BUILD_DEPS) {
  const deps = (r: OpsReq): KindDeps => ({ dir: d.directory(r.cfg, r.db), settings: d.settings(), ctx: r.ctx })
  const operator = (r: OpsReq): { op: Operator; k: KindDeps } => { const k = deps(r); return { op: requireOperator(r.db, k.dir, k.settings, r.session, r.personId), k } }
  const ctxOf = (done: { context: Record<string, unknown> }) => done.context as { ops?: string; id?: string; body?: string; hash?: string }

  return {
    /** Who you are in the console: your roles, and what they let you see and do. A person on the owner's list who does not yet stand is told what is missing. */
    me(r: OpsReq) {
      const k = deps(r)
      const st = standing(r.db, k.dir, k.settings, r.personId)
      if (!st.operator) {
        if (st.missing.includes('listed')) throw new AppError(403, 'not_an_operator', 'This is QED\'s operator console. It is open only to QED\'s operators.')
        return { operator: false, missing: st.missing, identity: st.identityWhy, roles: rolesOf(r.db, k.settings, r.personId), mode: storeMode(r.db) }
      }
      const op = requireOperator(r.db, k.dir, k.settings, r.session, r.personId)
      return {
        operator: true, personId: op.personId, roles: op.roles, designations: op.designations, mode: storeMode(r.db), recovery: k.settings.recovery ? 'on' : 'off',
        sees: VIEWS.filter((v) => sees(op.roles, v)), does: (Object.keys(ACTS) as (keyof typeof ACTS)[]).filter((a) => does(op.roles, a)),
        proposes: (Object.keys(KINDS) as Kind[]).filter((x) => mayPropose(op.roles, x)), approves: (Object.keys(KINDS) as Kind[]).filter((x) => mayApprove(op.roles, x)),
      }
    },

    /** The operators (admin): who is listed, enrolled and checked, and the roles in force. No household data. */
    operators(r: OpsReq) {
      const { op, k } = operator(r)
      requireSees(op, 'operators')
      listed(r.db, op, 'operators', 'Viewed the list of operators', r.now, r.ip)
      const people = new Set<string>([...k.settings.admins, ...allGrants(r.db).map((g) => g.personId)])
      return {
        operators: [...people].sort().map((p) => {
          const st = standing(r.db, k.dir, k.settings, p), id = operatorIdentity(r.db, p)
          return { personId: p, roles: rolesOf(r.db, k.settings, p), stands: !!st.operator, missing: st.missing, identity: { verified: id.verified, provider: id.provider, decidedAt: id.decidedAt, why: id.why }, grants: allGrants(r.db).filter((g) => g.personId === p).map((g) => ({ role: g.role, designation: g.designation, appointment: g.appointment, grantedAt: g.grantedAt, grantedBy: g.grantedBy })) }
        }),
      }
    },

    /** The four-eyes queue: proposals of the kinds your roles propose or approve. */
    proposals(r: OpsReq) {
      const { op, k } = operator(r)
      requireSees(op, 'proposals')
      listed(r.db, op, 'proposals', 'Viewed the four-eyes queue', r.now, r.ip, { open: r.query.get('open') === '1' })
      return { proposals: proposalsFor(r.db, k, op, r.now, { open: r.query.get('open') === '1' }) }
    },
    proposal(r: OpsReq) {
      const { op, k } = operator(r)
      requireSees(op, 'proposals')
      const p = proposalRow(r.db, r.params[0] ?? '')
      if (!p || !(mayPropose(op.roles, p.kind as Kind) || mayApprove(op.roles, p.kind as Kind))) throw notFound('That proposal')
      // a proposal names a household, a person or a case: its detail is a look at personal data, recorded every time
      appendOps(r.db, { who: op.personId, role: op.roles.join('+'), action: 'proposal.view', subject: `proposal:${p.id}`, why: 'Opened a proposal', data: { kind: p.kind } }, r.now, r.ip)
      return { proposal: { ...viewOf(r.db, k, op, p, r.now), body: docOf(p) } }
    },

    /** Step one of proposing: the server drafts the document and asks the proposer's enrolled passkey to sign its hash. */
    async proposeBegin(r: OpsReq) {
      const { op, k } = operator(r)
      const draft = draftProposal(r.db, k, op, { kind: r.body.kind, target: r.body.target, params: r.body.params, why: r.body.why }, r.now)
      const ask = await beginReauth(r.db, r.rp, op.personId, 'approval', draft.challenge, { ops: 'propose', id: draft.id, body: draft.body, hash: draft.hash }, r.now, [op.credentialId])
      return { ...ask, proposal: { id: draft.id, hash: draft.hash, body: draft.doc } }
    },
    /** Step two: the signature comes back; the proposal is stored with it. */
    async propose(r: OpsReq) {
      operator(r) // a household or an unlisted person is refused before any passkey step is taken
      const done = await finishReauth(r.db, r.rp, r.session, 'approval', { challengeId: r.body.challengeId, response: r.body.response }, r.now, r.ip)
      const { op, k } = operator(r) // asked AFTER the passkey prompt: a role ended while the prompt was open ends what it would have signed
      const c = ctxOf(done)
      if (c.ops !== 'propose' || typeof c.id !== 'string' || typeof c.body !== 'string' || typeof c.hash !== 'string') throw new AppError(409, 'wrong_challenge', 'That signature was not made for a proposal.')
      const p = submitProposal(r.db, k, op, { id: c.id, body: c.body, hash: c.hash }, assertionFrom(r.body.response), r.now, r.ip)
      return { proposal: viewOf(r.db, k, op, p, r.now) }
    },

    /** Step one of approving: checked first, then the approver's enrolled passkey is asked to sign the approve challenge over the same hash. */
    async approveBegin(r: OpsReq) {
      const { op, k } = operator(r)
      const p = proposalRow(r.db, r.params[0] ?? '')
      if (!p) throw notFound('That proposal')
      const unsound = proposalProof(r.db, p)
      if (unsound.length) throw new AppError(409, 'proposal_unsound', `That proposal does not prove itself: ${unsound.join('; ')}.`)
      const problem = approvalProblem(r.db, k, op, p, r.now)
      if (problem) throw new AppError(403, 'cannot_approve', `You cannot approve it: ${problem}.`)
      const ask = await beginReauth(r.db, r.rp, op.personId, 'approval', opsChallenge('approve', p.id, p.doc_hash), { ops: 'approve', id: p.id, hash: p.doc_hash }, r.now, [op.credentialId])
      return { ...ask, proposal: viewOf(r.db, k, op, p, r.now) }
    },
    async approve(r: OpsReq) {
      operator(r) // a household or an unlisted person is refused before any passkey step is taken
      const id = r.params[0] ?? ''
      const done = await finishReauth(r.db, r.rp, r.session, 'approval', { challengeId: r.body.challengeId, response: r.body.response }, r.now, r.ip)
      const { op, k } = operator(r) // asked AFTER the passkey prompt (which can take minutes): the approver's roles and standing are those of this moment
      const c = ctxOf(done)
      if (c.ops !== 'approve' || c.id !== id || c.hash !== proposalRow(r.db, id)?.doc_hash) throw new AppError(409, 'wrong_challenge', 'That signature was not made to approve this proposal.')
      const out = approveProposal(r.db, k, op, id, assertionFrom(r.body.response), r.now, r.ip)
      return { ...out, proposal: viewOf(r.db, k, op, proposalRow(r.db, id)!, r.now) }
    },
    withdraw(r: OpsReq) {
      const { op, k } = operator(r)
      const p = withdrawProposal(r.db, op, r.params[0] ?? '', r.body.why, r.now, r.ip)
      return { proposal: viewOf(r.db, k, op, p, r.now) }
    },

    /** A household by an exact handle, e-mail address or id, with the reason (support, compliance). A POST: nothing personal goes in a URL. */
    households(r: OpsReq) {
      const { op } = operator(r)
      return { households: lookUp(r.db, op, r.body.q, r.body.why, r.now, r.ip) }
    },
    /** Support pauses what QED does on its own for a household (O-22: alone, no passkey; protective selling continues; only the household resumes). */
    pause(r: OpsReq) {
      const { op } = operator(r)
      return { household: pauseHousehold(r.ctx, op, r.params[0] ?? '', { because: r.body.because, why: r.body.why }, r.now, r.ip) }
    },
    /** The claims with their clocks (support, finance, compliance): no reason text, no payee. */
    claims(r: OpsReq) {
      const { op } = operator(r)
      requireSees(op, 'claims') // asked before the view is recorded: a refused view leaves no row
      listed(r.db, op, 'claims', 'Viewed the list of claims', r.now, r.ip)
      return { claims: claimsList(r.db, op, r.now) }
    },
    /** One claim in full, with the reason (support, compliance): recorded every time. */
    claim(r: OpsReq) {
      const { op } = operator(r)
      return { claim: claimDetail(r.db, op, r.params[0] ?? '', r.body.why, r.now, r.ip) }
    },
    claimStep(r: OpsReq) {
      const { op } = operator(r)
      return { claim: recordClaimStep(r.db, op, r.params[0] ?? '', { step: r.body.step, kind: r.body.kind, why: r.body.why }, r.now, r.ip) }
    },

    /** Operator outbox rows (finance): the calls that wait for an operator and any resolution proposed for them. */
    outbox(r: OpsReq) { const { op } = operator(r); return outboxRows(r.db, op, r.now, r.ip) },
    /** The whole readiness answer, with the installation's detail a person's page leaves out (G-WALK W-13): any operator, nobody else. */
    readiness(r: OpsReq) { operator(r); return readiness() },
    outboxProposeBegin(r: OpsReq) { const { op, k } = operator(r); return proposeBegin(r, op, k) },
    outboxPropose(r: OpsReq) { const { op, k } = operator(r); return proposeFinish(r, op, k, () => operator(r).op) },
    outboxApproveBegin(r: OpsReq) { const { op, k } = operator(r); return approveBeginRes(r, op, k) },
    outboxApprove(r: OpsReq) { const { op, k } = operator(r); return approveFinish(r, op, k, () => operator(r).op) },

    /** Operator-assisted recovery: whether the owner has switched it on, and the cases (support, compliance, admin). Never a key, a link or a code. */
    recovery(r: OpsReq) {
      const { op, k } = operator(r)
      requireSees(op, 'recovery') // asked before the view is recorded: a refused view leaves no row
      listed(r.db, op, 'recovery', 'Viewed the recovery cases', r.now, r.ip)
      return recoveryCases(r.db, op, k.settings, r.now)
    },

    /**
     * The operators' audit log, the newest rows first, a page at a time (`before` is the id of the oldest row already shown). The chain is
     * reported from its last signed checkpoint, never recomputed whole at a view (server/ops/audit-chain.ts). Every page asked for is a row.
     */
    audit(r: OpsReq) {
      const { op } = operator(r)
      requireSees(op, 'audit')
      const before = Number(r.query.get('before') ?? 0)
      const cursor = Number.isSafeInteger(before) && before > 0 ? before : 0
      listed(r.db, op, 'audit', 'Viewed the operators\' audit log', r.now, r.ip, { before: cursor })
      const page = opsAuditPage(r.db, { before: cursor, limit: 50 })
      return { chain: verifyOpsAudit(r.db), next: page.next, rows: page.rows.map((x) => ({ id: x.id, seq: x.seq, at: x.ts, who: x.who, role: x.role, action: x.action, subject: x.subject, why: x.why, hash: x.hash })) }
    },
  }
}

export const ops = opsHandlers()

/**
 * The person's half of an operator-assisted recovery (O-5), signed out, from today's recovery link: refused unless the owner has switched
 * the feature on. Not an operator route: it is registered under /api/auth/recovery/link/ beside today's recovery steps.
 */
export const assistedRecoveryAsk = (r: Pick<OpsReq, 'db' | 'body' | 'ip' | 'now'>, d: OpsDeps = BUILD_DEPS) => askForHelp(r.db, d.settings(), r.body.token, r.ip, r.now)
