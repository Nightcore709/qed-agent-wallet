#!/usr/bin/env bash
# The local review build of QED, started, stopped or restarted with one command (R12: "one coherent, locally runnable
# application with its exact URL and launch instructions").
#
#   scripts/review-build.sh status     what is running on 5174 (interface, live reload), 5175 (API and built interface),
#                                      5176 (wallet service; its local chain, found by data/rail/anvil.pid: since R13 it
#                                      listens on a port browsers refuse and is reached over a private socket, F-14)
#                                      and the engine
#   scripts/review-build.sh stop       stops them gracefully (SIGTERM, then waits); never SIGKILL
#   scripts/review-build.sh start      builds the interface; archives the stopped wallet service's data under the backup
#                                      key and, when a key-encryption key exists, prepares its secrets to be sealed at
#                                      rest (QED_RAIL_SEAL=1, docs/ENCRYPTION.md section 9; the key is never made here:
#                                      npm run keys:init and its escrow are the operator's). With a key, a failed archive
#                                      or a failed prepare starts nothing (R15, F-5); with none, it starts unsealed and
#                                      says so on its first line. Then it migrates the database to completion, as the
#                                      supervisor does (node server/main.ts migrate: an older schema is migrated once,
#                                      after a sealed copy, keys in ~/.qed/keys; the movement register's cut-over is
#                                      recorded once); a failure starts nothing (R17, O-26). Then the wallet service, the
#                                      engine and the API together, and the live-reload interface
#   scripts/review-build.sh restart    stop, then start
#   scripts/review-build.sh logs-private   makes every log owner-only (mode 600), those already there included
#
# Open http://localhost:5174 (the name localhost: a passkey is bound to it). Logs: data/review-*.log.
set -euo pipefail
# Everything this script starts, and every file it or they create, is private to the owner: logs mode 600, folders 700
# (SE8: logs were written under the default umask, mode 644; a log can hold request paths and error text).
umask 077
APP="$(cd "$(dirname "$0")/.." && pwd)"
cd "$APP"
LOGS="${QED_LOG_DIR:-$APP/data}"
export PATH="$HOME/.foundry/bin:$PATH"

pid_on() { lsof -nP -iTCP:"$1" -sTCP:LISTEN -t 2>/dev/null | head -1 || true; }
# the wallet service's chain: the pid its pid file names, if that process is an Anvil; else one still on 8546 (started
# before R13, when the chain listened there)
chain_pid() { local p; p=$(cat "$APP/data/rail/anvil.pid" 2>/dev/null || true); if [ -n "$p" ] && ps -p "$p" -o command= 2>/dev/null | grep -q anvil; then echo "$p"; else pid_on 8546; fi; }
# Every `node server/main.ts engine` on the machine is looked at (block 2's and the lanes' too): the first whose working folder is
# this build's is the answer, and none is an empty answer, never a failure (R17 G: under pipefail the old loop failed the stop).
engine_pid() { local p; for p in $(pgrep -f "node server/main.ts engine" || true); do if [ "$(lsof -a -p "$p" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')" = "$APP" ]; then echo "$p"; return 0; fi; done; return 0; }
wait_gone() { local pid=$1 i; for i in $(seq 1 40); do kill -0 "$pid" 2>/dev/null || return 0; sleep 0.5; done; echo "  process $pid did not stop within 20 s" >&2; return 1; }
# the wallet service listens before it is ready, and stays up answering 503 when its start is refused (a missing key or
# secret, for example), so its readiness is waited for, and a refusal is shown with its reason
wait_ready() { local i code; for i in $(seq 1 360); do code=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:5176/health || true); [ "$code" = 200 ] && return 0; sleep 0.5; done; echo "  the wallet service did not become ready within 180 s:" >&2; grep -a "\[rail\] failed to start" "$LOGS/rail.log" | tail -1 >&2; return 1; }
wait_port() { local port=$1 i; for i in $(seq 1 120); do [ -n "$(pid_on "$port")" ] && return 0; sleep 0.5; done; echo "  nothing answered on $port within 60 s; see the log" >&2; return 1; }

