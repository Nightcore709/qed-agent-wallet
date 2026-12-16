/** Calendar port (ADR-3 section 2): holidays and cut-off times per market and rail. Data files with their source and the date read. */
import { definePort, type DateText } from './common.ts'

export interface CalendarPort {
  isOpen(market: string, day: DateText): Promise<boolean>
  cutOff(market: string, day: DateText): Promise<{ readonly at: number; readonly zone: string } | null>
  holidays(market: string, year: number): Promise<readonly { readonly day: DateText; readonly name: string }[]>
}
export const PORT = definePort({ id: 'calendar', reads: ['isOpen', 'cutOff', 'holidays'], changes: [] })
