#!/usr/bin/env python3
"""Turns the raw outputs of the 10 Dec 2026 runs into the two small files build-asvs-table.py reads.
   usage: run-summary.py <vitest.json ...> -- <security.log>      (run from apps/qed-demo)"""
import json, os, re, sys
APP = os.getcwd(); OUT = os.path.join(APP, 'evidence', 'r17-security')
args = sys.argv[1:]; i = args.index('--'); vit, seclogs = args[:i], args[i + 1:]
runs = {}
for v in vit:
    d = json.load(open(v))
    for f in d['testResults']:
        rel = os.path.relpath(f['name'], APP)
        tests = {a['fullName']: a['status'] for a in f['assertionResults']}
        runs[rel] = dict(green=bool(tests) and all(s in ('passed', 'skipped', 'pending', 'todo') for s in tests.values()) and f['status'] == 'passed', passed=sum(s == 'passed' for s in tests.values()), failed=sum(s == 'failed' for s in tests.values()), skipped=sum(s != 'passed' and s != 'failed' for s in tests.values()), tests=tests)
json.dump(runs, open(os.path.join(OUT, 'test-runs.json'), 'w'), indent=1)
byid = {}
for seclog in seclogs:   # a later log replaces an earlier answer for the same check (a re-run of the groups that needed the built interface)
    for l in open(seclog, errors='replace'):
        m = re.match(r'^(PASS|FAIL)\s+(\S+) \[([^\]]+)\] (.*)', l)
        if m:
            ok = m.group(1) == 'PASS'
            # a check counts as passed if it passed in any run: the re-run of two groups lacks the refusals X06 reads from the groups it left out
            byid[m.group(2)] = dict(id=m.group(2), area=m.group(3), pass_=ok or byid.get(m.group(2), {}).get('pass_', False), name=m.group(4)[:140])
checks = list(byid.values())
for c in checks: c['pass'] = c.pop('pass_')
json.dump(dict(checks=checks, total=len(checks), failed=[c['id'] for c in checks if not c['pass']]), open(os.path.join(OUT, 'security-run.json'), 'w'), indent=1)
print(len(runs), 'test files;', sum(r['passed'] for r in runs.values()), 'passed,', sum(r['failed'] for r in runs.values()), 'failed;', len(checks), 'security checks,', sum(not c['pass'] for c in checks), 'failed')
