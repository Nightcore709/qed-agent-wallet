#!/bin/sh
# The container's entry (apps/qed-demo/Dockerfile; docs/DEPLOY.md, "Processes"; docs/LEAST-PRIVILEGE.md).
#
# 1. As root, given QED_KEK: the key goes to a private file (mode 600, folder 700) and this script replaces itself (exec)
#    with an environment that names the file (QED_KEY_FILE) and no longer holds the key. Every process after it starts
#    without the key in its environment, process 1 included (R13 review fix F3: deleting a variable does not remove it
#    from /proc/<pid>/environ, which processes of the same user can read).
# 2. As process 1: exec tini, which runs this script again as its child and reaps the processes under it.
# 3. As root under tini: the volume and the private secrets folder are given to the service's user ("node"); the
#    co-signer's own folder on the volume (its nonces and revocations) to the co-signer's user ("qedcosign"), which may
#    pass through the data folder (711) but read nothing of the service's. A state file from an earlier image is moved
#    there once. Then the supervisor runs as "node" with no capability but CAP_SETUID and CAP_SETGID (ambient; the
#    bounding set reduced to those two; no way to gain privileges): the wallet service needs them to start the co-signer
#    as "qedcosign" (chain/rail/cosigner-env.ts); every other child is started without them (chain/rail/caps.ts).
# R15 (docs/research/qed-systems-architect/20261128-r15-key-isolation.md): the API and the engine run as a third user,
# "qedapp", which holds no key. The volume's layout is unchanged; its owners and modes are set on every start:
#   /data                    root:node 1771   (not node's: release 12's entrypoint then re-owns the whole volume on a
#                                              rollback, so that it finds every file its own again)
#   /data/app                node:qedapp 3770 (set-group-id: new files take the group; sticky: qedapp cannot delete or
#                                              rename node's entries); the database files node:qedapp 660 (node's, the
#                                              folder owner's: fs.protected_regular lets both users open those; the
#                                              supervisor keeps them node's while it runs); the wallet
#                                              service's rail.db*, rail.token 600 and rail/ 700, node's
#   /data/keys, /data/backups  node 700        /data/cosigner  qedcosign 700 (as before)
#   /run/qed                 node 700, the key-encryption key 600 (as before)
#   /run/qed-api             node:qedtok 2750, made anew: the supervisor puts the token's copy there (640); R17: group qedtok
#                                              (the API and the engine), not qedapp, so that the outbox worker cannot read it
#   /run/qed-outbox          node:qedoutbox 2750, made anew: the outbox worker's live provider credentials (R17, ADR-3 A1)
# R17: one user per service: qedapp (the API), qedengine (the engine), qedoutbox (the outbox worker); the database is theirs
# through the group qedapp only (scripts/deploy/service-users.ts).
# and everything after it starts with umask 077.
# Started as another user already (RAILWAY_RUN_UID), it just runs the supervisor (which hands QED_KEK off itself, and
# the co-signer then runs as that same user: there is no second user to switch to). In the image the supervisor then
# refuses to start unless QED_ALLOW_SHARED_USER=1 (R15).
set -eu
data="${QED_DATA_DIR:-/data}"
secrets="${QED_SECRETS_DIR:-/run/qed}"
supervisor=/app/apps/qed-demo/scripts/deploy/supervise.ts
# Root follows no link the service's user could have left in a folder it owns (independent review of the fixes, M1, 25 Nov
# 2026): the private secrets folder is made anew on every start, the key is written only into that new folder, and a
# link anywhere root writes or changes a mode or an owner stops the start.
refuse_link() { for p in "$@"; do if [ -L "$p" ]; then echo "entrypoint: $p is a symbolic link; not starting" >&2; exit 2; fi; done; }
if [ "$(id -u)" = 0 ]; then
  case "$secrets" in /run/?*) ;; *) echo "entrypoint: QED_SECRETS_DIR must be a folder under /run" >&2; exit 2 ;; esac
  if [ -n "${QED_KEK:-}" ]; then
    if [ -n "${QED_KEY_FILE:-}" ]; then echo "entrypoint: both QED_KEK and QED_KEY_FILE are set; set one" >&2; exit 2; fi
    rm -rf "$secrets"
    mkdir -m 700 "$secrets"
    (umask 077 && set -C && printf '%s\n' "$QED_KEK" > "$secrets/qed.kek")
    exec env -u QED_KEK QED_KEY_FILE="$secrets/qed.kek" "$0" "$@"
  fi
  # R17 (ADR-3 A1, M4): every QED_ADAPTER_* variable (a live provider's credential) moves into a file of its own, owned by the outbox
  # worker's user, mode 0400, and is REMOVED from the environment in EVERY root pass, before anything else is started and BEFORE the
  # process-1 test below, so that a host with its own init (docker run --init: this script is then not process 1) moves them too. tini,
  # the supervisor and every child start without them; no /proc/<pid>/environ holds them. The outbox worker reads
  # QED_OUTBOX_CRED_DIR/<NAME>. The folder is made anew when credentials arrive (or it is missing) and kept by every later pass, which
  # has none left to move. The supervisor refuses to start if one is still in an environment (service-users.ts assertNoAdapterEnv).
  outbox_dir=/run/qed-outbox
  refuse_link "$outbox_dir"
  adapter_vars=$(env | sed -n 's/^\(QED_ADAPTER_[A-Za-z0-9_]*\)=.*/\1/p')
  if [ -n "$adapter_vars" ] || [ ! -d "$outbox_dir" ]; then
    rm -rf "$outbox_dir"
    mkdir -m 750 "$outbox_dir"
  fi
  chown node:qedoutbox "$outbox_dir"
  chmod 2750 "$outbox_dir"
  for adapter_var in $adapter_vars; do
    eval "adapter_val=\${$adapter_var}"
    (umask 277 && set -C && printf '%s' "$adapter_val" > "$outbox_dir/$adapter_var")
    chown -h qedoutbox:qedoutbox "$outbox_dir/$adapter_var"
    chmod 0400 "$outbox_dir/$adapter_var"
    unset "$adapter_var"
  done
  adapter_val=
  if [ "$$" = 1 ]; then exec /usr/bin/tini -- "$0" "$@"; fi
  cosigner_dir="$data/cosigner"
  app="$data/app"
  refuse_link "$data" "$secrets" "$secrets/qed.kek" "$cosigner_dir" "$cosigner_dir/cosigner-state.json" "$app" "$data/keys" "$data/backups"
  mkdir -p "$data" "$secrets"
  # once, on a volume that is not yet the service's (a fresh one, or one written by a root process): then never again;
  # chown -R without -H or -L changes a link found inside, never what it points to. R15: a volume this image has set up
  # (root:node, sticky) or release 12 left (node's) is not re-owned.
  if [ "$(stat -c %U "$data")" != node ] && [ "$(stat -c %U:%G:%a "$data")" != root:node:1771 ]; then chown -R node:node "$data"; fi
  chown -h node:node "$secrets"
  chmod 700 "$secrets"
  if [ -f "$secrets/qed.kek" ]; then chown -h node:node "$secrets/qed.kek"; chmod 600 "$secrets/qed.kek"; fi
  mkdir -p "$cosigner_dir"
  if [ ! -e "$cosigner_dir/cosigner-state.json" ] && [ -f "$data/app/rail/cosigner-state.json" ] && [ ! -L "$data/app/rail/cosigner-state.json" ]; then
    mv "$data/app/rail/cosigner-state.json" "$cosigner_dir/cosigner-state.json"
  fi
  chown -R qedcosign:qedcosign "$cosigner_dir"
  chmod 700 "$cosigner_dir"
  # R15: the volume's owners for three users (above). Root touches no link: each name is refused if it is one, and
  # chown -h never follows one.
  chown -h root:node "$data"
  chmod 1771 "$data"
  mkdir -p "$app" "$data/keys" "$data/backups" "$app/rail"
  chown -h node:qedapp "$app"
  chmod 3770 "$app"
  for d in "$data/keys" "$data/backups" "$app/rail" "$app/migration-copies"; do
    if [ -e "$d" ] || [ -L "$d" ]; then refuse_link "$d"; chown -h node:node "$d"; chmod 700 "$d"; fi
  done
  for f in qed.db qed.db-wal qed.db-shm qed.db-journal qed.db.engine-lock qed.db.engine-lock-journal qed.db.outbox-lock-journal qed.db.outbox-lock; do
    if [ -e "$app/$f" ] || [ -L "$app/$f" ]; then refuse_link "$app/$f"; chown -h node:qedapp "$app/$f"; chmod 660 "$app/$f"; fi
  done
  # the wallet service's own files only: one another user made (or a link) is left exactly as found, for the supervisor to
  # refuse with its reason; it is never adopted (FIN-B re-review K-2)
  for f in rail.db rail.db-wal rail.db-shm rail.db-journal rail.token; do
    if [ -f "$app/$f" ] && [ ! -L "$app/$f" ] && [ "$(stat -c %U "$app/$f")" = node ]; then chmod 600 "$app/$f"; fi
  done
  api_dir=/run/qed-api
  refuse_link "$api_dir"
  rm -rf "$api_dir"
  mkdir -m 750 "$api_dir"
  chown node:qedtok "$api_dir"
  chmod 2750 "$api_dir"
  outbox_dir=/run/qed-outbox # made, and filled from QED_ADAPTER_*, in every root pass above (before the process-1 test), not here
  # R14: the chain's read-only door for the co-signer (chain/rail/chain-socket.ts startReadOnlyDoor). The chain's own
  # socket is in a folder only "node" may enter, and the co-signer, another user, must not: that socket is full control of
  # the chain. The wallet service opens a second socket here that answers reads only. The folder is "node"'s, its group the
  # co-signer's, set-group-id (2750): the socket made in it takes the co-signer's group, so that user alone, besides the
  # service, reaches it. Made anew on every start, outside the volume.
  door=/run/qed-chain-door
  refuse_link "$door"
  rm -rf "$door"
  mkdir -m 750 "$door"
  chown node:qedcosign "$door"
  chmod 2750 "$door"
  QED_COSIGNER_UID=$(id -u qedcosign)
  QED_COSIGNER_GID=$(id -g qedcosign)
  QED_COSIGNER_STATE_DIR="$cosigner_dir"
  QED_COSIGNER_CHAIN_DIR="$door"
  export QED_COSIGNER_UID QED_COSIGNER_GID QED_COSIGNER_STATE_DIR QED_COSIGNER_CHAIN_DIR
  # R17: the engine and the outbox worker have users of their own; the services share the database through the group qedapp
  # (QED_DB_GID) and the wallet token's copy through qedtok (QED_TOKEN_GID, the API and the engine only).
  QED_ENGINE_UID=$(id -u qedengine)
  QED_ENGINE_GID=$(id -g qedengine)
  QED_OUTBOX_UID=$(id -u qedoutbox)
  QED_OUTBOX_GID=$(id -g qedoutbox)
  QED_DB_GID=$(getent group qedapp | cut -d: -f3)
  QED_TOKEN_GID=$(getent group qedtok | cut -d: -f3)
  QED_OUTBOX_CRED_DIR="$outbox_dir"
  export QED_ENGINE_UID QED_ENGINE_GID QED_OUTBOX_UID QED_OUTBOX_GID QED_DB_GID QED_TOKEN_GID QED_OUTBOX_CRED_DIR
  QED_API_UID=$(id -u qedapp)
  QED_API_GID=$(id -g qedapp)
  QED_API_TOKEN_DIR="$api_dir"
  export QED_API_UID QED_API_GID QED_API_TOKEN_DIR
  umask 077
  # R15: CAP_KILL too, for the supervisor only (supervise.ts drops it for the wallet service): the API and the engine run as
  # another user, and without it the supervisor's SIGTERM to them fails (EPERM), so no graceful stop, maintenance or
  # restart could happen (found by the image gate, 28 Nov). It adds nothing CAP_SETUID does not already allow.
  exec setpriv --reuid=node --regid=node --init-groups --inh-caps=-all,+setuid,+setgid,+kill --ambient-caps=+setuid,+setgid,+kill \
    --bounding-set=-all,+setuid,+setgid,+kill --no-new-privs node "$supervisor" "$@"
fi
exec node "$supervisor" "$@"
