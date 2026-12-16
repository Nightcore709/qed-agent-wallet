/**
 * Hold N live event streams (GET /api/events), one per seeded session, for a stated time, and report what happened: how many
 * stayed open, how many reconnected, how many events arrived, how long each stream waited between messages. The streams stay
 * as the real interface holds them: opened, read, reopened if they drop.
 *
 *   node scripts/load/streams.ts --sessions <dir>/sessions.json --base http://127.0.0.1:14900 --seconds 1800 --out streams.json
 *
 * Exit 0 only if at least 99 percent of the stream-seconds were live and no stream was refused for any reason but being
 * reopened; the numbers are in the report either way.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'

const { values: v } = parseArgs({ options: { sessions: { type: 'string' }, base: { type: 'string' }, seconds: { type: 'string' }, count: { type: 'string' }, out: { type: 'string' } } })
if (!v.sessions) { console.error('streams: --sessions <sessions.json> is required'); process.exit(2) }
const base = v.base ?? 'http://127.0.0.1:14900'
if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(base)) { console.error(`streams: the target must be a loopback address (it was ${base.slice(0, 60)})`); process.exit(2) }
const seconds = Number(v.seconds ?? 120)
const all = JSON.parse(readFileSync(v.sessions, 'utf8')) as { token: string }[]
const n = Math.min(Number(v.count ?? 200), all.length)
const t0 = Date.now()
const stop = t0 + seconds * 1000
const stat = { opened: 0, reopened: 0, refused: 0, errors: 0, messages: 0, hello: 0, beats: 0, maxGapMs: 0, liveMs: 0 }
const gaps: number[] = []

async function hold(token: string): Promise<void> {
  let first = true
  while (Date.now() < stop) {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), Math.max(1, stop - Date.now()))
    let openedAt = 0
    try {
      const r = await fetch(`${base}/api/events`, { headers: { Cookie: `qed_session=${token}`, Accept: 'text/event-stream' }, signal: ac.signal })
      if (r.status !== 200 || !r.body) { stat.refused++; await new Promise((k) => setTimeout(k, 1000)); continue }
      if (first) stat.opened++; else stat.reopened++
      first = false
      openedAt = Date.now()
      let last = openedAt
      const dec = new TextDecoder()
      for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
        const now = Date.now()
        const text = dec.decode(chunk)
        const gap = now - last
        if (gap > stat.maxGapMs) stat.maxGapMs = gap
        gaps.push(gap)
        last = now
        stat.messages += (text.match(/\n\n/g) ?? []).length
        if (text.includes('event: hello')) stat.hello++
        if (text.includes('event: beat')) stat.beats++
      }
    } catch (e) { if (!ac.signal.aborted) stat.errors++ }
    finally { clearTimeout(timer); if (openedAt) stat.liveMs += Date.now() - openedAt }
    if (Date.now() < stop) await new Promise((k) => setTimeout(k, 500))
  }
}
await Promise.all(all.slice(0, n).map((s) => hold(s.token)))
const wanted = n * seconds * 1000
gaps.sort((a, b) => a - b)
const report = { streams: n, seconds, ...stat, liveShare: Math.round((stat.liveMs / wanted) * 10_000) / 10_000, gapP95Ms: gaps[Math.floor(gaps.length * 0.95)] ?? null, ok: stat.liveMs / wanted >= 0.99 && stat.opened === n }
if (v.out) writeFileSync(v.out, `${JSON.stringify(report, null, 1)}\n`)
console.log(JSON.stringify(report))
process.exit(report.ok ? 0 : 1)
