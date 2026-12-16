/**
 * The operator console's words (R17 OPS): one place for every label the console shows, so the screens stay short and a test can read them.
 * Plain words for a first-time reader; nothing here is shown to a household.
 */

export type View = 'proposals' | 'claims' | 'households' | 'recovery' | 'operators' | 'audit'
export interface Tab { to: string; view: View; label: string }
/** The console's sections, in reading order. A section appears only when the operator's roles see it. */
export const TABS: readonly Tab[] = [
  { to: '/ops', view: 'proposals', label: 'Four eyes' },
  { to: '/ops/claims', view: 'claims', label: 'Claims' },
  { to: '/ops/households', view: 'households', label: 'Households' },
  { to: '/ops/recovery', view: 'recovery', label: 'Recovery' },
  { to: '/ops/operators', view: 'operators', label: 'Operators' },
  { to: '/ops/audit', view: 'audit', label: 'Audit log' },
]
/** The section a path opens; an unknown path under /ops opens the first. */
export const tabOf = (path: string): Tab => TABS.find((t) => t.to === path.replace(/\/+$/, '')) ?? TABS[0]!

export const ROLE_WORDS: Readonly<Record<string, string>> = { support: 'Support', finance: 'Finance', compliance: 'Compliance', admin: 'Admin' }
export const rolesText = (roles: readonly string[]): string => roles.map((r) => ROLE_WORDS[r] ?? r).join(', ')

/** What a person on the owner's list still lacks before the console opens to them. */
export const MISSING_WORDS: Readonly<Record<string, string>> = {
  listed: 'The owner has not named you as an operator.',
  enrolled: 'Enrol as an operator with your passkey.',
  identity: 'Pass an identity check with a document and a liveness check.',
  role: 'Two admins must give you a role.',
}

export const KIND_WORDS: Readonly<Record<string, string>> = {
  'grant-role': 'Give an operator a role',
  'remove-operator': 'Remove an operator',
  'assisted-recovery': 'Help a person back into their account',
  'claim-reclassify': 'Change what kind of claim it is',
  'claim-duty-met': 'Record that the partner met a duty',
  'outbox-settle': 'Settle a call in doubt',
  'compensation': 'Correct the books',
  'release-hold': 'Release a debit hold',
  'close-case': 'Close a case',
}

export const STATE_WORDS: Readonly<Record<string, string>> = { open: 'Waiting for a second operator', applied: 'Approved and done', refused: 'Approved, then refused', withdrawn: 'Withdrawn', expired: 'Expired' }
export const stateTone = (s: string): 'wait' | 'ok' | 'void' | 'plain' => (s === 'open' ? 'wait' : s === 'applied' ? 'ok' : s === 'refused' ? 'void' : 'plain')

export const STEP_WORDS: Readonly<Record<string, string>> = {
  classified: 'Classified',
  'passed-to-partner': 'Passed to the partner',
  'provisional-credit': 'Provisional credit given by the partner',
  'decided-refund': 'Partner decided: refund',
  'decided-upheld': 'Partner decided: payment stands',
  note: 'Note',
}
export const CLAIM_KIND_WORDS: Readonly<Record<string, string>> = { unauthorised: 'Unauthorised payment', incorrect: 'Incorrect payment', 'app-scam': 'Scam: the person was tricked into paying' }
export const MARKET_WORDS: Readonly<Record<string, string>> = { IN: 'India', US: 'United States', UK: 'United Kingdom', EU: 'European Union', SG: 'Singapore', AE: 'United Arab Emirates' }

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** A calendar date as the rest of QED writes one: "20 Nov 2026" (a duty's date is the household's own day, so no zone is applied). */
export function dateWords(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : iso
}

/** "in 3 days", "today", "2 days late". */
export function dueWords(daysLeft: number): string {
  if (daysLeft === 0) return 'due today'
  if (daysLeft > 0) return `in ${daysLeft} day${daysLeft === 1 ? '' : 's'}`
  return `${-daysLeft} day${daysLeft === -1 ? '' : 's'} late`
}

/** The label of the money mode beside any figure (ADR-1 decision 10): none in live. */
export const modeLabel = (mode: string): string | null => (mode === 'paper' ? 'Paper money' : mode === 'sandbox' ? 'Test money' : null)

/** A reason is kept in the audit log: 8 characters at least, as the server asks. */
export const reasonOk = (s: string): boolean => s.trim().length >= 8

export const CASE_WORDS: Readonly<Record<string, string>> = {
  asked: 'Waiting for a new identity check',
  checked: 'Identity matches: waiting for two operators',
  opened: 'Recovery started: the usual wait runs',
  refused: 'Refused',
  lapsed: 'Lapsed',
}
