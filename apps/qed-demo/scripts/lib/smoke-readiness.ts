/**
 * What the smoke journey records of readiness (R17 H-FIX). The operator's answer (GET /api/ops/readiness) carries the count of money
 * written with no household in scope (homeContext, D-254), which a person's page (GET /api/readiness) leaves out. A smoke account
 * is a fresh household's owner, not an operator, so it is refused there: that refusal is recorded, and the person's answer stands in.
 */
type Answer = { status: number; json: Record<string, any> } | Error

export function readinessReport(operator: Answer, person: Answer): Record<string, unknown> {
  if (!(operator instanceof Error) && operator.status >= 200 && operator.status < 300) return { source: 'operator', status: operator.status, homeContext: operator.json.homeContext ?? null }
  if (person instanceof Error) return { error: person.message }
  return { source: 'person', status: person.status, homeContext: null, ...(operator instanceof Error ? { operatorError: operator.message } : { operatorStatus: operator.status }) }
}
