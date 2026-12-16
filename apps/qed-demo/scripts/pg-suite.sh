#!/bin/zsh
# pg-suite.sh: the whole unit suite on PostgreSQL 17, one shard at a time (R17 PG5; ADR-4 decision 16, done-criterion 8).
#
#   QED_TEST_POSTGRES=postgres://qed_test@127.0.0.1:14920/postgres QED_TEST_POSTGRES_PASSWORD_FILE=<dir>/pw \
#   PG_SUITE_DATA=<the cluster's data folder> zsh scripts/pg-suite.sh <out dir> [shards=8] [first=1] [last=shards] [workers=3]
#
# Run from apps/qed-demo. The disk rule, after the 11 Dec run filled a 460 GB disk (every test left its database behind):
# - a shard is refused when / has less than PG_SUITE_MIN_FREE_GB (default 40) GB free, and stopped when free space falls
#   10 GB under that while it runs;
# - shards run one at a time, each through the machine's heavy-run slots (tooling/scripts/heavy.sh);
# - each test's databases are dropped when it ends (server/pg-test-cleanup.ts); after each shard this prints the
#   cluster's size, its database count and how many clones of finished processes remain (it drops nothing itself: a
#   leftover is for a person to look at, as server/db-kit.ts `leftovers` says).
# Per shard: <out>/shard-<i>.log (dot reporter) and <out>/shard-<i>.json (vitest's JSON report). Exit 3 on a disk refusal.
set -u
OUT=${1:?out dir}; N=${2:-8}; FIRST=${3:-1}; LAST=${4:-$N}; WORKERS=${5:-3}
MIN=${PG_SUITE_MIN_FREE_GB:-40}
DATA=${PG_SUITE_DATA:?PG_SUITE_DATA: the cluster data folder}
HEAVY=${PG_SUITE_HEAVY:-<repo>/tooling/scripts/heavy.sh}
PSQL=${PG_SUITE_PSQL:-/opt/homebrew/Cellar/postgresql@17/17.12/bin/psql}
: ${QED_TEST_POSTGRES:?} ${QED_TEST_POSTGRES_PASSWORD_FILE:?}
mkdir -p "$OUT"

free_gb() { df -g / | awk 'NR==2 {print $4}' }
sql() { PGPASSWORD="$(cat "$QED_TEST_POSTGRES_PASSWORD_FILE")" "$PSQL" "$QED_TEST_POSTGRES" -X -q -A -t -c "$1" }
# clones (qed_kit_<pid>x..., qed_kit_build_<pid>x...) on the server: their count, before and after a shard
clones() { sql "SELECT count(*) FROM pg_database WHERE datname ~ '^qed_kit_(build_)?[0-9]+x'" }

for i in $(seq "$FIRST" "$LAST"); do
  f=$(free_gb)
  if (( f < MIN )); then print -r -- "shard $i/$N REFUSED: ${f} GB free on /, below ${MIN} GB"; exit 3; fi
  json="$OUT/shard-$i.json"; log="$OUT/shard-$i.log"; before=$(clones)
  (
    while sleep 15; do
      g=$(free_gb)
      if (( g < MIN - 10 )); then
        print -r -- "$(date '+%H:%M:%S') watchdog: ${g} GB free: stopping shard $i" >> "$OUT/watchdog.log"
        pkill -TERM -f "outputFile.json=$json"; exit 0
      fi
    done
  ) &
  dog=$!
  started=$(date +%s)
  QED_DB_ENGINE=postgres HEAVY_TAKE=$(( WORKERS > 2 ? 2 : 1 )) zsh "$HEAVY" npx vitest run --shard="$i/$N" --maxWorkers="$WORKERS" \
    --reporter=dot --reporter=json --outputFile.json="$json" > "$log" 2>&1
  st=$?
  kill $dog 2>/dev/null; wait $dog 2>/dev/null
  counts=$(node -e "const r=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'));const bad=r.testResults.filter(t=>t.status==='failed'&&!t.assertionResults.some(a=>a.status==='failed')).length;console.log('total='+r.numTotalTests+' passed='+r.numPassedTests+' failed='+r.numFailedTests+' skipped='+(r.numPendingTests+r.numTodoTests)+' files-failed-outside-tests='+bad)" "$json" 2>/dev/null || print -r -- 'no JSON report')
  print -r -- "shard $i/$N exit=$st seconds=$(( $(date +%s) - started )) $counts | cluster=$(du -sh "$DATA" | cut -f1) databases=$(sql 'SELECT count(*) FROM pg_database') clones-before=$before clones-after=$(clones) free=$(free_gb)GB"
done
