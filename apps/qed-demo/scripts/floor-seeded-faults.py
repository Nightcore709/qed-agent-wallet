#!/usr/bin/env python3
"""
R17 floor lane, round 3: seed a fault into the source, one at a time, and see whether the floor's tests notice.

  python3 scripts/floor-seeded-faults.py            # every fault
  python3 scripts/floor-seeded-faults.py 3 7        # only faults 3 and 7

For each fault: the one piece of source named below is replaced (the harness refuses to run if the old text is not there exactly
once, or the tree is not clean); the claims file is run with --bail; if it does not fail, the property file is run (40 households,
seed 20261210) as well; the file is then restored from git. A fault is CAUGHT when either run fails, SURVIVED when both pass.
Every run goes through heavy.sh. Writes nothing but the table on stdout. Never touches anything outside server/.
"""
import os, subprocess, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HEAVY = '<repo>/tooling/scripts/heavy.sh'
CLAIMS = 'server/floor-reserve-claims.r17-floor.test.ts'
PROP = 'server/floor-reserve-property.r17-floor.test.ts'

# (name, file, old, new)
FAULTS = [
    ('an instalment day is read in the household\'s zone alone (round 2 review: loosens west of India)', 'server/valuation.ts',
     "Math.min(at, zonedInstant(zonedParts(at, zone).date, '09:00', DEFAULT_ZONE))", 'at'),
    ('an instalment day is read in India\'s zone alone (as before R17)', 'server/valuation.ts',
     "Math.min(at, zonedInstant(zonedParts(at, zone).date, '09:00', DEFAULT_ZONE))", "zonedInstant(zonedParts(at, zone).date, '09:00', DEFAULT_ZONE)"),
    ('the smaller of the two instalment counts is used, not the larger (P2)', 'server/valuation.ts',
     'total(byBank) >= total(byDay) ? byBank : byDay', 'total(byBank) <= total(byDay) ? byBank : byDay'),
    ('an instalment is counted at the figure, never at what the bank takes (P3)', 'server/valuation.ts',
     'amount: Math.max(emi, i.amount), dueAt: countedAt(i.at, zone), certain: true', 'amount: emi, dueAt: countedAt(i.at, zone), certain: true'),
    ('what falls due later stops at 60 days after the worst case\'s, not at the reserve\'s 150 (P8)', 'server/valuation.ts',
     'if (c > after && c < end)', 'if (c > after && c < after + 60 * 86_400_000)'),
    ('what falls due later tests an instalment\'s view by the bank\'s instant, not the one the worst case weighs it at (found by the property, seed 271828)', 'server/valuation.ts',
     'if (c > after && c < end)', 'if (c > after && i.at < end)'),
    ('the worst case looks 20 days ahead, not 30', 'server/valuation.ts',
     'export const FLOOR_DUE_MS = 30 * 86_400_000', 'export const FLOOR_DUE_MS = 20 * 86_400_000'),
    ('every bill paid by hand is taken as already counted (K1, the rule before R17)', 'server/valuation.ts',
     "if (b.due_at <= now + FLOOR_DUE_MS) return 'within'", "if (true) return 'within'"),
    ('a bill beyond the reserve\'s view is taken as counted (P1)', 'server/valuation.ts',
     "? 'later' : null\n}", "? 'later' : 'within'\n}"),
    ('removing a bill that only the second figure counts needs no delay (P7)', 'server/valuation.ts',
     'total: within + dueLater(db, userId, now, profile).total', 'total: within'),
    ('every household is read in India\'s zone (P4)', 'server/valuation.ts',
     'const duesZone = (p: Profile): string => { const z = zoneOf(p); return isZone(z) ? z : DEFAULT_ZONE }', 'const duesZone = (_p: Profile): string => DEFAULT_ZONE'),
    ('the floor screen\'s room ignores what falls due later (P8)', 'server/valuation.ts',
     'above = worst - w.line', 'above = w.gHat - w.line'),
    ('a payment from a foreign balance leaves the worst case unchanged (round 2, O-17)', 'server/fx.ts',
     'const after = Math.round(w.gHat - out + credit - spent)', 'const after = Math.round(w.gHat - out + credit)'),
    ('a payment is not decided again on the second figure as it is sent (P6)', 'server/fx.ts',
     'else if (v.later && s.belowFloor !== true && s.belowFloorWithLaterDues !== true)', 'else if (false)'),
    ('the desk records "below the floor" whenever it was asked for (round 2)', 'server/cn-hk-desk.ts',
     'acknowledged: { belowFloor: accepted.floor.length > 0,', 'acknowledged: { belowFloor: opts.acknowledgeFloor === true,'),
    ('the desk\'s second figure is not counted at the sheet (P8)', 'server/cn-hk-desk.ts',
     'if (counted > 0n && later > 0n && after - later < BigInt(w.line)) out.floor.push', 'if (false) out.floor.push'),
    ('the idea tester is not held to the engine\'s capacity (round 2)', 'server/ideas.ts',
     'largest = Math.min(largest, Math.floor(Number(cap.max) / 100_000) * 100_000)', 'largest = largest'),
    ('Ask is given the first figure\'s room only (round 2)', 'server/ai.ts',
     'cushionAboveFloor: m(Math.min(o.worst.cushion, o.floorLater.above)),', 'cushionAboveFloor: m(o.worst.cushion),'),
    ('the second floor check always passes in the engine (P8)', 'server/policy.ts',
     'const ok2 = delta2 === 0n || after2 >= BigInt(w.line)', 'const ok2 = true'),
    ('the fill gate does not make the second floor check (P8)', 'server/policy.ts',
     'if (after >= BigInt(w.line)) return null\n  return `Not filled now: with this order counted', 'return null\n  return `Not filled now: with this order counted'),
    ('an owner needs no acknowledgement for the second floor check (P8)', 'server/policy.ts',
     'else if (ok2 || acknowledged.belowFloor || acknowledgedLaterDues(db, a))', 'else if (true)'),
]


def sh(args, cwd):
    return subprocess.run(args, cwd=cwd, capture_output=True, text=True)


def run(test, env_extra=None):
    env = dict(os.environ, **(env_extra or {}))
    r = subprocess.run(['zsh', HEAVY, 'npx', 'vitest', 'run', test, '--maxWorkers=2', '--bail=1'], cwd=ROOT, capture_output=True, text=True, env=env)
    return r.returncode


def main():
    pick = {int(a) for a in sys.argv[1:]}
    if sh(['git', 'status', '--porcelain', '--', 'server'], ROOT).stdout.strip():
        sys.exit('server/ is not clean: commit first')
    rows = []
    for n, (name, f, old, new) in enumerate(FAULTS, 1):
        if pick and n not in pick:
            continue
        path = os.path.join(ROOT, f)
        src = open(path).read()
        if src.count(old) != 1:
            rows.append((n, name, f, 'NOT APPLIED: old text found %d times' % src.count(old)))
            continue
        try:
            open(path, 'w').write(src.replace(old, new))
            c = run(CLAIMS)
            if c != 0:
                rows.append((n, name, f, 'CAUGHT by the claims file'))
                continue
            p = run(PROP, {'QED_R17_FLOOR_RUNS': '40'})
            rows.append((n, name, f, 'CAUGHT by the property file' if p != 0 else 'SURVIVED both files'))
        finally:
            sh(['git', 'checkout', '--', f], ROOT)
    for n, name, f, res in rows:
        print('%2d | %s | %s | %s' % (n, name, f, res), flush=True)
    clean = not sh(['git', 'status', '--porcelain', '--', 'server'], ROOT).stdout.strip()
    print('tree clean at the end:', clean)


main()
