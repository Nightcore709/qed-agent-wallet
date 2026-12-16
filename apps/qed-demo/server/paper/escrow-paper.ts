/**
 * The PAPER flavour of the Escrow and clearing port (R17 CUSTODY lane; ADR-3 section 2): today's paper escrow desk (server/escrow.ts, reached through server/owner.ts
 * as the household reaches it) behind the port's words. It wraps; it changes nothing in the desk: every rule of the terms, roles, deadlines, disputes and the one
 * ledger entry per milestone (reference `earn:<milestone>`) stays exactly where it is, and an action the desk refuses is refused here with the desk's own words.
 *
 *   hold      opens a paper job on ONE milestone, on the terms it was shown (`releaseConditions` is the JSON of the same request `createJob` takes, with `termsHash`
 *             and `accept`: a hold on terms nobody read is refused, as the page refuses it). payerRef is `paper-client`, payeeRef the household (the earner).
 *   release   the paper client accepts the submitted work (or gives way in a dispute): the milestone's whole amount goes to the earner.
 *   refund    the paper client takes the money back (the desk allows it only where its terms do).
 *   settle    both sides settle by agreement on a split (the desk's `settleByAgreement`, once for each side, so the two offers are the desk's own records).
 *   get       the milestone's state, read.
 * Idempotency is the audit trail's: each change writes one `escrow.port.<op>` audit row with the key as its subject and the request's hash; the same key with the
 * same request returns what it returned, the same key with another request is refused, and a key never repeats a money step. No outbox row is written (the lead's
 * hold of 10 Dec: flows are not wired to the outbox until the framework's approval fix lands; the flows that will need it are listed in the lane report).
 * The wallet-service (chain) flavour is NOT built: see the lane note.
 */
import { createHash } from 'node:crypto'
import { amount } from '../../shared/instrument.ts'
import type { Amount, Keyed, ProviderRef } from '../ports/common.ts'
import { CallFailure } from '../ports/common.ts'
import type { Escrow, EscrowPort } from '../ports/escrow.ts'
import { AppError, audit, type Db } from '../core.ts'
import { clientPaper, settleByAgreement } from '../escrow.ts'
import { createJob } from '../owner.ts'
import type { Ctx } from '../types.ts'

const INR = { id: 'iso4217:INR', exponent: 2 } as Parameters<typeof amount>[0]
const inrPaise = (p: number): Amount => amount(INR, p)
const paiseOf = (a: Amount): number => {
  if (a.instrument !== 'iso4217:INR' || a.exponent !== 2 || a.minor <= 0n || a.minor > 100_000_000_000n) throw new CallFailure('refused', 'Paper escrow is held in the household\'s own currency, in minor units, from 1 up to 100,000,000,000.')
  return Number(a.minor)
}
const hashOf = (v: unknown): string => createHash('sha256').update(JSON.stringify(v)).digest('hex')
const STATE: Record<string, Escrow['state']> = { funded: 'held', submitted: 'held', disputed: 'held', 'refund-asked': 'held', released: 'released', refunded: 'refunded', split: 'settled' }

export class PaperEscrow implements EscrowPort {
  private readonly ctx: Ctx
  private readonly ws: string
  constructor(ctx: Ctx, ws: string) { this.ctx = ctx; this.ws = ws }
  private get db(): Db { return this.ctx.db }

  private row(id: string): { id: string; amount: number; state: string } {
    const r = this.db.get<{ id: string; amount: number; state: string }>('SELECT id, amount, state FROM earn_milestones WHERE id = ? AND user_id = ?', id, this.ws)
    if (!r) throw new CallFailure('refused', 'There is no such paper escrow in this household.', { code: 'unknown_escrow' })
    return r
  }
  private view(id: string): Escrow {
    const r = this.row(id)
    const state = STATE[r.state]
    if (!state) throw new CallFailure('refused', `This milestone is "${r.state}", which is not a paper escrow state.`, { code: 'not_paper' })
    return { escrowId: r.id, state, amount: inrPaise(r.amount) }
  }
  async get(escrowId: ProviderRef): Promise<Escrow> { return this.view(escrowId) }

