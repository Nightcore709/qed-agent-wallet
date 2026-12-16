/**
 * Incident, breach and suspicion clocks, per market (R17 RISK lane, RR-7.11 and RR-7.3). One table of each regulator's clock with its official source, the
 * date the lane's research read it, how firmly, and whether it "needs legal review"; one register that records an incident once, with its detection time;
 * and a function that gives every deadline that follows from it.
 *
 * NOTHING HERE IS LEGAL ADVICE and none of it is a promise to file: QED holds no licence (research summary). The partner files what the partner files; QED's
 * duty here is to know the clock and to tell the right party in time. Where a rule's own number is not known to this lane the deadline is null and the row says
 * so: no figure is invented.
 *
 * SOURCES. Each row names the instrument and the official page. "read" is the date the page was read by the COMPLIANCE lane for
 * docs/research/qed-fin-infra-compliance/20261210-r17-launch-requirements-india.md and ...-us-uk-eu.md (10 Dec 2026), as that research records it ("V" verified at the
 * page; "H-e" read first-hand by an earlier lane; "NV" not verified); this lane read those two research files on 10 Dec 2026 and did not re-open the official pages.
 */
import { AppError, type Db, j, newId, parse } from '../core.ts'

const HOUR = 3_600_000, DAY = 24 * HOUR
export type Firmness = 'Verified' | 'Hypothesis' | 'NOT VERIFIED' | 'Conflict'
export type ClockKind = 'incident' | 'breach' | 'suspicion'

export interface Clock {
  id: string
  market: 'IN' | 'US' | 'UK' | 'EU'
  kind: ClockKind
  /** Who is owed the notice. */
  to: string
  /** The deadline as a length from detection. null: the rule gives no number this lane has read. */
  within: { hours?: number; days?: number; workingDays?: number } | null
  /** When the rule starts to apply, if later than now (ISO date), else null. */
  inForceFrom: string | null
  words: string
  source: { instrument: string; url: string; readBy: string; read: string; firmness: Firmness; row: string }
  needsLegalReview: boolean
}

const READ = '10 Dec 2026'
const COMPLIANCE = 'the compliance lane (docs/research/qed-fin-infra-compliance/20261210-r17-launch-requirements-*.md)'
const src = (instrument: string, url: string, firmness: Firmness, row: string, read = READ): Clock['source'] => ({ instrument, url, readBy: COMPLIANCE, read, firmness, row })

