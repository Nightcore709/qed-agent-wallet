/**
 * The doors (R17, ADR-1, R4-3). In a sandbox or live store a refusal happens AT THE DOOR, before any side effect (an order row, a venue fill, a hold, an
 * approval created or used, a quote, a proposal); the ledger's own guard (server/ledger.ts) is the last line and is never the first. server/mode.ts DOORS is
 * the one table: every outside kind, and the routes and steps that lead to it. This module asks it, of the STORE's own mode.
 */
import type { Db } from './core.ts'
import { NoPartnerBacking } from './ledger.ts'
import { classifyRoute, paperSourceRefusal, storeMode } from './mode.ts'

/** Throws the typed refusal when this store's mode does not allow an entry of this kind. Called before anything is written. */
export function assertDoorOpen(db: Pick<Db, 'get'>, kind: string): void {
  if (paperSourceRefusal(storeMode(db), kind) !== null) throw new NoPartnerBacking(kind)
}

/**
 * The refusal a route must answer with, or null. In a store whose mode takes no outside value: a route behind a door is refused; so is a changing route that is
 * classified NOWHERE (default deny, so a route added unseen is closed until someone classifies it). In paper nothing is refused.
 */
export function routeRefusal(db: Pick<Db, 'get'>, method: string, path: string): { code: string; message: string; door: string } | null {
  const sentence = paperSourceRefusal(storeMode(db), 'buy')
  if (!sentence) return null
  const c = classifyRoute(method, path)
  if (c && c.kind !== 'door') return null
  return { code: 'no_partner_backing', message: sentence, door: c ? c.door.id : 'unclassified' }
}
