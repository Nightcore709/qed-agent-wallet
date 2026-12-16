#!/usr/bin/env bash
# A seeded, isolated demo stack for UI work (R16 UI/UX window): scripted Ask, synthetic prices, its own database and chain.
#   bash scripts/uiux-stack.sh <port> <dir>     starts scripts/demo-stack.ts on <port>, waits, seeds it, prints the two variables
# The stack serves the BUILT interface: run `npm run build` after each change and reload. Never ports 5174 to 5176.
# Stop it: kill "$(cat <dir>/stack.pid)".
set -euo pipefail
PORT="${1:?port}"; DIR="${2:?dir}"; APP="$(cd "$(dirname "$0")/.." && pwd)"; cd "$APP"
case "$PORT" in 5174|5175|5176) echo "refusing: $PORT is the review build's" >&2; exit 1;; esac
mkdir -p "$DIR"; chmod 700 "$DIR"
[ -d dist ] || npm run build > "$DIR/build.log" 2>&1
QED_DEMO_STACK_FILE="$DIR/stack.json" nohup node scripts/demo-stack.ts "$PORT" > "$DIR/stack.log" 2>&1 &
echo $! > "$DIR/stack.pid"
for i in $(seq 1 150); do curl -fs "http://localhost:$PORT/api/health" > /dev/null 2>&1 && break; sleep 1; done
curl -fs "http://localhost:$PORT/api/health" > /dev/null || { echo "the stack did not come up; see $DIR/stack.log" >&2; exit 1; }
CLOCK="$(node -p "require('$DIR/stack.json').clockFile")"; NAV="$(node -p "require('$DIR/stack.json').navFile")"
node scripts/demo-seed.ts --api "$PORT" --clock-file "$CLOCK" --nav-file "$NAV" --new-database --out "$DIR/demo-accounts.json" > "$DIR/seed.log" 2>&1 || { echo "the seed failed; see $DIR/seed.log" >&2; exit 1; }
echo "export QED_WALK_BASE=http://localhost:$PORT QED_DEMO_ACCOUNTS=$DIR/demo-accounts.json"
