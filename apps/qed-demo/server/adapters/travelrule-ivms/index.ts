/**
 * The Travel rule port over QED's own contract (simulator only). ADR-3 section 2 asks for "the interface and a simulator" and the study names no provider: the
 * registered partner's travel-rule network is the supplier (US-033, EU-026, IN-063), and a real network's adapter does not exist until the owner's partner is
 * known. So: NO test-environment, NO live flavour; the transfer is closed in `live` mode. Notabene's developer pages (https://devx.notabene.id) were looked at
 * and their API reference could not be listed from the public index in the time available: NOT READ, and no claim is made about them. The payload is shaped
 * after the interVASP Messaging Standard's originator and beneficiary parts (https://www.intervasp.org/, read 10 Dec 2026 only as a landing page): not a claim of IVMS 101.
 *
 * What the adapter enforces, for the reader of the rules: both parties carry a name, an account reference and a two-letter country; the amount is exact (integer
 * minor units as text, never a number); the counterparty provider is named. WHETHER a transfer needs this at all (US $3,000, EU for every crypto transfer, the
 * partner's format) is the flow's and the partner's: needs legal review (study IN-063, US-033, EU-026).
 */
import { CallFailure, type Abilities, type Party } from '../../ports/common.ts'
import type { TravelRulePort, TravelRuleRecord } from '../../ports/travel-rule.ts'
import { isRecord, jsonCall, str } from '../json-call.ts'
import type { AdapterContext, AdapterInstance, AdapterModule } from '../types.ts'

export const abilities: Abilities = {
  lookupByReference: false, idempotency: { supported: false, windowMs: null }, refunds: false, partFills: false, webhooks: false, statements: false, retentionMs: null,
  source: [{ url: 'https://www.intervasp.org/', readOn: '2026-12-10' }],
}
const STATES = new Set(['sent', 'acknowledged', 'rejected'])
const SIM_TOKEN = 'sim-travel-rule-token'
const COUNTRY = /^[A-Z]{2}$/

export function createTravelRule(ctx: AdapterContext): AdapterInstance {
  const headers = { Authorization: `Bearer ${ctx.secret ?? SIM_TOKEN}` }
  const party = (p: Party, who: string) => {
    if (typeof p.name !== 'string' || p.name.trim().length < 2 || p.name.length > 140 || typeof p.accountRef !== 'string' || p.accountRef.length < 1 || p.accountRef.length > 100 || p.country === null || !COUNTRY.test(p.country)) throw new CallFailure('refused', `The ${who} needs a name, an account reference and a two-letter country: nothing was sent.`)
    return { name: p.name.trim(), accountRef: p.accountRef, country: p.country }
  }
  const record = (b: unknown): TravelRuleRecord => {
    const o = isRecord(b) ? b : {}
    const id = str(o.recordId)
    if (!id) throw new CallFailure('in-doubt', 'The network\'s answer named no record.')
    return { recordId: id, state: typeof o.state === 'string' && STATES.has(o.state) ? (o.state as TravelRuleRecord['state']) : 'unknown' }
  }
  const port: TravelRulePort = {
    async send(req) {
      if (!/^[1-9]\d{0,30}$/.test(req.amount.minor.toString())) throw new CallFailure('refused', 'The amount of a travel-rule record is a positive whole number of minor units: nothing was sent.')
      if (typeof req.counterpartyProvider !== 'string' || req.counterpartyProvider.length < 2 || req.counterpartyProvider.length > 100) throw new CallFailure('refused', 'The counterparty provider is not named: nothing was sent.')
      const body = { transferRef: req.transferRef, amount: { instrument: req.amount.instrument, exponent: req.amount.exponent, minor: req.amount.minor.toString() }, originator: party(req.originator, 'originator'), beneficiary: party(req.beneficiary, 'beneficiary'), counterpartyProvider: req.counterpartyProvider }
      const r = await jsonCall(ctx.transport, 'The travel-rule network', `${ctx.baseUrl}/v1/transfers`, { method: 'POST', headers, body }, [201], { refused: [400, 401, 403, 422] })
      return record(r.body)
    },
    async status(recordId) {
      if (!/^trr_\d{6}$/.test(recordId)) throw new CallFailure('refused', 'That is not a travel-rule record id.')
      const r = await jsonCall(ctx.transport, 'The travel-rule network', `${ctx.baseUrl}/v1/transfers/${recordId}`, { method: 'GET', headers }, [200], { refused: [400, 401, 403, 404] })
      return record(r.body)
    },
  }
  return { ports: { 'travel-rule': port } }
}

export const adapter: AdapterModule = {
  id: 'travelrule-ivms', name: 'Travel rule (QED\'s own contract, simulator only)', ports: ['travel-rule'], abilities,
  flavours: { simulator: { path: '/travelrule-ivms' }, 'test-environment': null, live: null },
  create: createTravelRule,
}
