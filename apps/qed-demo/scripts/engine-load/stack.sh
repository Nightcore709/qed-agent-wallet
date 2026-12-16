#!/usr/bin/env bash
# The ENGINE lane's copy of the platform lane's load stack (claude/r17-platform 81702171, scripts/load/stack.sh), changed in three
# ways: this lane's ports (15700 to 15719); QED_PRESENTATION=1, so the engine's prices are synthetic and no market-data provider
# is contacted (the platform copy did not set it); `stop` waits up to 90 s and prints how long each process took to exit after
# its SIGTERM, the engine first.
# The API and the engine on the seeded database, loopback only, paper mode, no wallet service, no chain, no model, no delivery.
#   bash scripts/engine-load/stack.sh start <dir> [port]    (dir seeded by the platform lane's scripts/load/seed.ts, claude/r17-platform)
#   bash scripts/engine-load/stack.sh stop  <dir>
set -euo pipefail
CMD="${1:?start|stop}"; DIR="${2:?dir}"; PORT="${3:-15700}"
APP="$(cd "$(dirname "$0")/../.." && pwd)"; cd "$APP"
case "$PORT" in 5174|5175|5176) echo "refusing: $PORT is the review build's" >&2; exit 1;; 1[5-9][0-9][0-9][0-9]) ;; *) echo "refusing port $PORT: a load stack uses 15000 to 19999" >&2; exit 1;; esac
if [ "$CMD" = stop ]; then
  for f in engine api; do
    [ -f "$DIR/$f.pid" ] || continue
    pid="$(cat "$DIR/$f.pid")"; t0=$(python3 -c 'import time; print(time.time())')
    kill -TERM "$pid" 2>/dev/null || true
    for i in $(seq 1 900); do kill -0 "$pid" 2>/dev/null || break; sleep 0.1; done
    t1=$(python3 -c 'import time; print(time.time())')
    if kill -0 "$pid" 2>/dev/null; then echo "$f still running 90 s after SIGTERM" >&2; else echo "$f exited $(python3 -c "print(round(($t1 - $t0) * 1000))") ms after SIGTERM"; fi
    rm -f "$DIR/$f.pid"
  done
  exit 0
fi
[ -f "$DIR/qed.db" ] || { echo "no $DIR/qed.db: seed it first with the platform lane's scripts/load/seed.ts" >&2; exit 1; }
mkdir -p "$DIR/backups" "$DIR/home"
export HOME="$DIR/home" QED_DB="$DIR/qed.db" QED_API_PORT="$PORT" QED_HOST=127.0.0.1 QED_BACKUP_DIR="$DIR/backups" \
  QED_AI_PROVIDER=none QED_DELIVERY=none QED_LOG_FORMAT=json NODE_ENV=production QED_PRESENTATION=1 \
  QED_TEST_STACK=1 QED_REQUESTS_PER_MINUTE=1000000 QED_COST_MS_PER_MINUTE=1000000000
# QED_TEST_STACK lifts the per-address throttle and the per-address time budget: one load generator is ONE address, where the
# real service sees households from many. Those two limits are therefore NOT exercised by this test (the report says so).
node server/main.ts migrate > "$DIR/migrate.log" 2>&1 || { echo "migrate failed; see $DIR/migrate.log" >&2; exit 1; }
nohup node server/main.ts engine > "$DIR/engine.log" 2>&1 & echo $! > "$DIR/engine.pid"
nohup node server/main.ts api > "$DIR/api.log" 2>&1 & echo $! > "$DIR/api.pid"
for i in $(seq 1 60); do curl -fs "http://127.0.0.1:$PORT/api/live" > /dev/null 2>&1 && { echo "up on 127.0.0.1:$PORT"; exit 0; }; sleep 0.5; done
echo "the API did not come up; see $DIR/api.log" >&2; exit 1