export const CLOCKS: readonly Clock[] = [
  { id: 'in.cert-in', market: 'IN', kind: 'incident', to: 'CERT-In', within: { hours: 6 }, inForceFrom: null, needsLegalReview: false,
    words: 'A listed cyber incident is reported to CERT-In within 6 hours of noticing it. The owner names the point of contact.',
    source: src('CERT-In Directions under section 70B(6) of the IT Act, No. 20(3)/2022-CERT-In, 28 Apr 2022', 'https://www.cert-in.org.in/PDF/CERT-In_Directions_70B_28.04.2022.pdf', 'Verified', 'IN-082, S28') },
  { id: 'in.partner-rbi', market: 'IN', kind: 'incident', to: 'the payments partner, which reports to RBI', within: { hours: 6 }, inForceFrom: null, needsLegalReview: true,
    words: 'A partner owes RBI a report within 6 hours of detection, so QED tells the partner at once; the contract sets how fast. Needs legal review.',
    source: src('RBI Master Directions on Cyber Resilience and Digital Payment Security Controls for non-bank PSOs, 5 Nov 2026, para 22(d); RBI IT Outsourcing Directions 2023, para 17(8)', 'https://www.rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=13751', 'Verified', 'IN-096, S11, S13') },
  { id: 'in.dpdp', market: 'IN', kind: 'breach', to: 'each person affected and the Data Protection Board', within: { hours: 72 }, inForceFrom: '2027-05-13', needsLegalReview: true,
    words: 'Tell each person affected without delay, and give the Board a detailed report within 72 hours. Most of these duties start about 13 May 2027 (the day is a Conflict: 13 or 14 Nov 2025 for the first rules). Needs legal review.',
    source: src('Digital Personal Data Protection Act 2023 and DPDP Rules 2025, G.S.R. 846(E), Gazette of 13 Nov 2025', 'https://www.meity.gov.in/static/uploads/2025/11/53450e6e5dc0bfa85ebd78686cadad39.pdf', 'Hypothesis', 'IN-078, S51 (read first-hand 24 Nov 2026 by an earlier lane; the site refused the compliance lane on 10 Dec 2026)', '24 Nov 2026') },
  { id: 'in.fiu-suspicious', market: 'IN', kind: 'suspicion', to: 'FIU-IND, through the partner', within: { workingDays: 7 }, inForceFrom: null, needsLegalReview: true,
    words: 'A suspicious transaction is reported promptly; FIU-IND\'s FAQ says not later than seven working days. The two sources differ (a Conflict), so QED treats seven working days as the outer limit and the partner files. Needs legal review.',
    source: src('Prevention of Money-laundering (Maintenance of Records) Rules 2005, rules 3 and 8, as shown on FIU-IND\'s site; FIU-IND FAQ', 'https://fiuindia.gov.in/files/AML_Legislation/notification.html', 'Conflict', 'IN-075, S29') },
  { id: 'us.sar-msb', market: 'US', kind: 'suspicion', to: 'FinCEN, through the partner (or QED itself, if QED is a money services business)', within: { days: 30 }, inForceFrom: null, needsLegalReview: true,
    words: 'A money services business reports a suspicious transaction of $2,000 or more within 30 days of detecting the facts and keeps a copy 5 years. Whether QED is one is open. Needs legal review.',
    source: src('FinCEN: Money Services Business Suspicious Activity Reporting', 'https://www.fincen.gov/money-services-business-msb-suspicious-activity-reporting', 'Verified', 'US-005') },
  { id: 'us.ftc-safeguards', market: 'US', kind: 'breach', to: 'the FTC', within: { days: 30 }, inForceFrom: null, needsLegalReview: true,
    words: 'A notification event involving unencrypted information of 500 or more consumers is reported to the FTC within 30 days of discovery. Needs legal review.',
    source: src('FTC Safeguards Rule, 16 CFR 314', 'https://www.ftc.gov/business-guidance/resources/ftc-safeguards-rule-what-your-business-needs-know', 'NOT VERIFIED', 'US-039') },
  { id: 'uk.ico-breach', market: 'UK', kind: 'breach', to: 'the Information Commission', within: { hours: 72 }, inForceFrom: null, needsLegalReview: true,
    words: 'A personal-data breach is reported to the regulator within 72 hours of becoming aware of it. Needs legal review.',
    source: src('UK GDPR Article 33; Data (Use and Access) Act 2025 commencement (GOV.UK, updated 12 Oct 2026)', 'https://www.gov.uk/guidance/data-use-and-access-act-2025-plans-for-commencement', 'NOT VERIFIED', 'UK-027') },
  { id: 'uk.daml', market: 'UK', kind: 'suspicion', to: 'the principal\'s nominated officer, for the National Crime Agency', within: { workingDays: 7 }, inForceFrom: null, needsLegalReview: true,
    words: 'After a defence request the NCA has a 7 working day notice period, then a 31-day moratorium. The household is told nothing (no tipping off). Needs legal review.',
    source: src('Proceeds of Crime Act 2002, ss 330 to 333A and 335', 'https://www.legislation.gov.uk/ukpga/2002/29/part/7', 'NOT VERIFIED', 'UK-003') },
  { id: 'eu.gdpr-breach', market: 'EU', kind: 'breach', to: 'the supervisory authority', within: { hours: 72 }, inForceFrom: null, needsLegalReview: true,
    words: 'A personal-data breach is reported to the supervisory authority within 72 hours of becoming aware of it. Needs legal review.',
    source: src('GDPR (EU) 2016/679, Article 33', 'https://eur-lex.europa.eu/eli/reg/2016/679/oj', 'NOT VERIFIED', 'EU-030') },
  { id: 'eu.dora', market: 'EU', kind: 'incident', to: 'the principal (the financial entity), which reports under DORA', within: null, inForceFrom: null, needsLegalReview: true,
    words: 'DORA binds the financial entity, which asks its ICT providers for incident data inside its own windows: an initial notification within hours. The figure is not verified, so no deadline is computed. Needs legal review.',
    source: src('Regulation (EU) 2022/2554 (DORA), applied since 17 Jan 2025', 'https://www.eba.europa.eu/activities/direct-supervision-and-oversight/digital-operational-resilience-act', 'NOT VERIFIED', 'EU-031') },
  { id: 'eu.str', market: 'EU', kind: 'suspicion', to: 'the partner, which reports to the financial intelligence unit', within: null, inForceFrom: null, needsLegalReview: true,
    words: 'Suspicious transaction reports go through the partner; no QED deadline is recorded. Needs legal review.',
    source: src('Research row EU-003 (no official page was opened for it)', 'https://eur-lex.europa.eu/', 'NOT VERIFIED', 'EU-003') },
]

/** The market a clock is looked up for: SG and AE households have no clock researched, and say so. */
export const MARKETS: readonly string[] = ['IN', 'US', 'UK', 'EU']
export const clocksFor = (market: string, kind: ClockKind): Clock[] => CLOCKS.filter((c) => c.market === market && c.kind === kind)