# a log made before the umask was set stays at its old mode until it is changed
logs_private() { mkdir -p "$LOGS"; local f; for f in "$LOGS"/*.log; do [ -f "$f" ] && chmod 600 "$f"; done; return 0; }

status() {
  printf '%-34s %s\n' "interface, live reload (5174)" "$(pid_on 5174)"
  printf '%-34s %s\n' "API and built interface (5175)" "$(pid_on 5175)"
  printf '%-34s %s\n' "wallet service (5176)" "$(pid_on 5176)"
  printf '%-34s %s\n' "local chain" "$(chain_pid)"
  printf '%-34s %s\n' "engine" "$(engine_pid)"
  echo "(an empty value means not running)"
}

stop() {
  local p
  for port in 5174 5175; do p=$(pid_on $port); [ -n "$p" ] && { echo "stopping $port (pid $p)"; kill -TERM "$p"; wait_gone "$p"; }; done
  p=$(engine_pid); [ -n "$p" ] && { echo "stopping the engine (pid $p)"; kill -TERM "$p"; wait_gone "$p"; }
  p=$(pid_on 5176); [ -n "$p" ] && { echo "stopping the wallet service (pid $p)"; kill -TERM "$p"; wait_gone "$p"; }
  p=$(chain_pid); [ -n "$p" ] && { echo "stopping the local chain (pid $p)"; kill -TERM "$p"; wait_gone "$p"; }
  return 0
}

backup_rail() {
  # The wallet service's data, sealed under the backup key while nothing holds it open (ENCRYPTION.md section 7, item 7).
  [ -n "$(pid_on 5176)" ] && { echo "the wallet service is running; not backing up its data" >&2; return 1; }
  local args=()
  for f in data/rail.db data/rail.db-wal data/rail.db-shm data/rail/master.key data/rail/master.key.sealed data/rail/cosigner.key data/rail/cosigner.key.sealed data/rail/keyring.json data/rail/cosigner-state.json data/rail/anvil-state.hex; do [ -f "$f" ] && args+=(--file "$APP/$f"); done
  [ ${#args[@]} -eq 0 ] && { echo "no wallet service data to back up"; return 0; }
  node scripts/plaintext-copies.ts archive "${args[@]}" --assume-closed "$APP/data/rail.db" --out "${QED_BACKUP_DIR:-$HOME/.qed/backups}/wallet-service"
}

# R15 (review F-5): whether a key-encryption key exists: 0 it does, 3 none, anything else it is there but cannot be read
kek_present() { node scripts/wallet-sealing.ts kek > /dev/null 2>&1; }
prepare_seal() { node scripts/wallet-sealing.ts prepare; }
build_interface() { echo "building the interface"; npm run -s build > "$LOGS/review-build.log" 2>&1; }
# each service detached: no input from this terminal, output to its log, and no subshell left waiting on it
# (a subshell that waited on the wallet service held the caller's output open, 24 Nov)
launch_wallet() { ( cd chain && export QED_RAIL_SEAL=$1 && exec nohup node serve.ts >> "$LOGS/rail.log" 2>&1 < /dev/null ) & disown; wait_port 5176; wait_ready; }
# R17 G-START (O-26): the migration, to completion, before the wallet service, the engine and the API, as the supervisor runs it
# (scripts/deploy/supervise.ts): without it a store with books from before the movement register has no cut-over, every change to
# money is refused and the engine runs no pass. Idempotent: on a store that has its mark it changes nothing. Its output: its own log.
migrate_db() { QED_WEB_PORT=5174 node server/main.ts migrate >> "$LOGS/review-migrate.log" 2>&1 < /dev/null; }
launch_engine_api() {
  # the engine checks every approval's passkey assertion against the origins the API accepts (R15, F-1), so both are given
  # the live-reload interface's port: an approval signed at http://localhost:5174 is then carried out, as before
  QED_WEB_PORT=5174 nohup npm run -s engine >> "$LOGS/review-engine.log" 2>&1 < /dev/null & disown
  QED_WEB_PORT=5174 nohup npm run -s api >> "$LOGS/review-api.log" 2>&1 < /dev/null & disown
  wait_port 5175
}
launch_dev() { nohup npm run -s dev >> "$LOGS/vite-dev.log" 2>&1 < /dev/null & disown; wait_port 5174; }

# How the wallet service's secrets start (SEAL=1 sealed at rest, 0 plaintext), decided before anything is started. The
# stopped service's data are archived under the backup key first, so the archive holds the files exactly as it left them
# (re-check of d67c514, N-6); then prepare, which never makes a key-encryption key nor a keyring for sealed secrets.
# R15 (review F-5): fails closed. With a key-encryption key, a failure to archive or to prepare stops the start (return 1,
# with the reason and the command to run); the service is never started with plaintext secrets beside a key that could
# seal them. With no key at all it starts unsealed, as documented, and start says so on its first line. $1: kek_present's status.
seal_plan() {
  SEAL=0
  local kek=$1 rc=0
  # a wallet service already running would be joined by a second one with no say over how its secrets were kept
  if [ -n "$(pid_on 5176)" ]; then echo "stopped: a wallet service is already running on 5176. Nothing was started. Run: scripts/review-build.sh restart" >&2; return 1; fi
  if [ "$kek" = 3 ]; then
    backup_rail || echo "  the wallet service's data could not be archived (no key-encryption key, so its secrets stay in plaintext either way)" >&2
    return 0
  fi
  if ! backup_rail; then
    echo "stopped: a key-encryption key exists, but the stopped wallet service's data could not be archived under the backup key (the reason is above), so sealing them would have no copy to roll back to. Nothing was started. Fix the reason, then run: scripts/review-build.sh start" >&2
    return 1
  fi
  prepare_seal || rc=$?
  if [ "$rc" != 0 ]; then
    echo "stopped: a key-encryption key exists, but sealing the wallet service's secrets could not be prepared (exit $rc; the reason is above). It was not started with plaintext secrets. Nothing was started. See why with: node scripts/wallet-sealing.ts prepare; fix it, then run: scripts/review-build.sh start" >&2
    return 1
  fi
  SEAL=1
}

start() {
  [ -n "$(pid_on 5175)" ] && { echo "a review API is already running on 5175; use restart" >&2; return 1; }
  local kek=0
  kek_present || kek=$?
  # with no key at all, the first line says the wallet service's secrets will be in plaintext
  if [ "$kek" = 3 ]; then echo "no key-encryption key: the wallet service starts with its secrets in plaintext (to seal them: npm run keys:init, escrow the key as docs/ENCRYPTION.md section 4 says, then start again)"
  elif [ "$kek" != 0 ]; then echo "stopped: a key-encryption key is configured but could not be read (see: node scripts/wallet-sealing.ts kek). Nothing was started." >&2; return 1; fi
  logs_private
  build_interface
  seal_plan "$kek" || return 1
  echo "migrating the database (its log: $LOGS/review-migrate.log)"
  if ! migrate_db; then
    echo "stopped: the database could not be opened or migrated (the reason is at the end of $LOGS/review-migrate.log). Nothing was started. Fix the reason, then run: scripts/review-build.sh start" >&2
    return 1
  fi
  echo "starting the wallet service$([ "$SEAL" = 1 ] && echo ', its secrets sealed at rest')"
  launch_wallet "$SEAL" || return 1
  echo "starting the engine and the API"
  launch_engine_api
  echo "starting the live-reload interface"
  launch_dev
  echo "Open http://localhost:5174"
  status
}

# Sourced by its test (server/review-build-seal.test.ts) with QED_REVIEW_BUILD_LIB=1: the functions only, nothing run.
[ "${QED_REVIEW_BUILD_LIB:-}" = 1 ] && return 0

case "${1:-}" in
  status) status ;;
  logs-private) logs_private ;;
  stop) stop ;;
  start) start ;;
  restart) stop; start ;;
  *) sed -n '2,23p' "$0"; exit 2 ;;
esac
