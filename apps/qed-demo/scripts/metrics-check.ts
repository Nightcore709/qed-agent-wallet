/**
 * Scrape GET /api/metrics and fail on a firing alert (deploy/monitoring/metric-alerts.json).
 *
 *   node scripts/metrics-check.ts --url http://127.0.0.1:14900/api/metrics [--token-env QED_METRICS_TOKEN] [--skip name,name]
 *   node scripts/metrics-check.ts --url ... --window 60    (scrape, wait 60 s, scrape again: counters and histograms judge those 60 s, not all time)
 *   node scripts/metrics-check.ts --file now.prom --before earlier.prom   (the same, from two saved scrapes)
 *   node scripts/metrics-check.ts --file scrape.txt        (one scrape: counters and histograms are ALL TIME since the process began, and the output says so)
 *
 * Prints one line per rule: OK, FIRING (with its sentence) or ABSENT (the series is not published yet). Exit 0 when nothing fires,
 * 1 when a rule fires, 2 when the scrape itself fails. A rule named in --skip is reported SKIPPED, never silently dropped.
 */
import './lib/scratch-first.ts'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { judge, parseMetrics, windowed, type Rule } from '../server/metrics-rules.ts'
import { requireScratch } from './lib/scratch-only.ts'

requireScratch('metrics-check')

const { values: v } = parseArgs({ options: { url: { type: 'string' }, file: { type: 'string' }, rules: { type: 'string' }, 'token-env': { type: 'string' }, skip: { type: 'string' }, before: { type: 'string' }, window: { type: 'string' } } })
const here = dirname(fileURLToPath(import.meta.url))
const rules = (JSON.parse(readFileSync(v.rules ?? join(here, '..', 'deploy', 'monitoring', 'metric-alerts.json'), 'utf8')) as { alerts: Rule[] }).alerts
const skip = new Set((v.skip ?? '').split(',').filter(Boolean))
async function scrape(url: string): Promise<string> {
  if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+\//.test(url)) { console.error('metrics-check: the target must be a loopback address'); process.exit(2) }
  const tok = v['token-env'] ? process.env[v['token-env']] : undefined
  const r = await fetch(url, { headers: tok ? { Authorization: `Bearer ${tok}` } : {}, signal: AbortSignal.timeout(10_000) })
  if (!r.ok) { console.error(`metrics-check: the scrape answered ${r.status}`); process.exit(2) }
  return r.text()
}
let text: string, beforeText: string | null = null
try {
  if (v.file) { text = readFileSync(v.file, 'utf8'); if (v.before) beforeText = readFileSync(v.before, 'utf8') }
  else if (v.url) {
    if (v.window) { beforeText = await scrape(v.url); await new Promise((r) => setTimeout(r, Number(v.window) * 1000)) }
    text = await scrape(v.url)
  } else { console.error('metrics-check: give --url or --file'); process.exit(2) }
} catch (e) { console.error(`metrics-check: the scrape failed: ${(e as Error).message}`); process.exit(2) }
let series
try {
  series = parseMetrics(text)
  if (beforeText !== null) series = windowed(parseMetrics(beforeText), series)
} catch (e) { console.error(`metrics-check: the scrape could not be read: ${(e as Error).message}`); process.exit(2) }
const verdicts = judge(series, rules.filter((r) => !skip.has(r.name)))
console.log(beforeText !== null ? 'window: between two scrapes' : 'window: ALL TIME since the process began (one scrape)')
let firing = 0
for (const r of rules) {
  if (skip.has(r.name)) { console.log(`SKIPPED ${r.name}`); continue }
  const x = verdicts.find((q) => q.rule.name === r.name)!
  if (x.state === 'firing') firing++
  console.log(`${x.state === 'firing' ? 'FIRING' : x.state === 'absent' ? 'ABSENT' : 'OK    '} ${r.name} [${r.severity}] value ${x.value === null ? 'none' : Number(x.value.toPrecision(4))}${x.state === 'firing' ? ` :: ${r.sentence}` : ''}`)
}
console.log(`${firing} firing of ${rules.length - skip.size} checked`)
process.exit(firing ? 1 : 0)
