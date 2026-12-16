/**
 * Who answered a turn of Ask, in words (src/screens/Ask.tsx). On the Anthropic API the turn's usage carries the kind of
 * question, the requests made and what they cost (server/ask-models.ts CallRecord); the model named is the one the
 * response reported, not the one asked for.
 */
export interface Engine { provider: string; model: string; latencyMs: number; usage?: { tier?: string; costUsd?: number; attempts?: { model: string; outcome: string }[] } }

/** A model id as a person reads it: "claude-opus-5-5" is Claude Opus 5.5; any other id is shown as it is. */
export function modelWords(id: string): string {
  const m = /^claude-([a-z]+)-(\d+(?:-\d+)?)$/.exec(id)
  return m ? `Claude ${m[1]![0]!.toUpperCase()}${m[1]!.slice(1)} ${m[2]!.replace('-', '.')}` : id
}
/** US$ with two decimals, three below a cent so that a small call does not read as nothing. */
export const usdWords = (v: number): string => `US$${v > 0 && v < 0.01 ? v.toFixed(3) : v.toFixed(2)}`

/**
 * R17 K-UI (the lead, 16 Dec): an answer to "is now a good time to invest" that QED wrote from the records, because the reply it was
 * given did not have the required shape, has one writer: QED. Its header says so, and whose reply was set aside (the time and cost of
 * asking stay one press away); the answer is never also credited to the model or the scripted test double.
 */
export function writtenByShown(e: Engine, timingSource?: string | null): { who: string; detail: string[] } {
  const p = writtenByParts(e)
  if (timingSource !== 'records' || e.provider === 'qed') return p
  const asked = e.provider === 'scripted' ? 'the scripted test double\'s reply' : `the reply of ${modelWords(e.model)}`
  return { who: `Written by QED from your records: ${asked} did not have the required shape`, detail: p.detail }
}

/** Who wrote a turn's words, in two parts: the line that is always shown, and the time and cost that sit one press away. */
export function writtenByParts(e: Engine): { who: string; detail: string[] } {
  if (e.provider === 'qed') return { who: e.model === 'records' ? 'Worked out by QED from your records; no model was asked' : 'Handled by QED\'s own code; no model was asked', detail: [] }
  if (e.provider === 'scripted') return { who: 'Written by a scripted test double, not a model', detail: [] }
  const u = e.usage
  // a request that got no answer before this one: the model asked first, and why it did not answer
  const first = (u?.attempts ?? []).filter((a) => !['answered', 'refused', 'unusable'].includes(a.outcome))
  return {
    who: `Answered by ${modelWords(e.model)}`,
    detail: [
      `in ${(e.latencyMs / 1000).toFixed(1)} seconds`,
      ...(u?.tier ? [`a ${u.tier} question`] : []),
      ...(typeof u?.costUsd === 'number' ? [usdWords(u.costUsd)] : []),
      ...(first.length ? [`after ${first.map((a) => `${modelWords(a.model)} (${a.outcome.replace(/_/g, ' ')})`).join(', ')}`] : []),
    ],
  }
}
/** The same words as one line. */
export function writtenBy(e: Engine): string {
  const { who, detail } = writtenByParts(e)
  return detail.length ? [`${who} ${detail[0]}`, ...detail.slice(1)].join(' · ') : who
}

/**
 * R17 I-ASK (lane I-JUDGE's finding through the lead, 15 Dec): Ask's words where approval is named, and its suggestions, inside the
 * example household. The example approves with one tap, recorded as the example's (the same sentence as src/ui/example-exit.tsx
 * EXAMPLE_APPROVES, which every other screen shows), never with a passkey; and it has no blockchain wallet, so it is offered a
 * question it answers from its own figures instead. An own account's words are unchanged.
 */
export const EXAMPLE_APPROVAL = "The example approves with one tap, recorded as the example's."
export const askLede = (example: boolean): string => example
  ? `Ask in your own words. QED answers from the figures in your records and may draft a proposal. Asking moves no money and a reply cannot act: nothing runs until you read the proposal and approve it. ${EXAMPLE_APPROVAL} You can say “cancel” at any point before that.`
  : 'Ask in your own words. QED answers from the figures in your records and may draft a proposal. Asking moves no money and a reply cannot act: nothing runs until you read the proposal and approve it with your passkey, and you can say “cancel” at any point before that.'
export const askChecked = (example: boolean): string => `Every proposal is checked by the same code as an instruction you write by hand, then shown to you with its limits. You can correct it, ask why, or cancel it in the same conversation. This page is a convenience: ${example ? 'the example\'s own approval and the limits it signed' : 'the passkey approval and the limits you signed'} are what authorise anything.`
/** A payment's or an order's steps on its card: proposed, previewed, approved, carried out. */
export const oneOffSteps = (example: boolean): (string | readonly [string, string])[] => ['Proposed', ['Preview opened', 'Review the preview'], example ? ['Approved', 'Approve it'] : ['Signed', 'Sign with your passkey'], ['Carried out', 'Sent']]
export const oneOffOpening = (example: boolean): string => example
  ? `Opening it makes the same preview and approval as a request of your own (${EXAMPLE_APPROVAL.replace(/^The example/, 'the example').replace(/\.$/, '')}), and the checks run again when it is sent.`
  : 'Opening it makes the same preview and passkey approval as a request of your own, and the checks run again when it is sent.'
/** What a first question can be, on the page's guide: in the example, one it answers from its own figures in place of the wallet's. */
export function guideItems(example: boolean, money: (minor: number) => string): { b: string; t: string }[] {
  return [
    { b: 'Several things at once', t: `“Invest ${money(200_000)} every month and park my idle cash.”` },
    { b: 'Two limits together', t: `“${money(200_000)} a week, but never more than ${money(500_000)} a month.” The card says what they do together.` },
    example ? { b: 'Your own figures', t: `“Can I afford ${money(5_000_000)} for a holiday in March?”` } : { b: 'Your blockchain wallet', t: '“Keep 10 test dollars in my dollar reserve.”' },
    { b: 'Then carry on', t: 'Correct a proposal, ask why, change a limit, or say “cancel that”.' },
  ]
}
