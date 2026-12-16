// k6 script: the owner's load target (10,000 households seeded; 200 signed-in sessions; about 50 requests a second), read and
// write mix on the sessions' own households. The 200 live event streams are held by scripts/load/streams.ts beside it (k6
// has no streaming reader for server-sent events), started by scripts/load/run.sh.
//
//   k6 run -e SESSIONS=<dir>/sessions.json -e BASE=http://127.0.0.1:14900 -e RATE=50 -e DURATION=30m scripts/load/qed-load.js
//
// Thresholds are the pass rule: p95 under 400 ms for reads and for writes; under 0.1 percent failed requests; every check passes.
import http from 'k6/http'
import { check } from 'k6'
import { Counter } from 'k6/metrics'
import { SharedArray } from 'k6/data'
import exec from 'k6/execution'

const BASE = __ENV.BASE || 'http://127.0.0.1:14900'
if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(BASE)) { throw new Error(`the load target must be a loopback address, not ${BASE}`) }
const RATE = Number(__ENV.RATE || 50)
const DURATION = __ENV.DURATION || '30m'
// Writes are 5 percent of iterations: 2 percent are paper MONEY IN by hand (a ledger posting, no passkey), 3 percent are the watchlist pair.
const WRITE_SHARE = Number(__ENV.WRITE_SHARE || 0.05)
const MONEY_SHARE = Number(__ENV.MONEY_SHARE || 0.02)
const moneyAttempts = new Counter('money_in_attempts')
const moneyOk = new Counter('money_in_ok')
const sessions = new SharedArray('sessions', () => JSON.parse(open(__ENV.SESSIONS)))

export const options = {
  discardResponseBodies: false,
  scenarios: {
    households: { executor: 'constant-arrival-rate', rate: RATE, timeUnit: '1s', duration: DURATION, preAllocatedVUs: Math.max(20, RATE), maxVUs: Math.max(200, RATE * 4) },
  },
  thresholds: {
    'http_req_duration{class:read}': ['p(95)<400'],
    'http_req_duration{class:write}': ['p(95)<400'],
    http_req_failed: ['rate<0.001'],
    checks: ['rate>0.999'],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
}

// What a household opens the app for, weighted by how often (the home screen first).
const READS = [['home', 20], ['accounts', 10], ['ledger', 8], ['receipts', 8], ['activity', 8], ['spending', 8], ['passbook', 6], ['session', 8], ['money', 6], ['needs-you', 6], ['goals', 4], ['bills', 4], ['payees', 4]]
const TOTAL = READS.reduce((a, r) => a + r[1], 0)
function pick() { let x = Math.random() * TOTAL; for (const [p, w] of READS) { if ((x -= w) < 0) return p } return 'home' }

export default function () {
  const s = sessions[exec.scenario.iterationInTest % sessions.length]
  const h = { Cookie: `qed_session=${s.token}` }
  const roll = Math.random()
  if (roll < MONEY_SHARE) {
    // money in by hand, on paper: one ledger entry with its receipt, each under a key of its own (a repeat of a key would post nothing)
    const key = `k6-${exec.vu.idInTest}-${exec.scenario.iterationInTest}-${Date.now()}`
    moneyAttempts.add(1)
    const r = http.post(`${BASE}/api/money-in`, JSON.stringify({ amount: 100 }), { headers: { ...h, 'x-qed-csrf': s.csrf, 'content-type': 'application/json', 'Idempotency-Key': key }, tags: { class: 'write', name: 'money-in' } })
    if (check(r, { 'money-in 200': (x) => x.status === 200 })) moneyOk.add(1)
    return
  }
  if (roll < WRITE_SHARE) {
    // the everyday save: watch a price and stop watching it (one write transaction each; paper, no money moves)
    const wh = { ...h, 'x-qed-csrf': s.csrf, 'content-type': 'application/json' }
    const body = JSON.stringify({ instrumentId: 'coinbase:BTCUSD' })
    const a = http.post(`${BASE}/api/watchlist`, body, { headers: wh, tags: { class: 'write', name: 'watchlist-add' } })
    const b = http.post(`${BASE}/api/watchlist/remove`, body, { headers: wh, tags: { class: 'write', name: 'watchlist-remove' } })
    check(a, { 'add 200': (r) => r.status === 200 })
    check(b, { 'remove 200': (r) => r.status === 200 })
    return
  }
  const p = pick()
  const r = http.get(`${BASE}/api/${p}`, { headers: h, tags: { class: 'read', name: `GET /api/${p}` } })
  check(r, { 'read 200': (x) => x.status === 200 })
}
