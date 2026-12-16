#!/usr/bin/env bash
# A bare local stack for the load tests: the API and the engine on the seeded database, loopback only, paper mode, no
# wallet service, no chain, no model, no delivery. Never ports 5174 to 5176; this lane's block is 14900 to 14919.
#   bash scripts/load/stack.sh start <dir> [port]    (dir from scripts/load/seed.ts)
#   bash scripts/load/stack.sh stop  <dir>
set -euo pipefail
CMD="${1:?start|stop}"; DIR="${2:?dir}"; PORT="${3:-14900}"
APP="$(cd "$(dirname "$0")/../.." && pwd)"; cd "$APP"
case "$PORT" in 5174|5175|5176) echo "refusing: $PORT is the review build's" >&2; exit 1;; esac
# B1: only a scratch database and a scratch home, named by the caller: QED_DB="$DIR/qed.db" HOME="$DIR/home" (scripts/lib/scratch-only.ts)
node scripts/lib/scratch-only.ts stack.sh || exit 2
[ "${QED_DB:-}" = "$DIR/qed.db" ] && [ "${HOME:-}" = "$DIR/home" ] || { echo "stack.sh: QED_DB must be $DIR/qed.db and HOME $DIR/home (set both, explicitly)" >&2; exit 2; }
if [ "$CMD" = stop ]; then
  for f in api engine; do [ -f "$DIR/$f.pid" ] && kill -TERM "$(cat "$DIR/$f.pid")" 2>/dev/null || true; done
  for i in $(seq 1 40); do
    alive=0; for f in api engine; do [ -f "$DIR/$f.pid" ] && kill -0 "$(cat "$DIR/$f.pid")" 2>/dev/null && alive=1; done
    [ "$alive" = 0 ] && break; sleep 0.5
  done
  rm -f "$DIR/api.pid" "$DIR/engine.pid"; echo stopped; exit 0
fi
[ -f "$DIR/qed.db" ] || { echo "no $DIR/qed.db: run scripts/load/seed.ts first" >&2; exit 1; }
mkdir -p "$DIR/backups" "$HOME"
export QED_API_PORT="$PORT" QED_HOST=127.0.0.1 QED_BACKUP_DIR="$DIR/backups" \
  QED_AI_PROVIDER=none QED_DELIVERY=none QED_LOG_FORMAT=json NODE_ENV=production QED_PRESENTATION=1 \
  QED_TEST_STACK=1 QED_REQUESTS_PER_MINUTE=1000000 QED_COST_MS_PER_MINUTE=1000000000
# QED_PRESENTATION=1: synthetic prices only, no live market-data provider and no outside call of any kind (scripts/load/offline-check.sh proves it on a running stack).
# QED_TEST_STACK lifts the per-address throttle and the per-address time budget: one load generator is ONE address, where the
# real service sees households from many. Those two limits are therefore NOT exercised by this test (the report says so).
[ -n "${QED_METRICS_TOKEN:-}" ] && export QED_METRICS_TOKEN
# Every child starts WITHOUT any key variable and any adapter credential it might have inherited (QED_KEY_DIR, QED_KEY_FILE, QED_KEK, QED_ADAPTER_*)
. "$(dirname "$0")/clean-env.sh"
"${CLEAN[@]}" node server/main.ts migrate > "$DIR/migrate.log" 2>&1 || { echo "migrate failed; see $DIR/migrate.log" >&2; exit 1; }
if [ "${QED_LOAD_NO_ENGINE:-}" != 1 ]; then nohup "${CLEAN[@]}" node server/main.ts engine > "$DIR/engine.log" 2>&1 & echo $! > "$DIR/engine.pid"; fi   # QED_LOAD_NO_ENGINE=1: the API alone, to separate its cost from the engine's
nohup "${CLEAN[@]}" node server/main.ts api > "$DIR/api.log" 2>&1 & echo $! > "$DIR/api.pid"
for i in $(seq 1 60); do curl -fs "http://127.0.0.1:$PORT/api/live" > /dev/null 2>&1 && { echo "up on 127.0.0.1:$PORT"; exit 0; }; sleep 0.5; done
echo "the API did not come up; see $DIR/api.log" >&2; exit 1
