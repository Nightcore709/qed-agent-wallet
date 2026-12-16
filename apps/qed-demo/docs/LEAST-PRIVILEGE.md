# Least privilege, tenant isolation and secret isolation, per process

Written 24 November 2026 for R7-075; section "R13 review fix F3" added 25 November 2026. Every statement here is about this
local build, where every process runs as one operating-system user on one computer, unless it names the container image. Locally
**no process is isolated from another by the operating system**, so a compromised process running as that user could read any
file that user can read. In the container image (since the R13 review fix F3) the co-signer alone runs as a second user; see the
section below, whose container statements are checked on
the built image by `scripts/deploy/isolation-check.ts`. Machines, a KMS or an HSM are a production matter (`SECURITY.md`
section 6; baseline L-01 in `chain/rail/cosigner-main.ts`).
Since R15 (28 November 2026) the API and the engine also run as a user of their own in the image, which can read no key
(section "R15" below, checked on the built image by `tooling/release-checks/image-gate.sh`).
What the code does enforce is who is *given* what, and which records a request can reach. Labels: Verified (a test or the cited
code shows it), Stated (given by a comment or a document, and checked on the built image or the deployment).

## Tenants

A tenant is a workspace: a person's household or a business (`users.kind`). Every financial record is keyed by the workspace
(`user_id`); every request is resolved to (person, workspace, role) before a handler runs (`server/api.ts`, where the session's
chosen workspace is used only while the person is still a member, else their own). A member who reads a workspace that is not
their own leaves an entry in its access log. The vault service keeps one key scope per workspace (the co-signer's signing keys
are one 32-byte key per workspace scope and key version).

**Verified:** `server/tenant-isolation.test.ts` signs up two people over HTTP; one has a household and a business with a payee,
a bill with a memo, a signed approval, the action it made, an instruction draft and the business's own payee. The other then
sends 4,844 requests through every route the API registers (281 routes in 58 classes, 29 left out with reasons stated in the test),
using every identifier of the first person's that the first person's own reads revealed (42), with every method, and with those
identifiers in every body field. Nothing of the first person's comes back (identifiers, payee, memo, business name), and a digest of
every table row that belongs to either of the first person's workspaces is the same before and after. The other person's
request to switch into the first person's business is refused. The sweep reads the route list from the source of `api.ts`, so a
route added later is covered, and the test fails if a class of route went unvisited.

Outside that test: routes that need a running vault service (the API answers 503 for them without one, so
their handlers' scoping is exercised only up to that answer; the vault service's own workspace scoping is tested in
`chain/test/workspaces.test.ts` and `chain/test/hazards.test.ts`); the routes left out (sign-up, sign-in, recovery and
sessions), which are open to a person by design and have their own tests; and anything below the API (a person with the database file).

## What each process is given

