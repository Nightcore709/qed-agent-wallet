#!/usr/bin/env bash
# The ENGINE lane's copy of the platform lane's load run (claude/r17-platform 81702171, scripts/load/run.sh), changed so that
# it runs on this branch: this lane's paths and port; the alert rules (deploy/monitoring/metric-alerts.json, which the
# image carries) are checked as in the platform copy: a scrape every 15 s, and scripts/metrics-check.ts over the last two
# minutes; the judge reports which rules fired and why; the load average is written at the start and the end; and after the stop, what the engine did is counted from its
# own tables. Seeded stack already started (scripts/engine-load/stack.sh); streams + k6; then the stack is stopped (each
# process's exit time after its SIGTERM is recorded), the ledgers verified, and the pass rule judged. Results: <dir>/run-<profile>/.
#   bash scripts/engine-load/run.sh <dir> smoke|load|soak [port]
#   short  5 minutes at 10 requests a second, 200 streams        (the alert check's own proof)
#   smoke  2 minutes at 10 requests a second, 200 streams        (what this lane runs)
#   load   30 minutes at 50 requests a second, 200 streams       (the owner's target; the lead's, alone on the machine)
#   soak   2 hours at 50 requests a second, 200 streams          (the same, after the load run passes)
set -uo pipefail
DIR="${1:?dir}"; PROFILE="${2:?smoke|load|soak}"; PORT="${3:-15700}"
APP="$(cd "$(dirname "$0")/../.." && pwd)"; cd "$APP"
case "$PROFILE" in short) RATE=10; DUR=5m; SECS=300;; smoke) RATE=10; DUR=2m; SECS=120;; load) RATE=50; DUR=30m; SECS=1800;; soak) RATE=50; DUR=2h; SECS=7200;; *) echo "profile: short|smoke|load|soak" >&2; exit 2;; esac
FREE_GB=$(df -g / | awk 'NR==2{print $4}'); [ "$FREE_GB" -ge 40 ] || { echo "only ${FREE_GB} GB free: stop (the rule is 40 GB)" >&2; exit 2; }
OUT="$DIR/run-$PROFILE"; rm -rf "$OUT"; mkdir -p "$OUT"; : > "$OUT/status.txt"
BASE="http://127.0.0.1:$PORT"
curl -fs "$BASE/api/live" > /dev/null || { echo "no stack on $BASE: bash scripts/engine-load/stack.sh start $DIR $PORT" >&2; exit 2; }
{ echo "start $(date '+%Y-%m-%d %H:%M:%S %Z')"; uptime; } > "$OUT/load-average.txt"
mkdir -p "$OUT/scrapes"
( n=0; while true; do n=$((n + 1)); curl -s "$BASE/api/metrics" > "$OUT/scrapes/$(printf %05d $n).prom" 2>/dev/null; sleep 15; done ) & SCRAPER=$!
( while true; do { date +%s; uptime; } >> "$OUT/load-average-samples.txt"; sleep 15; done ) & SAMPLER=$!
node scripts/engine-load/streams.ts --sessions "$DIR/sessions.json" --base "$BASE" --seconds $((SECS + 20)) --out "$OUT/streams.json" > "$OUT/streams.out" 2>&1 & STREAMS=$!
sleep 5   # the streams are open before the first request, as signed-in pages are
k6 run --quiet -e SESSIONS="$DIR/sessions.json" -e BASE="$BASE" -e RATE=$RATE -e DURATION=$DUR --summary-export "$OUT/k6-summary.json" scripts/engine-load/qed-load.js > "$OUT/k6.out" 2>&1
echo "k6 $?" >> "$OUT/status.txt"
wait $STREAMS; echo "streams $?" >> "$OUT/status.txt"
kill $SAMPLER $SCRAPER 2>/dev/null; wait $SAMPLER $SCRAPER 2>/dev/null
curl -s "$BASE/api/metrics" > "$OUT/metrics-final.prom"
# the rules judge the LAST TWO MINUTES (the final scrape against one about 120 s earlier), not everything since the stack began;
# the backup rules are skipped: the load stack makes no backup schedule (the supervisor does, in production)
COUNT=$(ls "$OUT/scrapes" | wc -l | tr -d ' '); IDX=$((COUNT - 8)); [ "$IDX" -ge 1 ] || IDX=1
BEFORE="$OUT/scrapes/$(printf %05d $IDX).prom"
QED_DB="$DIR/qed.db" HOME="$DIR/home" node scripts/metrics-check.ts --file "$OUT/metrics-final.prom" --before "$BEFORE" --skip backup-missing,backup-stale > "$OUT/alerts.txt" 2>&1; ALERTS=$?
echo "alerts $ALERTS" >> "$OUT/status.txt"
{ echo "end $(date '+%Y-%m-%d %H:%M:%S %Z')"; uptime; } >> "$OUT/load-average.txt"
bash scripts/engine-load/stack.sh stop "$DIR" > "$OUT/stop.txt" 2>&1; echo "stack-stop $?" >> "$OUT/status.txt"
QED_DB="$DIR/qed.db" HOME="$DIR/home" node server/main.ts verify > "$OUT/verify.txt" 2>&1; VERIFY=$?
echo "verify $VERIFY" >> "$OUT/status.txt"
# what the engine did: households visited by each sweep, reconciliations kept, and its last heartbeat
node scripts/engine-load/engine-work.ts "$DIR/qed.db" > "$OUT/engine-work.json" 2>&1; echo "engine-work $?" >> "$OUT/status.txt"
node scripts/engine-load/judge.ts --k6 "$OUT/k6-summary.json" --streams "$OUT/streams.json" --verify-exit $VERIFY --alerts-exit $ALERTS --alerts-file "$OUT/alerts.txt" --min-requests $((RATE * SECS / 2)) | tee "$OUT/verdict.txt"
J=${PIPESTATUS[0]}; echo "judge $J" >> "$OUT/status.txt"; exit $J
