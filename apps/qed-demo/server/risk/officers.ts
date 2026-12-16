/**
 * What each reporting-entity officer must RECEIVE from QED, and WHEN (R17 RISK lane, RR-7.4). The officers are recorded roles in the OPS lane's console, named by the owner (a
 * person's id, never a handle); this file does not hold them. It states what each is owed, from which clock of server/risk/clocks.ts, so the console can show the duty
 * beside the person and fail a `live` start that has a duty with nobody to receive it. QED is a reporting entity only if it becomes an aggregator, issuer or crypto provider
 * (research row IN-074, source S29, read by the compliance lane on 10 Dec 2026): "needs legal review" (LQ-27, W4, W24, W30). Until then the partner's officers file and QED sends them
 * the case export (server/cases/export.ts).
 */
import { CLOCKS } from './clocks.ts'

export interface OfficerDuty {
  role: string
  market: 'IN' | 'US' | 'UK' | 'EU'
  /** Appointed by the owner. Refused in `live` when QED's status requires the role and nobody holds it. */
  appointedBy: 'owner'
  /** What QED hands this officer, in QED's own words. */
  receives: string
  /** The clocks of server/risk/clocks.ts that start when it is handed over. */
  clocks: string[]
  needsLegalReview: true
  source: string
}

export const OFFICER_DUTIES: readonly OfficerDuty[] = [
  { role: 'Principal Officer', market: 'IN', appointedBy: 'owner', receives: 'Every suspicious-activity case export, at once when a case is opened at the operator or refuse tier; the monthly record of cash, cross-border and suspicious reports for the partner to file by the 15th of the next month.', clocks: ['in.fiu-suspicious'], needsLegalReview: true, source: 'PML (Maintenance of Records) Rules 2005, rules 2, 3, 7 and 8 (IN-074, IN-075; S29)' },
  { role: 'Designated Director', market: 'IN', appointedBy: 'owner', receives: 'The same case exports in a weekly summary, every overdue clock, and the closing of any case; the person who answers for the reporting entity to FIU-IND.', clocks: ['in.fiu-suspicious'], needsLegalReview: true, source: 'PML Rules 2005, rule 2 (IN-074; S29)' },
  { role: 'CERT-In point of contact', market: 'IN', appointedBy: 'owner', receives: 'Every incident of a listed cyber kind the moment it is recorded, with its detection time.', clocks: ['in.cert-in'], needsLegalReview: true, source: 'CERT-In Directions 28 Apr 2022 (IN-082; S28)' },
  { role: 'On-call contact for the payments partner', market: 'IN', appointedBy: 'owner', receives: 'Every incident at once, so the partner can report to RBI inside its own six hours.', clocks: ['in.partner-rbi'], needsLegalReview: true, source: 'RBI Directions (IN-096; S11, S13)' },
  { role: 'Data-protection contact', market: 'IN', appointedBy: 'owner', receives: 'Every personal-data breach, with the count of people affected, from the day the DPDP duties are in force (about 13 May 2027).', clocks: ['in.dpdp'], needsLegalReview: true, source: 'DPDP Act 2023 and Rules 2025 (IN-078; S51)' },
  { role: 'Qualified individual (Safeguards Rule)', market: 'US', appointedBy: 'owner', receives: 'The incident register, every notification event with its count of consumers, and every suspicious-activity case export if QED is a money services business.', clocks: ['us.ftc-safeguards', 'us.sar-msb'], needsLegalReview: true, source: 'FTC Safeguards Rule, 16 CFR 314 (US-039); FinCEN MSB SAR page (US-005)' },
  { role: 'Nominated officer (the principal\'s)', market: 'UK', appointedBy: 'owner', receives: 'Every case export, with the detection date, so a defence request can be made before a payment goes; nothing is said to the household.', clocks: ['uk.daml'], needsLegalReview: true, source: 'Proceeds of Crime Act 2002 ss 330 to 333A and 335 (UK-003)' },
  { role: 'Data-protection contact', market: 'UK', appointedBy: 'owner', receives: 'Every personal-data breach, from the moment QED is aware of it.', clocks: ['uk.ico-breach'], needsLegalReview: true, source: 'UK GDPR Article 33 (UK-027)' },
  { role: 'Data-protection contact', market: 'EU', appointedBy: 'owner', receives: 'Every personal-data breach, from the moment QED is aware of it.', clocks: ['eu.gdpr-breach'], needsLegalReview: true, source: 'GDPR Article 33 (EU-030)' },
  { role: 'The principal\'s DORA contact', market: 'EU', appointedBy: 'owner', receives: 'Incident data inside the principal\'s own DORA windows (an initial notification within hours; the figure is not verified).', clocks: ['eu.dora'], needsLegalReview: true, source: 'Regulation (EU) 2022/2554 (EU-031)' },
]

/** Every duty names clocks that exist, in its own market. */
export const dutyProblems = (): string[] => OFFICER_DUTIES.flatMap((d) => d.clocks.flatMap((id) => { const c = CLOCKS.find((x) => x.id === id); return !c ? [`${d.role} (${d.market}): no clock ${id}`] : c.market !== d.market ? [`${d.role} (${d.market}): clock ${id} is ${c.market}'s`] : [] }))
