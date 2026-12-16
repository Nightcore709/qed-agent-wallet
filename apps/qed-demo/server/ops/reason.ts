/**
 * The reason an operator types for an action or a look at personal data (R17 OPS): 8 to 300 characters, kept in the operators' audit log.
 * Its own file so that the modules the four-eyes engine loads (server/ops/kinds.ts) can ask it without importing the engine.
 */
import { bad } from '../core.ts'

const REASON_MIN = 8, REASON_MAX = 300
export function reasonOf(v: unknown): string {
  const s = typeof v === 'string' ? v.trim() : ''
  if (s.length < REASON_MIN) throw bad(`Give a reason of ${REASON_MIN} characters at least: it is kept in the audit log.`, { why: 'Why, in a sentence.' })
  return s.slice(0, REASON_MAX)
}
