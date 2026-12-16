/**
 * R17 G-FORMS (rounds-14dec-o, W-07): what a person states themselves when they write an instruction in the composer
 * (src/screens/Compose.tsx). QED's suggested limits, end date and day are shown beside each field with a button to use them;
 * they are never filled in. Until 535350ea the server filled every limit and the end date it was not sent from its own
 * suggestion (programs.ts parseAuthority, spec.suggestAuthority), so a form sent empty was signed with figures nobody typed.
 *
 * The owner's own composition (POST /api/programs without a proposal, and re-saving such a draft) is refused while a figure
 * that bounds money is missing (its limits and its end date) or a sweep's time, with the words the form shows beside the
 * field. The one default kept is protective: how it acts starts as "Ask me each time", so nothing moves until the person
 * approves each run. A proposal QED drafted for the person to read (Ask, an idea) carries its own figures and is not this route.
 *
 * A goal's day and when a bill is paid are required by the form (Compose.tsx statedGaps) but not here: the seeds of block 2,
 * the image gate and the sweep create goals and bills without them, and the server's pick (the day after salary; at the due
 * time) is stated in the document the passkey signs. Extending this check to them needs those seeds changed first.
 */
import { bad } from './core.ts'

/** The kinds that only sell: they have no spending limits to state, only an end date. */
const SELL_ONLY = new Set(['exit', 'floor'])

export const STATED_WORDS = {
  maxPerRun: 'Enter the most it may move in one run.',
  maxPerMonth: 'Enter the most it may move in one month.',
  expiresAt: 'Choose the day its authority ends.',
  schedule: 'Choose when it runs.',
  goalDay: 'Choose the day of the month to set money aside.',
  leadMinutes: 'Choose when to pay each bill.',
} as const

const given = (v: unknown): boolean => v !== undefined && v !== null && v !== ''
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {})

/** Each figure the person has not stated, by its field, in the words the form shows beside it. Empty when all are stated. */
export function unstated(kind: string, rawParams: unknown, rawAuthority: unknown): Record<string, string> {
  const a = obj(rawAuthority), p = obj(rawParams)
  const out: Record<string, string> = {}
  if (kind !== 'goal') {
    if (!SELL_ONLY.has(kind)) {
      if (!given(a.maxPerRun)) out.maxPerRun = STATED_WORDS.maxPerRun
      if (!given(a.maxPerMonth)) out.maxPerMonth = STATED_WORDS.maxPerMonth
    }
    if (!given(a.expiresAt)) out.expiresAt = STATED_WORDS.expiresAt
  }
  // the sweep's parser picks 12:45 when no time is sent
  if (kind === 'sweep' && !given(p.schedule)) out.schedule = STATED_WORDS.schedule
  return out
}

/** Refuses the owner's own instruction while a figure is unstated: nothing is saved. */
export function requireStated(kind: string, rawParams: unknown, rawAuthority: unknown): void {
  const fields = unstated(kind, rawParams, rawAuthority)
  const n = Object.keys(fields).length
  if (n) throw bad(`Nothing was saved. ${n === 1 ? 'One figure is' : `${n} figures are`} still yours to fill in: ${Object.values(fields).map((w) => w.replace(/\.$/, '').replace(/^\w/, (c) => c.toLowerCase())).join('; ')}.`, fields)
}
