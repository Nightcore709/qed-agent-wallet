/** A process with a database keeps each refusal of the egress door as an audit row (one line per refusal, kept even when the request that caused it rolls back), beside the log line. */
import { audit, type Db } from './core.ts'
import { egress } from './egress.ts'
import { log } from './log.ts'

export function recordEgressRefusals(db: Db, now: () => number): void {
  egress.setSink((e) => { log('egress', 'warn', 'refused', { adapter: e.adapter, destination: e.destination, mode: e.mode }); db.keep(() => audit(db, now(), null, 'system', 'egress.refused', `${e.adapter}:${e.destination}`.slice(0, 200), { mode: e.mode })) })
}