/** Add working days, skipping Saturdays and Sundays only. Public holidays are NOT skipped, so the date is never later than a calendar with holidays gives. */
export function addWorkingDays(from: number, n: number): number {
  let t = from, left = n
  while (left > 0) { t += DAY; const d = new Date(t).getUTCDay(); if (d !== 0 && d !== 6) left-- }
  return t
}

export const dueAt = (c: Clock, detectedAt: number): number | null => {
  if (!c.within) return null
  if (c.within.workingDays !== undefined) return addWorkingDays(detectedAt, c.within.workingDays)
  return detectedAt + (c.within.hours ?? 0) * HOUR + (c.within.days ?? 0) * DAY
}

export interface Deadline { clockId: string; to: string; dueAt: number | null; words: string; needsLegalReview: boolean; firmness: Firmness; source: Clock['source']; inForce: boolean; notifiedAt: number | null; overdue: boolean }

// ------------------------------------------------------------------------------------------------ the register

export interface IncidentRow { id: string; detected_at: number; kind: string; markets_json: string; affected_count: number; summary: string; drill: number; recorded_by: string }

/** Record an incident or breach once, with its detection time. A drill is recorded the same way, marked, so the drill leaves the same time stamps. */
export function recordIncident(db: Db, o: { kind: ClockKind; markets: string[]; affected?: number; summary: string; drill?: boolean; by: string; now: number; detectedAt?: number }): IncidentRow {
  if (!o.summary.trim()) throw new AppError(400, 'invalid', 'An incident needs a summary.')
  const id = newId('inc', o.now)
  db.tx(() => db.run('INSERT INTO breach_register (id, detected_at, kind, markets_json, affected_count, summary, drill, recorded_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, o.detectedAt ?? o.now, o.kind, j([...new Set(o.markets)].sort()), Math.max(0, Math.floor(o.affected ?? 0)), o.summary.slice(0, 500), o.drill ? 1 : 0, o.by))
  return db.get<IncidentRow>('SELECT * FROM breach_register WHERE id = ?', id)!
}

/** Say a clock was met (or does not apply): a later row, never an edit. */
export function recordClockEvent(db: Db, incidentId: string, clockId: string, event: 'notified' | 'not-required' | 'extended', by: string, now: number, note = ''): void {
  if (!db.get('SELECT 1 FROM breach_register WHERE id = ?', incidentId)) throw new AppError(404, 'not_found', 'No such incident.')
  if (!CLOCKS.some((c) => c.id === clockId)) throw new AppError(400, 'invalid', 'No such clock.')
  db.tx(() => db.run('INSERT INTO risk_clock_events (id, incident_id, clock_id, event, at, by, note) VALUES (?, ?, ?, ?, ?, ?, ?)', newId('clk', now), incidentId, clockId, event, now, by, note.slice(0, 300)))
}

/** Every deadline an incident has in its markets, with whether it has been met and whether it is past. */
export function deadlinesOf(db: Db, incidentId: string, now: number): Deadline[] {
  const inc = db.get<IncidentRow>('SELECT * FROM breach_register WHERE id = ?', incidentId)
  if (!inc) throw new AppError(404, 'not_found', 'No such incident.')
  const markets = parse<string[]>(inc.markets_json, [])
  const events = db.all<{ clock_id: string; event: string; at: number }>('SELECT clock_id, event, at FROM risk_clock_events WHERE incident_id = ? ORDER BY at', incidentId)
  return CLOCKS.filter((c) => markets.includes(c.market) && c.kind === inc.kind).map((c) => {
    const done = events.find((e) => e.clock_id === c.id && (e.event === 'notified' || e.event === 'not-required'))
    const due = dueAt(c, inc.detected_at)
    const inForce = c.inForceFrom === null || now >= Date.parse(c.inForceFrom)
    return { clockId: c.id, to: c.to, dueAt: due, words: c.words, needsLegalReview: c.needsLegalReview, firmness: c.source.firmness, source: c.source, inForce, notifiedAt: done?.at ?? null, overdue: !done && inForce && due !== null && now > due }
  })
}

/** Every deadline of every incident now overdue and not met: what an operator is shown first. */
export function overdue(db: Db, now: number): { incidentId: string; deadline: Deadline }[] {
  return db.all<{ id: string }>('SELECT id FROM breach_register').flatMap((r) => deadlinesOf(db, r.id, now).filter((d) => d.overdue).map((d) => ({ incidentId: r.id, deadline: d })))
}

/** The deadlines a case has in its market (suspicion clocks): the household is never told; these are for operators and the partner. */
export function caseDeadlines(market: string, detectedAt: number): { clock: Clock; dueAt: number | null }[] {
  return clocksFor(market, 'suspicion').map((c) => ({ clock: c, dueAt: dueAt(c, detectedAt) }))
}