  /** One keyed change: replay what the key already did, refuse a key reused for another request, else do it and write the audit row that is the key's record. */
  private async once(op: string, key: string, request: unknown, run: () => string): Promise<Escrow> {
    const h = hashOf(request)
    const earlier = this.db.get<{ detail_json: string }>('SELECT detail_json FROM audit WHERE action = ? AND subject = ? AND user_id = ? ORDER BY id LIMIT 1', `escrow.port.${op}`, key, this.ws)
    if (earlier) {
      const d = JSON.parse(earlier.detail_json) as { hash: string; escrowId: string }
      if (d.hash !== h) throw new CallFailure('refused', 'That idempotency key was used for a different request.', { code: 'idempotency_conflict' })
      return this.view(d.escrowId)
    }
    let id: string
    // round 2: every step of the change AND the audit row that is the key's record happen in ONE transaction: a failure leaves neither half behind (settle is two offers)
    try { id = this.db.tx(() => { const i = run(); audit(this.db, this.ctx.clock.now(), this.ws, 'qed', `escrow.port.${op}`, key, { hash: h, escrowId: i }); return i }) } catch (e) { if (e instanceof AppError) throw new CallFailure('refused', e.message, { code: e.code, status: e.status }); throw e }
    return this.view(id)
  }

  hold(req: Keyed<{ payerRef: string; payeeRef: string; amount: Amount; releaseConditions: string }>): Promise<Escrow> {
    return this.once('hold', req.idempotencyKey, { ...req, amount: String(req.amount.minor) }, () => {
      if (req.payerRef !== 'paper-client' || req.payeeRef !== this.ws) throw new AppError(400, 'bad_parties', 'On paper the payer must be "paper-client" (the household plays it) and the payee must be this household.')
      const paise = paiseOf(req.amount)
      let raw: Record<string, unknown>
      try { raw = JSON.parse(req.releaseConditions) as Record<string, unknown> } catch { throw new AppError(400, 'bad_terms', 'The release conditions are the JSON of the job\'s terms, as the page shows them.') }
      const ms = raw.milestones
      if (!Array.isArray(ms) || ms.length !== 1 || (ms[0] as { amount?: unknown }).amount !== paise) throw new AppError(400, 'bad_terms', 'A hold is one milestone, and its amount is the amount held.')
      const job = createJob(this.db, this.ws, raw, this.ctx.clock.now())
      if (job.state !== 'funded') throw new AppError(409, 'not_funded', 'The paper client has not accepted the terms: nothing is held.')
      return this.db.get<{ id: string }>('SELECT id FROM earn_milestones WHERE job_id = ?', job.id)!.id
    })
  }
  release(req: Keyed<{ escrowId: ProviderRef }>): Promise<Escrow> {
    return this.once('release', req.idempotencyKey, req, () => { this.row(req.escrowId); clientPaper(this.ctx, this.ws, req.escrowId, 'accept'); return req.escrowId })
  }
  refund(req: Keyed<{ escrowId: ProviderRef }>): Promise<Escrow> {
    return this.once('refund', req.idempotencyKey, req, () => { this.row(req.escrowId); clientPaper(this.ctx, this.ws, req.escrowId, 'refund'); return req.escrowId })
  }
  settle(req: Keyed<{ escrowId: ProviderRef; payerShare: Amount; payeeShare: Amount }>): Promise<Escrow> {
    return this.once('settle', req.idempotencyKey, { ...req, payerShare: String(req.payerShare.minor), payeeShare: String(req.payeeShare.minor) }, () => {
      const m = this.row(req.escrowId)
      const toEarner = req.payeeShare.minor, toClient = req.payerShare.minor
      if (toEarner < 0n || toClient < 0n || toEarner + toClient !== BigInt(m.amount)) throw new AppError(400, 'not_conserved', 'The two shares must add up to the escrow exactly.')
      const outcome = toEarner === 0n ? 'refunded' : toClient === 0n ? 'released' : 'split'
      const raw = { outcome, ...(outcome === 'split' ? { earnerPaise: Number(toEarner) } : {}) }
      settleByAgreement(this.ctx, this.ws, req.escrowId, { side: 'earner', ...raw })
      settleByAgreement(this.ctx, this.ws, req.escrowId, { side: 'client', ...raw })
      return req.escrowId
    })
  }
}
