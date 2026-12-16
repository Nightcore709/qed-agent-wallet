/**
 * The PAPER flavour of the Paid services port (R17 CUSTODY lane; ADR-3 section 2, agent commerce): today's two simulated paywalled services and the desk that buys from
 * them (server/commerce.ts: the quote compare, the mandate's checks, the engine's paper-rail payment, the delivery against the payment's reference) behind the port.
 * It wraps and changes nothing: `pay` is `purchase()` itself, so the mandate (its limits, its services, its expiry), the dispute pause, the engine's own policy and the
 * one-delivery-per-reference rule apply exactly as they do on the Agent commerce page.
 *
 *   price(service)   `service` is `<serviceId>/<sku>` (for example `sim-beta/fund-digest`): the service's own 402 quote, read strictly, in rupees as an exact Amount.
 *   pay              `quoteId` must be one this instance quoted and not expired, `amount` must equal it, `mandateRef` must be the id of the household's ACTIVE mandate
 *                    (a different or lapsed one is refused before anything is bought); the purchase's own idempotency key is the port's key, so a repeat finds the first.
 *                    paid = delivered; refused = the desk refused or the payment failed; in-doubt = still paying, or paid and not delivered (never paid again).
 * No outbox row is written (lead's hold of 10 Dec); the live flavour (an x402 facilitator on a test network) is not built: see the lane note.
 */
import { amount } from '../../shared/instrument.ts'
import { CallFailure, type Amount, type Keyed, type ProviderRef } from '../ports/common.ts'
import type { PaidServicesPort, ServicePayment, ServicePrice } from '../ports/paid-services.ts'
import { compareQuotes, purchase } from '../commerce.ts'
import { activeMandate } from '../commerce-mandate.ts'
import { PRODUCTS } from '../commerce-sim.ts'
import { createHash } from 'node:crypto'
import { AppError, audit } from '../core.ts'
import type { Ctx } from '../types.ts'

const INR = { id: 'iso4217:INR', exponent: 2 } as Parameters<typeof amount>[0]
const inrPaise = (p: number): Amount => amount(INR, p)

export class PaperPaidServices implements PaidServicesPort {
  private readonly quoted = new Map<string, { serviceId: string; sku: string; amount: number; expiresAt: number }>()
  private readonly ctx: Ctx
  private readonly ws: string
  private readonly opts: { waitMs?: number; pump?: () => Promise<void> }
  constructor(ctx: Ctx, ws: string, opts: { waitMs?: number; pump?: () => Promise<void> } = {}) { this.ctx = ctx; this.ws = ws; this.opts = opts }

  async price(service: string): Promise<ServicePrice> {
    const [serviceId, sku, extra] = service.split('/')
    if (!serviceId || !sku || extra !== undefined || !PRODUCTS.some((p) => p.sku === sku)) throw new CallFailure('refused', 'A service is named <serviceId>/<sku>, for example sim-beta/fund-digest.', { code: 'bad_service' })
    const c = await compareQuotes(this.ctx, this.ws, sku)
    const q = c.quotes.find((x) => x.serviceId === serviceId)
    if (!q) throw new CallFailure('refused', 'QED knows no such service.', { code: 'unknown_service' })
    if (!q.ok || q.amount === null || q.quoteId === null || q.expiresAt === null) throw new CallFailure('in-doubt', q.error ?? 'The service gave no usable quote.', { code: 'no_quote' })
    this.quoted.set(q.quoteId, { serviceId, sku, amount: q.amount, expiresAt: q.expiresAt })
    return { service, price: inrPaise(q.amount), quoteId: q.quoteId, expiresAt: q.expiresAt }
  }

  async pay(req: Keyed<{ quoteId: ProviderRef; mandateRef: string; amount: Amount }>): Promise<ServicePayment> {
    const q = this.quoted.get(req.quoteId)
    if (!q) throw new CallFailure('refused', 'That quote was not given by this desk.', { code: 'unknown_quote' })
    if (this.ctx.clock.now() > q.expiresAt) throw new CallFailure('refused', 'That quote has expired.', { code: 'quote_expired' })
    if (req.amount.instrument !== 'iso4217:INR' || req.amount.exponent !== 2 || req.amount.minor !== BigInt(q.amount)) throw new CallFailure('refused', 'The amount is not the quoted price.', { code: 'amount_mismatch' })
    const m = activeMandate(this.ctx.db, this.ws, this.ctx.clock.now())
    if (!m || m.id !== req.mandateRef) throw new CallFailure('refused', 'There is no active mandate with that reference.', { code: 'no_mandate' })
    if (req.idempotencyKey.length > 100) throw new CallFailure('refused', 'The desk takes a key of at most 100 characters.', { code: 'bad_key' })
    // the key names the whole request: (quote id, mandate reference, amount) are hashed, as the escrow flavour does; the desk's own key check also compares product, service and price
    const h = createHash('sha256').update(JSON.stringify([req.quoteId, req.mandateRef, String(req.amount.minor)])).digest('hex')
    const earlier = this.ctx.db.get<{ detail_json: string }>('SELECT detail_json FROM audit WHERE action = ? AND subject = ? AND user_id = ? ORDER BY id LIMIT 1', 'paid.port.pay', req.idempotencyKey, this.ws)
    if (earlier && (JSON.parse(earlier.detail_json) as { hash: string }).hash !== h) throw new CallFailure('refused', 'That idempotency key was used for a different request.', { code: 'idempotency_conflict' })
    let p
    try { p = await purchase(this.ctx, this.ws, { sku: q.sku, serviceId: q.serviceId, idempotencyKey: req.idempotencyKey, expectedAmount: q.amount }, this.opts) } catch (e) { if (e instanceof AppError) throw new CallFailure('refused', e.message, { code: e.code, status: e.status }); throw e }
    if (!earlier) audit(this.ctx.db, this.ctx.clock.now(), this.ws, 'qed', 'paid.port.pay', req.idempotencyKey, { hash: h, paymentId: p.id })
    const state: ServicePayment['state'] = p.state === 'paid' ? 'paid' : p.state === 'refused' || p.state === 'failed' ? 'refused' : 'in-doubt'
    return { paymentId: p.id, state, receiptRef: p.state === 'paid' ? p.id : null, amount: p.state === 'paid' && p.amount !== null ? inrPaise(p.amount) : null }
  }
}
