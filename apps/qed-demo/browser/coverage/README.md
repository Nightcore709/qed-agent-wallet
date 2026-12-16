# Every-control coverage (R15)

What it answers: for each seeded account and each route, which interactive controls exist (by role and accessible name), which a journey
operated, which none did, which have no accessible name, which are dead, and which of the owner's states (normal, empty, pending,
refused, expired, interrupted, failed, recoverable) each route has been seen in.

| File | What |
|---|---|
| `page-script.ts` | The in-page half: lists the controls, finds handlers through React's props (no clicking), records the events a journey sends. |
| `record.ts` | Node half: `attachRecorder(context)`, `exercised(locator)`, `reachedState(page, state, note)`, `routePattern(path)`. |
| `inventory.ts` | Walks the accounts x routes x widths; writes `controls.json`. |
| `report.ts` | `controls.json` + the recorded events -> `REPORT.md` and `gaps.json`. |

## Run it

```bash
cd apps/qed-demo
# 1. a stack and the seeded accounts (isolated; ports 6760, 6761, 10061, 10062)
node scripts/demo-stack.ts 6760 &                                  # writes data/demo-stack.json
node scripts/demo-seed.ts --api 6760 --new-database \
  --clock-file "$(node -p "require('./data/demo-stack.json').clockFile")" --nav-file "$(node -p "require('./data/demo-stack.json').navFile")"
# 2. the inventory (system Chrome, one browser; about 40 minutes for 9 accounts x 40 routes x 2 widths). The stack AND the accounts file are named.
node browser/coverage/inventory.ts --base http://localhost:6760 --accounts data/demo-accounts.json
# 3. journeys with recording on: the walk always records; an existing spec records with QED_COVERAGE=1. The walk has no default stack or file.
QED_WALK_BASE=http://localhost:6760 QED_DEMO_ACCOUNTS=data/demo-accounts.json \
  npx playwright test -c browser/playwright.walk.config.ts --project=chrome
QED_COVERAGE=1 npx playwright test -c browser/playwright.config.ts --project=chrome browser/tests/readiness.spec.ts
# 4. the report (reads files only)
node browser/coverage/report.ts
```

D-268: every command that makes an account, signs in or presses something names its stack (no default address), refuses an argument it does not know,
and takes the review build's ports (5174 to 5176) only with `--review-build` (`QED_WALK_REVIEW_BUILD=1` for the walk, which then only reads). An accounts file
records the stack it was made for; another stack is refused. `node scripts/target-audit.ts` lists every script's default address, file and class;
`server/target-guard.test.ts` holds the refusals.

Events go to `browser/results/coverage/*.jsonl` (git-ignored; delete the folder to start a count again). A control is "exercised" when a
recorded event reached the same role and accessible name (digits and amounts masked) on the same route pattern, whichever account.

A journey marks a state with `reachedState(page, 'refused', 'why')` and a control the recorder cannot see with `exercised(locator, 'drag')`.

The browser is `localhost`, not `127.0.0.1`: the API redirects the second to the first (a passkey belongs to the name).
