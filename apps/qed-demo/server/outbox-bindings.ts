/**
 * What an approval authorises, per (approval purpose, port) (R17, ADR-3 A1, review round 2). The worker re-proves every row against this, and writeOutbox runs
 * the same rule before it spends the approval. A pair with no rule authorises nothing; a pair registered twice stops the process at load (so a lane cannot
 * replace another's rule); the rules are registered HERE, a module both writeOutbox (the API) and the worker load, so neither can run without them.
 * A port lane adds ONE `registerApprovalBinding` line below, in its own commit, with its flow's purpose.
 */
import { actionMatchesDocument, type ApprovalForProof } from './approval-proof.ts'
import { parse } from './core.ts'
import { PORTS } from './ports/index.ts'
import type { OutboxRow } from './outbox.ts'

/** Whether an approval of a purpose names exactly this row: null when it does, else a fixed reading of why not. */
export type ApprovalBinding = (a: ApprovalForProof, row: OutboxRow) => string | null
const bindings = new Map<string, ApprovalBinding>()
const keyOf = (purpose: string, port: string): string => `${purpose}|${port}`
export function registerApprovalBinding(purpose: string, port: string, rule: ApprovalBinding): void {
  const k = keyOf(purpose, port)
  if (bindings.has(k)) throw new Error(`An approval binding for ${purpose} on the ${port} port is already registered: a rule is never replaced.`)
  if (!PORTS.some((p) => p.id === port)) throw new Error(`There is no ${port} port.`)
  bindings.set(k, rule)
}
export const bindingFor = (purpose: string, port: string): ApprovalBinding | undefined => bindings.get(keyOf(purpose, port))
export const boundPairs = (): string[] => [...bindings.keys()].sort()

// An owner's order or payment (purpose `action`): the approval's document states the action as (kind, venue, parameters, economic id). The row is that action
// exactly when its operation is the kind, its provider is the venue, its request is the parameters, its economic id is the document's, and its key is the one
// derived from this approval (so the key cannot be chosen to match another call).
for (const p of PORTS) {
  if (!p.moving?.length) continue
  registerApprovalBinding('action', p.id, (a, row) => {
    if (!row.economic_id) return 'the row names no economic id, so it cannot be tied to the action that was approved'
    if (!(p.moving ?? []).includes(row.operation)) return `${row.operation} is not an operation of the ${p.id} port that this purpose may authorise`
    return actionMatchesDocument(a.document, { kind: `${row.port}.${row.operation}`, venue: row.provider, params: parse<unknown>(row.request_json, null), economic_id: row.economic_id }) ? null : 'the row is not the action that was approved (its operation, provider, request or economic id differ)'
  })
}
