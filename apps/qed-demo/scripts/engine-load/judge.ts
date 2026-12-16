/**
 * The ENGINE lane's copy of the platform lane's judge (claude/r17-platform 81702171, scripts/load/judge.ts); changes: the alert check is judged (--alerts-exit, --alerts-file names the rules that fired).
 * The pass rule of the load and soak tests, applied to what a run wrote. Every line is a number against a limit:
 *   - reads and writes: p95 under 400 ms (k6's own summary);
 *   - failed requests under 0.1 percent; every k6 check passes (at least 99.9 percent);
 *   - the streams: all opened, live at least 99 percent of the time;
 *   - the writer's wait at p95 under 250 ms and no firing alert in the last scrape (metrics-check, run beside this);
 *   - afterwards, with the stack stopped, `npm run verify` (every ledger and receipt chain) exits 0.
 *   node scripts/load/judge.ts --k6 summary.json --streams streams.json --verify-exit 0 --alerts-exit 0 [--rate 50 --min-requests 1000]
 */
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'

const { values: v } = parseArgs({ options: { k6: { type: 'string' }, streams: { type: 'string' }, 'verify-exit': { type: 'string' }, 'alerts-exit': { type: 'string' }, 'alerts-file': { type: 'string' }, 'min-requests': { type: 'string' } } })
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
rule('enough requests were made', reqs !== null && reqs >= Number(v['min-requests'] ?? 1), `${reqs ?? 'none'} requests (at least ${v['min-requests'] ?? 1})`)
rule('all streams opened and stayed live 99 percent of the time', st.ok, `${st.opened} of ${st.streams} opened, live ${(st.liveShare * 100).toFixed(2)} percent, ${st.reopened} reopened, ${st.refused} refused`)
// G-ALERTS: the alert check is always judged ('skipped' or a missing value fails); the rules that fired or were absent are printed after the lines
rule('no alert firing in the last scrape', v['alerts-exit'] === '0', `metrics-check exit ${v['alerts-exit']}`)
rule('the ledgers and receipt chains verify afterwards', v['verify-exit'] === '0', `verify exit ${v['verify-exit']}`)
for (const l of lines) console.log(`${l.ok ? 'PASS' : 'FAIL'} ${l.name}: ${l.detail}`)
if (v['alerts-file']) for (const l of readFileSync(v['alerts-file'], 'utf8').split('\n')) if (/^(FIRING|ABSENT) /.test(l)) console.log(`  ${l}`)
const ok = lines.every((l) => l.ok)
console.log(ok ? 'LOAD RUN PASSED' : 'LOAD RUN FAILED')
process.exit(ok ? 0 : 1)
