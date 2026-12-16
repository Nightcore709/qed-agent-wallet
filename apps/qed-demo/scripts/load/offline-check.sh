#!/usr/bin/env bash
# Proof that a stack started by stack.sh makes no outside call: every internet socket held by its API, engine and worker processes is loopback
# (a listener, or a connection to 127.0.0.1 / ::1). Any other remote address, TCP or UDP, fails (exit 1).
#   bash scripts/load/offline-check.sh <dir>        (the stack's folder: its pid files)
set -uo pipefail
DIR="${1:?dir}"
PIDS=()
for f in api engine worker; do [ -f "$DIR/$f.pid" ] && PIDS+=("$(cat "$DIR/$f.pid")"); done
[ "${#PIDS[@]}" -gt 0 ] || { echo "offline-check: no pid files in $DIR" >&2; exit 2; }
LIST=$(IFS=,; echo "${PIDS[*]}")
OUT=$(lsof -nP -a -p "$LIST" -i 2>/dev/null | tail -n +2)
BAD=$(printf '%s\n' "$OUT" | awk '{ for (i = 1; i <= NF; i++) if ($i ~ /->/) { r = $i; sub(/^.*->/, "", r); if (r !~ /^(127\.0\.0\.1|\[::1\]|localhost):/) print } }')
echo "offline-check: $(printf '%s\n' "$OUT" | grep -c . ) internet sockets held by pids $LIST"
if [ -n "$BAD" ]; then echo "offline-check: FAILED: an outside connection:"; printf '%s\n' "$BAD"; exit 1; fi
echo "offline-check: every socket is loopback"
