#!/usr/bin/env bash
# One load run: seeded stack already started (scripts/load/stack.sh), then streams + k6 + a metrics sampler, then the stack is
# stopped, the ledgers verified, and the pass rule judged. Results go to <dir>/run-<profile>/.
#   bash scripts/load/run.sh <dir> smoke|load|soak [port]
#   smoke  2 minutes at 10 requests a second, 200 streams        (what this lane ran)
#   load   30 minutes at 50 requests a second, 200 streams       (the owner's target; the lead's, alone on the machine)
#   soak   2 hours at 50 requests a second, 200 streams          (the same, after the load run passes)
# Each command's own exit status is written to <out>/status.txt. The full runs want the machine to themselves and 40 GB free.
set -uo pipefail
DIR="${1:?dir}"; PROFILE="${2:?smoke|load|soak}"; PORT="${3:-14900}"
APP="$(cd "$(dirname "$0")/../.." && pwd)"; cd "$APP"
case "$PROFILE" in smoke) RATE=10; DUR=2m; SECS=120;; load) RATE=50; DUR=30m; SECS=1800;; soak) RATE=50; DUR=2h; SECS=7200;; *) echo "profile: smoke|load|soak" >&2; exit 2;; esac
# B1: only a scratch database and a scratch home, named by the caller (scripts/lib/scratch-only.ts); run.sh itself opens no database but the verify at the end
node scripts/lib/scratch-only.ts run.sh || exit 2
[ "${QED_DB:-}" = "$DIR/qed.db" ] && [ "${HOME:-}" = "$DIR/home" ] || { echo "run.sh: QED_DB must be $DIR/qed.db and HOME $DIR/home (set both, explicitly)" >&2; exit 2; }
case "$PORT" in 149[01][0-9]) ;; *) echo "run.sh: port $PORT is outside this lane's block 14900 to 14919" >&2; exit 2;; esac
. "$(dirname "$0")/clean-env.sh"   # CLEAN: no key variable and no adapter credential for any child (verify included)
FREE_GB=$(df -g / | awk 'NR==2{print $4}'); [ "$FREE_GB" -ge 40 ] || { echo "only ${FREE_GB} GB free: stop (the rule is 40 GB)" >&2; exit 2; }
OUT="$DIR/run-$PROFILE"; rm -rf "$OUT"; mkdir -p "$OUT"; : > "$OUT/status.txt"
BASE="http://127.0.0.1:$PORT"   # loopback only, always
curl -fs "$BASE/api/live" > /dev/null || { echo "no stack on $BASE: bash scripts/load/stack.sh start $DIR $PORT" >&2; exit 2; }
mkdir -p "$OUT/scrapes"
OWN_BEFORE=$(node scripts/load/count-entries.ts --own) || { echo "could not count the ledger's entries" >&2; exit 2; }
( n=0; while true; do n=$((n + 1)); curl -s "$BASE/api/metrics" > "$OUT/scrapes/$(printf %05d $n).prom" 2>/dev/null; sleep 15; done ) & SAMPLER=$!
node scripts/load/streams.ts --sessions "$DIR/sessions.json" --base "$BASE" --seconds $((SECS + 20)) --out "$OUT/streams.json" > "$OUT/streams.out" 2>&1 & STREAMS=$!
bash scripts/load/offline-check.sh "$DIR" > "$OUT/offline.txt" 2>&1; echo "offline-before $?" >> "$OUT/status.txt"   # no outside connection, before and after the load
sleep 5   # the streams are open before the first request, as signed-in pages are
k6 run --quiet -e SESSIONS="$DIR/sessions.json" -e BASE="$BASE" -e RATE=$RATE -e DURATION=$DUR --summary-export "$OUT/k6-summary.json" scripts/load/qed-load.js > "$OUT/k6.out" 2>&1
echo "k6 $?" >> "$OUT/status.txt"
wait $STREAMS; echo "streams $?" >> "$OUT/status.txt"
bash scripts/load/offline-check.sh "$DIR" >> "$OUT/offline.txt" 2>&1; OFFLINE=$?; echo "offline-after $OFFLINE" >> "$OUT/status.txt"
kill $SAMPLER 2>/dev/null; wait $SAMPLER 2>/dev/null
curl -s "$BASE/api/metrics" > "$OUT/metrics-final.prom"
# the alert rules judge the LAST TWO MINUTES (the final scrape against one about 120 s earlier), not everything since the stack began
COUNT=$(ls "$OUT/scrapes" | wc -l | tr -d ' '); IDX=$((COUNT - 8)); [ "$IDX" -ge 1 ] || IDX=1
BEFORE="$OUT/scrapes/$(printf %05d $IDX).prom"
node scripts/metrics-check.ts --file "$OUT/metrics-final.prom" --before "$BEFORE" --skip backup-missing,backup-stale > "$OUT/alerts.txt" 2>&1; ALERTS=$?
echo "alerts $ALERTS" >> "$OUT/status.txt"
bash scripts/load/stack.sh stop "$DIR" > /dev/null; echo "stack-stop $?" >> "$OUT/status.txt"
"${CLEAN[@]}" node server/main.ts verify > "$OUT/verify.txt" 2>&1; VERIFY=$?
echo "verify $VERIFY" >> "$OUT/status.txt"
OWN_AFTER=$(node scripts/load/count-entries.ts --own); echo "own-entries $OWN_BEFORE $OWN_AFTER" >> "$OUT/status.txt"
node scripts/load/judge.ts --offline-exit "$OFFLINE" --own-before "$OWN_BEFORE" --own-after "${OWN_AFTER:-0}" --k6 "$OUT/k6-summary.json" --streams "$OUT/streams.json" --verify-exit $VERIFY --alerts-exit $ALERTS --min-requests $((RATE * SECS / 2)) | tee "$OUT/verdict.txt"
J=${PIPESTATUS[0]}; echo "judge $J" >> "$OUT/status.txt"; exit $J
