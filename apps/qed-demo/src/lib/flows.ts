/**
 * Where an instruction is written and managed (R16): inside the section its work belongs to, from the first field to
 * its own page. Investing regularly is Grow's, saving automatically is Save's, a repeating payment is Spend's; only the
 * kinds that belong to no everyday section (selling to protect, splitting income) stay under Protect's "Your rules".
 * The section is derived from the instruction's own kind, never from the address it was opened at: an address in the
 * wrong section is replaced by the right one (src/app/App.tsx, src/screens/Compose.tsx, src/screens/Instructions.tsx).
 * This is chrome only: the composer, the review, the approval sheet and what the server checks are the same everywhere.
 */
export interface Flow {
  key: 'grow' | 'save' | 'spend' | 'rules'
  /** The addresses: `${base}/new`, `${base}/:id`, `${base}/:id/amend`. */
  base: string
  /** Where Cancel, Back and "discard" return to. */
  home: string
  /** The back link's words: they name where it goes. */
  back: string
  /** The section's own name, for "Back to …". */
  section: string
  /** The kinds (server/programs.ts) whose work belongs to this section. */
  kinds: readonly string[]
  /** The kind `${base}/new` opens when none is named; absent where the section offers a choice. */
  first?: string
}
const GROW: Flow = { key: 'grow', base: '/holdings/regular', home: '/holdings?tab=automate', back: 'Grow · Invest regularly', section: 'Grow', kinds: ['invest', 'rebalance', 'swp'], first: 'invest' }
const SAVE: Flow = { key: 'save', base: '/save/auto', home: '/save', back: 'Save', section: 'Save', kinds: ['goal', 'sweep', 'paydown'] }
const SPEND: Flow = { key: 'spend', base: '/pay/repeat', home: '/pay', back: 'Spend', section: 'Spend', kinds: ['bills'], first: 'bills' }
/** Protect's "Your rules": the one overview of every rule, and the home of the kinds no everyday section owns. */
export const RULES: Flow = { key: 'rules', base: '/instructions', home: '/instructions', back: 'Your rules', section: 'Your rules', kinds: [] }
const IN_SECTION: readonly Flow[] = [GROW, SAVE, SPEND]

/** The section an instruction of this kind belongs to. */
export const flowOfKind = (kind: string | null | undefined): Flow => IN_SECTION.find((f) => f.kinds.includes(kind ?? '')) ?? RULES
/** The section an address is drawn in. */
export const flowOfPath = (path: string): Flow => IN_SECTION.find((f) => path.startsWith(`${f.base}/`)) ?? RULES
/** A flow's bare address (/holdings/regular, /save/auto, /pay/repeat) is not a page: where it leads instead. */
export const flowHomeAt = (path: string): string | null => IN_SECTION.find((f) => f.base === path)?.home ?? null
/** Where a new instruction of this kind is written. `rest` is more of the query, starting with "&". */
export const composePath = (kind: string, rest = ''): string => `${flowOfKind(kind).base}/new?kind=${encodeURIComponent(kind)}${rest}`
/** An instruction's own page, in its own section. */
export const instructionPath = (kind: string, id: string): string => `${flowOfKind(kind).base}/${id}`

/** The composer's heading, by kind: what the person is setting up, in the words the kinds are offered with. */
const HEADING: Record<string, string> = {
  invest: 'Invest regularly', rebalance: 'Keep a mix in balance', swp: 'Withdraw regularly',
  goal: 'Save for a goal', sweep: 'Save spare cash automatically', paydown: 'Pay down debt',
  bills: 'Set up a repeating payment',
  exit: 'Sell if the price falls', floor: 'Hold the floor', split: 'Split income when it arrives',
}
export const composeHeading = (kind: string): string => HEADING[kind] ?? 'Write an instruction'
