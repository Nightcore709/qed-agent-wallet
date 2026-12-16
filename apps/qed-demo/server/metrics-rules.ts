/**
 * Reads Prometheus text (server/metrics.ts) and judges it by the alert rules (deploy/monitoring/metric-alerts.json).
 * Used by scripts/metrics-check.ts and by the tests. A rule is one of: a series against a threshold; a histogram's quantile
 * against a threshold; a ratio of two counters. A series that is not in the scrape is "absent": firing only when the rule
 * says absent_fires.
 */
export interface Series { name: string; labels: Record<string, string>; value: number }
export interface Rule {
  name: string; severity: 'page' | 'ticket'; sentence: string; op: '>' | '<'; threshold: number
  series?: string; histogram?: string; quantile?: number; labels?: Record<string, string>
  ratio?: { numerator: string; numeratorLabels?: Record<string, string>; denominator: string }
  minDenominator?: number; absent_fires?: boolean
}
export type Verdict = { rule: Rule; state: 'ok' | 'firing' | 'absent'; value: number | null }

export function parseMetrics(text: string): Series[] {
  const out: Series[] = []
  for (const line of text.split('\n')) {
    if (!line || line.startsWith('#')) continue
    const m = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{(.*)\})?\s+(\S+)$/.exec(line)
    if (!m) throw new Error(`metrics line not understood: ${line.slice(0, 80)}`)
    const labels: Record<string, string> = {}
    for (const p of (m[2] ?? '').matchAll(/([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"/g)) labels[p[1]!] = p[2]!.replace(/\\(["\\n])/g, (_, c: string) => (c === 'n' ? '\n' : c))
    const v = m[3] === '+Inf' ? Infinity : m[3] === '-Inf' ? -Infinity : Number(m[3])
    out.push({ name: m[1]!, labels, value: v })
  }
  return out
}

const has = (s: Series, want?: Record<string, string>): boolean => !want || Object.entries(want).every(([k, v]) => s.labels[k] === v)
const cmp = (v: number, op: '>' | '<', t: number): boolean => (op === '>' ? v > t : v < t)

/** The q-quantile of a cumulative histogram, by the upper bound of the first bucket that holds q of the count (as a scraper would estimate it, without interpolation). */
export function quantile(series: Series[], name: string, labels: Record<string, string> | undefined, q: number): number | null {
  const buckets = series.filter((s) => s.name === `${name}_bucket` && has(s, labels)).map((s) => ({ le: s.labels.le === '+Inf' ? Infinity : Number(s.labels.le), c: s.value })).sort((a, b) => a.le - b.le)
  const total = buckets.at(-1)?.c ?? 0
  if (!buckets.length || total === 0) return null
  for (const b of buckets) if (b.c >= q * total) return b.le
  return Infinity
}

export function judge(series: Series[], rules: Rule[]): Verdict[] {
  return rules.map((rule): Verdict => {
    let value: number | null = null
    if (rule.series) { const s = series.filter((x) => x.name === rule.series && has(x, rule.labels)); value = s.length ? Math.max(...s.map((x) => x.value)) : null }
    else if (rule.histogram) value = quantile(series, rule.histogram, rule.labels, rule.quantile ?? 0.95)
    else if (rule.ratio) {
      const n = series.filter((x) => x.name === rule.ratio!.numerator && has(x, rule.ratio!.numeratorLabels)).reduce((a, x) => a + x.value, 0)
      const d = series.filter((x) => x.name === rule.ratio!.denominator).reduce((a, x) => a + x.value, 0)
      value = d >= (rule.minDenominator ?? 1) ? n / d : null
    }
    if (value === null) return { rule, state: rule.absent_fires ? 'firing' : 'absent', value }
    return { rule, state: cmp(value, rule.op, rule.threshold) ? 'firing' : 'ok', value }
  })
}

/**
 * The window between two scrapes: counters, sums and histogram buckets become what happened between them (so a rule judges the recent
 * past, not everything since the process began); gauges are taken from the later scrape. A series that went backwards (a restart) is
 * taken whole from the later scrape.
 */
export function windowed(before: Series[], after: Series[]): Series[] {
  const key = (x: Series): string => `${x.name}${JSON.stringify(Object.entries(x.labels).sort())}`
  const old = new Map(before.map((x) => [key(x), x.value]))
  const cumulative = (n: string): boolean => /(_bucket|_count|_sum|_total)$/.test(n)
  return after.map((x) => {
    if (!cumulative(x.name)) return x
    const b = old.get(key(x))
    return b === undefined || x.value < b ? x : { ...x, value: x.value - b }
  })
}