| Process | Started by | It holds or reads | It is not given | Evidence |
|---|---|---|---|---|
| **API** (`node server/main.ts api`) | the operator | the database (read and write); the session secrets it makes; the vault service's token file (`rail.token`, to call the service); the migration-copy keyring when it migrates a database | the co-signer's key file; the wallet-secret keyring is read by the vault service, not by the API; no model credential is sent to any other process | `server/main.ts`; `server/rail.ts` (`railToken`); `server/migration-copy.ts` |
| **Engine** (`node server/main.ts engine`) | the operator | the database (read and write); the paper venues' state; the market-data feeds (public, no credential) | session secrets; any key file | `server/main.ts`; `SECURITY.md` section 2 (3): the API and the engine are separate processes; the API cannot execute |
| **Model** (a client the API calls when asked) | the API | the question and the context QED builds; nothing else | any tool, any credential of the person's, any ability to approve: its output is parsed against a schema and is authority only once the person signs | `SECURITY.md` section 2 (4); `server/ai.ts` |
| **Vault service** (`chain/serve.ts`, the rail) | the operator | its own data folder; the wallet-secret keyring, when sealing is on (`QED_RAIL_SEAL`); development keys of a local chain; the shared chain's RPC; the co-signer's key file, which it opens (unsealing it when sealing is on) only to hand it to the co-signer and to store the keys the co-signer makes (R13) | the engine's database; the person's passkey private key (the passkey signs on the person's device) | `chain/rail/sealed-at-rest.ts`; `chain/rail/keys.ts`; `chain/rail/cosigner-client.ts` |
| **Co-signer** (`chain/rail/cosigner-main.ts`) | the rail, over a private IPC channel | its own signing keys (one per workspace scope and version), received at each start as its key file's bytes on an inherited pipe (file descriptor 4); a key it makes goes back over the IPC channel and the rail stores it (sealed when sealing is on) before the request that needed it is answered; the vendored policy engine | any keyring or key-encryption key, and any key setting: its environment is exactly `PATH`, `HOME`, `NODE_NO_WARNINGS`, `QED_COSIGNER_STATE` and `QED_COSIGNER_VENDOR_ROOT` (not `QED_KEY_DIR`, `QED_KEY_FILE`, `QED_KEK`, `QED_RAIL_SEAL`, nor its key file's path), and its code imports no key-handling module; its `HOME` is an empty folder made for it, not the user's (R13 review fix F3); the rail's other state. In the container: its own user `qedcosign`, no capabilities (below) | **Verified:** `server/least-privilege.test.ts` (the environment `cosignerEnv` builds from a rail environment holding every key setting; the child's imports); `chain/test/cosigner-key-pipe.test.ts` (sealing on, a real child: its environment read from the operating system holds no key setting before and after restarts; it signs; killed, it is started again with the same key; a rotation's key is stored sealed and survives a restart of the rail; the key file never exists in plaintext); `chain/test/cosigner-process.test.ts` (sealing off) |
| **Local chains** (shared; ephemeral per Security Lab run, scenario or economy) | the vault service | development keys and valueless test tokens; listeners on loopback only; no CORS header; an economy's chain has a private socket behind a guarded front that refuses a web page | any real key or value | `chain/rail/chain-socket.ts`; `chain/test/economies.test.ts`; `chain/test/hazards.test.ts` |
| **Backup and key commands** (`scripts/backup.ts` and the rest) | the operator | the backup keyring and the key-encryption key, for as long as the command runs | the database's live connection (a backup reads a consistent copy) | `server/keys.ts`; `docs/ENCRYPTION.md` |
| **The browser** | the person | its own session cookie (HTTP-only) and the CSRF token it was given; the person's passkey stays on the person's device | any server secret, any other person's data | `server/api.ts` (cookie, CSRF); `server/tenant-isolation.test.ts` |

## Secrets

- **Outside the database and the repository.** Keys are in the key folder (`QED_KEY_DIR`, default `~/.qed/keys`, outside the
  repository and the data folder): the key-encryption key and one keyring for each purpose (backup, migration-copy,
  wallet-secret; database reserved). `server/key-separation.test.ts` shows that a keyring of one purpose never opens another's, and
  `server/keys.test.ts` that a key-encryption key inside the database folder is refused (`key_location`).
- **Not in the process environment of the others.** The key-encryption key read from `QED_KEK` is removed from the
  environment once read (`server/key-config.ts`). The co-signer's environment is listed above and holds no database path
  and no key setting. **R13 review fix F3:** removing a variable does not remove it from the environment the kernel recorded
  when the process started (`/proc/<pid>/environ` on Linux, `ps -E` on macOS), which processes of the same user can read. So
  the supervisor and the wallet service's start, given `QED_KEK`, write it to a private file (mode 600 in a folder of mode 700)
  and re-execute themselves without it (`server/kek-handoff.ts`, `process.execve`: the same pid). **Verified** on this computer:
  `server/kek-handoff.test.ts` shows the finding (a process that deletes `QED_KEK` still shows it in `ps -E`) and the fix (after
  the hand-off the same pid no longer shows it; the file has mode 600). In the container the entrypoint does it before any Node
  process starts, as root, and only then execs `tini` as process 1, so not even process 1 keeps it (stated; checked on the built image).
- **The co-signer holds only its own keys (R13; superseding this document's first version, 24 November 2026, which recorded
  that its environment included `QED_KEY_DIR` and `QED_KEY_FILE` when sealing was on, so that it could reach the
  wallet-secret keyring and with it the master secret).** The vault service, which holds that keyring anyway, opens the
  co-signer's file and passes its bytes over an inherited pipe at every start and restart; the plaintext is never written to
  disk. What remains, as for every process here: the co-signer runs as the same operating-system user, so the key folder
  (by default under `HOME`) is still readable to its process by the operating system; only its code and its environment no
  longer lead there. The vault service, in turn, now handles the co-signer's key bytes in memory, where before it only could:
  it held the keyring that opens them already.
