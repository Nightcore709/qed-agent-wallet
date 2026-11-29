/**
 * R15-FA-02, stored results: which past days and months moved more than an instruction's signed day or month limit,
 * counted the corrected way (liquidity.ts programUsage since R15): each action in the window in which it was committed
 * (policy_json.decidedAt, else times_json.decided, else created_at), at what it moved once done or partly filled, else
 * its full size. Refused, failed, cancelled and expired actions count for nothing; a sale counts only for a withdrawal
 * plan, as the engine counts it.
 *
 * READ-ONLY: the database is opened read-only and nothing is written, changed or deleted (the reviewer confirmed this
 * with a byte comparison). Output names ids, instants and paise only: no names, handles or other personal data.
 *
 * What it cannot flag (said in its output too):
 *   1. An action with no run, or whose run's version has no readable limits, is summed into its window but cannot be judged
 *      against a limit. Such actions are listed as "not judged" with their count, never reported as clean.
 *   2. Every household is read in its PRESENT zone (users.profile_json timeZone). A household that changed its zone has its
 *      earlier days drawn on today's zone's midnights, which may not be the days its engine used then.
 *   3. Only windows that have ended (before `--now`, default the clock) are reported; the day and month still open are
 *      left out, because what is still in flight there is the engine's to judge.
 *
 *   node scripts/r15-limit-scan.ts <path to qed.db> [--json] [--now <ms>]
 *
 * Exit status: 0 only when nothing is over a limit AND nothing is unjudged; 2 when at least one window is over its limit;
 * 3 when nothing is over but some actions could not be judged; 1 on an error.
 * Each over-limit window lists every action counted in it, in commit order, and marks the first that took it over.
 */
import { DatabaseSync } from 'node:sqlite'
import { DEFAULT_ZONE, isZone, zonedInstant, zonedParts } from '../shared/zone.ts'

export interface ScanAction { id: string; runId: string | null; version: number | null; committedAt: number; state: string; paise: string; over: boolean }
export interface NotJudged { id: string; programId: string; runId: string | null; version: number | null; committedAt: number; paise: string; why: 'no run' | 'no limits on record' }
export interface ScanResult { findings: ScanFinding[]; notJudged: NotJudged[]; openWindowsLeftOut: number; zoneNote: string }
export interface ScanFinding { programId: string; userId: string; window: 'day' | 'month'; period: string; zone: string; limit: string; limitVersion: number; total: string; actions: ScanAction[] }

const COUNTED = ['submitting', 'working', 'done', 'partial']

function usageOf(kind: string, state: string, paramsJson: string, resultJson: string): bigint {
  const p = JSON.parse(paramsJson || '{}') as { side?: string; swpPaise?: string; amount?: string; charge?: string }
  if (kind === 'order' && p.side === 'sell' && !p.swpPaise) return 0n
  const r = JSON.parse(resultJson || '{}') as { movedPaise?: string }
  if ((state === 'done' || state === 'partial') && r.movedPaise) return BigInt(r.movedPaise)
  return BigInt(p.swpPaise ?? '0') + BigInt(p.amount ?? '0') + BigInt(p.charge ?? '0')
}

