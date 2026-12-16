/**
 * The complaint desk's clocks per market (R17 RISK lane, for the OPS console to read). Taken from the DRAFTS lane's docs/legal/grievance-and-complaints.md (branch claude/r17-drafts,
 * head 7c1369e8, read 10 Dec 2026), which cites each: India (bank or prepaid issuer 30 days, V3; securities 21 calendar days, H-x; Account Aggregator one month), US (respond within 15
 * calendar days, final within 60: CFPB company process, V2), UK (15 business days, 35 with a holding reply; other complaints 8 weeks; V10), EU (15 business days, 35 in exceptional cases:
 * PSD2 Art 101, K). Every one "needs legal review", most of all who is respondent. A ticket number is issued at once; the product tag decides whose clock it is.
 */
import { addWorkingDays } from './clocks.ts'

const DAY = 86_400_000
export interface ComplaintClock { id: string; market: 'IN' | 'US' | 'UK' | 'EU'; about: string; firstWithin: { days?: number; workingDays?: number }; finalWithin?: { days?: number; workingDays?: number }; source: string; needsLegalReview: true }
export const COMPLAINT_CLOCKS: readonly ComplaintClock[] = [
  { id: 'in.bank-issuer', market: 'IN', about: 'a bank or prepaid-instrument issuer', firstWithin: { days: 30 }, source: 'grievance-and-complaints.md, India table (V3)', needsLegalReview: true },
  { id: 'in.securities', market: 'IN', about: 'securities and funds', firstWithin: { days: 21 }, source: 'grievance-and-complaints.md, India table (R-IN-059, H-x)', needsLegalReview: true },
  { id: 'in.account-aggregator', market: 'IN', about: 'Account Aggregator data', firstWithin: { days: 30 }, source: 'grievance-and-complaints.md, India table (R-IN-087: one month)', needsLegalReview: true },
  { id: 'us.company', market: 'US', about: 'any complaint', firstWithin: { days: 15 }, finalWithin: { days: 60 }, source: 'grievance-and-complaints.md, United States (V2: CFPB company process)', needsLegalReview: true },
  { id: 'uk.payments', market: 'UK', about: 'payment services and e-money', firstWithin: { workingDays: 15 }, finalWithin: { workingDays: 35 }, source: 'grievance-and-complaints.md, United Kingdom (V10)', needsLegalReview: true },
  { id: 'uk.other', market: 'UK', about: 'other complaints', firstWithin: { days: 56 }, source: 'grievance-and-complaints.md, United Kingdom (V10: 8 weeks)', needsLegalReview: true },
  { id: 'eu.payments', market: 'EU', about: 'payment services', firstWithin: { workingDays: 15 }, finalWithin: { workingDays: 35 }, source: 'grievance-and-complaints.md, European Union (PSD2 Art 101: R-EU-033, K)', needsLegalReview: true },
]
const at = (from: number, w: { days?: number; workingDays?: number }): number => (w.workingDays !== undefined ? addWorkingDays(from, w.workingDays) : from + (w.days ?? 0) * DAY)
/** The dates a complaint made at `receivedAt` must be answered by, under one clock. */
export const complaintDue = (c: ComplaintClock, receivedAt: number): { firstBy: number; finalBy: number | null } => ({ firstBy: at(receivedAt, c.firstWithin), finalBy: c.finalWithin ? at(receivedAt, c.finalWithin) : null })