- **Database.** Passwords are stored as hashes; passkeys as public keys; one-time tokens and session identifiers as hashes (`token_hash`, `session_hash`). No raw secret
  column exists (`server/least-privilege.test.ts` checks the schema's column names).
- **Per-workspace keys.** The vault's owner account is the person's passkey account on the chain, and the co-signer's signing key
  is per workspace scope: one workspace's key never signs for another (`chain/test/workspaces.test.ts`).

## R13 review fix F3: the co-signer as its own user in the container (25 November 2026)

What the image does (`Dockerfile`, `scripts/deploy/entrypoint.sh`, `scripts/deploy/supervise.ts`, `chain/rail/cosigner-env.ts`,
`chain/rail/caps.ts`), stated here, and checked on the built image by
`docker exec <container> node scripts/deploy/isolation-check.ts` (exit status non-zero on any failure):

1. `QED_KEK`, when the host gives it, goes to `/run/qed/qed.kek` (mode 600, folder 700, owned by `node`) before any Node process
   starts; the entrypoint then re-executes itself and execs `tini` without it. Checked: no process under process 1 holds the
   name or the key in its `/proc/<pid>/environ`.
2. The image has a second, unprivileged user, `qedcosign`. The co-signer runs as that user through `setpriv` (no supplementary
   groups, no inheritable or ambient capabilities, no new privileges), with its state (its nonces and revocations) in
   `/data/cosigner` (mode 700, that user's; a state file from an earlier image is moved there once). The data folder is mode 711:
   it can be passed through but not listed, and everything in it stays `node`'s (700). The parent still passes the co-signer its
   key over file descriptor 4. Checked: the co-signer's uid and gid differ from the wallet service's and are not 0; its
   capability sets are empty and no-new-privileges is set; as its user, reading the wallet service's `/proc/<pid>/environ`, the
   key folder, the key-encryption key file, the data folder, the wallet service's folder and its token is refused; the running
   co-signer still signs (`/cosigner/self-test`: an EIP-191 signature of one fixed text, which can stand for no certificate, by
   the key the co-signer's own process holds).
3. To start a process as another user, the wallet service needs `CAP_SETUID` and `CAP_SETGID`. The entrypoint therefore starts
   the supervisor as `node` with those two capabilities ambient, the bounding set reduced to those two, and no new privileges.
   The supervisor keeps them for the wallet service only; the API, the engine and every one-off command are started through
   `setpriv` with them cleared, and so are the wallet service's other children (local chains, an economy's agent).

**Where the two capabilities sit:**

- Only the supervisor and the wallet service hold `CAP_SETUID` and `CAP_SETGID`, so that the wallet service can start the
  co-signer as its own user. The bounding set holds those two alone and no new privileges can be gained, so even a user switch
  made with them carries no other capability; the application code under `/app` is root's, and every deploy replaces the image.
  The wallet service is the most trusted process by design: it holds the wallet's keys and hands the co-signer its key at each
  start (`chain/rail/cosigner-client.ts`), so the co-signer's process holds no key the wallet service does not.
- ~~The API, the engine and the wallet service still run as the one user `node`: the API and the engine can read the wallet
  service's key folder by the operating system's permission, as before; only the co-signer is separated.~~ **No longer true
  in the image since R15 (28 Nov 2026, FIN-B F-2):** the API and the engine run as `qedapp` and can read neither the
  key-encryption key nor the wallet's key folder. See section "R15" below for what each user can read and write, and the
  gate check behind each statement. It is still true of the local review build (section "R15", "On a developer's machine").
- Processes started by `docker exec` or the container's health check get the container's configured environment, `QED_KEK`
  included if the host set it there; they run as root, whose `/proc` entries neither `node` nor `qedcosign` can read. The
  isolation check scans only the processes under process 1.
- A host that starts the container as another user (`RAILWAY_RUN_UID`) gets no second user: the co-signer then runs as that same
  user, as locally. The isolation check fails on such a container (check 1), as it should.
- Locally (macOS, the review build) everything still runs as one user; the co-signer's empty `HOME` and the hand-off of
  `QED_KEK` apply there too.

## R14: what the co-signer's own user still needs (25 November 2026)

F3 above and F-14 (the chain reached only over a socket in a folder of the wallet service's user) were each checked on
their own. Together, on the deployed image, they left the co-signer unable to do its work, and no on-chain wallet could be
set up in production (found on 25 Nov 2026 with a labelled test account, reproduced in a local container of the released
image). Three faults, each fixed without giving the co-signer's user anything of the wallet service's:

1. **Its decision records.** The wallet service pointed them into its own data folder (`/data/app/rail/workspaces/<id>/records`),
   which the co-signer's user cannot enter: configuring the co-signer for a new workspace failed (`EACCES`), so every set-up
   answered 503. They are now kept in the co-signer's own folder, `/data/cosigner/records/<workspace>`
   (`chain/rail/cosigner-env.ts` `cosignerRecordsDir`). The wallet service never read those files: each verdict comes back
   with its record's text, which it keeps in the workspace's own store.
2. **The chain.** The co-signer certifies from what it reads on the chain, and could not open the chain's socket. Giving it
   that socket would give it Anvil's own controls (balances, clocks, impersonation, state). It gets a second socket instead,
   the chain's read-only door (`chain/rail/chain-socket.ts` `startReadOnlyDoor`), which forwards a fixed list of read calls
   and refuses every other by name before it reaches the chain. The entrypoint makes `/run/qed-chain-door` on each start:
   owner `node`, group `qedcosign`, mode 2750, so the socket made in it (0660) is the co-signer's group's and no other
   user's. This is less than the co-signer had before F3, when it shared the chain's own socket, and it is the only path
   the co-signer is given and uses. It is not a confinement: Anvil's loopback TCP listener has no credential and still
   answers any local user, the co-signer's included (RISK-114), so a compromised co-signer could drive the test chain
   directly. `isolation-check.ts` prints this as a LIMIT line. Closing it needs a chain with no TCP listener or one in its
   own network namespace. A co-signer that runs as another user and has no door stops the wallet service at start, with
   that reason.
3. **A set-up that stopped part-way.** The registry recorded a workspace's contracts before the chain was saved, so after a
   failed set-up the next start read contracts the saved chain did not hold, and the wallet service did not start for
   anyone. An unfinished workspace is now completed at start, from where it stopped, and never keeps the others from
   starting (`chain/rail/host.ts` `start`).

Checked: `chain/test/cosigner-own-folder.test.ts`, `chain/test/chain-door.test.ts`, `chain/test/workspaces-http.test.ts`
(the kill after the contracts were recorded); in a container of the image, `scripts/deploy/smoke.ts` (now an on-chain
wallet created, accepted, given a mandate and paid from) and `isolation-check.ts`, its last three checks (as the co-signer's user:
the chain's own socket refused, a read answered at the door, `anvil_setBalance` refused there).
Rehearsed on 25 Nov 2026 with the image built from `988a11e`: the released image's volume (one wallet left unfinished by the
fault) upgraded in place, the smoke's wallet created, accepted and paid from, `isolation-check.ts` 13 of 13, and a restart.
Residual: the door's group is the co-signer's primary group, so any process of that user reaches it (reads only); the chain
is a local Anvil chain whose own socket remains full control for the wallet service's user, and whose loopback TCP listener
answers any local user (RISK-114, above; SECURITY.md section 8). The door keeps at most 256 calls waiting on the chain and
the last 256 refused names.

## Independent review of the fixes (25 November 2026)

A reviewer other than the fixes' author read the merged revision (`1cb35ad`). The final image was then built for
linux/amd64 and `isolation-check.ts` run in it (`docker exec --privileged`, which the environment scan needs to read other
users' `/proc/<pid>/environ`; without it the scan fails closed with "unreadable"): 10 of 10 checks passed, again after a
restart on the same volume.

- **M1, fixed.** The entrypoint ran root commands that follow links in folders the service's user owns (`/run/qed`,
  `/data/cosigner`): a compromised service could have turned the key file into a link and had root write, chmod or chown
  its target at the next start. Now the secrets folder is made anew on every start, the key is written with noclobber into
  that new folder, owners change with `chown -h`, and a link at any place root touches stops the start.
- **M2, fixed.** tsx cached compiled code in `/tmp/tsx-<uid>`, which another process of the same user (the API for the wallet
  service) or a user who made the folder first (for the co-signer) could rewrite. `TSX_DISABLE_CACHE=1` is set for every
  process in the image and in the co-signer's own environment (now six names).
- **M3, partly.** The check now also requires the co-signer to have no supplementary group. Open: the co-signer's user can
  still reach the local chain's TCP listener on loopback, whose `anvil_*` methods are unauthenticated (it is the private
  test chain; nothing else listens), and the self-test's process id is reported by the wallet service itself.
- **Residual, unchanged.** The supervisor and the wallet service hold CAP_SETUID and CAP_SETGID: a compromised wallet
  service could become root inside the container (no other capability, no-new-privs) until the next deploy.
- **Open, for the owner (not in this document's scope):** H1, with a guardian set and every passkey frozen no co-signed
  recovery can finish and nothing can unfreeze one (a permanent hold, which the owner's rule produces); H2, one passkey can
  suspend the household's other passkeys at once, after which the rule's "some passkey not frozen" is met by that passkey
  alone. SECURITY.md, section 8j.

## R15: the API and the engine as a user of their own, holding no key (28 November 2026)

Superseding, for the container image, the residual above: "The API, the engine and the wallet service still run as the one
user `node`: the API and the engine can read the wallet service's key folder by the operating system's permission". That
line stays as the record of R13 and R14. The reviewer's F-2 (`docs/research/qed-qa-reliability/20261128-r15-authority-recovery-review.md`)
and the design with its rejected alternatives are in `docs/research/qed-systems-architect/20261128-r15-key-isolation.md`.

**Property (verified in the image, see below):** a process running as the API's or the engine's user cannot read, derive or
use the wallet service's master secret or the co-signer's keys, by the operating system's permissions.

| Process | User | Holds |
|---|---|---|
| entrypoint | root, only until it execs the supervisor | sets owners and modes; writes `QED_KEK` to `/run/qed/qed.kek` |
| supervisor, wallet service, keyed one-offs (keys, `migrate`, backup, restore, archive, sealing, `ops.sh`) | `node` (with the supplementary group `qedapp`, through which it shares the database only) | the key-encryption key, every keyring, the wallet's folder, the backups; `CAP_SETUID`/`CAP_SETGID` (supervisor and wallet service); `CAP_KILL` (supervisor only, 28 Nov: to stop the API's user; without it a SIGTERM to the API and the engine failed with EPERM and they could not be stopped gracefully, found by the gate's plant step; it adds nothing `CAP_SETUID` does not already allow) |
| API, engine | `qedapp`: no supplementary group, no capability, no new privileges (`chain/rail/caps.ts asApiUser`) | the database (660, group `qedapp`) and a copy of the token (`/run/qed-api/rail.token`, 640) |
| co-signer | `qedcosign` (unchanged) | its own keys, on a pipe |

**What each user can read and write in the image.** Every cell is checked by `tooling/release-checks/image-gate.sh`, inside
the running image, as that user (`setpriv` to the user, then `head -c1` or `ls` for read and `test -w` for write; checks
`<step>-api-cannot-read-*`, `-api-cannot-write-*`, `-cosigner-cannot-read-*`, `-cosigner-cannot-write-*`, `-wallet-reads-*`,
`-api-reads-*`, `-api-writes-database`, `-mode-*`, in `apps/qed-demo/evidence/r15-image-gate/results.json`), and again by
`isolation-check.ts` checks 2 and 6, and by the supervisor's own probe at every start.

| Path | `node` (supervisor, wallet service, keyed one-offs) | `qedapp` (API, engine) | `qedcosign` (co-signer) |
|---|---|---|---|
| key-encryption key `/run/qed/qed.kek` (600, folder 700) | read | none | none |
| keyrings `/data/keys/*` (600, folder 700) | read, write | none | none |
| sealed master secret, sealed co-signer keys, keyring copy, chain state `/data/app/rail/*` (folder 700) | read, write | none | none |
| wallet's database `/data/app/rail.db`, its journal files `-wal`, `-shm` (600) | read, write | none | none |
| wallet's own token file `/data/app/rail.token` (600) | read, write | none | none |
| token copy for the API `/run/qed-api/rail.token` (640, `node:qedapp`, folder 2750) | read, write | read only | none |
| application database `/data/app/qed.db`, `-wal`, `-shm` (660, `node:qedapp`) | read, write (through the group) | read, write | none |
| backups and wallet-service archives `/data/backups` (700); migration copies `/data/app/migration-copies` (700) | read, write | none | none |
| co-signer's state and records `/data/cosigner` (700) | none | none | read, write |
| chain's own socket (in a 700 folder of `node`) | connect | refused | refused |
| **chain's TCP control port** (Anvil, 127.0.0.1, no credential) | connect | **connect, and rewrite the chain** (K-1, below) | connect, and rewrite the chain |
| chain's read-only door `/run/qed-chain-door/chain.sock` (660, group `qedcosign`) | connect | refused | connect (reads only) |
| `/proc/<pid>/environ` and `/proc/<pid>/fd` of the supervisor, the wallet service and the co-signer | own processes only | refused | refused (the wallet's environ) |
| logs | none on the volume: every service writes standard output, which the supervisor relays redacted (gate check `-no-log-files`) | | |

**How each boundary is crossed.**
- **API to wallet service:** HTTP on 127.0.0.1:5176 with the bearer token, read from the copy only `node` and `qedapp` can
  read (gate check `-api-token-copy`: the API's environment names the copy). The wallet service checks the token and its
  own rules on every request.
- **Wallet service to co-signer:** an IPC pipe inherited at start, plus file descriptor 4 for the co-signer's own keys. The
  co-signer listens on nothing (`isolation-check.ts` "the co-signer listens on nothing"), and no other user can open its
  `/proc/<pid>/fd`.
- **Wallet service to chain:** the chain's private Unix socket in a folder only `node` can enter. The co-signer gets the
  read-only door instead.
- **API and engine to the database:** the shared group. The keys' user keeps the journal files its own (see 2 below).
- **API and engine configuration:** one environment from the supervisor. The gate checks that the API and the engine have
  the same `QED_PUBLIC_ORIGIN`, `QED_RP_ID`, `QED_EXTRA_HOSTS` and `QED_LINK_ORIGIN` (`-one-configuration`). It also checks
  that a payment approved with a passkey through the API is carried out by the engine (`approval-engine`).

**What an attacker who takes over each process can and cannot reach.**
- **API or engine (`qedapp`):** can read and change the application database (sessions, approvals, the ledger). That is
  F-1's ground, not key isolation. It can call the wallet service with the token; through that path the wallet service
  applies its own rules and asks for the owner's passkey. **It can also reach the chain's control port, and that path
  needs neither (K-1, FIN-B re-review, 28 Nov; D-230).** On this installation the chain is a simulator (Anvil) run inside
  the same container. Its TCP listener answers any local process with no credential and serves `anvil_setBalance`,
  `anvil_setStorageAt`, `anvil_setCode`, `anvil_impersonateAccount` and `evm_increaseTime`. A process that took over the
  API's user can therefore rewrite the chain: move the vault's test tokens, rewrite storage, and pass every on-chain delay
  (time-lock, recovery), without the co-signer's key or the owner's passkey. The gate proves it each time
  (`<step>-k1-api-sets-chain`: as `qedapp`, `anvil_setBalance` takes effect, printed as a LIMIT with this consequence),
  and proves that the co-signer's door refuses the same user (`<step>-k1-api-door-refused`). The tokens are test tokens
  of no value. On a real chain the same contracts would hold these rules against everyone, the operator included.
  So on this installation "the owner account checks the passkey on the chain" holds against a caller of the wallet
  service, not against a process that controls the simulator. R15 does not claim to close K-1 (D-230). For comparison,
  release 12 had no boundary at all here: the API and the wallet service ran as one user, which could read every key as
  well as reach this port. **Cannot** read the key-encryption key, any keyring, the sealed master secret or co-signer keys, the wallet's
  database or chain state, the backups or the migration copies. It cannot open the chain's socket or the co-signer's door,
  read another service's environment or open files, or change its copy of the token. So it cannot derive any host key or
  sign as the co-signer.
- **Co-signer (`qedcosign`):** holds its own keys. It can read the chain through the door (reads only), and it reaches
  Anvil's TCP listener, with the same consequence as above (K-1: it can rewrite the simulator). **Cannot** read anything of `node`'s or `qedapp`'s above.
- **Wallet service or supervisor (`node`):** everything of `node`'s above, which is every key, plus `CAP_SETUID` and
  `CAP_SETGID`, so it can become any user in the container (residual, unchanged).
- **Entrypoint (root):** runs only before the supervisor and follows no link.

**Closing K-1: what was measured (28 Nov, in the gate's container; `evidence/r15-image-gate/k1-closure.txt`).**
- Anvil cannot be told to open no TCP listener. In the image's anvil (**anvil 1.7.1**, the pinned version),
  `anvil --host ''` and `anvil --host ,` each exit 2 with "invalid value '' for '--host <IP_ADDR>': invalid IP address
  syntax". There is `--ipc` but no flag that removes HTTP. The lead found the same on the Mac's anvil 1.7.1.
- An unprivileged user and network namespace for the chain (`unshare -Urn`): **refused in the gate's container runtime,
  as `node` and as root** (exit 1, "unshare failed: Operation not permitted"; Docker's default seccomp profile and
  capability set, Colima). So it closes nothing here. On a host that refuses it, it fails closed only if the start
  stops: nothing is built that runs without it. Whether Railway's runtime permits it is for Railway's runtime to say.
- Landlock TCP-connect rules on the API's process tree: the kernel is 6.8.0 (Landlock ABI 4 needs 6.7 or later), but the
  container has no securityfs (`/sys/kernel/security/lsm` absent), so whether Landlock is enabled could not be read. The
  image has no helper that calls `landlock_restrict_self` (Node cannot, and the runtime has no compiler), so applying it
  needs a new binary in the image: a dependency, not added.
- A preload shim (`LD_PRELOAD`) that refuses `connect` to the port: **rejected**. It is not a boundary, because a
  compromised process starts a child without the variable, or makes the system call itself.

**K-2: the wallet's files stay in `/data/app` (not moved in R15), and what holds instead.** FIN-B proposed moving
`rail.db*` and `rail.token` into `/data/app/rail/` (700). That cannot be made safe today. Release 12's wallet service
treats a missing `/data/app/rail.db` as a new installation: with no recorded genesis it deploys a fresh chain
(`chain/rail/host.ts:213-214` at the `release-12` tag). A rollback that forgot to put the files back would replace the
wallet's registry and chain silently, and release 12 has no step of its own that could put them back first. A hard link
at the old name would split the database's write-ahead log between two folders across images. So instead:
- every start of the wallet service, a restart after a crash included, refuses a wallet file or folder in `/data/app`
  that is not `node`'s, and any link with a database's name, and names them;
- the entrypoint no longer adopts such a file: it changes the mode of the wallet's files only when they are `node`'s;
- the gate plants them as `qedapp` (step `plant`). `qedapp` cannot remove or open for writing the wallet's existing
  files. New names it plants (`rail.db-journal`, and a link `qed.db-journal` to the sealed master secret) are refused by
  the supervisor at maintenance-off, by the entrypoint at a container start (the link), and by the wallet service's
  restart after a crash. The wallet's database is unchanged byte for byte;
- the gate reads `/proc/sys/fs/protected_regular` (`<step>-protected-regular`) and fails if it is not 2, because this
  layout relies on it.

**Found by the gate this round, and fixed (28 Nov).**
- **The supervisor could not stop the API's user.** A SIGTERM from `node` to `qedapp`'s processes failed with EPERM, so a
  graceful stop, maintenance mode and a restart never stopped the API and the engine. Earlier gate runs passed only
  because `docker restart` killed everything after 30 s. The supervisor now also holds `CAP_KILL` (`entrypoint.sh`); the
  wallet service is started without it. The gate checks the graceful stop of each service (`restart/graceful-stop-*`,
  `no-kill-at-stop`) and that maintenance stops them (`plant/maintenance-stops`).
- **A stale lock of the wallet folder stopped the wallet service for ever.** After a container stop with the wallet
  service killed, the next container reused its process id, and the lock read as held. The supervisor now moves such a
  lock aside (kept) before every start of the wallet service (`plant/recovered-again`, `plant/stale-lock`). This exposure
  existed in release 12 too, after a killed container.

**Which sentences the gate backs (re-review list).**
- "The keys' user keeps the journal files its own": `<step>-mode-data-app-qed.db-wal` and `-shm` (owner `node`) and
  `<step>-protected-regular`. The value on Railway's host is read there.
- The supervisor's refusal of a planted link or foreign wallet file: step `plant`.
- "Everything after it starts with umask 077": `<step>-umask-{supervisor,wallet,cosigner,api,engine}`.
- "The entrypoint follows no link": `plant/entrypoint-refuses-link`. Only the planted name is tested; the entrypoint's
  other names are covered by reading it.

**Residuals of the start-time refusals (reviewer's read of round 2, 28 Nov).**
- A process that took over the API's user can stop the whole installation by planting one file in the shared folder.
  The start-time refusal fails closed: nothing is opened, and the operator moves the file aside as root. This is a
  denial of service, not an escalation.
- Low: the stale-lock move counts a lock as held only by a live process of the wallet service's own user whose command
  line is the wallet service or its sealing command. A process of the API's user that reused the id and named
  `chain/serve.ts` in its own command line would otherwise have kept the lock looking held (a denial of service); the
  user check closes that. A process of `node` with such a command line is the wallet service's own. Checked by reading
  `supervise.ts clearStaleWalletLock`; the gate exercises only the reused-id case (`plant/stale-lock`).

**Low, by reading (no check).**
- `qedapp` can fill `/data/app` and the disk.
- SQL triggers or views planted in `qed.db` by `qedapp` run when `node` writes that database (the migration, a restore's
  verify, `ops.sh`) and survive in every later backup. They run SQL on that database only: `node:sqlite` loads no
  extension, and a trigger cannot `ATTACH` or `VACUUM INTO`.

**On a developer's machine (the local review build, `scripts/review-build.sh`), none of this applies.** Every process runs
as the one logged-in user, so a compromised API there can read the key-encryption key under `~/.qed/keys` and the
wallet's folder. That case is **not isolated**. What holds there is only what the code gives each process (section "What
each process is given") and the sealing at rest. The readiness page states no process or key isolation (checked by
reading `server/readiness.ts`, 28 Nov). The wallet's screens say the co-signer's key is "held in its own process", which
is true in both builds and claims no separate user.

How it is kept (`Dockerfile`, `scripts/deploy/entrypoint.sh`, `scripts/deploy/supervise.ts`, `server/core.ts restrictFile`,
`server/main.ts migrate`):
1. The entrypoint sets the owners and modes at every start, refusing a link anywhere it writes: `/data` is `root:node` 1771;
   `/data/app` is `node:qedapp` 3770 (set-group-id, so new files take the group; sticky, so `qedapp` cannot delete or rename
   `node`'s `rail.token`, `rail.db` or `rail/`); the database files are `node:qedapp` 660; `rail.db*` and `rail.token` are
   `node`'s 600; `rail/`, `keys/`, `backups/` and `migration-copies/` are `node`'s 700. `/run/qed-api` is made anew,
   `node:qedapp` 2750. Everything after it starts with umask 077.
2. The supervisor runs the migration (with its sealed copy) as `node` before the engine starts, so the engine and the API
   never need the migration-copy key. It makes the token if missing and copies it for the API. Before starting the wallet
   service it refuses any wallet file in `/data/app` that is not `node`'s, and any link among the database's names. It
   gives its own database files (a restore writes them in a private scratch folder) the group `qedapp` and mode 660.
   It keeps one idle connection to the database from the migration until it exits, so the database's `-wal` and `-shm`
   are always made by `node`, the folder's owner. In the sticky folder, Linux's `fs.protected_regular` (2 on the
   container host of 28 Nov) refuses an `O_CREAT` open of a file owned by neither the opener nor the folder's owner.
   Without the idle connection, a journal file made by `qedapp` would make every read-write open by `node` fail
   ("attempt to write a readonly database"): `ops.sh verify`, a scheduled backup's snapshot, the next migration. The
   image gate found this.
3. It probes as `qedapp` twice (`scripts/deploy/isolation-check.ts apiAttempts`): before the engine and the API start (key
   paths refused; the database and the token copy open), and once the wallet service is ready (also the `/proc/<pid>/environ`
   and `/proc/<pid>/fd` of the supervisor, the wallet service and the co-signer, and the chain's own socket). A failure
   stops the start with exit 2.
4. `isolation-check.ts` gained check 6: the API's and the engine's user, its capabilities, the same probe as that user, the
   token copy in the API's environment, and that the co-signer listens on nothing (no TCP or Unix listener among its
   sockets), so it is reached only through the wallet service's IPC pipe.
5. In the image, a container started as one user (no `QED_API_UID`) refuses to start unless `QED_ALLOW_SHARED_USER=1`.

**Railway.** Railway started this image as root: production's log of 25 Nov showed the co-signer, as its own user, refused
`EACCES` (`docs/shared/EVIDENCE_LEDGER.md:902`), which only the entrypoint's root branch can produce. So nothing changes for
the owner there: no variable and no setting. If Railway were ever configured to start the container as one user
(`RAILWAY_RUN_UID`), the start would refuse, with the reason, until the owner either removes that setting or sets
`QED_ALLOW_SHARED_USER=1`.

**The boundaries when the host forces one user, and on the shared paths:**
- **One user forced by the host:** no isolation by user is possible. What still holds: the sealed files at rest, `QED_KEK`
  in no process's environment, the co-signer's code opening no keyring, and the wallet service's checks on every request.
- **The wallet service's user holds everything,** and the two capabilities (unchanged, above). A compromised wallet service
  or supervisor has every key and can become root in the container.
- **Anvil's loopback TCP listener (RISK-114) is reachable by the API's user too.** It has no credential: a compromised API
  could drive the valueless local chain directly (`anvil_*`), without any key and without the owner's passkey. It still
  cannot read or use the master secret or the co-signer's keys. `isolation-check.ts` prints a LIMIT line for each user.
  Closing it needs a chain with no TCP listener, or one in its own network namespace (which needs `CAP_SYS_ADMIN`).
- **The token path:** the API still asks the wallet service with its token, bounded by the service's own checks and the
  owner's passkey.
- **The shared folder:** `qedapp` can create new names in `/data/app` and fill the disk. A foreign wallet file stops the
  wallet service's start rather than being used. A scheduled backup reads `qed.db` as `node` while `qedapp` runs: a link
  planted under that name could only send another SQLite file `node` can read into a sealed backup that `node` alone reads.
- **The API and the engine share one user;** separating them is not part of this property.
- **`docker exec` and `railway ssh`** run as root with the container's environment, as before.

## What remains beyond this build

1. No operating-system isolation between processes in the local build (above): there the co-signer's process could still read
   the key folder as the shared user (R13 removed every way its code and environment pointed there, not the operating system's
   permission). In the container image the co-signer runs as its own user since the R13 review fix F3 (section above); the check is
   `scripts/deploy/isolation-check.ts` on the built image.
   R15: the API and the engine are now separated from the wallet service's keys in the image too (section "R15").
2. The engine and the API open the same database file with the same rights; the split is by code (the API cannot execute), not by
   file permission. A read-only database role for the API is possible in SQLite only by opening the file read-only for reads, which
   the API does not do.
3. Per-process audit of the files each process actually opens (strace or an equivalent) has not been run.
4. Tenant isolation inside the vault service is tested by its own suite, not by `tenant-isolation.test.ts`.
