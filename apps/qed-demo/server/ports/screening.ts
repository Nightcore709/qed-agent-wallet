/** Screening port (ADR-3 section 2): sanctions and politically-exposed-person checks, and re-screening. */
import { definePort, type Keyed, type PartyRef, type ProviderRef, type Resolved } from './common.ts'

export interface ScreenRequest { readonly subject: PartyRef; readonly lists: readonly ('sanctions' | 'pep' | 'adverse-media')[] }
/** Where a screening matched: the evidence a person reviews (a list's own entry reference and the name it matched; no more personal data than that). */
export interface ScreenHit { readonly listId: string; readonly entryRef: string; readonly matchedName: string; readonly basis: string }
export interface ScreenResult { readonly screeningId: ProviderRef; /** `pending`: a vendor screens asynchronously and has not answered yet (never read as clear) */ readonly outcome: 'pending' | 'clear' | 'possible-match' | 'match'; readonly listsVersion: string; readonly screenedAt: number; readonly hits?: readonly ScreenHit[] }
export interface ScreeningPort {
  screen(req: Keyed<Resolved<ScreenRequest>>): Promise<ScreenResult>
  watch(req: Keyed<{ subjectRef: string }>): Promise<{ watchId: ProviderRef }>
  getResult(screeningId: ProviderRef): Promise<ScreenResult>
}
export const PORT = definePort({ id: 'screening', reads: ['getResult'], changes: ['screen', 'watch'] })