export function scan(path: string, now = Date.now()): ScanResult {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const zoneOf = new Map<string, string>()
    for (const u of db.prepare('SELECT id, profile_json FROM users').all() as { id: string; profile_json: string | null }[]) {
      let z: unknown = null
      try { z = (JSON.parse(u.profile_json ?? '{}') as { timeZone?: unknown }).timeZone } catch { /* an unreadable profile is India's zone, as the server reads it */ }
      zoneOf.set(u.id, isZone(z) ? z : DEFAULT_ZONE)
    }
    const limits = new Map<string, { maxPerDay: number | null; maxPerMonth: number }>()
    for (const v of db.prepare('SELECT program_id, version, authority_json FROM program_versions').all() as { program_id: string; version: number; authority_json: string }[]) {
      try { const a = JSON.parse(v.authority_json) as { maxPerDay?: number | null; maxPerMonth?: number }; if (typeof a.maxPerMonth === 'number') limits.set(`${v.program_id}@${v.version}`, { maxPerDay: typeof a.maxPerDay === 'number' ? a.maxPerDay : null, maxPerMonth: a.maxPerMonth }) } catch { /* no limits readable: nothing to compare */ }
    }
    const rows = db.prepare(`SELECT a.id, a.program_id, a.user_id, a.run_id, a.kind, a.state, a.params_json, a.result_json, r.version,
        COALESCE(json_extract(a.policy_json, '$.decidedAt'), json_extract(a.times_json, '$.decided'), a.created_at) AS committed_at
      FROM actions a LEFT JOIN runs r ON r.id = a.run_id
      WHERE a.origin = 'program' AND a.program_id IS NOT NULL AND a.state IN (${COUNTED.map(() => '?').join(', ')})
      ORDER BY a.program_id, committed_at, a.rowid`).all(...COUNTED) as { id: string; program_id: string; user_id: string; run_id: string | null; kind: string; state: string; params_json: string; result_json: string; version: number | null; committed_at: number }[]
    const groups = new Map<string, { programId: string; userId: string; window: 'day' | 'month'; period: string; zone: string; items: typeof rows }>()
    for (const r of rows) {
      const zone = zoneOf.get(r.user_id) ?? DEFAULT_ZONE
      const day = zonedParts(Number(r.committed_at), zone).date
      for (const [window, period] of [['day', day], ['month', day.slice(0, 7)]] as const) {
        const key = `${r.program_id}|${window}|${period}`
        const g = groups.get(key) ?? { programId: r.program_id, userId: r.user_id, window, period, zone, items: [] }
        g.items.push(r); groups.set(key, g)
      }
    }
    const out: ScanFinding[] = []
    const notJudged: NotJudged[] = []
    for (const r of rows) {
      const lim = r.version === null ? undefined : limits.get(`${r.program_id}@${r.version}`)
      if (r.run_id === null || r.version === null || !lim) notJudged.push({ id: r.id, programId: r.program_id, runId: r.run_id, version: r.version, committedAt: Number(r.committed_at), paise: usageOf(r.kind, r.state, r.params_json, r.result_json).toString(), why: r.run_id === null || r.version === null ? 'no run' : 'no limits on record' })
    }
    // a window's end: the next local midnight (day) or the first of the next month (month), in the household's present zone
    const endOf = (window: 'day' | 'month', period: string, zone: string): number => {
      if (window === 'day') { const d = new Date(Date.parse(`${period}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10); return zonedInstant(d, '00:00', zone) }
      const [y, m] = period.split('-').map(Number) as [number, number]
      return zonedInstant(`${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-01`, '00:00', zone)
    }
    let openWindowsLeftOut = 0
    for (const g of groups.values()) {
      if (endOf(g.window, g.period, g.zone) > now) { openWindowsLeftOut++; continue }
      let used = 0n, over = false, firstOverVersion: number | null = null, firstOverLimit: bigint | null = null
      const actions: ScanAction[] = []
      for (const r of g.items) {
        const paise = usageOf(r.kind, r.state, r.params_json, r.result_json)
        const lim = r.version === null ? undefined : limits.get(`${r.program_id}@${r.version}`)
        const limit = lim ? (g.window === 'day' ? lim.maxPerDay : lim.maxPerMonth) : null
        const thisOver = limit !== null && used + paise > BigInt(limit) && paise > 0n
        if (thisOver && !over) { over = true; firstOverVersion = r.version; firstOverLimit = BigInt(limit!) }
        used += paise
        actions.push({ id: r.id, runId: r.run_id, version: r.version, committedAt: Number(r.committed_at), state: r.state, paise: paise.toString(), over: thisOver })
      }
      if (over) out.push({ programId: g.programId, userId: g.userId, window: g.window, period: g.period, zone: g.zone, limit: firstOverLimit!.toString(), limitVersion: firstOverVersion!, total: used.toString(), actions })
    }
    return {
      findings: out.sort((a, b) => a.programId.localeCompare(b.programId) || a.period.localeCompare(b.period) || a.window.localeCompare(b.window)),
      notJudged, openWindowsLeftOut,
      zoneNote: 'Every household is read in its present zone: one that changed its zone has its earlier days drawn on today\'s midnights.',
    }
  } finally { db.close() }
}

if (import.meta.main) {
  const path = process.argv[2]
  if (!path || path.startsWith('--')) { console.error('usage: node scripts/r15-limit-scan.ts <path to qed.db> [--json] [--now <ms>]'); process.exit(1) }
  const i = process.argv.indexOf('--now'), now = i > 0 ? Number(process.argv[i + 1]) : Date.now()
  if (!Number.isFinite(now)) { console.error('--now takes an instant in milliseconds'); process.exit(1) }
  const r = scan(path, now)
  if (process.argv.includes('--json')) console.log(JSON.stringify(r, null, 2))
  else {
    console.log(`R15 limit scan of ${path} (read-only; nothing written): ${r.findings.length} window${r.findings.length === 1 ? '' : 's'} over a signed day or month limit, counted by the instant each action was committed.`)
    for (const f of r.findings) {
      console.log(`- instruction ${f.programId} (household ${f.userId}), ${f.window} ${f.period} (${f.zone}): ${f.total} paise counted against the ${f.limit} paise signed in version ${f.limitVersion}`)
      for (const a of f.actions) console.log(`    ${a.over ? 'OVER ' : '     '}action ${a.id} run ${a.runId ?? '-'} v${a.version ?? '-'} committed ${new Date(a.committedAt).toISOString()} ${a.state} ${a.paise} paise`)
    }
    console.log(`Not judged: ${r.notJudged.length} action${r.notJudged.length === 1 ? '' : 's'} (no run, or no limits on record for its version): summed into their windows, but not checked against a limit${r.notJudged.length ? '. This is not a clean result' : ''}.`)
    for (const a of r.notJudged) console.log(`    not judged: action ${a.id} instruction ${a.programId} (${a.why}) committed ${new Date(a.committedAt).toISOString()} ${a.paise} paise`)
    console.log(`Left out: ${r.openWindowsLeftOut} window${r.openWindowsLeftOut === 1 ? '' : 's'} not yet ended at ${new Date(now).toISOString()}; only past windows are reported.`)
    console.log(r.zoneNote)
  }
  process.exitCode = r.findings.length ? 2 : r.notJudged.length ? 3 : 0
}
