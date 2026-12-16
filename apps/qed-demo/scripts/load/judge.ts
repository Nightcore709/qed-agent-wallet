/**
 * The pass rule of the load and soak tests, applied to what a run wrote. Every line is a number against a limit:
 *   - reads and writes: p95 under 400 ms (k6's own summary);
 *   - failed requests under 0.1 percent; every k6 check passes (at least 99.9 percent);
 *   - paper money-in postings (2 percent of iterations, no passkey) happened and the load's OWN entries (reference in:key:k6-, counted apart from the engine's) grew by at least the successes and at most the attempts;
 *   - the streams: all opened, live at least 99 percent of the time;
 *   - the writer's wait at p95 under 250 ms and no firing alert in the last scrape (metrics-check, run beside this);
 *   - afterwards, with the stack stopped, `npm run verify` (every ledger and receipt chain) exits 0.
 *   node scripts/load/judge.ts --k6 summary.json --streams streams.json --verify-exit 0 --alerts-exit 0 [--rate 50 --min-requests 1000]
 */
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'

const { values: v } = parseArgs({ options: { k6: { type: 'string' }, streams: { type: 'string' }, 'verify-exit': { type: 'string' }, 'alerts-exit': { type: 'string' }, 'min-requests': { type: 'string' }, 'offline-exit': { type: 'string' }, 'own-before': { type: 'string' }, 'own-after': { type: 'string' } } })
interface K6 { metrics: Record<string, Record<string, number>> }
const k6 = JSON.parse(readFileSync(v.k6!, 'utf8')) as K6
const st = JSON.parse(readFileSync(v.streams!, 'utf8')) as { ok: boolean; liveShare: number; opened: number; streams: number; reopened: number; refused: number }
const m = (name: string, stat: string): number | null => k6.metrics[name]?.[stat] ?? null
const lines: { name: string; ok: boolean; detail: string }[] = []
const rule = (name: string, ok: boolean, detail: string): void => { lines.push({ name, ok, detail }) }
const p95r = m('http_req_duration{class:read}', 'p(95)'), p95w = m('http_req_duration{class:write}', 'p(95)')
rule('read p95 under 400 ms', p95r !== null && p95r < 400, `${p95r === null ? 'no reads' : `${p95r.toFixed(1)} ms`}`)
rule('write p95 under 400 ms', p95w !== null && p95w < 400, `${p95w === null ? 'no writes' : `${p95w.toFixed(1)} ms`}`)
const failed = m('http_req_failed', 'value') ?? m('http_req_failed', 'rate')
rule('failed requests under 0.1 percent', failed !== null && failed < 0.001, `${failed === null ? 'unknown' : `${(failed * 100).toFixed(3)} percent`}`)
const checks = m('checks', 'value') ?? m('checks', 'rate')
rule('checks pass at least 99.9 percent', checks !== null && checks > 0.999, `${checks === null ? 'unknown' : `${(checks * 100).toFixed(3)} percent`}`)
const reqs = m('http_reqs', 'count')
const moneyOk = m('money_in_ok', 'count') ?? 0, moneyTried = m('money_in_attempts', 'count') ?? 0
const grew = Number(v['own-after']) - Number(v['own-before']) // the load's OWN entries (reference in:key:k6-...); the engine posts others during a run, which are not counted
rule('money-in postings were made, and the load\'s own ledger entries grew by them (every success, and no more than every attempt)', moneyOk > 0 && Number.isFinite(grew) && grew >= moneyOk && grew <= moneyTried, `${moneyOk} succeeded of ${moneyTried} attempted; own entries grew by ${Number.isFinite(grew) ? grew : 'unknown'}`)
rule('enough requests were made', reqs !== null && reqs >= Number(v['min-requests'] ?? 1), `${reqs ?? 'none'} requests (at least ${v['min-requests'] ?? 1})`)
rule('all streams opened and stayed live 99 percent of the time', st.ok, `${st.opened} of ${st.streams} opened, live ${(st.liveShare * 100).toFixed(2)} percent, ${st.reopened} reopened, ${st.refused} refused`)
rule('the stack made no outside connection', v['offline-exit'] === '0', `offline-check exit ${v['offline-exit']}`)
rule('no alert firing in the last scrape', v['alerts-exit'] === '0', `metrics-check exit ${v['alerts-exit']}`)
rule('the ledgers and receipt chains verify afterwards', v['verify-exit'] === '0', `verify exit ${v['verify-exit']}`)
for (const l of lines) console.log(`${l.ok ? 'PASS' : 'FAIL'} ${l.name}: ${l.detail}`)
const ok = lines.every((l) => l.ok)
console.log(ok ? 'LOAD RUN PASSED' : 'LOAD RUN FAILED')
process.exit(ok ? 0 : 1)
