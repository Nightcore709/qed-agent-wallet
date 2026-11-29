/** What the household stress test returns (server/stress.ts, GET /api/lab/stress). Money is in paise; a loss is positive, a gain negative. */
export type StressClassId = 'cash' | 'owed' | 'shares-in' | 'shares-us' | 'gold' | 'crypto' | 'stablecoin' | 'bonds' | 'short-debt' | 'hedged-equity' | 'foreign-cash' | 'reference'
/** `source` is plain words only. `from` says what the shown figures are built from; `where` is the files and runs, for a disclosure. Both are null when no "for scale" sentence is shown. */
export interface StressShockText { what: string; how: string; basis: 'history' | 'assumption'; source: string; date: string; from: string | null; where: string | null }
export interface StressLine {
  id: string; label: string; classId: StressClassId; className: string
  /** Paise as the net position counts it (a debt is negative). Null when the line cannot be stressed. */
  value: number | null; loss: number | null; after: number | null
  /** The change applied, in parts per million (-200000 is a fall of 20%), all shocks composed; null when none touches it. */
  changePpm: number | null
  cannot: string | null
  /** The holding's own limit as the worst case uses it, when it has one, and the loss that limit would be on today's value. */
  limitLoss: number | null
  floorAllowsMore: boolean
  note: string | null
}
export interface StressClassRow { classId: StressClassId; name: string; value: number; loss: number; after: number; lines: number }
export interface StressScenario {
  id: string; name: string; plain: string; kind: 'named' | 'combined' | 'limit' | 'custom'
  shocks: StressShockText[]
  before: number; after: number; loss: number
  lines: StressLine[]; byClass: StressClassRow[]
  worst: { before: number; after: number; floor: number; cushionBefore: number; cushionAfter: number; verdict: 'above' | 'below'; valid: boolean; invalidReasons: string[]; allowsMore: string[] }
  due: { free: number; need: number; short: number; due30: number; bank: number; unchanged: true; why: string }
  limits: string[]
}
export interface StressView {
  asOf: number; label: string; provenance: string
  home: string; floor: number; before: number
  scenarios: StressScenario[]
  classes: { classId: StressClassId; name: string; reason: string }[]
  left: string[]
  cannot: { label: string; why: string }[]
  rules: string[]
  table: StressTableRow[]
}
export interface StressTableRow { id: string; name: string; classId: StressClassId; className: string; why: string }
