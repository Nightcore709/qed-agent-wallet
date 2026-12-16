/**
 * R17 security lane (ASVS 5.0 V15.2.1), round 3: the dependency gate's JUDGEMENT, tested on stored scanner reports. No scanner, database or clock is
 * used here (the unit suite must not depend on outside tools or on the date); the real scanners run in tooling/release-checks/deps-check.sh.
 */
import { describe, expect, it } from 'vitest'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
// The workspace's own record is not in the published copy (tooling/scripts/release.sh publishes apps/qed-demo): this runs where it is.
const JUDGE = join(import.meta.dirname, '..', '..', '..', 'tooling', 'release-checks', 'deps-judge.mjs')
const HAS_JUDGE = existsSync(JUDGE)
// @ts-expect-error a plain ES module in the release checks (no types; absent from the published copy)
const { expiryProblem, judge } = (HAS_JUDGE ? await import(JUDGE) : {}) as typeof import('../../../tooling/release-checks/deps-judge.mjs')

const LOCK = 'chain/package-lock.json', TODAY = '2026-12-11'
const g = (name: string, version: string, id: string, severity?: string) => ({ matches: [{ artifact: { name, version }, vulnerability: { id, ...(severity === undefined ? {} : { severity }) }, relatedVulnerabilities: [] }] })
const osv = (name: string, version: string, id: string, max?: string, aliases: string[] = []) => ({ results: [{ packages: [{ package: { name, version }, groups: max === undefined ? [{ ids: [id] }] : [{ ids: [id], max_severity: max }], vulnerabilities: [{ id, aliases }] }] }] })
const none = { matches: [] }, noOsv = { results: [] }
const WS = { id: 'GHSA-37g9-w4hg-h9qr', package: 'ws', lockfile: 'chain/package-lock.json', reason: 'not reachable: nothing imports ws; viem uses http() only', expires: '2027-01-01' }
const run = (grype: object, o: object, entries: object[] = [WS], today = TODAY) => judge([{ lock: LOCK, grype, osv: o }], { allow: entries }, today)

describe.skipIf(!HAS_JUDGE)('the dependency gate\'s judgement', () => {
  it('a clean report passes', () => { expect(run(none, noOsv).bad).toEqual([]) })
  it('a planted Critical fails, and so does a High that is not on the list', () => {
    expect(run(g('left-pad', '1.0.0', 'GHSA-aaaa-bbbb-cccc', 'Critical'), noOsv).bad[0]).toMatch(/^FAIL\s+Critical left-pad/)
    expect(run(g('x', '1.0.0', 'GHSA-1111-2222-3333', 'High'), noOsv).bad).toHaveLength(1)
  })
  it('Medium and Low pass', () => { expect(run(g('x', '1', 'GHSA-1', 'Medium'), osv('y', '1', 'GHSA-2', '3.1')).bad).toEqual([]) })
  it('a High on the list passes, with its reason, until its expiry day', () => {
    const r = run(g('ws', '8.22.0', 'GHSA-37g9-w4hg-h9qr', 'High'), noOsv)
    expect(r.bad).toEqual([]); expect(r.allowed[0]).toMatch(/allowed\s+High ws 8\.22\.0.*until 2027-01-01.*not reachable/)
    expect(run(g('ws', '8.22.0', 'GHSA-37g9-w4hg-h9qr', 'High'), noOsv, [WS], '2027-01-01').bad).toEqual([])
  })
  it('an expired exception fails', () => { expect(run(g('ws', '8.22.0', 'GHSA-37g9-w4hg-h9qr', 'High'), noOsv, [WS], '2027-01-02').bad[0]).toMatch(/^EXPIRED/) })
  it('an advisory with no severity, or an unreadable one, counts as serious: from Grype and from OSV', () => {
    expect(run(g('x', '1', 'GHSA-9', undefined), noOsv).bad[0]).toMatch(/Unknown x 1 GHSA-9.*severity unknown counts as serious/)
    expect(run(g('x', '1', 'GHSA-9', 'Unknown'), noOsv).bad).toHaveLength(1)
    expect(run(none, osv('x', '1', 'GHSA-9')).bad[0]).toMatch(/^FAIL\s+Unknown/)
    expect(run(none, osv('x', '1', 'GHSA-9', 'not-a-number')).bad).toHaveLength(1)
  })
  it('a malicious-package id (MAL-) fails whatever its severity and is never allowed by the list', () => {
    expect(run(none, osv('evil', '1.0.0', 'MAL-2026-1234', '1.0'), []).bad[0]).toMatch(/^MALICIOUS/)
    expect(run(none, osv('evil', '1.0.0', 'GHSA-zzzz', '1.0', ['MAL-2026-9']), []).bad[0]).toMatch(/^MALICIOUS/)
    const listed = { ...WS, id: 'MAL-2026-1234', package: 'evil' }
    expect(run(none, osv('evil', '1.0.0', 'MAL-2026-1234', '9.8'), [listed]).bad[0]).toMatch(/^MALICIOUS/)
  })
  it('an exception with a malformed expiry, a false date or one more than 90 days ahead is refused, and so does not let the finding through', () => {
    for (const bad of ['2027-1-1', '01/01/2027', '2027-02-30', '', 'never', '2027-03-12']) {
      const r = run(g('ws', '8.22.0', 'GHSA-37g9-w4hg-h9qr', 'High'), noOsv, [{ ...WS, expires: bad }])
      expect(r.bad.some((l: string) => l.startsWith('BAD ENTRY')), bad).toBe(true)
      expect(r.bad.some((l: string) => l.startsWith('FAIL')), bad).toBe(true)
    }
    expect(expiryProblem('2027-03-11', TODAY)).toBeNull() // exactly 90 days
    expect(expiryProblem(20270101, TODAY)).not.toBeNull()
  })
})
