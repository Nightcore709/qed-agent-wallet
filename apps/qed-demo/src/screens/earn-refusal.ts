/**
 * R17 DELTA-G D-05: Earn's refusal by "Open this job" names what the job still needs, as the composers name each field ("3 fields
 * need your answer" named none), and the milestone fields left empty are marked red where the milestones' message is shown.
 */
const NAME: Record<string, string> = { title: 'the work', client: 'the client', milestones: 'the milestones' }

const list = (xs: string[]): string => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`)

/** The sentence by the button for a refusal with fields: each named; a term it has no name for is counted, never dropped. */
export function earnRefusal(fields: Record<string, string>): string {
  const keys = Object.keys(fields)
  if (!keys.length) return ''
  const named = keys.filter((k) => k in NAME).map((k) => NAME[k]!)
  const others = keys.length - named.length
  const parts = others ? [...named, others === 1 ? 'one term' : `${others} terms`] : named
  return `Nothing was opened. Fill in ${list(parts)}: ${keys.length === 1 ? 'it is' : 'each is'} marked above.`
}

/** Which of a milestone's two fields are still empty, as "Open this job" counts them (a title of two characters or more, an amount above 0). */
export const milestoneEmpty = (m: { title: string; amount: number | null }): { title: boolean; amount: boolean } => ({ title: m.title.trim().length < 2, amount: !((m.amount ?? 0) > 0) })
