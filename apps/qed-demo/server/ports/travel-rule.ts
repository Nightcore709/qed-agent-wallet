/** Travel rule port (ADR-3 section 2): originator and beneficiary data for transfers between providers. The interface and a simulator. */
import { definePort, type Amount, type Keyed, type PartyRef, type ProviderRef, type Resolved } from './common.ts'

export interface TravelRuleRecord { readonly recordId: ProviderRef; readonly state: 'sent' | 'acknowledged' | 'rejected' | 'unknown' }
export interface TravelRuleSend { readonly transferRef: string; readonly amount: Amount; readonly originator: PartyRef; readonly beneficiary: PartyRef; readonly counterpartyProvider: string }
export interface TravelRulePort {
  send(req: Keyed<Resolved<TravelRuleSend>>): Promise<TravelRuleRecord>
  status(recordId: ProviderRef): Promise<TravelRuleRecord>
}
export const PORT = definePort({ id: 'travel-rule', reads: ['status'], changes: ['send'] })
