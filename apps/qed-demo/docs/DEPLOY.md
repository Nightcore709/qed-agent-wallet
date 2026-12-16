# Deploying QED on GitHub and Railway: the runbook

Prepared on 24 Nov 2026 (owner mandate R13, section 7) on branch `claude/r13-deploy`, and revised the same day on
`claude/r13-deploy2` (sections 16 to 23: Railway's new configuration form, supply-chain pinning in CI, off-host backups with
retention and drills, runtime hardening, secret rotation, toolchain pins, monitoring, and region and residency).
**Nothing was pushed, provisioned or bought; no Railway or GitHub API was called; no one logged in anywhere.** The only
network reads were public documentation pages (section 23). Every rehearsal below ran on one Mac in
scratch folders on ports 10200 to 10221 and chains 13500 to 13501. Hosted behaviour and remote CI are seen on a real deployment:
section 12 lists what that shows. This file is the Railway-specific runbook; the production
conversion (TLS, origins, sessions, keys, monitoring, residency) is `docs/PRODUCTION.md`, keys and backups are
`docs/ENCRYPTION.md`, and neither is repeated here.

## 0. What this deploys, and what it is not

- **The demonstration wallet, as on the review build:** live public market prices; **paper** orders, payments, bank,
  loans and escrow; an on-chain wallet on a **local test chain (Anvil, chain 31337) inside the container**, with the
  approved release's contracts and valueless test tokens. Nothing can reach a real bank, broker, exchange account or
  public chain.
- **No real money.** Real-money activity needs licences or licensed partners QED does not have. The readiness page's
  jurisdiction gate (`server/legal.ts`, `GET /api/legal`) keeps every real-money route closed until a licence or a signed
  partner agreement is on record; none is. QED runs on paper money (`docs/PRODUCTION.md` section 16 is the path to real money).
- **Railway is for this demonstration only.** It has no Indian region, so it cannot hold production payment data (RBI
  data localisation; `docs/PRODUCTION.md` section 13). No model is called (`QED_AI_PROVIDER=none`) and no e-mail or text
  provider is configured (`QED_DELIVERY=none`); each needs the owner's separate decision.

## 1. What only the owner does (checklist)

1. Approve the deployment in chat (D-070) and the Railway plan's spending (section 11).
2. Log in: `git push` with your GitHub account; `railway login` in your browser. Nobody else holds these sessions.
3. Choose the public domain **before the first account**: passkeys and every on-chain vault are bound to it
   (`docs/PRODUCTION.md` section 3). The Railway domain (`<name>.up.railway.app`) works; a custom domain can come only
   before anyone signs up.
4. Make the key-encryption key on your computer, escrow it offline, and enter it into Railway yourself (step 2.2). It is
   never in the repository, the image, a log or chat.
5. Sign up as the first owner in a browser with a real passkey at the domain (step 2.7), and save recovery codes when the next screen offers them (since R14 they are offered, not forced; this installation cannot send email, so they are the way back in).
6. Decide backup retention, any off-host copy and the restore-drill schedule (sections 8 and 17). Retention is ON by
   default under a public origin (R17; `QED_BACKUP_RETENTION=off` turns it off) and off on a local installation unless you set
   `QED_BACKUP_RETENTION=on` (it deletes backups beyond 7 daily, 4 weekly and 3 monthly); off-host copy is off until
   you make a bucket and set `QED_OFFSITE=on`; deleting damaged copies stays yours.
   **R17 (10 Dec 2026): under a public origin retention is now ON unless `QED_BACKUP_RETENTION=off`; see section 27.**
7. **Before 1 Dec 2026**: move Railway's configuration to the new form (section 16), or set the dashboard values (section 16.3).
8. Decide the region and what that means for data you hold (section 22); choose an outside monitor and who is told (section 21).
9. Rotate secrets on the schedule you choose (section 19); put the next date in your calendar.
10. After the first run on GitHub, read the workflow's result and the SBOM artifacts (section 10); merge Dependabot's first
    pull requests on your own terms.
11. **Before 31 Dec 2026** (R15, D-258): have the Indian exchange's 2027 trading holidays added to
    `server/securities.ts` (`IN_TRADING_HOLIDAYS_2026` holds 2026 only; the exchange had published no 2027 list on 28 Nov
    2026). Until they are added the paper exchange treats every weekday of 2027 as open, and every screen that states a
    day says its list ends on 31 Dec 2026. The US desk's list runs to 31 Dec 2027 and the desk stays closed past it.
12. **On the first public start of R15 over an existing volume** (R15, section 26): take a sealed backup and run the
    purge with its manifest before the start can succeed. Price samples stored before schema 11 name no provider, so the
    start is refused until they are removed; and it stays refused while a household holds something bought at the price
    of a provider whose permission is not recorded (Q-116).

## 2. First deployment, in order

Prerequisites on your computer: git, Node **26.13.1** exactly (`apps/qed-demo/.nvmrc`, the Dockerfile and `package.json`
engines all say so; `.npmrc` has `engine-strict=true`, so `npm ci` refuses another version: section 20), npm 11, and the Railway CLI (`npm i -g @railway/cli`, or Railway's installer). Foundry is not
needed locally; the image builds with Foundry v1.7.1 and solc 0.8.38.

### 2.1 Push to GitHub (owner)

```bash
cd "$(git rev-parse --show-toplevel)"
git checkout main && git merge --ff-only claude/r13-deploy    # or merge it the way you normally integrate
git push origin main                                          # your remote; nothing in this package pushes
```

The workflow `.github/workflows/qed-demo.yml` runs on that push (section 10). Its first run on GitHub (25 Nov 2026) failed on
portability; section 10 says what changed.

### 2.2 The key-encryption key (owner, on your computer)

```bash
cd "$(git rev-parse --show-toplevel)/apps/qed-demo"
mkdir -m 700 ~/qed-railway-kek && QED_KEY_DIR=~/qed-railway-kek npm run keys:init
```

This writes `~/qed-railway-kek/qed.kek` (mode 600), one line `qedkek1:<id>:<key>:<check>`; the keyrings beside it are
not used by the host. Escrow that line offline now (a password manager or printed and locked away): without it no
backup, pre-migration copy or sealed wallet secret can ever be opened. It goes into Railway in step 2.4 with `--stdin`,
so it never appears on a command line. Delete `~/qed-railway-kek` once it is escrowed and set (`rm -rf
~/qed-railway-kek`).

### 2.3 Railway project, service and volume (owner)

```bash
railway login
railway init --name qed-demo
railway add --service qed --repo <github-owner>/<repository>   # the repository you pushed; deploys its default branch
railway service qed                                            # link this folder's CLI to the service
railway volume add --mount-path /data
```

If the CLI refuses `--service` together with `--repo`, run `railway add --repo <github-owner>/<repository>` and rename
the service to `qed` in its Settings. Railway may start a first deploy at once; it fails harmlessly (no variables yet:
the supervisor refuses to start without a public origin and a key).

Service settings (dashboard, Settings): **Root Directory** empty (the repository root: the build needs two files
outside `apps/qed-demo`); **Config file path** `/apps/qed-demo/railway.json` **only if you deploy before 1 Dec 2026**
(Railway stops reading config files that day; section 16 gives the new form and the dashboard fallback, and a
deployment made on or after 1 Dec should use section 16 from the start); **Replicas** 1 (a service with a volume
cannot have more). Region: your decision (section 22).

### 2.4 Variables and secrets (owner)

```bash
railway domain                                  # prints https://<name>.up.railway.app; or: railway domain qed.example.com
D=https://<name>.up.railway.app                 # the origin printed above, exactly, without a trailing slash
railway variable set QED_PUBLIC_ORIGIN=$D QED_EXTRA_HOSTS=healthcheck.railway.app QED_TRUST_PROXY_HOPS=1 \
  RAILWAY_DOCKERFILE_PATH=apps/qed-demo/Dockerfile RAILWAY_DEPLOYMENT_DRAINING_SECONDS=30 RAILWAY_HEALTHCHECK_TIMEOUT_SEC=300 \
  QED_SESSION_IDLE_MINUTES=60 QED_SESSION_MAX_MINUTES=1440 QED_BACKUP_EVERY_MIN=60 QED_STOP_GRACE_MS=15000 \
  --service qed --skip-deploys
railway variable set QED_KEK --stdin --service qed --skip-deploys < ~/qed-railway-kek/qed.kek
```

Every setting, with its meaning and default, is in `apps/qed-demo/.env.example`; the image sets the rest
(`QED_DATA_DIR=/data`, `QED_HOST=0.0.0.0`, `QED_LOG_FORMAT=json`, `QED_AI_PROVIDER=none`, `QED_DELIVERY=none`).
Ask on the Anthropic API (the owner's decision of 25 Nov 2026) has its own variables, production values and spending
limits in section 24, with the one-off model check to run after the deploy.
With a custom domain, `QED_PUBLIC_ORIGIN=https://qed.example.com` and its DNS record as `railway domain` prints it.

#### Observed US prices (optional, off by default)

US shares and ETFs are priced by QED's own synthetic feed unless the owner turns on Finnhub prices. That needs both of the first two below,
and on a public address (`QED_PUBLIC_ORIGIN` set, as on this preview) the third as well:

- `QED_FINNHUB_KEY`: the owner's Finnhub API key (sent in the `X-Finnhub-Token` header, never in a URL or log).
- `QED_FINNHUB_DISPLAY=approved`: set only after the owner has Finnhub's written approval, or a plan that permits public display.
  Finnhub's terms (finnhub.io/terms-of-service) make every plan personal use unless stated otherwise and forbid showing its data to
  a third party without written approval, and this preview shows prices to third parties.
- `QED_PROVIDER_PERMISSION_FINNHUB=approved`: the owner's recorded written permission from Finnhub for this installation (since
  `0f098b59`, PF-1). Without it, on a public address the adapter is never Finnhub (`server/us-prices.ts` `observedUsPrices`,
  `usPriceAdapter`): nothing is requested from Finnhub, nothing derived from it is stored, and US shares show the generator's price,
  labelled Synthetic (`server/public-denied-us-prices.test.ts`).

- `QED_US_PRICE_PROVIDER=finnhub|synthetic` (optional, read at boot, no rebuild). Unset: finnhub when the key and the flag are both set
  (and, on a public address, the permission), synthetic otherwise. `synthetic` forces synthetic prices. `finnhub` without its key, flag or (on a public address) permission, or any other value, shows US prices as
  Unavailable with the reason in plain words; they are never replaced by synthetic prices.

Data handling (Finnhub's terms). Only the latest quote of each name is kept: nothing of Finnhub's is written to the price history, and
a name no longer listed is pruned. At every boot, and whenever Finnhub is not the enabled provider, every stored Finnhub price, the US
price history (it cannot be told apart by source) and the guard's baselines are deleted. Every price endpoint needs a signed-in session.
Every screen that shows an observed price, or a value derived from one, says "Market data: Finnhub" with a link to finnhub.io.

Corporate-action guard. The last price seen and its New York date for each name are kept (one `meta` row, `us.guard:<id>`), so a restart
does not reset them. A price more than 35% from the last one on a later New York day holds the name: "Prices for NVDA are held for
checking: the latest is N% from the last price seen, which may be a split or a data error. Orders in NVDA are paused until this is
resolved." To clear a hold that is a confirmed data error (checked against the exchange), a team member runs
`QED_DB=/data/qed.db node scripts/us-clear-hold.ts xus:NVDA --data-error --reason "what was checked"`; the reason is written to the audit
log (`us.guard.cleared`). Scope: applying a real split to holdings is a next step. A name that really split stays paused, and its
orders stay refused, until then; do not clear a hold for a real split.

With only the key set, prices stay synthetic and say so. With both set and the feed failing, US prices show Unavailable and no order
is taken on them (they are never replaced by synthetic prices). No test calls the live endpoint.

### 2.5 Deploy

```bash
railway redeploy --service qed --yes      # builds the Dockerfile from GitHub and starts it (later pushes deploy by themselves)
railway logs --service qed                # one JSON line per event
```

A healthy first start logs, in order: `starting` (with the revision), `keyring made (first start)` twice, the wallet
service's archive step (nothing to archive on a new volume) and sealing step, `started` for wallet, engine and api,
the engine's `running`, the API's `listening`, then `wallet service ready`. The deploy succeeds when Railway's check of
`/api/ready` answers 200 (engine running, database at this build's schema, accepting requests).

### 2.6 Health check

```bash
curl -s $D/api/ready     # {"ready":true,"checks":{"database":true,"schema":true,"engine":true,"accepting":true,"wallet":true}}
curl -s $D/api/live      # {"live":true,...}
curl -sI $D/ | grep -i strict-transport-security    # HSTS on every answer under https
```

`wallet:false` means the on-chain wallet is not up yet (it starts in the background; everything else works) or failed
(the log says why). Railway checks the health path only during a deploy; an outside monitor must watch `/api/ready`
afterwards (section 9).

### 2.7 The first owner account

Open the domain in a browser on a device with a passkey (phone or computer), "Create an account", let the device make
the passkey, save the ten recovery codes when they are offered (R14), open the paper household. There is no administrator account: every account
is an owner of its own workspace. The local rehearsal signed up through the API with a software authenticator
(`scripts/deploy/smoke.ts`); do not run that script against the public deployment (it leaves an account whose passkey
existed only in the script's memory). Since R14 the script also creates an on-chain wallet, accepts it, signs a mandate and
pays from it: run it against a container of the image before every release, with `isolation-check.ts`
(`docker exec --privileged`). The release of 25 Nov 2026 shipped with wallet set-up failing on the image because neither
had been run on it with a wallet (docs/LEAST-PRIVILEGE.md, "R14").

## 3. What runs where

One Railway service, one container, one volume. The image (`apps/qed-demo/Dockerfile`) runs `tini` as process 1, the
entry script (as root only to hand `/data` and `/run/qed` to the `node` user, then no capabilities and no new privileges),
and the supervisor `scripts/deploy/supervise.ts`, which starts three separate processes:

| Process | Command | Listens on | Reachable from |
|---|---|---|---|
| API (and the built interface) | `node server/main.ts api` | `0.0.0.0:$PORT` | the internet, through Railway's edge (TLS ends there) |
| Engine (the one runner of scheduled work) | `node server/main.ts engine` | nothing | nothing |
| Wallet service | `node chain/serve.ts` | `127.0.0.1:5176` | this container only (bearer token file on the volume) |
| its local chain | `anvil` (started by the wallet service) | `127.0.0.1:8546` | this container only |
| co-signer | started by the wallet service | none (a child process) | nothing |

**Users (R15, 28 Nov 2026).** The API and the engine run as `qedapp`, which holds no key; the supervisor, the wallet service
and every keyed one-off command (keys, the migration with its sealed copy, backups, restore) run as `node`; the co-signer runs
as `qedcosign`. `docs/LEAST-PRIVILEGE.md`, section "R15", has the owners and modes and what each user can read.
What this separation does not do (K-1, D-230): the chain here is a simulator (Anvil) inside the same container, and its
control port on 127.0.0.1 answers any local process with no credential, the API's user included. A process that took
over the API could rewrite it (balances, storage, code, time), moving the vault's test tokens and passing every on-chain
delay, with no co-signer key and no passkey. The tokens are test tokens of no value. On a real chain the same contracts
would hold these rules against everyone, the operator included. Release 12 had no boundary at all: the API and the wallet
service were one user. The image gate prints this as a LIMIT line on every run.
**Upgrading a public release-12 volume (since R15's RISK-046 work):** the first public start refuses while the database
holds prices of providers it may not use, and names the purge. The operator's step, as the image gate runs it (section
26): stop, take a sealed backup (`node scripts/backup.ts create --json`), run `node scripts/purge-denied-provider-data.ts
--apply <that backup's manifest>` as `node` with `QED_DB` and `QED_PUBLIC_ORIGIN` set, then start again.

Why one service: the API and the engine share one SQLite file, which needs one machine's file locks, and a Railway
volume attaches to one service; the wallet service answers on loopback only (`server/rail.ts` refuses another address)
and holds the chain's keys; its chain must never be public. A split into services on Railway's private network would
need the wallet service's loopback rule replaced by mutual TLS (`docs/PRODUCTION.md` section 2, "Next step for T2").

Why a Dockerfile, not Railpack or Nixpacks: the build needs Node 26 exactly, Foundry's `anvil` and `forge` at v1.7.1, a
solc 0.8.38 build of the owner-account contract checked against its declared SHA-256, and a non-root runtime with an
init process. A Dockerfile pins and checks each of these and runs the same on any container host; Nixpacks is in
maintenance mode and Railpack is Railway's default builder, which detects the Dockerfile anyway (section 11 sources).

The volume `/data`: `app/qed.db` (the database), `app/migration-copies/` (sealed copies before each migration),
`app/rail.db`, `app/rail.token`, `app/rail/` (the wallet service's records, sealed secrets, chain state), `keys/` (the
backup and migration-copy keyrings, wrapped by the key-encryption key), `backups/` (sealed backups; `wallet-service/`
archives). The key-encryption key itself is written by the supervisor from `QED_KEK` to `/run/qed/qed.kek` (container
filesystem, mode 600, not the volume) and removed from every process's environment.

## 4. Storage, initialisation and migrations

- **First start** (empty volume): the supervisor makes the backup and migration-copy keyrings under `QED_KEK`, the
  wallet service makes and seals its master secret, deploys the test market on a fresh chain, and the engine creates the
  database at the current schema (8).
- **Later starts**: a database at an older schema is migrated once by the engine, after a sealed, read-back-checked
  copy in `app/migration-copies/` (`docs/ENCRYPTION.md` section 4); without the key it refuses and changes nothing.
  (R15: in the image it is migrated once by the supervisor's one-off `node server/main.ts migrate`, run as the keys' user
  before the engine starts, with the same sealed copy; the engine, which holds no key, then finds the current schema.) A
  second start finds the current schema and takes no copy (rehearsed: R5).
- **One engine, always**: the engine holds an operating-system lock on `qed.db.engine-lock` and fences itself if another
  engine ever writes its heartbeat (ADR-0013, `docs/PRODUCTION.md` section 8). On Railway a service with a volume cannot
  have replicas and Railway never runs two deployments on one volume, so two engines cannot meet; were the database ever
  shared over a network file system, the fence stops the second one.
- **Scheduled and in-flight work is idempotent**: every run is unique per instruction and occurrence; every action
  carries its economic id to the venue and the ledger, so a restart resumes it rather than repeating it; runs that fell
  due while nothing ran are recorded as missed, never executed late (rehearsed: R3).

## 5. Health, readiness, logs and graceful shutdown

- `GET /api/live`: the process answers. `GET /api/ready`: 200 only with the database answering, at this build's schema,
  the engine's heartbeat under 20 s old, the engine and the API agreeing on the origins approvals come from
  (`approval-origins`, R15, section 7) and the API not draining; the wallet service is reported, and gates readiness only
  with `QED_READY_REQUIRES_WALLET=1`. Under a public origin both answer check names and booleans only, and
  `/api/health` no longer shows process ids or counts. `healthcheck.railway.app` reaches these three paths and nothing
  else (421). Tests: `server/probes.test.ts`.
- **Logs**: one JSON object per line (`ts`, `level`, `svc`, `event`, fields); every child's line passes through
  `server/log.ts`'s redaction (keys, cookies, tokens, passwords, recovery codes, query strings, 32-byte hex, e-mail
  addresses and payment handles removed; tests: `server/log.test.ts`). The API logs a failed request's method and path,
  never its query string or body.
- **SIGTERM** (a redeploy or stop): the supervisor stops the API (stops accepting, ends live event streams, lets
  requests under way finish), then the engine (no new pass; the step under way finishes; its last heartbeat says
  stopped), then the wallet service; each has `QED_STOP_GRACE_MS` (15 s) before it is killed. Railway waits
  `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` (set to 30; its default is 0) before SIGKILL. Tests: `server/shutdown.test.ts`.
- **A crashed process** is restarted by the supervisor after 1, 2, 4 ... 30 s; six exits in ten minutes stop the
  container (exit 1) and Railway's restart policy restarts it.

## 6. Operating it

From your computer: `railway ssh --service qed`, then inside the container:

```bash
/app/apps/qed-demo/scripts/deploy/ops.sh status          # engine, data sources, prices, downtime
/app/apps/qed-demo/scripts/deploy/ops.sh verify          # every ledger and receipt chain (exit 1 on a break)
/app/apps/qed-demo/scripts/deploy/ops.sh backup          # a sealed backup now (also every QED_BACKUP_EVERY_MIN)
/app/apps/qed-demo/scripts/deploy/ops.sh backup-verify   # every sealed set decrypted and checked
/app/apps/qed-demo/scripts/deploy/ops.sh drill           # restore the newest backup into a scratch folder and verify it
/app/apps/qed-demo/scripts/deploy/ops.sh backups         # list backups and wallet-service archives
/app/apps/qed-demo/scripts/deploy/ops.sh copies          # list the pre-migration copies
/app/apps/qed-demo/scripts/deploy/ops.sh maintenance-on  # stop the services; the site answers 503 (maintenance-off starts them)
```

To keep a backup off Railway, copy the sealed files out (they are useless without the escrowed key):
`railway ssh --service qed` and `tar -C /data -cf - backups | base64` is one way; any copy method works. An off-host
store with object lock is a paid service and the owner's decision (`docs/ENCRYPTION.md` section 7).

**Off-host copy, retention and drills** have their own commands (`offsite-push`, `offsite-list`, `offsite-drill`, `prune`,
`offsite-check`); `ops.sh revoke-sessions` signs everyone out (section 19). The older note on copying by hand stays valid.

**Key rotation** (the key-encryption key): section 19 has the full procedure with the other secrets. (The first version of this
paragraph said to write the new record to a file and pass it to `rewrap --new-key-file`; that is wrong: `--new-key-file`
makes a NEW key at a path that must not exist and never overwrites one. An existing record is passed with `--new-key-env`,
which `ops.sh rewrap` does.)

## 7. Upgrades

Merge and push; Railway builds the new image and replaces the container (stop-first: a service with a volume has a
short downtime on every redeploy). The new engine migrates the database once after a sealed copy. Before a release that
migrates the schema: `ops.sh backup`, and note the time. After it: `curl $D/api/ready`, `ops.sh verify`, `ops.sh copies`
(one new copy).

**The public preview service (`qed-judges-preview`), 14 Dec 2026:** not this way. Its automatic deploy from GitHub has shown
"unavailable" since 25 Nov, and GitHub's branches still held release 12. A release there is `tooling/scripts/release.sh`'s
curated tree (never the whole workspace), published with `--no-deploy`, then uploaded with `railway up` from that tree filtered
by its `.dockerignore`. The steps, the checks that must pass first and the rollback are in `docs/handoff/r17/deploy-runbook.md`.

**Stored signed documents (R17 DOCV).** Every reader of a signed document (an approval's, an instruction version's) reads
its version through ONE closed list (`server/document-versions.ts`) and refuses a version, or a purpose, that is not on it. So
before any release that carries a change to that list, and before the release that first carries it, run the read-only check on a
COPY of production's database (the sealed copy `ops.sh backup` makes, restored to a scratch folder, or a copy of only the columns
the check reads, taken with the live file attached read-only; never the live file itself):
`node scripts/document-versions-check.ts <path to the copy>`. Exit 0: every stored document is read by the new build. Exit 1:
it prints each group the new build would refuse (table, purpose, reason, count; never a document's content); do not release
until each is understood. Exit 2: it could not run. Order in the release: after `ops.sh backup` and before the push that deploys.
The check runs with the NEW build's code, so when the running build predates the list (R16 and earlier) it runs on the
operator's machine, on a copy brought there and deleted afterwards (`docs/handoff/r17/deploy-runbook.md`, step 3.2).

**Approval origins (R15, SECURITY.md 8m).** The engine verifies every approval's passkey assertion again before it acts,
against the relying party and origins in its OWN configuration (`QED_PUBLIC_ORIGIN` and `QED_RP_ID`; locally the API port and
`QED_WEB_PORT`). The supervisor gives the API and the engine one environment, so they agree; anything that starts them
separately must give both the same values. An approval signed under another relying party or origin never verifies: not
after an upgrade, not after a change of public origin or domain, **except** under an earlier id the operator has named in
`QED_PREVIOUS_RP_IDS` (below). What an operator sees: `GET /api/ready` (with detail, off a
public origin; as a boolean under one) answers 503, not ready, with `approval-origins: false` naming both sides' origins
(D-223: it gates readiness, so `healthcheckPath: /api/ready` fails such a deployment rather than letting it serve; before
any engine has reported its origins, as during a rolling start, the check says so and does not fail, so a slow engine start
is not a restart loop; the report names both sides' origins and relying party), and any approval that does
reach the engine is refused with "The approval is not proven by a passkey: it was made at …, which is not an origin QED
accepts". What to do: give the engine the API's values and restart it; approvals
already given under the old origin do not become valid, so each person approves again (an instruction in force that rests
on one stops at its next run, its check "authority-signed" says why, and is signed again under Instructions).

**Moving the public address, and keeping passkeys made at the old one (R17 G-DEPLOY, 14 Dec 2026; ADR-0017,
`docs/research/qed-systems-architect/adr/0017-public-origin-switch-and-passkey-continuity.md`; the steps in
`docs/handoff/r17/tech-switch.md`).** Three settings work together: `QED_PUBLIC_ORIGIN` becomes the new address (new passkeys
are made only for its relying-party id); `QED_REDIRECT_HOSTS` names the old host, which then sends every visitor to the same
path on the new origin with a 308 and `Cache-Control: no-store`, and answers one file itself, `/.well-known/webauthn`
(`{"origins":["https://<new>"]}`), so a browser that supports WebAuthn Related Origin Requests lets a passkey made at the old
address sign in at the new one; and `QED_PREVIOUS_RP_IDS` lists the old host as an earlier relying-party id. An earlier id is
accepted in an assertion only: from the new origin (a sign-in with an earlier passkey, then an offer to add a passkey for the
new address) and from the old origin itself (approvals signed there before the move, so they keep verifying); QED never makes a
passkey for it, and every other check (challenge, user verification, the credential's key, authority, suspension, account) is as
before (`server/origin-switch.ts`). The start refuses, with its reason: an earlier id with no public origin, one that is not a bare
host name, one that is not also in `QED_REDIRECT_HOSTS`, and one equal to the id passkeys are made under now (`server/core.ts`).
The API and the engine are given the same earlier ids, and the `approval-origins` readiness check compares them as before.
Limits: everyone is signed out once at the move; a browser without Related Origin Requests cannot use an earlier passkey (the
sign-in page then names the password, a saved recovery code and another browser); **a vault set up at the old address cannot sign
at the new one**, because its contract records the origin it was made at for good (`chain/accounts/src/QEDOwnerAccount.sol:196-201`),
so count vaults before the move. Approvals signed at the new address with a passkey made for it no longer verify at the old
one if the move is reversed. The whole procedure runs against Railway, a registrar and DNS on the day of the move.
Until the owner's `.tech` name exists and `tech-switch.md` step 6 passes, the published documents that name the Railway
address keep it (the list is in `tech-switch.md` step 7), and each says so in one line.

## 8. Backup, restore and rollback

- **Backups**: sealed (AES-256-GCM under the backup keyring) every `QED_BACKUP_EVERY_MIN` and on demand; the wallet
  service's files are archived, sealed, at every start (it must be stopped to copy them consistently), when changed. They
  live on the same volume: a lost volume loses them, so also enable Railway's volume backups (daily kept 6 days, weekly 27,
  monthly 89; priced as volume storage; docs.railway.com/volumes/backups, read 24 Nov 2026) and turn on the off-host copy
  (section 17). **Retention is automated, on by default under a public origin (R17) and off on a local installation**: with
  `QED_BACKUP_RETENTION=on` (or a public origin and no `off`) the supervisor keeps 7 daily, 4 weekly and 3 monthly backups
  (and always the newest three) and deletes the rest, on the volume and off-host (section 17.2; section 27 says exactly what it removes);
  where it is off nothing deletes a backup, so watch the volume's use. A scheduled restore drill is also off by default (`QED_DRILL_EVERY_HOURS`).
- **Restore** a sealed backup over the live database: in the container `ops.sh backups`, pick `<id>.manifest.json`, then
  `railway variable set QED_RESTORE_MANIFEST=/data/backups/<id>.manifest.json QED_RESTORE_CONFIRM=<id> --service qed`
  (redeploys). Before anything starts the supervisor seals the current database into `backups/before-restore-<time>`
  (or, if it is damaged, moves it aside whole into `app/damaged-<time>/` and keeps it), restores, runs `verify`, records
  `app/restored-<id>.json`, then starts the services. Remove both variables afterwards (a later start with them still set
  only logs a warning). Rehearsed: R4.
- **Rollback of code only** (no schema change since): dashboard, Deployments, the last good deployment, Rollback (images
  are kept 72 hours on Hobby, 120 on Pro). Or revert the commit and push.
  **Not across a change of signed-document format (14 Dec 2026):** the same schema does not make a rollback safe. A build
  from before R17's closed list (R16, `d4ecbab7`) reads a signed document of any version other than 2 as format 1, in rupees
  (its `server/owner.ts:538`), so after an R17 build has signed format-3 documents it refuses some and acts on others without
  the money mode and protective amounts they state. Count them first, and prefer fixing forward or restoring the pre-release
  backup (`docs/handoff/r17/deploy-runbook.md`, section 8).
- **Rollback across a migration**: the previous build refuses a database a newer build migrated and changes nothing
  (rehearsed: R6). Restore the copy sealed before the migration (`ops.sh copies`; its manifest is
  `/data/app/migration-copies/<mc id>.manifest.json`) with `QED_RESTORE_MANIFEST` and `QED_RESTORE_CONFIRM=<mc id>` as
  above, then roll the deployment back. Everything written after that migration is lost: release migrations right after
  a backup, in a quiet hour. Contracts on the test chain are never rolled back.
- **Lost volume**: new volume, the same `QED_KEK`, upload a sealed backup set (with its `keyring.json`) to `/data/backups`,
  restore as above. Without the escrowed key nothing can be restored.
  **Correction (28 Nov 2026, found by `tooling/release-checks/image-gate.sh`):** also put that `keyring.json` back as
  `/data/keys/backup.keyring.json` (mode 600, folder 700) **before the first start** on the new volume. Otherwise the
  first start makes a new backup keyring, and the restore is refused with `unknown_key` ("names data key ... as version
  1, but version 1 here is ..."), with nothing changed. The gate's restore step does this, and the restore then passes.
- **Rollback across a migration, since R15 (28 Nov 2026):** the new image keeps `/data/app` shared with the API's user
  (mode 3770). Release 12's restore refuses a database folder that its group may use (`folder_permissions`: "Run: chmod
  700 '/data/app'"), and changes nothing. So before the released image restores the pre-migration copy, run once in the
  container as root: `chmod 700 /data/app`. Release 12's entrypoint has already given the volume back to `node`. A later
  start of the new image sets the owners and modes again. Section 26 has the run.

## 9. Monitoring and incidents

(The probes, log drain, alert rules and outside monitor, with their configuration, are section 21; this section is the
first-response table.) Railway checks health only during a deploy and keeps logs 7 days (Hobby) or 30 (Pro). Monitoring therefore needs an
outside monitor (a free tier exists; choosing one is the owner's decision): alert on `/api/ready` not 200 twice a minute
apart, and on a TLS certificate under 14 days. Watch the logs for `"level":"error"`, `exited unexpectedly`, `scheduled
backup failed`, `wallet service did not become ready`, and the engine's `stopped acting` (exit 75).

| Symptom | First steps |
|---|---|
| Deploy fails its health check | `railway logs`: a `configuration refused` or `no key-encryption key` line names the variable; `refused to start` names a migration refusal and its fix |
| `/api/ready` 503 with `engine:false` | `railway logs` for the engine's restarts; `ops.sh status`; the engine resumes in-flight work and records the gap as downtime |
| `schema:false` | another build migrated the database: deploy the newer build again, or restore its pre-migration copy (section 8) |
| `wallet:false` for long | the wallet service's lines say why; the rest of QED works; `railway redeploy --service qed --yes` |
| Suspected compromise | `ops.sh maintenance-on`; rotate `QED_KEK` (section 6); `docs/ENCRYPTION.md` section 3, "Compromise response" |

## 10. Continuous integration

`.github/workflows/qed-demo.yml`. It runs on pushes and pull requests that touch the app, and by hand. Its first run on
GitHub (25 Nov 2026, ubuntu-24.04, the R13 release) failed on portability, not on the product: unit tests that assumed
macOS's case-insensitive volume (`server/path-identity.test.ts`, `server/dev-server-files.test.ts`), the keys in the
owner's `~/.qed/keys` (`server/incidents.test.ts`, `server/session-hardening.test.ts`), or a CPU fast enough to stay inside
the API's thread-time budget (`server/password-change-routes.test.ts`); and forge's own download of solc 0.8.38. The tests
now hold on a case-sensitive volume (the letter-case tests are skipped there by name; the same guards are tested through
links), a fresh home folder (scratch keys) and a slow CPU (that file's budget set above what a minute can hold), and the
compilers come from pinned binaries. Checked in Linux containers on 25 Nov 2026 (the unit suite on linux/arm64, natively: under
amd64 emulation on an Apple-silicon Mac, Node hangs inside SQLite even at the release's revision; the compilers and the hash
check on linux/amd64); what runs on GitHub is the workflow's own result there.

- **Pinned**: every action is a full 40-character commit SHA with its version in a comment (`actions/checkout` v7.0.1,
  `actions/setup-node` v7.1.0, `actions/upload-artifact` v7.0.2, `foundry-rs/foundry-toolchain` v1.9.2). The SHAs were read on
  24 Nov 2026 from each project's GitHub release page and each commit's page was opened to see that it exists; the
  tag-to-commit mapping came from the release pages and is **not independently verified**: check each with
  `git ls-remote https://github.com/<owner>/<repo> refs/tags/<tag>` before trusting the first run. `.github/dependabot.yml`
  proposes new SHAs, npm and Docker updates weekly; nothing merges itself.
- **Least privilege**: `permissions: {}` for the workflow and `contents: read` per job; no secret anywhere; checkout keeps no
  credentials (`persist-credentials: false`); no `pull_request_target`; the only `${{ }}` expressions placed in a script
  are repository variables passed through `env:`, never interpolated into the shell text. Logs: nothing prints a variable;
  the one input that could carry text (`vars.QED_RELEASE_DIR`) is an existing-directory test only. Concurrency: one run per
  branch or pull request, older ones cancelled, except on `main`.
- **Compilers**: both jobs install solc 0.8.38 and 0.8.26 with `scripts/deploy/install-solc.sh`: the official linux-amd64
  binaries from binaries.soliditylang.org, each checked against the SHA-256 the Dockerfile pins (`server/solc-pins.test.ts`
  holds the two equal), at `~/.svm/<version>/`, where forge looks; every forge step then runs offline (`forge test --offline`,
  `FORGE_OFFLINE=1` for the hash check). forge's own download failed on the runner ("No solc version exists that matches
  =0.8.38"), as it had in the image build. The script refuses to run on anything but Linux x86-64.
- **Job `checks`** (Node from `.nvmrc`, Foundry v1.7.1), in order: `npm ci` (+ the chain's, production dependencies,
  no install scripts) , typecheck, the unit suite, build, **`npm run sbom`** (CycloneDX SBOMs of the app and the chain from the
  lockfiles, and `npm audit` records; uploaded), **`npm run release:check`** only where the release folder exists (the
  repository variable `QED_RELEASE_DIR` names it, for a self-hosted runner; on GitHub's runners it logs a notice that it was
  skipped: the approved release lives on the owner's Mac), **`node scripts/security.ts`**, **the chain's Forge gate**
  (`forge test --offline` in `chain/accounts` with `SOLC_VERSION=0.8.38`), and **the owner-account hash check**
  (`scripts/deploy/build-owner-account.sh` rebuilds the artifact the declared way and stops unless its SHA-256 equals
  `chain/accounts/READY.json`; it runs after `forge test` because a whole-project build can change the artifact's bytes; on this Mac it still matched after `forge test`).
- **Job `browser`**: Chromium, the build, the same hash check, the browser suite; results uploaded.
- **Linting**: no workflow linter (actionlint, yamllint) is installed on this machine and none was added. The three YAML files
  (workflow, uptime probe, Dependabot) were parsed with Ruby's YAML loader (syntax only) and every `uses:` line was checked
  by a script to carry a 40-hex SHA. The expression syntax and the action inputs are checked by GitHub when the workflow runs.
- **Outside probe**: `.github/workflows/qed-uptime.yml` (section 21).

## 11. Expected monthly cost

Railway's published prices on 24 Nov 2026 ([railway.com/pricing](https://railway.com/pricing),
[docs.railway.com/pricing/plans](https://docs.railway.com/pricing/plans), both accessed 24 Nov 2026): Hobby $5 a month
including $5 of usage; Pro $20 a month per workspace including $20 of usage; usage beyond that at $20 per vCPU-month,
$10 per GB of memory a month, $0.15 per GB of volume a month, $0.05 per GB of egress, metered per second; builds are not
charged; volume backups are charged as volume storage for their incremental size. Hobby volumes go to 5 GB.

Measured footprint (R1, this Mac, Node 26.12.0, idle with live prices flowing): 8 processes, 373 to 429 MB resident in
all, 2 to 7% of one core; the volume held 9 MB after the first start and grows with records, hourly backups and the
chain's state.

| Assumption | Usage per month |
|---|---|
| memory 0.45 GB average (Linux may differ: H-10; at 0.9 GB add $4.50) | $4.50 |
| CPU 0.05 vCPU average | $1.00 |
| volume 1 GB, volume backups 1 GB | $0.30 |
| egress 1 GB (pages and API answers for a few reviewers) | $0.05 |
| **total usage** | **about $5.85** |

**Expected bill: about $6 a month on Hobby** (the $5 fee counts towards usage; the difference is charged), **up to
about $11** if Linux memory is double the measurement; **$20 a month on Pro** while usage stays under $20. A domain of
your own costs whatever your registrar charges. No other paid service is needed; an outside monitor and an off-host
backup store are optional and the owner's decision.

## 12. Checks only a real deployment can make

| Id | Check | How |
|---|---|---|
| H-1 | The image builds on Railway's builder: the Foundry image pulls, forge fetches solc 0.8.38 and reproduces the artifact's SHA-256, `anvil --version` runs in the Debian runtime, the build-time `test -f` checks pass (they also prove the root `.dockerignore` let the needed files in). Then pin `node:26.13.1-bookworm-slim` and `ghcr.io/foundry-rs/foundry:v1.7.1` by digest | the build log |
| H-2 | The volume is mounted owned by root and the entry script gives it to `node`; the services run as `node` | `railway ssh`, `ps -o user,pid,args -e` and `ls -ld /data` |
| H-3 | Railway's health check from `healthcheck.railway.app` reaches `/api/ready` and the first deploy passes within 300 s | the deploy's status |
| H-4 | Exactly one proxy hop: `QED_TRUST_PROXY_HOPS=1` gives the client's address | sign in, then `ops.sh status` / the audit rows show your address, not Railway's |
| H-5 | Railway forwards the public `Host`; under https the cookie is `__Host-qed_session` with `Secure`, HSTS is sent, and a passkey works on a real phone and computer at the domain | browser developer tools; step 2.7 |
| H-6 | A redeploy sends SIGTERM and waits the 30 s drain: logs show `stopped` with `abandonedRequests` 0 and `abandonedStep` false; measure the downtime of a redeploy with a volume | `railway logs` during `railway redeploy` |
| H-7 | The market data sources answer from Railway's region (some exchanges refuse some countries' addresses); a refused source is shown as down and its prices are not used | `ops.sh status`, `providers` |
| H-8 | Volume backups are available on the chosen plan, and a restore of one works | dashboard, Backups |
| H-9 | The workflow runs green on GitHub (its actions are already pinned by SHA; check each SHA against its tag, section 10) | the Actions tab |
| H-10 | Memory and CPU on Linux, against section 11's assumptions | the service's Metrics after a day |
| H-11 | Logs in Railway's viewer carry no secret or personal data | search the log for `@`, `qed_session=`, `qedkek1` |
| H-12 | Railway's configuration is in the new form (or the dashboard fallback) before 1 Dec 2026, and a plan shows no change to the volume | section 16; `railway config plan` |
| H-13 | The hardened container runs: read-only root, dropped capabilities, `no-new-privileges`, limits; nothing logs a write error (`EROFS`, `EACCES`); the health check turns healthy; a restart keeps the data | `docker compose -f apps/qed-demo/deploy/hardening/compose.hardened.yml up`, `docker inspect`, logs (section 18) |
| H-14 | The off-host copy: a real bucket accepts the signed requests, `offsite-drill` passes against it, retention deletes only what it should (try with `QED_RETAIN_DAILY=1` on a scratch prefix first), and the provider's key policy is as narrow as section 17 says | `ops.sh offsite-push`, `offsite-drill`, `prune` |
| H-15 | The rail-token rotation of section 19 works as written (the API follows the new token without a restart of its own) | section 19, step by step, on a scratch deployment |
| H-16 | `railway config migrate` output equals the values in `railway.json` (builder, healthcheck, restart policy, draining), and the deployed service takes the new form with the volume untouched | `railway config migrate`, `plan` |
| H-17 | The pinned base images' digests (Node 26.13.1, Foundry v1.7.1) and the SHAs of the actions | section 20 |

## 13. Rehearsal evidence (local, 24 Nov 2026)

On this Mac (macOS 15.4.1, arm64, Node 26.12.0, npm 11.20.0, Foundry 1.7.1), in
`/private/tmp/claude-501/…/scratchpad/r13-deploy/` (scratch; removed afterwards), with the rehearsal's settings:
`QED_PUBLIC_ORIGIN=http://qed.localhost:10200` (the production code path; plain http is accepted for `*.localhost`
only), `QED_HOST=127.0.0.1`, `QED_EXTRA_HOSTS=healthcheck.railway.app`, the wallet service on 10201 with its chain on
13500, `QED_DATA_DIR` a scratch volume, `QED_SECRETS_DIR` a scratch folder, `QED_KEK` a throwaway record made by
`npm run keys:init`, `QED_LOG_FORMAT=json`. Times are wall-clock on a machine shared with other work.

**R1, clean startup from a fresh clone of `e69fd76`** (the final code; later commits change this file only):
`git clone --depth 1 --branch claude/r13-deploy file://<repository> rf` 10 s, no symbolic link and no `node_modules` in
the app; `npm ci --prefer-offline` (93 packages) and `cd chain && npm ci --prefer-offline --omit=dev` (21) 14 s, exit 0;
`npm run build` 8 s, exit 0; `scripts/deploy/build-owner-account.sh` 28 s, `SHA-256 84566df1… matches READY.json`;
`npm run keys:init` into a scratch escrow folder; `node scripts/deploy/supervise.ts` on an empty volume: `/api/ready`
200 from Host `healthcheck.railway.app` 2 s after start, the wallet service ready 4 s after start (`fresh chain
deployed`, its secrets sealed); the same host on `/api/session`: 421. `node scripts/deploy/smoke.ts --base
http://127.0.0.1:10200 --origin http://qed.localhost:10200`: ready (all five checks true), live, signed up with a passkey
(relying party `qed.localhost`, 10 recovery codes), paper household, payee, payment of ₹1,234.00 approved with the passkey,
carried out by the engine and `done` 3.3 s later (`settled`, receipt chain intact). SIGTERM: exit after 0.15 s, API and
engine stopped with nothing abandoned, nothing left listening, no `-wal` or `-shm` left. The supervisor's output: 24
lines, every one JSON; the escrowed key's secret part, any session cookie value and the payee's handle appear 0 times.
The first run of R1 (at `e68117d`) found a defect, fixed in `6700792`: on an empty volume the wallet service's folder
did not exist when its secrets were prepared for sealing, so the first start stopped. R4 found a second, fixed in
`f95d564`: the restore path could not open a damaged database.

**R2, SIGTERM**: supervisor exited 0.27 s after SIGTERM: API stopped (`waitedMs` 7, `abandonedRequests` 0), engine
stopped (`waitedMs` 14, `abandonedStep` false), wallet service stopped; nothing left listening; no `-wal` or `-shm`
left beside `qed.db` or `rail.db`. The next start recorded the 23 s the engine was stopped as downtime (missed runs 0).

**R3, restart recovery** (a paper payment to `slow@paper`, which stays pending 90 s, in flight each time):
- SIGKILL to the engine and the API at 19:25:45: the supervisor logged both `exited unexpectedly; restarting` (signal
  SIGKILL), restarted them 1 s later, `/api/ready` 200 again at 19:25:50. At 19:27:09 the payment was `done`, with 1
  action for its economic id, 1 paper payment (`settled`), 1 receipt for it.
- SIGKILL to the whole process group (a lost container: supervisor, wallet service, chain, co-signer, engine, API) at
  19:27:22; `-wal`/`-shm` files left behind; restart 25 s later: ready in 2 s, `[rail] ready (chain state restored)`, the
  gap recorded as downtime (27 s), and at 19:28:54 the payment `done` once: 1 action, 1 paper payment `settled`, 1
  receipt. Each start archived the stopped wallet service's files under the backup key.

**R4, backup and restore**: `node scripts/backup.ts create` beside the running services: exit 0 in 0.75 s (snapshot 79
ms, seal 28, check 18); `backup:verify`: 3 of 3 sealed sets. `verify`: three owners, ledgers consistent, 1 receipt
each intact. Stopped; 64 bytes zeroed at the start of every page from page 3 (4.2 MB file); `verify` then exit 1
(`database disk image is malformed`). Restart with `QED_RESTORE_MANIFEST` and `QED_RESTORE_CONFIRM`: the damaged file
moved aside into `app/damaged-…/`, the backup restored and checked (`integrity ok; 3 ledgers, 0 breaks; 3 receipts, 0
broken chains`, 44.7 ms), `verify` consistent for all three, ready in 6 s. A further start with the variables still set:
`restore already applied`, nothing restored.

**R5, migration from an older schema**: the previous release `e3c9fa8` (schema 7) made a real database (an owner signed
up with a passkey, a paper payment settled, a receipt). This build started on a copy of it: the engine sealed
`mc-20261124T140520Z-511fb7` (`purpose: migration-copy`, `migration: {from: 7, to: 8}`) and migrated; ready in 1 s; a new
owner and a payment worked on the migrated database; a restart took no second copy (1 in `migration-copies/`); `verify`:
both owners consistent. (The tests make older databases with `server/schema-fixture.ts`; this rehearsal used the older
build itself.)

**R6, rollback**: the previous release `e3c9fa8` on a copy of the migrated database: `verify` exit 1, `Database … has
schema version 8; this build needs 7 and has no migration from 8.` (its own wording, which still suggests `reset`; this
build's refusal names the way back instead, `server/rollback.test.ts`); the copy byte for byte unchanged. The sealed
pre-migration copy restored to a new path (`integrity ok; 1 ledgers, 0 breaks; 1 receipts`, 40.5 ms), and the previous
release opened it: the first owner consistent, receipts intact; the owner who signed up after the migration absent, as
the rollback loses what was written since.

**Tests on this branch**: `server/log.test.ts` (19), `server/probes.test.ts` (7), `server/shutdown.test.ts` (6, two
deliberate mutations each caught: the engine's stop check removed, the API's wait removed), `server/rollback.test.ts`
(2); the full suite and type check: section 14.

## 14. Gates on the final code (`e69fd76`; later commits change this file only)

- `npx tsc --noEmit -p tsconfig.json`: exit 0.
- `npx vitest run --maxWorkers=4`: 130 files, 1,952 tests, all passed (130 s; 1,918 before this package plus its 34).
- R1 to R6 above. The image build, Railway and GitHub Actions: not run (section 12).
- R1 recorded the owner-account artifact's SHA-256 as `84566df1…`; `chain/accounts/READY.json` has since been replaced by the
  passkey-freeze work (R13) and now declares `15654153…`. `build-owner-account.sh` reads the declared value, so the image
  build checks the current one; the hash in R1 is history (rebuilt and matched on 24 Nov 2026, `SOLC_VERSION=0.8.38 forge 1.7.1`).

**Gates on the revision of 24 Nov (`claude/r13-deploy2`)**: section 23 lists them with their counts.

## 15. Where the rehearsals ran

- The supervisor, entry script's logic, keys, restore, migration and processes were rehearsed directly on the host (H-1).
- Railway behaviour, GitHub Actions and real devices are seen on a real deployment: section 12. The Railway CLI commands are as Railway documents them
  (docs.railway.com, accessed 24 Nov 2026).
- Backups share the volume until the owner turns on the off-host copy (section 17); the S3 client is tested against a fake
  store on loopback and against AWS's published signing examples (H-14). The outside monitor,
  the log drain and the region are the owner's to set (sections 21 and 22).
- The hardened container, the health check inside it and the Railway IaC file run on the host that uses them (H-13, H-16). The workflow's portability fix is confirmed by its next run on GitHub (H-9, section 10).
- This package changes no screen and no chain code, so the browser suite and the chain's own suite are those of the revision.

## 16. Railway configuration after 1 December 2026

**What Railway says** (docs.railway.com, read 24 Nov 2026; section 23): `railway.json` and `railway.toml` ("Config as Code") are
deprecated and "stop being read on 2026-12-01"; "Existing files keep working for legacy services until 2026-12-01". The successor
is Infrastructure as Code in **`.railway/railway.ts`** (TypeScript generally available; Python and Go in beta), applied with the
CLI's `railway config` commands (`init`, `pull`, `plan`, `apply`, `migrate`, `partials`).

### 16.1 Converting, in order (owner; none of this was run)

```bash
cd "$(git rev-parse --show-toplevel)"            # the repository root: the CLI looks for .railway/ from here upward
railway config migrate                                    # preview: shows the .railway/railway.ts it would write; changes nothing
railway config migrate --apply                            # writes .railway/railway.ts from every railway.json in the repository
                                                          # (does not touch Railway, does not clear the Config File path, does not deploy)
npm install railway                                       # the file imports "railway/iac"; the CLI asks for it
railway config migrate cutover                            # clears the service's Config File path in the LINKED environment; no deploy
git rm apps/qed-demo/railway.json && git commit && git push   # only AFTER cutover (with the path still set, a deploy without the file fails)
railway config plan                                       # READ it: no change to the volume; refused while any service still has a Config File path
railway config apply                                      # applies; never accept a plan that deletes, detaches or shrinks the volume
railway config migrate status                             # lists services that still have a Config File path
railway config migrate undo                               # restores the saved path (kept in .railway/.cac-migration.json)
```

`railway config migrate` is the supported converter and the one to trust for the fields the IaC pages do not document (below).
`apps/qed-demo/deploy/railway/railway.ts.example` is a hand-prepared file for the **documented** fields only; it is a starting
point to compare with the migrated file, not a replacement for it. Docs say `railway config pull` shows what Railway holds
today (variables inline only with `--include-variables`, which would write unsealed secrets into the file: never use it here).
`QED_KEK` stays out of any file: `preserve()` keeps the value already set in Railway.

### 16.2 What the new pages document, and what stays a dashboard setting

The IaC pages (`/infrastructure-as-code`, `/infrastructure-as-code/reference`) document `source`, `build` and `start` (as
commands), `healthcheck`, `healthcheckTimeout`, `preDeploy`, `replicas`, `volumeMounts`, `volume(name, { region, sizeMB })`,
`domains`, `env` and `preserve()`. They do **not** document a Dockerfile builder choice, the restart policy, `drainingSeconds`
or `overlapSeconds`, or per-service CPU and memory limits. So in the example file the Dockerfile path, the draining time and
the health-check timeout travel as service variables (`RAILWAY_DOCKERFILE_PATH`, `RAILWAY_DEPLOYMENT_DRAINING_SECONDS`,
`RAILWAY_HEALTHCHECK_TIMEOUT_SEC`; the last is in Railway's health-check page), and the restart policy is a dashboard setting.
After `migrate`, compare each of `railway.json`'s values with the generated file and with the list below (H-16).

### 16.3 Dashboard fallback (works with or without any file)

Set these in the service (Settings) and variables, then nothing depends on a configuration file:

| Setting | Value | Where |
|---|---|---|
| Builder | Dockerfile; Dockerfile path `apps/qed-demo/Dockerfile` (variable `RAILWAY_DOCKERFILE_PATH` also set, section 2.4) | Settings, Build |
| Root directory | empty (the repository root) | Settings, Source |
| Watch paths | `apps/qed-demo/**`, `docs/research/qed-fin-infra-compliance/20261123-jurisdiction-matrix.json`, `.dockerignore` | Settings, Build |
| Healthcheck path / timeout | `/api/ready` / 300 s (variable `RAILWAY_HEALTHCHECK_TIMEOUT_SEC=300`) | Settings, Deploy |
| Restart policy | On failure, 10 retries | Settings, Deploy |
| Draining | 30 s (variable `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=30`) | Variables |
| Overlap | 0 (a volume service stops first) | Settings, Deploy (as `railway.json` had `overlapSeconds: "0"`) |
| Replicas | 1 | Settings, Deploy |
| Volume | mount path `/data` | the service's Volumes |
| Config file path | **empty** | Settings, Config |

`railway.json` stays in the repository until cutover; it is harmless afterwards and is removed in the same commit as the
cutover (above). Dates: today is 24 Nov 2026, so there are seven days. A deployment made after 1 Dec must start from 16.1 or 16.3.

## 17. Backups: off-host copy, retention, restore drills

The off-host copy and the restore drill are **off by default**; retention is **on by default under a public origin** (R17, section 27.1) and off on a local installation. Each is configured by environment variables (`.env.example`) and costs nothing until set.
Code: `server/offsite.ts`, `server/backup-retention.ts`, `scripts/backup-offsite.ts`, the schedule in
`scripts/deploy/supervise.ts`. Tests: `server/offsite.test.ts` (12), `server/backup-retention.test.ts` (7).

### 17.1 Off-host copy (S3-compatible)

`QED_OFFSITE=on` with `QED_OFFSITE_ENDPOINT` (an https origin), `QED_OFFSITE_BUCKET`, `QED_OFFSITE_ACCESS_KEY_ID`,
`QED_OFFSITE_SECRET_ACCESS_KEY` (secrets, Railway variables), and optionally `QED_OFFSITE_REGION` (default `auto`),
`QED_OFFSITE_PREFIX` (default `qed/`), `QED_OFFSITE_PATH_STYLE` (default 1). **Nothing is provisioned**: you make the bucket at a
provider you choose and a key limited to it.

- **Sealed before upload.** The files that leave are the already-sealed backups (`bk-*.qedbak`, AES-256-GCM, with their
  `.manifest.json`), the wallet-service archives (`*.qedseal` and `archive.json`) and the backup keyring (its data keys are
  wrapped by the key-encryption key, which never leaves your escrow). Each `.qedbak` and `.qedseal` has its header parsed before
  upload; a file that does not parse is skipped and named, never sent (tested with a forged file). The store therefore holds
  nothing readable without `QED_KEK`.
- **Transport.** SigV4 over https with Node's `fetch` and `crypto`; no SDK, no dependency. The signer reproduces AWS's two
  published examples ("GET Object" and "GET Bucket (List Objects)") byte for byte. Plain http is accepted only for localhost.
  One request per object, at most 512 MB each; a larger file is skipped and named.
- **When.** After each scheduled backup (`QED_BACKUP_EVERY_MIN`), then retention; also `ops.sh offsite-push` by hand. The
  access key is removed from the API's, engine's and wallet service's environment and given only to `backup-offsite.ts`.
- **Provider setup (yours).** A private bucket with versioning on; if the provider supports object lock, set a retention
  period no longer than your retention below, and set `QED_OFFSITE_PRUNE=off` (deletes then fail until the lock ends, and are
  logged as errors) so that the provider's own lifecycle rule does the pruning. A key allowed to list, put and get under the
  prefix, and to delete only if you want this code to prune. Choose the bucket's region against section 22.
- **Not covered.** No multipart upload; no client-side encryption beyond the sealing above; no replication, no check of the
  provider's durability claims; wallet-service archives are pruned only by the narrow rule of section 27.5 (never the only archive of a key).

### 17.2 Retention: 7 daily, 4 weekly, 3 monthly

**R17: with `QED_PUBLIC_ORIGIN` set this is on by default** (set `QED_BACKUP_RETENTION=off` to turn it off; a local installation stays off unless set to `on`). The volume's prune also never removes the newest three backups, whatever the counts, and runs before a refused backup is tried again (section 27.1). The text below is as it was.

`QED_BACKUP_RETENTION=on` (default off). Of each UTC day, ISO week (Monday start) and month, the **newest** backup stands for
that period; the last 7 days, 4 weeks and 3 months that have a backup are kept; a backup kept by any period is kept; the newest
backup is always kept (so today's earlier hourly backups go once a later one exists, and the volume ends with about 7 to 14
backups instead of one per hour). Defaults are `QED_RETAIN_DAILY=7`, `QED_RETAIN_WEEKLY=4`, `QED_RETAIN_MONTHLY=3`;
`QED_RETAIN_HOURLY` (default 0) keeps that many hourly ones too. It looks only at `bk-*` backups (time read from the id); it
never touches `before-restore-*`, `damaged-*` or any key; migration copies (`app/migration-copies`) and the wallet-service archives have their own narrower rule (section 27.5), not this one.
It applies to the volume and, with the off-host copy on, to the bucket; `ops.sh prune` runs it by hand. Every deletion removes
the manifest first, so a half-deleted backup never looks complete. Keyring versions that old backups need are not retention's to
delete (`docs/ENCRYPTION.md` section 3 governs revoking a key). The rule is the owner's to change: nothing in this
document is a legal retention period (none was sourced).

### 17.3 Restore drill and its schedule

`ops.sh drill` restores the newest backup into a private scratch folder and runs `node server/main.ts verify` on it (every
ledger and receipt chain); the scratch copy is removed. `ops.sh offsite-drill` does the same with the newest **off-host**
copy, fetched into scratch, proving that the copy opens with this volume's key. **Schedule** (off by default): set
`QED_DRILL_EVERY_HOURS=168` (weekly) and the supervisor runs both, logging `scheduled restore drill passed` or `scheduled
restore drill FAILED` (an error line; also `off-host restore drill FAILED`); section 21 turns those into alerts, including the
absence of a pass for 8 days. Also drill by hand after every key rotation and before every migrating release. A passed drill proves
the sealed file decrypts and the restored database verifies; it does not prove that your off-host key still works, so also
read `ops.sh offsite-list` after rotating that key.

**Whole-volume loss**: new volume, the same `QED_KEK`, `QED_OFFSITE_*` set, then in the container
`node scripts/backup-offsite.ts fetch <backup id> /data/backups` (it also fetches the keyring), then the restore of section 8.

## 18. Runtime hardening

| Control | State | Where |
|---|---|---|
| Non-root services, no capabilities, no new privileges | (R15, 28 Nov: the supervisor also holds CAP_KILL, to stop the API's own user; the wallet service is started without it) **Done in the image**: the entry script is root only to hand `/data` to `node`, then `setpriv --inh-caps=-all --no-new-privs` to the supervisor; the API, engine and wallet service run as `node`. (R15, 28 Nov: the API and the engine now run as `qedapp`, which can read no key; the wallet service as `node`; the co-signer as `qedcosign`; `docs/LEAST-PRIVILEGE.md` section "R15") | `scripts/deploy/entrypoint.sh` |
| Health check | **Added**: `HEALTHCHECK` (30 s, start period 90 s) runs `scripts/deploy/healthcheck.ts`: loopback `GET /api/live` with a Host the API accepts, exit 0 on 2xx; it is liveness, not readiness, so a runtime never restarts the service for a migration. Tests: `server/healthcheck.test.ts` (3). **Railway's docs describe only its own check, at deploy, and do not mention a Dockerfile HEALTHCHECK**: do not rely on it there | `Dockerfile` |
| Read-only root filesystem | **Railway's documentation shows no setting for it** (read 24 Nov 2026). **Prepared for hosts that have it**: `deploy/hardening/compose.hardened.yml` sets `read_only: true`, with `/data` (volume), `/run/qed` (tmpfs, the key file) and `/tmp` (tmpfs, drill scratch) as the only writable places. a write outside those three would show as `EROFS` (H-13) | compose file |
| Dropped Linux capabilities | `cap_drop: [ALL]` then `CHOWN, FOWNER, DAC_OVERRIDE, SETUID, SETGID` for the entry script only (`chown`, `chmod`, `setpriv`); the services themselves have none. Strictest form: pre-own the volume for uid 1000, run `user: "1000:1000"` and add nothing back (the entry script then just runs the supervisor) | compose file |
| No shell in the final image | **Not done; not practical without breaking operations.** `entrypoint.sh` and `ops.sh` are POSIX `sh` scripts that use `setpriv`, `stat`, `chown`; `railway ssh` and `docker exec` need a shell to reach `ops.sh`. A distroless runtime would need both rewritten in Node (setpriv's job done by running as uid 1000 from the start), the volume ownership handled outside, and `ops.sh` replaced by a Node command; that is a day's work and changes how the owner operates the service, so it is left for the owner's decision. What is already absent: a compiler, Foundry's `forge`, dev dependencies and keys (the `anvil` binary is present, because the wallet service runs it) | `Dockerfile` |
| Resource limits | Compose: 1 GB memory, 1 CPU, 256 processes, 4096 files (measured footprint 373 to 429 MB, section 11). **Railway: its pricing page lists plan maximums only (Hobby 48 GB and 48 vCPU, Pro 1 TB and 1,000 vCPU per service); a per-service limit setting is not in what I read, so none is set.** The dashboard may offer one: look under the service's Settings; and use the Monitors of section 21 (Pro) for memory and disk thresholds | compose file |
| Log rotation | Compose: `json-file`, 10 MB by 5 files | compose file |
| Stop behaviour | `STOPSIGNAL SIGTERM`; `stop_grace_period: 40s` against `QED_STOP_GRACE_MS` 15 s per service | `Dockerfile`, compose |
| Image provenance | Base images by tag, to be pinned by digest at the first build (H-1, H-17); no `latest`; build from lockfiles with `--ignore-scripts` | `Dockerfile` |

## 19. Secret rotation

Every secret QED holds, how to rotate it, and what is **not** rotated. The proposed schedule (the owner's to change): the
key-encryption key yearly and at once on any suspected exposure or when a person who held it leaves; the off-host key
yearly; sessions and the rail token on suspicion. None of these procedures was rehearsed on a deployment (H-15); the KEK
`rewrap` itself is the tested command of `docs/ENCRYPTION.md` (`server/backup-cli.test.ts`).

1. **Key-encryption key** (`QED_KEK`; wraps the backup, migration-copy and wallet-secret keyrings).
   1. On your computer make a new record (section 2.2, into a fresh folder) and escrow it offline **beside** the old one.
   2. `railway ssh --service qed`, then read the new record into a shell variable without echo or history:
      `stty -echo; IFS= read -r QED_NEW_KEK; stty echo; export QED_NEW_KEK` (paste, Enter).
   3. Rewrap (this changes no data, only the wrapping): `/app/apps/qed-demo/scripts/deploy/ops.sh rewrap` (it calls
      `backup.ts rewrap --new-key-env QED_NEW_KEK`, which re-wraps the backup, migration-copy and wallet-secret keyrings in one
      step or none, and refreshes the keyring copies beside the sealed wallet secrets). The code's own tests cover rewrap with
      a generated key file (`server/backup-cli.test.ts`); the environment form and `ops.sh rewrap` were run only through
      `sh -n`, not on a container.
   4. **Straight away**, from your computer: `railway variable set QED_KEK --stdin --service qed < <new record file>` (redeploys
      with the new key). Between 3 and 4 a restart would find the old record unable to open the rewrapped keyrings and refuse
      to start; the cure is step 4, and the old record, kept escrowed, can rewrap them back.
   5. `ops.sh backup`, `ops.sh drill`, and with the off-host copy on `ops.sh offsite-push` (it re-sends the rewrapped keyring)
      and `ops.sh offsite-drill`.
   6. Keep the old record escrowed until every archive made before step 3 is no longer needed (`docs/ENCRYPTION.md` section 3,
      which also has the compromise response: on suspected exposure also `revoke` the data keys and re-encrypt).
2. **Session secrets.** There is **no server-held session or cookie signing secret** to rotate: a session is a random token whose
   SHA-256 is the only thing stored (`server/auth.ts`, test `server/auth.test.ts`), and each session has its own CSRF token.
   Rotation therefore means ending sessions: `ops.sh revoke-sessions` marks every open session revoked (tested here on a fixture
   database: 2 revoked, then 0), and everyone signs in again with their passkey. Do it after any suspected cookie theft,
   after rotating the KEK, or when you shorten `QED_SESSION_IDLE_MINUTES` or `QED_SESSION_MAX_MINUTES` (a variable change
   needs a redeploy and applies to new sessions). Passkeys are public keys, recovery codes are stored hashed, and the
   reviewer token `QED_ADVISER_TOKEN` (off by default) is changed by setting a new 32-plus-character variable.
3. **Rail token** (the bearer token the API presents to the wallet service on loopback; file `/data/app/rail.token`, mode 600).
   1. `ops.sh maintenance-on` (stops the API, engine and wallet service; the site answers 503).
   2. In the container: `rm /data/app/rail.token` (the wallet service says "delete the file to have a new one created",
      `chain/rail/main.ts`, and makes a new random one when it starts).
   3. `ops.sh maintenance-off`. The API re-reads the file on each call (`server/rail.ts`), so it follows the new token. If
      `/api/ready` shows `wallet:false` afterwards, `railway redeploy --service qed --yes`.
   The token never leaves the container and never reaches a log (`server/log.ts` redacts tokens).
4. **Off-host access key** (`QED_OFFSITE_ACCESS_KEY_ID`, `QED_OFFSITE_SECRET_ACCESS_KEY`): make a second key at the provider,
   set both variables (redeploy), check `ops.sh offsite-list` and `ops.sh offsite-push`, then delete the old key at the provider.
5. **Not rotated here**: the wallet service's master secret and the chain's keys (a local test chain with valueless tokens;
   there is no rotation procedure and none is claimed; the master secret is sealed at rest under the wallet-secret keyring).
   Railway and GitHub sign-in credentials are yours alone; nothing in the repository, image or workflow holds one.

## 20. Toolchain versions

| Tool | Pin | Where | Why |
|---|---|---|---|
| Node | **26.13.1** exactly | `.nvmrc`, `Dockerfile` (`node:26.13.1-bookworm-slim`), `package.json` engines (`"node": "26.13.1"`) and its lockfile | Node's 11 Nov 2026 security release names v26.13.1 as the 26.x fix (nodejs.org/en/blog/vulnerability/november-2026-security-releases, read 24 Nov 2026; 16 issues, the highest High, in HTTP/2, TLS, `undici`/`llhttp` areas). That page does not mention 26.12.0 or say which are fixed earlier. QED serves plain http behind Railway's edge (its https server is used only with `QED_TLS_CERT_FILE`) and uses `fetch` for market data, so how many of the 16 are reachable here was **not assessed**; the pin follows the owner's instruction to take the release |
| Foundry | **v1.7.1** (deliberate) | `Dockerfile` (`ghcr.io/foundry-rs/foundry:v1.7.1`), workflow (`version: v1.7.1`), `build-owner-account.sh` (warns on another version) | `chain/accounts/READY.json` declares the owner-account artifact's SHA-256, built with forge 1.7.1 and solc 0.8.38; a different forge or solc can change the bytes (the AST node ids are in the artifact). `anvil` of the same release runs the wallet service's chain; its flags (`--hardfork osaka`) are release-sensitive |
| solc | 0.8.38 | `SOLC_VERSION=0.8.38` everywhere; never a bare `solc` | same artifact |
| npm | 11 | `engines` | lockfile format |
| tsx (chain) | **4.23.15**, was 4.19.2 | `chain/package.json`, `chain/package-lock.json` | see below |

**`engine-strict=true` in `.npmrc` plus an exact engine means `npm ci` refuses any other Node.** The development Mac has 26.12.0:
`npm ci` there now fails until Node 26.13.1 is installed (`nvm install`; nothing was installed by this work), while running
the already-installed tests and tools is unaffected. CI and the image use 26.13.1.

**tsx and esbuild (GHSA-67mh-4wv8-2f99).** The advisory (github.com/advisories/GHSA-67mh-4wv8-2f99, read 24 Nov 2026): esbuild 0.24.2
and earlier, fixed in 0.25.0, moderate (CVSS 5.3), its development server sends `Access-Control-Allow-Origin: *`; limited to the
`serve` feature. `npm view tsx` shows 4.23.15 as latest, depending on `esbuild ~0.28.0`; the new lockfile resolves esbuild 0.28.2.
It was installed in a **copy** of `chain/` (never the shared `node_modules`), with `--ignore-scripts`: `npm audit` there reported
0 vulnerabilities (and `npm run sbom` on the real lockfile: 0 for the app and 0 for the chain, down from 2 moderate); `tsc
--noEmit -p tsconfig.json`: exit 0; the chain suite (`node --import tsx --test`, 42 files): **155 tests, 149 pass, 2 skipped,
4 fail, none caused by tsx**: two fail identically on the old tsx (two documentation checks in `test/contract.test.ts`,
the README's route examples and the parity register's counts, which the passkey-freeze change had left behind and which
were since brought up to date); `test/resilience.test.ts` "a reorganisation that replaces the block of a done job" failed on the old tsx alone and passed on the new one
(a flaky test); `test/owner-account-wiring.test.ts` "an undeclared or mismatched build is refused" failed only because the copy's
folder was named `chain-trial` (it asserts the path ends in `chain/accounts`) and passes 3 of 3 in place on the old tsx. The
copy was removed. **The suite was not re-run in `chain/` itself with the new tsx**, since that needs `npm ci` there, which the Node
pin blocks on this machine, so that last step is for the first CI run. Earlier records of the two advisories
(`docs/standards/SSDF-SLSA.md` 6.2, `docs/PENTEST-PACKAGE.md`, `chain/README.md`) are history and stay.

**Upgrading Node**: change `.nvmrc`, `Dockerfile`'s `NODE_IMAGE`, `package.json` engines (and `package-lock.json`'s copy of it),
read the release's security notes, `nvm install`, `npm ci`, typecheck, the whole unit suite, the browser suite, then pin the
image by digest (`docker buildx imagetools inspect node:<ver>-bookworm-slim`, copy the `sha256:` into `ARG NODE_IMAGE=node:<ver>-bookworm-slim@sha256:<digest>`).

**Upgrading Foundry** (never as a side effect of anything else; an owner decision, because it can change the artifact):
1. Read the release notes and advisories for the new version; note changes to `anvil`'s defaults and flags.
2. Install it beside the old one (`foundryup -i v<new>` keeps both under `~/.foundry/versions`); do not replace the pinned one.
3. In a scratch copy run `SOLC_VERSION=0.8.38 forge build --force src/QEDOwnerAccount.sol test/Invariant.t.sol` with the new forge, compare the artifact's SHA-256 with `READY.json`. **If it differs, stop**: the artifact is the owner-approved declaration; a new hash is a contract change that needs the owner's approval, a fresh `READY.json`, and the owner-account tests (`chain/accounts` `forge test`, `test:seeded`), never an edit of the hash to fit.
4. If it matches: `forge test`, the chain suite with the new `anvil` on the PATH, the unit suite.
5. Change the three pins (Dockerfile `FOUNDRY_IMAGE`, workflow `version`, the version case in `build-owner-account.sh`), pin the image by digest, record it here.

**Actions**: Dependabot proposes SHA bumps weekly (section 10). **Base images**: pin by digest at the first image build (H-1, H-17).

## 21. Monitoring: probes, log drain, alert rules, outside monitor

Everything here is the owner's choice; the configuration is ready, nothing is installed or subscribed. The signal list in
machine-readable form is `apps/qed-demo/deploy/monitoring/alert-rules.yml`.

- **Probes** (the API, no secret, answer booleans only under a public origin): `/api/live` (the process answers),
  `/api/ready` (database, schema, engine heartbeat under 20 s, not draining; the wallet is reported, and gates readiness only
  with `QED_READY_REQUIRES_WALLET=1`), `/api/health`. Railway checks `/api/ready` **at deploy only** (docs.railway.com/deployments/healthchecks,
  read 24 Nov 2026: "does not monitor the healthcheck endpoint after the deployment has gone live"). The container's own
  `HEALTHCHECK` (section 18) serves hosts that use it.
- **Outside monitor** (alert on `/api/ready` not 200 twice a minute apart; TLS certificate under 14 days; no HSTS header):
  options, none chosen. (a) **GitHub's scheduled probe**, ready now and free: `.github/workflows/qed-uptime.yml` checks
  readiness, certificate expiry and HSTS every 15 minutes once you set the repository variable `QED_PROBE_URL`; a failing run
  notifies you through GitHub's workflow-failure notices. GitHub's docs (read 24 Nov 2026): the shortest schedule is 5 minutes, runs
  can be late under load, they run only on the default branch, and in a public repository they are disabled after 60 days
  without activity; so it is a second opinion, not an on-call service. (b) **A hosted uptime service** of your choice, pointed at
  `<origin>/api/ready` with the body check `"ready":true`; a free tier may exist at some providers (its terms and location are yours to read). (c) **Self-hosted Uptime Kuma**: Railway's health-check page names an
  Uptime Kuma template for continuous monitoring; it would be a second service on your plan (cost: section 11 rates), and not
  independent if it runs on the same platform.
- **Log drain.** The services write one redacted JSON object per line to standard output (`ts`, `level`, `svc`, `event`).
  Railway keeps logs 7 days (Hobby) or 30 (Pro) and lets you view, filter and export them; its observability page points to a
  "Connect a Third-Party Observability Tool" guide that I did **not** read, so whether Railway can stream logs to an outside
  destination, and how, is for that guide to say. On a Docker host the compose file rotates the `json-file` log and any log driver
  (syslog, fluentd, a vendor agent) can replace it. Before any drain: the redaction tests are `server/log.test.ts`; check H-11
  (search the log for `@`, `qed_session=`, `qedkek1`) first, because a drain is a copy that leaves the platform, and for Indian
  data section 22 applies to it too.
- **Alert rules** (page the owner): `/api/ready` failing twice; `exited unexpectedly`; the engine's `stopped acting`
  (exit 75); `scheduled backup failed`; `scheduled off-host push failed` or `prune failed`; `off-host copy incomplete`;
  `restore drill FAILED`; `configuration refused`; **absence** of `scheduled backup sealed` for 3 hours and of `scheduled restore
  drill passed` for 8 days (needs a monitor that can alert on silence). Ticket-level: any `"level":"error"`; `wallet service
  did not become ready`; certificate under 14 days; volume above 75%.
- **Railway's own** (docs.railway.com/observability, read 24 Nov 2026): Webhooks for platform events (deploy succeeded or failed,
  crashes) to your chat or URL; Monitors with thresholds on CPU, RAM, disk and egress with e-mail, in-app or webhook
  notification, **Pro plan only**.
- **Who is told.** The owner decides; until a person is named the first-response table in section 9 has no one to run it.
- **As of 14 Dec 2026 nothing alerts a person.** An incident (the engine's `disk-low` and the rest) is a row in the database and
  a line in Protect's status area. `deploy/monitoring/metric-alerts.json` holds alert rules over `GET /api/metrics` (the
  operator's token under a public origin), judged by `scripts/metrics-check.ts` only when someone runs it. The owner's steps:
  an outside check of `/api/ready` on the public (`.tech`) address, Railway's deploy notifications, and the volume's free space
  read daily until backup pruning is on (`docs/handoff/r17/deploy-runbook.md`, section 10).

## 22. Region and data residency

**Railway has no region in India.** Its regions page (docs.railway.com/reference/regions, read 24 Nov 2026) lists four: US West
(California, `us-west2`), US East (Virginia, `us-east4-eqdc4a`), EU West (Amsterdam, `europe-west4-drams3a`) and Southeast Asia
(Singapore, `asia-southeast1-eqsg3a`), and says more may be added. The RS4 cost refresh (`docs/research/qed-quant-finance/20261124-rs4-cost-table-global-refresh.md`)
read the same four on the same day.

**What it means.**
- This deployment holds **no payment data**: paper orders and payments, valueless test tokens and a public-price feed
  (section 0), and the jurisdiction gate keeps every real-money route closed. The RBI rule that payment-system data be
  stored only in India (`docs/PRODUCTION.md` section 13, graded Verified there on 24 Nov 2026) binds payment system operators and
  reaches QED through partners; it is not engaged by a demonstration with no real payment instruction, and it **would** be
  engaged the day real payment data exists.
- It does hold **personal data of whoever signs up**: account and workspace names, passkey public keys and device labels,
  hashed recovery codes, payee names and handles that people type, audit rows with client addresses, and what they ask
  Ask. Whether storing those abroad is allowed under India's DPDP Act is graded **Hypothesis-S** in `docs/PRODUCTION.md` (the Act
  permits transfers abroad unless the Government restricts a country; sectoral rules prevail; the Rules' dates conflict). This
  document makes no legal claim beyond that grading.
- Backups, the off-host bucket and any log drain are copies in whatever region they sit in, sealed or not (sealed backups
  are unreadable without the key; logs are redacted but are not sealed).
- Market data: some exchanges refuse some countries' addresses; the region decides what answers (H-7).

**Options** (none chosen; the owner's decision, with Q-070's scope):
1. **Railway as it is, for the demonstration, with a stated limit.** Choose Southeast Asia (Singapore) as the nearest region
   to India by distance, latency is not measured. Tell every reviewer, on the sign-in screen and in the invitation,
   that the service is a demonstration hosted outside India and that they should enter no real personal or payment detail; keep
   `QED_AI_PROVIDER=none` and `QED_DELIVERY=none`. Keep the off-host bucket in a region you accept on the same grounds.
2. **An Indian host for the same image.** The Dockerfile and `compose.hardened.yml` run anywhere that runs containers. The
   22 Nov cost table (read on 22 Nov, `docs/research/qed-fin-infra-compliance/20261122-cost-quality-table.md`; not re-read today)
   lists AWS Mumbai (`ap-south-1`) and Hyderabad (`ap-south-2`), Azure Central India and E2E Networks. Each needs its own runbook,
   TLS and monitoring, and a persistent volume with a single machine (section 3's reasons for one container); that is
   work, not a switch. Its price is in the RS4 file, with one open conflict on the Mumbai ARM line.
3. **Wait.** No hosted deployment until the partners' data terms and the DPDP commencement dates (Conflict in
   `docs/PRODUCTION.md`) are settled; keep the review build local.
4. **Split by data class**: public marketing or a static demo on any region, nothing with accounts. A later option.

**Not claimed anywhere in QED**: that Railway or any host in the list is MeitY-empanelled or suitable for a regulated
partner (`docs/PRODUCTION.md` leaves it Hypothesis-S).

## 23. Gates and sources for the revision of 24 Nov 2026 (`claude/r13-deploy2`)

**Pages read** (public documentation, one fetch each, 24 Nov 2026; no API called, no account used): docs.railway.com/config-as-code/reference;
/cli/config; /infrastructure-as-code; /infrastructure-as-code/reference; /reference/regions; /deployments/healthchecks; /reference/volumes; /volumes/backups;
/pricing/plans; /observability; github.com release pages and commit pages of `actions/checkout`, `actions/setup-node`,
`actions/upload-artifact`, `foundry-rs/foundry-toolchain`; docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows;
github.com/advisories/GHSA-67mh-4wv8-2f99; nodejs.org/en/blog/vulnerability and its november-2026-security-releases post.
The pages were read through a page summariser, so a quoted field name is as that summary reported it: confirm any value you will
rely on (above all `railway config migrate`'s flags and the IaC field names) against the page itself before the cutover.
Railway's `config-as-code` page also still shows the old files as the way to set the builder; its IaC pages do not yet document that.

**Gates** (run on this Mac, Node 26.12.0, Foundry 1.7.1, no network beyond the pages and the npm registry for the chain install and audits):
- `npx tsc --noEmit -p tsconfig.json`: exit 0 (it caught two `erasableSyntaxOnly` errors in the first `server/offsite.ts`, fixed).
- `npx vitest run --maxWorkers=2` after merging the latest `claude/r11-meridian`: 203 files, 2,533 tests, all passed; exit status captured from the command itself.
- New tests: `server/backup-retention.test.ts` (7), `server/offsite.test.ts` (12: signer against AWS's two published examples, client
  against a loopback fake store with pagination and body-hash checks, push, prune and an end-to-end run of the command including the
  off-host restore drill on a real sealed backup), `server/healthcheck.test.ts` (3).
- `scripts/deploy/supervise.ts` with `QED_OFFSITE=on` and no endpoint: refused before anything starts, with the variable named.
- `ops.sh revoke-sessions` on a fixture database: 2 sessions revoked, then 0. `sh -n` on `ops.sh`; `ops.sh rewrap` itself not run.
- `SOLC_VERSION=0.8.38 forge test --offline` in `chain/accounts` (Foundry 1.7.1): 13 suites, 181 tests passed, 0 failed; then the owner-account hash check: `156541539423c81362f3584f162a4820f7333eff3dab8a07950547db8c084417` equals `READY.json`.
- Never run: the image build, the hardened container, the workflow, the uptime probe, Railway's migrate or plan, a real bucket (H-1, H-9, H-13 to H-17).

## 24. Ask on the Anthropic API: models, spending limits and the check (25 Nov 2026, `claude/r13-askmodels`)

The owner's decision (R13, 25 Nov 2026): production Ask answers through the Anthropic API with the best model the budget
can sustain, "the best genuine AI reasoning experience possible for the FinTechathon judges, not simply the cheapest
model". The code is `server/ask-models.ts` (rule, limits, fallback, records) and `server/model-prices.ts` (prices, cost).
The model proposes only: whichever model answers, its reply goes through the same fixed-code checks
(`server/ask-guard.ts` before any model is asked, then `server/ai.ts`), the passkey approval, the policy, the kernel and
the co-signer. The API key stays in Railway's variables; QED never prints or logs it.

### 24.1 Variables (the production values the operator sets)

```bash
railway variable set QED_AI_PROVIDER=anthropic \
  QED_AI_MODELS=claude-fable-5-2,claude-opus-5-5,claude-sonnet-5-5 \
  QED_AI_BUDGET_USD=12.50 QED_AI_HOURLY_USD=3.00 QED_AI_PERSON_DAILY_USD=2.00 QED_AI_SESSION_USD=1.00 QED_AI_RESERVE_USD=1.00 \
  QED_AI_MAX_OUTPUT_TOKENS=8000 QED_AI_MAX_INPUT_TOKENS=40000 QED_AI_MAX_ATTEMPTS=3 QED_AI_TIMEOUT_MS=180000 \
  --service qed --skip-deploys
```

| Variable | Default | Meaning |
|---|---|---|
| `QED_AI_PROVIDER` | `auto` (the image sets `none`) | `anthropic`: Ask uses the API with the key in `ANTHROPIC_API_KEY` (already a Railway secret; never copied). |
| `QED_AI_MODELS` | `claude-fable-5-2,claude-opus-5-5,claude-sonnet-5-5` | Preference order, best first; the last is the economical model. Every id must be in the price table, or the service refuses to start. |
| `QED_AI_BUDGET_USD` | `12.50` | All Ask may ever spend on this installation, counted from every request recorded in its database. |
| `QED_AI_HOURLY_USD` | `3.00` | Everyone together, in any 60 minutes. |
| `QED_AI_PERSON_DAILY_USD` | `2.00` | One person, in any 24 hours. |
| `QED_AI_SESSION_USD` | `1.00` | One sign-in session. |
| `QED_AI_RESERVE_USD` | `1.00` | The end of the budget kept for the economical model. |
| `QED_AI_MAX_OUTPUT_TOKENS` | `8000` | One request's `max_tokens`, thinking included. |
| `QED_AI_MAX_INPUT_TOKENS` | `40000` | The largest prompt sent, as estimated before the call. |
| `QED_AI_MAX_ATTEMPTS` | `3` | Requests for one question at most, retries and fallbacks included. |
| `QED_AI_TIMEOUT_MS` | `180000` | One request's time limit; all the attempts for one question get twice this. |
| `QED_AI_SERVER_FALLBACK` | unset (off) | `1`: also send the API's own refusal fallback (`"fallbacks": "default"`), reserving what its run could cost. |
| `QED_AI_MODELS_REFRESH_MIN` | `30` | How often `GET /v1/models` (free, no tokens) is read again; it is also read when the API starts. |

The question counts that already bounded Ask stay: `QED_ASK_DAILY` (100 a workspace), `QED_ASK_MONTHLY` (1,000),
`QED_ASK_ALL_HOURLY` (600 for everyone), `QED_ASK_CONCURRENT` (4 requests at once).

### 24.2 The models and their prices (verified 25 Nov 2026)

Source: Anthropic, "Pricing", <https://platform.claude.com/docs/en/about-claude/pricing> (read 25 Nov 2026), and the same
figures in the claude-api reference (model table cached 3 Nov 2026). US$ per million tokens, standard inference.

| Model id | Name | Input | 5-min cache write | 1-hour cache write | Cache read | Output | Effort Ask uses |
|---|---|---|---|---|---|---|---|
| `claude-fable-5-2` | Claude Fable 5.2 | 8 | 10 | 16 | 0.20 | 40 | high (demanding) |
| `claude-opus-5-5` | Claude Opus 5.5 | 4 | 5 | 8 | 0.20 | 20 | high (demanding) |
| `claude-sonnet-5-5` | Claude Sonnet 5.5 | 2 | 2.50 | 4 | 0.10 | 10 | medium (demanding fallback), low (routine) |

Also priced, because the API's refusal fallback can answer with them when `QED_AI_SERVER_FALLBACK=1`: Claude Opus 5 and
Claude Opus 4.8 (5 / 25), Claude Sonnet 5 (2 / 10). A response from a model missing from the table is charged at the
dearest price. Thinking is each model's adaptive default (these three do not let a request turn it off); requests carry
no sampling parameter, no prefill and no forced tool choice, all of which these models refuse. The reply schema is sent as
structured output (`output_config.format`, the JSON schema the SDK derives from `ProposalSchema`).

Which models the key may use is read at run time from `GET /v1/models`, never assumed: a model it does not list is not
asked. Whether this key lists Claude Fable 5.2 is shown when the check below runs. Claude Fable 5.2 also needs
the organisation's 30-day data retention (a zero-retention organisation gets a 400 on every request to it) and has no
structured outputs in an organisation with customer-managed encryption keys (claude-api reference, 25 Nov 2026); either
would show as a rejected request, and Ask would move down to Claude Opus 5.5 on each question, at no cost for the 400.

### 24.3 Which model answers (the rule, as `server/ask-models.ts` states it)

1. Each question is **demanding** or **routine**, from its words alone, with no model call (`classifyTurn`):
   routine is the answer to one of Ask's own structured questions, or a short question or look-up; demanding is anything
   about investing, a plan, a strategy or advice, several steps, several requests in one message, or more than 40 words.
   When in doubt it is demanding.
2. A demanding question goes to the first of `QED_AI_MODELS` that `GET /v1/models` lists and whose most expensive outcome
   fits every limit; a model dearer than the last must also leave `QED_AI_RESERVE_USD` unspent. A routine question goes
   to the last, economical model.
3. A request that fails without an answer (model not found, overloaded, rate-limited, a server error, a timeout, a lost
   connection, or a request that model rejects) is sent again with the same system prompt and message to the next model
   down; at the last model a transient failure is retried on it. At most `QED_AI_MAX_ATTEMPTS` requests, with a pause of
   0.5 s, then 1 s (or the API's `retry-after`) after a transient failure. A request that got an answer is never sent
   again, even a refusal or a reply outside the schema. An authentication or billing error stops at once.

Every request is a row of `ai_attempts` (part (w) of the v8 step): the model asked, the model that answered **from the
response**, outcome, HTTP status, request id, tokens in and out, cost, latency, the structured-output result and any tool
call (none is offered). The question's call (`ai_calls`) keeps the summary. The turn shows "Answered by Claude … in N
seconds · a demanding question · US$…" and any model asked first; `/judge` shows the same with "Why this model" and
"What it cost", and the budget used so far.

### 24.4 What it may cost, and the arithmetic behind the defaults

Before each request QED reserves its most expensive outcome: the estimated prompt at the input price plus the whole
output allowance (8,000 tokens) at the output price. A model whose reservation would cross a limit is passed over for a
cheaper one; when none fits, nothing is asked and Ask says which limit was reached (read-only for the budget). After the
request the reservation is replaced by the cost of the tokens the response reported (`usage.iterations` when present);
a request with no response keeps its reservation as its cost, because it may have been billed. The limits are counted
from the database, so they hold across restarts and redeploys.

The prompt, measured 25 Nov 2026 on the test household (`server/testkit.ts`): system prompt 6,831 bytes, snapshot and
question 12,319 bytes, reply schema 4,802 bytes. QED estimates one token per 2.2 bytes plus 1,500, so a first question
is **12,388** tokens and the seventh turn of a conversation (six earlier turns sent) **14,236**. Real counts should be
lower (JSON runs at about 2.5 to 3 bytes a token): the check below prints both.

| Per request | Claude Fable 5.2 | Claude Opus 5.5 | Claude Sonnet 5.5 |
|---|---|---|---|
| Most it can cost, first question (12,388 in, 8,000 out) | 0.0991 + 0.3200 = **US$0.419** | 0.0496 + 0.1600 = **US$0.210** | 0.0248 + 0.0800 = **US$0.105** |
| Most it can cost, seventh turn (14,236 in) | **US$0.434** | **US$0.217** | **US$0.108** |
| Expected, assumed (9,000 in; out 3,000 / 2,500 / 800) | 0.072 + 0.120 = **US$0.19** | 0.036 + 0.050 = **US$0.09** | 0.018 + 0.008 = **US$0.03** (routine) |

The expected row is an assumption (thinking at high effort, a reply of up to about 1,000 tokens); the
records of the first live questions replace it.

- **Session, US$1.00** (8% of the budget). Claude Fable 5.2 is chosen while the session has spent at most
  1.00 − 0.42 = US$0.58: three or four demanding questions at US$0.19 (0, 0.19, 0.38, 0.57 spent before each; the
  fourth only while the conversation is short, since history raises the worst case to US$0.43). Then Claude Opus 5.5
  while at most US$0.79 (one more), then Claude Sonnet 5.5 while at most US$0.89. One session is therefore three or four
  Fable answers, one or two Opus and one or two Sonnet, about US$0.90: a full demanding conversation, and no more than a
  small share of the budget.
- **Person, US$2.00 in 24 hours**: two such sessions for one judge.
- **Hour, US$3.00 for everyone**: Fable while the hour's spend is at most 3.00 − 0.42 = US$2.58, about 13 to 14 Fable
  answers; three or four judges each having a full demanding conversation in the same hour. Beyond that, later questions
  in the hour step down to Opus, then Sonnet, then wait. The budget cannot be spent in less than 12.50 / 3.00 = about
  4.2 hours.
- **Budget, US$12.50**: about 65 Fable answers at US$0.19, or 140 Opus or 480 Sonnet. **Reserve, US$1.00**: the last
  dollar is kept for the economical model, about 35 routine answers, so Ask does not stop on the first judge to find the
  budget nearly gone.
- **Never overspend.** Every request in flight is reserved at its worst case (at most `QED_ASK_CONCURRENT` = 4 at once),
  and the reservation is checked and written with no await between, so requests arriving together cannot all pass. The
  only way past the budget is an input count above QED's estimate on the requests in flight: even double the estimate on
  four Fable requests is about US$0.40.

**The balance cannot be read from code.** The Anthropic API has no endpoint for an account's credit balance, so QED does
not know what is left in the Console. The owner's balance was about US$18 on 25 Nov 2026 (US$3 plus US$15 added): a budget
of US$12.50 keeps US$5.50 for estimation error, the check below and anything outside QED's records. When the owner adds
credit, raise `QED_AI_BUDGET_USD` by that amount, keeping a margin. **After a restore** from a backup, the spend recorded
since that backup is gone from the database: lower `QED_AI_BUDGET_USD` by what the Console shows was spent since, or the
same money could be spent twice. Prompt caching is not used (a cache write costs 1.25 to 2 times the input price, and
the snapshot changes on every question); it is a possible saving on the system prompt, not taken here.

The API's own refusal fallback is off by default: it can run a model QED did not choose, whose run would have to be
reserved on every request (about 60% more on Claude Fable 5.2's worst case, US$0.68 instead of US$0.42, which leaves
two Fable answers a session instead of three or four), and a refusal is an answer here, recorded and shown as one. With `QED_AI_SERVER_FALLBACK=1` it is sent, its run
is reserved, and the model that answered is still read from the response.

### 24.5 The check (run once, after the deploy, by the operator)

```bash
railway run --service qed -- node apps/qed-demo/scripts/ask-model-check.ts
```

`railway run` gives this one local process the service's variables, so the key reaches nothing else. The script reads
`GET /v1/models`, then makes one minimal structured request to each of `QED_AI_MODELS` that is listed, with QED's own
schema and request builder, effort low and `max_tokens` 2,048. It prints the model asked and the model that answered,
latency, input tokens beside QED's estimate, output tokens, whether the reply parsed, and the cost; never the key or a
header (every line is also cleared of anything shaped like a key). At most about US$0.11 + 0.06 + 0.03; a few cents in
practice. These requests are not in the production database, so they come out of the margin, not the budget. Exit 0
means every listed model answered in the schema.

**Seen with the first live key:** any live request (no key on this machine: every test uses a stand-in API); that Claude Fable 5.2
is listed for this key; the real latency at high effort (the timeout allows 180 s a request); that the token estimate
stays above the real counts; that an HTTP error is never billed (the API rejects 4xx, 429 and 529 before a model runs;
other 5xx, timeouts and lost connections are counted at their reservation in case they were).


## 25. Switching on email and Google sign-in (R14, 26 Nov 2026, `claude/r14-email`)

What this build adds: email through Postmark (`QED_DELIVERY=postmark`; `server/postmark.ts`, fetch only, no new
dependency) and a sign-in with Google that is ready for Google's real answers. Both are off until you set their
variables. With none set, nothing changes: no email is sent, and no Google button is drawn.

**Seen only with the real services:** a real message through Postmark, a real sign-in through Google. Every test runs against
a local stand-in for each (`server/postmark-standin.ts`, `server/oidc-standin.ts`). Where a console is described below, it
is as the product named it when this was written; Postmark and Google rename things, so each setting is given by its name
"as the console names it", and the step is to find the setting that does that job.

> **Do not set `QED_DELIVERY=postmark` until the release that fixes RISK-123 is live.** RISK-123 is the password-reset
> path: with email on, a reset followed by a new device can leave one passkey without saved codes once its authority is
> restored. It is unreachable while `QED_DELIVERY=none`, because no reset can be sent. Switching email on earlier opens it.
> The Google variables carry no such condition and can be set on their own. Ask for the go-ahead (the next release's note
> says when RISK-123 is closed) before the Postmark steps 3 and 4.

### 25.1 Postmark (email)

1. **An account and a server.** Create a Postmark account. Create a server (as the console names it, "Servers", then
   "Create Server"); its default message streams include a transactional one, whose id is `outbound` (as the console
   shows it under the stream's settings). QED sends transactional mail only: sign-up confirmations, password resets and
   security notices. Postmark reviews a new account before it may send to addresses outside your own domain (its error
   413, "not approved to send"; error 412 while pending: every recipient must share the sender's domain). Ask Postmark to
   approve the account, and say what QED sends.
2. **A sending domain.** Use a subdomain so the root domain's mail is untouched, for example `mail.<your domain>`. In the
   console, find where a domain is added as a sender (as the console names it, "Sender Signatures", then "Add Domain or
   Signature", "Add Domain"). Postmark then shows the exact records to publish at your DNS host. Publish them exactly as
   shown; the names and kinds are:

   | Record | Where | Value |
   |---|---|---|
   | DKIM | a TXT record at the host name Postmark shows (it ends `._domainkey.mail.<your domain>`) | the long `k=rsa; p=...` value Postmark shows |
   | Return-Path | a CNAME at `pm-bounces.mail.<your domain>` | `pm.mtasv.net` |
   | DMARC | a TXT record at `_dmarc.mail.<your domain>` (or `_dmarc.<your domain>` to cover the whole domain) | start with `v=DMARC1; p=none; rua=mailto:<an address you read>`; tighten to `p=quarantine` once the reports are clean |
   | SPF | only if you also send from the root domain: add `include:spf.mtasv.net` to the root domain's one SPF TXT record | not needed for a subdomain that sends through the Return-Path above |

   Then use the console's "Verify" for DKIM and for the Return-Path. DNS changes can take minutes to hours.
   Do not guess the DKIM value: copy it from the console.
3. **The sender and the three variables.** The token is a Server API token (as the console names it, the server's "API
   Tokens" tab). Enter it yourself in Railway; do not paste it into a chat, a file in the repository or this runbook. In
   the Railway dashboard, service `qed-judges-preview`, "Variables":

   | Variable | Value |
   |---|---|
   | `QED_POSTMARK_TOKEN` | the Server API token (a Railway secret; QED never logs it, and refuses to start if it is missing or malformed) |
   | `QED_MAIL_FROM` | for example `QED <no-reply@mail.<your domain>>`: an address on the verified domain |
   | `QED_POSTMARK_STREAM` | `outbound`, or the id of your transactional stream; unset means `outbound` |
   | `QED_DELIVERY` | `postmark` (set this one last, only after the RISK-123 release is live) |

   Set the first three, check the service starts, then set `QED_DELIVERY=postmark`; Railway redeploys. A wrong or missing
   value stops the service at start with a plain reason in its log, not with a message that looks sent.
4. **Test with one real inbox.** Sign up for a new account with an address you own (or add it under Security). Within
   seconds a message "Confirm your email address for QED" should arrive; open its link, and the address shows as
   verified. The address is used for getting back in only after the protection delay (the Security page says how long).
   Then ask to reset the password from the sign-in page, after that delay, and check the message and its link arrive and
   work. In Postmark's "Activity" for the server (as the console names it) the message shows as delivered; QED keeps
   Postmark's MessageID with it. If nothing arrives, look at the message's row on the Security page ("Send it again"), the
   service log (it records counts and error codes only, never an address or a link) and Postmark's Activity.
   QED keeps no text of a message once sent. A message Postmark cannot take for a short while (rate limit, an error of its
   own, no answer in 10 seconds) is tried again for ten minutes; any other refusal is final and recorded with Postmark's
   error code.

What it does not do: send text messages (no phone number can be confirmed while Postmark is the only provider; the form is
not shown), and track opens or links (both are off, so a link reaches the page as written).

### 25.2 Google sign-in

Setting `QED_GOOGLE_CLIENT_ID` and `QED_GOOGLE_CLIENT_SECRET` together draws the button and turns the routes on; one
without the other stops the service at start.

1. **A Cloud Console project.** In Google Cloud Console (console.cloud.google.com), create a project for QED, for example
   "QED judges preview".
2. **The consent screen.** Find the OAuth consent screen (as the console names it, "APIs & Services", then "OAuth consent
   screen"; newer consoles call the area "Google Auth Platform"). Choose the user type **External**. Name the app, give a
   support email and a developer contact. Scopes: only `openid`, `email` and `profile`, which need no Google review.
   Leave the publishing status on **Testing** and, under the test users (as the console names them), add the Google accounts
   you will try it with, your own first. In Testing mode only those accounts can sign in, and Google may show a warning
   that the app is unverified. Publishing it for everyone ("In production") may need a verified domain and Google's
   brand verification; this is Google's decision, not QED's. Decide that after the test
   accounts work.
3. **A Web application client.** Create credentials (as the console names it, "Credentials", then "Create credentials",
   "OAuth client ID") of the type **Web application**. Under **Authorized redirect URIs** add exactly:

   `https://qedwallet.tech/auth/google/callback`

   No trailing slash, https, the same host as the public URL. Leave "Authorized JavaScript origins" empty: QED uses the
   redirect flow only. Google shows the client ID and the client secret; copy them straight into Railway.
4. **The two variables** (Railway dashboard, service `qed-judges-preview`, "Variables"; the owner enters them, nobody else
   sees the secret):

   | Variable | Value |
   |---|---|
   | `QED_GOOGLE_CLIENT_ID` | the client ID (ends `.apps.googleusercontent.com`) |
   | `QED_GOOGLE_CLIENT_SECRET` | the client secret |

   Railway redeploys; a change of the redirect URI at Google can take a few minutes to apply.
5. **What the person sees.** On the sign-in page a button "Continue with Google" (no "stand-in" label: that appears only on
   a test stack). It opens Google's own account chooser; after the choice Google sends the browser back to
   `/auth/google/callback` and QED opens the account. A first-time Google account gets a new QED account of its own (its
   address is marked confirmed because Google states it is). A Google account is never merged into an existing QED
   account because the addresses match: to use Google with an account that exists, sign in to it first and add Google
   under Security. A person whose Google account has an unconfirmed address is refused in plain words. Google-only
   accounts have no saved codes until a device is set up (RISK-124).
6. **Test.** With one of your test users, press the button, choose the account, and check you land signed in; sign out and
   do it again, and check you reach the same account. Then try an account that is not a test user: Google should refuse it
   before QED sees anything.

What QED checks (all by code, tested against a local stand-in): the `state`, a nonce, PKCE (S256), a cookie tying the
callback to the browser that began, the ID token's signature against Google's published keys (RS256 only), its issuer,
audience, expiry and nonce, and `email_verified`. The authorization response's `iss` (RFC 9207) is checked whenever Google
sends it; Google's authorization response may not carry one, and QED then accepts it only because the one issuer it is
configured with is `https://accounts.google.com` (RFC 9207 allows this for a client of a single authorization server).
Whether Google's real responses send `iss` today is seen with Google's own service.

## Market data on a public address (RISK-046)

With `QED_PUBLIC_ORIGIN` set, the deployment is a public address: a provider whose terms do not permit display and storage to third parties is not
contacted, shown or stored, and its market shows generated prices labelled synthetic. CoinDCX's API terms forbid displaying or redistributing its market
data and works derived from it; AMFI's allow personal, non-commercial use only. To use a provider's data on a public address, record that provider's
written permission, one variable per provider: `QED_PROVIDER_PERMISSION_COINDCX=approved`, `QED_PROVIDER_PERMISSION_AMFI=approved` (also `_MFAPI_HISTORY`,
`_BINANCE`, `_COINBASE`, `_FRANKFURTER`, `_NYFED`, `_FINNHUB`). Finnhub keeps its own statement, `QED_FINNHUB_DISPLAY=approved`. To see and remove data
already stored from a provider that may not be stored, run `scripts/purge-denied-provider-data.ts` on a copy.

### What counts as public (RISK-046, fail closed)

The owner's local review is only a **provably local** installation: no `QED_PUBLIC_ORIGIN` and the API bound to a loopback address (`QED_HOST` unset, 127.0.0.1, ::1 or localhost). Anything else is a public installation: a public origin, a bind to 0.0.0.0 or any other address (the image sets `QED_HOST=0.0.0.0`), or a `QED_HOST` that is not a loopback name. **A loopback API that is published through a tunnel or a same-host proxy is public, and must set `QED_PUBLIC_ORIGIN`** (the installation cannot see the tunnel: it would otherwise treat itself as the owner's review and show every provider's data to the people who reach it). Set it for the engine and the API alike: they read the same environment, record the mode they computed in the database, and refuse to start if the other (still running) disagrees. A public start over stored prices of a provider it may not use is refused until `scripts/purge-denied-provider-data.ts` has been run on the database (list first; `--apply <backup manifest>` after a backup); the purge is an explicit step of any public upgrade from release 12.

## 26. Deploy and roll back locally, and the image gate (R15, 28 Nov 2026, `claude/r15-isolation`)

These are the commands that were run on 28 Nov 2026, on one Mac with Colima (aarch64; the images are linux/amd64, as on
Railway, run under emulation), on 127.0.0.1 ports 13010 and 13011 only, with throwaway volumes and a throwaway
key-encryption key. Nothing was pushed or deployed. The results are in `apps/qed-demo/evidence/r15-image-gate/`
(`results.json`, `summary.md`).

**1. The released image, built from its tag** (a scratch checkout inside the worktree's git-ignored data folder):

```bash
git worktree add --detach apps/qed-demo/data/r15iso-release-12 release-12
cd apps/qed-demo/data/r15iso-release-12
docker build --platform linux/amd64 -f apps/qed-demo/Dockerfile \
  --build-arg QED_REVISION=c311bc11607043abe496bca1b1099b55909a9c48 -t r15iso-release-12:c311bc11 .
```

**2. The gate**, which builds this revision's image from `git archive` of the SHA and runs every step on it. Run a copy
of the script, so that an edit to the file cannot reach a running zsh:

```bash
cp tooling/release-checks/image-gate.sh /tmp/image-gate-run.sh
QED_GATE_PREFIX=r15iso QED_IMAGE_GATE_PORT=13010 zsh /tmp/image-gate-run.sh "$(git rev-parse HEAD)" \
  r15iso-release-12:c311bc11 apps/qed-demo/evidence/r15-image-gate
```

**3. Deploy locally by hand** (what the gate's `start_ctr` does; the record comes from the image's own `keys:init`, and is
never printed):

```bash
KEK=$(docker run --rm --platform linux/amd64 -e QED_HOST=127.0.0.1 --entrypoint sh <image> \
  -c 'QED_KEY_DIR=/tmp/k node scripts/backup.ts init-keys > /dev/null 2>&1 && cat /tmp/k/qed.kek' | tr -d '\n')
docker volume create <volume>
QED_KEK="$KEK" docker run -d --name <name> --platform linux/amd64 -p 127.0.0.1:13010:8080 -v <volume>:/data \
  -e PORT=8080 -e QED_KEK -e QED_PUBLIC_ORIGIN=http://qed.localhost:13010 <image>
curl -H 'Host: qed.localhost:13010' http://127.0.0.1:13010/api/ready      # {"ready":true,...,"wallet":true}
docker exec --privileged <name> node scripts/deploy/isolation-check.ts    # every check PASS, exit 0
```

**4. Roll back locally:** stop the new container (`docker stop -t 30 <name>`), then start the released image on the same
volume with the same `QED_KEK` (the command of step 3 with `r15iso-release-12:c311bc11`). What it does is recorded under
"Rollback" below. To return, start the new image again on that volume.

**Results (b39ca957, 28 Nov 2026, 10:32 to 10:57 UTC): 773 PASS, 0 FAIL, 14 LIMIT, exit 0.**
`apps/qed-demo/evidence/r15-image-gate/summary.md` has each step; `results.json` has every check with its evidence file.
- *build*: the image from `git archive` of the SHA, for linux/amd64.
- *fresh*: ready with the wallet; keyrings made at the first start; the supervisor's probe as `qedapp` passed twice;
  `isolation-check.ts` 40 of 40; every owner, mode and reader (and, as `qedapp` and `qedcosign`, every write) as in
  `docs/LEAST-PRIVILEGE.md` section "R15"; `master.key` and `cosigner.key` only sealed; no log file on the volume; the
  API and the engine with one configuration; a payment approved with a passkey through the API, carried out by the
  engine; `ops.sh verify` and `status` while the services run; the smoke with a wallet, a mandate and a payment.
- *restart*: the account, the payment, the wallet and the chain state all unchanged; no keyring made again; the chain
  state restored; under the public origin, none of the 9 providers that `server/deployment.ts` denies was fetched or
  stored (RISK-046); the wallet service killed with SIGKILL, restarted by the supervisor, isolation 40 of 40 again.
- *backup*: `ops.sh backup` and `backup-verify`.
- *local*: the same image without `QED_PUBLIC_ORIGIN` (API on 127.0.0.1 inside the container, no wallet): nothing denied,
  and 7 of those 9 providers fetched or attempted. That run reached the providers' public endpoints from the container.
- *restore*: on a second volume, with the backup keyring's copy put back first (section 8, corrected): restored and
  verified before anything started, `ops.sh verify` passed, the accounts, payments, receipts and wallet records were the
  same, and isolation held. LIMIT: the wallet service's own files are not in a database backup.
- *migrate*: a copy of the volume set back to schema 9 was migrated to 11 by the supervisor's `migrate`, as `node`, after
  one sealed copy, before the engine started. Everything was still there, and a second start took no copy.
- *upgrade*: a volume made by release 12 (an account, a wallet, a payment, one payment left in flight) under the new
  image: migrated 10 to 11 with one sealed copy, the in-flight payment finished, everything else unchanged, isolation
  40 of 40, the smoke again.

**Rollback (what happened).** Release 12's image on the upgraded volume **refused clearly and changed nothing**: its
engine and API stopped with `newer_schema` ("written by a newer build of QED ... Nothing was changed"). The volume read
afterwards held every account, payment, receipt and wallet record. Recovery, as run: `chmod 700 /data/app` as root, then
release 12 with `QED_RESTORE_MANIFEST=/data/app/migration-copies/<mc id>.manifest.json` and `QED_RESTORE_CONFIRM=<mc id>`
(the copy sealed before the upgrade's migration). It restored, verified, became ready with the wallet, and the smoke
passed under it. What was written after the migration is lost (LIMIT). The new image started again on that volume
migrated it once more, with one new copy, and isolation held. With no schema change between the two images, release
12's entrypoint re-owns the volume (`/data` is not `node`'s) and runs on it unchanged; that path ran in an earlier
revision of this gate (c0d681e8 before the merge of schema 11: 525 PASS, 0 FAIL).

**Round 2 (FIN-B re-review K-1, K-2, B-3; 28 Nov 2026, `5c9f6c55`): 846 PASS, 0 FAIL, 23 LIMIT, exit 0.** Run at load
averages 41.9 (start) and 11.7 (end), linux/amd64 under emulation on Colima (aarch64), as in every earlier run of this
gate; the Dockerfile pins amd64 compilers, so a native arm64 build was not attempted. New steps and checks:
- *k1-closure*: anvil 1.7.1 refuses `--host ''` and `--host ,`; `unshare -Urn` is refused for `node` and root
  ("Operation not permitted"); the kernel is 6.8.0 with no securityfs in the container (Landlock not readable). Three
  LIMIT lines.
- *fresh* and every later step: as `qedapp`, `anvil_setBalance` on the chain's port took effect (LIMIT, with its
  consequence), while the co-signer's door refused `qedapp` (EACCES); every service's umask is 0077;
  `fs.protected_regular` is 2; B-3's proof store (an AMFI value under `amfi` and `amfi-navall`, and an unknown provider):
  the old raw-string rule saw 1 of 3, the product's allow-list 3 of 3.
- *restart*: the API, the engine and the wallet service stop gracefully (no child killed).
- *plant*: as `qedapp`, the wallet's existing files could be neither removed nor opened for writing. A planted
  `rail.db-journal` and a link `qed.db-journal` were refused: by the supervisor at maintenance-off, by the entrypoint at
  a container start (the link), and by the wallet service's restart after a kill. `rail.db` was unchanged byte for byte.
  After a killed wallet service, a stale folder lock with a reused process id was moved aside and the start succeeded.
- *upgrade* and *re-upgrade*: the public start on release 12's volume refused (31,575 stored rows of denied providers)
  and named the purge. A sealed backup, then `purge-denied-provider-data.ts --apply <manifest>`, then the start passed.

*Replacing the lead's integration note of 28 Nov (the gate had not run with D-241): it has now; results under
"Round 3" below.*

**The first public start on a release-12 volume (production is such a volume): the operator's steps.** Since D-241 a public
start is refused while the database holds stored prices of providers it may not use (release 12 stored them, and its price
samples have no recorded provider) and while any household holds an instrument of a market it may not show (a coin bought
at CoinDCX's price, a fund at AMFI's). The purge removes the first, never the second. The gate rehearses each step.
1. **Deploy the new image.** The first start migrates the database once (sealed copy first, as the keys' user), then the
   engine and the API refuse. The log names the stored rows, the households and instruments, and the permission
   variables (`QED_PROVIDER_PERMISSION_<ID>=approved`). Nothing is served, and nothing is changed but the migration.
2. **Back up.** With the services stopped (`ops.sh maintenance-on`, or the container stopped), take a sealed backup as
   `node`: `QED_DB=/data/app/qed.db QED_KEY_DIR=/data/keys QED_BACKUP_DIR=/data/backups node scripts/backup.ts create
   --json`, and note its `manifestPath`.
3. **Purge, naming that backup.** As `node`, with `QED_PUBLIC_ORIGIN` set as the service runs:
   `QED_DB=/data/app/qed.db node scripts/purge-denied-provider-data.ts --apply <manifestPath>`. It removes stored prices
   (quotes, daily values, samples) of providers this installation may not use. It never touches holdings, orders, fills,
   receipts or the ledger, and it writes an audit row naming the backup.
4. **The holdings: record the permissions, or stay refused.** If the log of step 1 named households holding such
   instruments, the start stays refused until each named provider's written permission is recorded as a variable on the
   service (`QED_PROVIDER_PERMISSION_COINDCX=approved` and the others it names). That is an owner decision: record only a
   permission the provider actually granted. Without it there is no public start on this volume. The rollback below
   still works from this state.
5. **Start.** Redeploy (or remove maintenance). Expect `/api/ready` to answer `{"ready":true,...}`, the wallet included;
   the deployment line in the log (`"deployment":"public"`) lists the providers still denied. A held instrument's market
   is no longer among them, and no stand-in price sits under the holding.
6. **Readiness and checks.** `curl -H 'Host: <your host>' https://<your host>/api/ready`; in the container,
   `ops.sh verify` (every ledger and receipt chain) and `ops.sh copies` (one new migration copy).

If anything goes wrong at any step, the rollback is as in section 8, from any of these states: release 12 refuses the
migrated database (`newer_schema`) and changes nothing; `chmod 700 /data/app`; then release 12 restores the copy sealed
before the migration (`QED_RESTORE_MANIFEST`, `QED_RESTORE_CONFIRM`).

A "local" installation refuses (421, `proxied_local`) a request that carries a forwarding header (`X-Forwarded-For`, `Forwarded`, `X-Real-IP`, `CF-Connecting-IP`): it came through a proxy or tunnel, and the installation must be run as public (`QED_PUBLIC_ORIGIN`). The purge now requires `--apply <backup manifest>` and refuses while an engine or API holds the database.
A proxy that you tell the installation about (`QED_TRUST_PROXY_HOPS` above 0) makes it public for the same reason: forwarding headers are then expected and trusted, and the market-data boundary runs as public.

**R15 cannot be started as a public installation over a database whose households hold instruments of denied markets, unless the providers' permission is recorded. Release 12's database is such a database.** A public start (a public origin, a bind to a non-loopback address, or trusted proxy hops) is refused by the engine and the API, with one message naming how many households and which instruments, while a household holds an instrument whose market the installation may not show. The purge removes stored provider prices; it never touches holdings. The ways forward are the provider's written permission recorded with `QED_PROVIDER_PERMISSION_<ID>=approved` (CoinDCX and AMFI are the two a release 12 household holds; after it nothing is denied for that provider), or the owner's decision (Q-116), a next step. No header check can see a raw TCP tunnel (it adds none): a local installation is one nobody else can reach; if anyone else can reach it, run it as public.

**Round 3 (D-241, the authority round's check, BR1; 28 Nov 2026): the gate on `claude/r14` at `b801124d` (its head when
the round started), with the gate's scripts of `claude/r15-isolation`: 862 PASS, 1 FAIL, 24 LIMIT, exit 1.** Run at load
averages 18.1 (start) and 7.2 (end), linux/amd64 under emulation on Colima, as before. The FAIL is BR1, as expected: its fix
has not merged. What the run showed:
- *upgrade*, the first public start on a release-12 volume, in three states. Release 12 made the volume: an account, a
  wallet, payments, and one household's `coindcx:BTCINR` bought with its passkey through release 12's own API.
  1. Before the purge: refused, naming 31,809 stored rows and "1 household holds 1 instrument".
  2. After the backup and the purge (34 quotes, 31,541 daily values, 234 samples removed): refused over the holding
     alone, naming `QED_PROVIDER_PERMISSION_COINDCX=approved`.
  3. With that variable recorded: started, ready with the wallet. `coindcx` is denied nowhere, no household holds a denied
     market, and no stand-in price sits under the holding. The other 14 providers, with no holding, stay denied (LIMIT).

  From states 1 and 2, release 12 on a copy of the volume refused (`newer_schema`), then after `chmod 700 /data/app`
  restored the pre-migration copy and became ready. From state 3 the full rollback ran as before. Release 12, rolled
  back, fetched again (31,898 rows), so the re-upgrade needed the purge again before its start.
- *migrate*: a volume set back to schema 9 is refused at its public start after the migration to 11. Its price samples
  made before v11 have no recorded provider (an unknown origin, denied by rule), so it needs the same backup and purge.
  Every production volume will meet this on its first public start of this revision.
- *fresh* and later: the authority round's check ran in the image for the first time and passed. The API and the engine
  check approvals against the same relying party (`qed.localhost`), with `QED_PUBLIC_ORIGIN` among the origins.
- *br1*: a public installation started empty, one practice trade at the generated price, then a restart: **refused** ("1
  household holds 1 instrument whose market it may not show (Bitcoin in rupees [coindcx])"). This is the reviewer's BR1;
  the gate checks it from now on (`QED_GATE_BR1=0` leaves the step out).
- Found and fixed in the gate itself:
  - the probe hung under Rosetta once (in a run before this one), so every spawn in it now has a timeout;
  - release 12's own engine crashed on "database is locked" under emulation and load, so its buy now retries;
  - refused containers were removed with SIGKILL, which left release 12 a stale lock, so they are now stopped gracefully.

## 27. The disk, backups that fit, and a host that moved (R17 hygiene, 10 Dec 2026, `claude/r17-hygiene`)

Why: the public site's 5 GB volume filled on 30 Nov and was at 196 MB free on 10 Dec. An hourly sealed backup copied the whole
database (135 MB, mostly price ticks), nothing pruned unless `QED_BACKUP_RETENTION=on`, nothing checked free space, nothing warned.
What the application now does by itself (tests are named; the rest is seen on a Railway deployment):

### 27.1 Free space before a backup, and retention by default

- Before a scheduled or manual backup (`scripts/backup.ts create`, so also `ops.sh backup`), the free space of the backup folder's
  file system, and of the folder the snapshot (`VACUUM INTO`) is written in when that is another, is read. Under **twice the
  larger of the newest backup and the database's live pages, plus 256 MB** (`QED_BACKUP_MARGIN_MB`) the backup is **refused** with a
  plain reason in the log, exit 1. Live pages are `(page_count - freelist_count) x page_size`, not the file's size, so a database
  that grew (after a restore of a larger one, or days of refused backups) sets the need, and a file that thinning left large on
  purpose does not. The incident `backup-space` opens (Protect's status area) and closes itself when a later backup succeeds.
  Services keep running: the supervisor only logs the failed scheduled backup (`server/backup-guard.ts`; `server/backup-guard.test.ts`,
  `server/backup-guard-cli.test.ts`). **On a truly full disk the incident write itself fails and is lost when the backup process
  exits: the supervisor's log line (`scheduled backup failed or refused`, with the backup's own reason above it) is then the only trace.**
- Retention (section 17.2) is **on by default when `QED_PUBLIC_ORIGIN` is set**, off only with `QED_BACKUP_RETENTION=off`. A local
  installation keeps today's default (off). When a backup is refused for lack of space and retention is on, retention runs first
  and the check is made once more. It prunes only the installation's own backup folder, never a folder given with `--out`. It
  never removes the newest three backups, a before-restore copy or a `damaged-*` folder; migration copies and wallet-service archives
  are pruned only by their own narrower rule (section 27.5).
- **What changes at the live site's next start (read before approving a deploy).** Under a public origin, at the first successful
  scheduled backup after the deploy, every `bk-*` backup in the installation's own backup folder (`QED_BACKUP_DIR`, under
  `QED_DATA_DIR`) is deleted EXCEPT the newest three, the newest of each of the last 7 UTC days, of the last 4 ISO weeks and of the
  last 3 months. With no off-host copy configured, the deleted backups have no other copy. Another installation's folder on the same
  volume (release 12's `/data/backups`) is never touched. `QED_BACKUP_RETENTION=off` keeps today's behaviour (nothing is deleted).
  Among the wallet-service archives (`ar-*`) and migration copies (`mc-*`) the same first prune may delete only: archives older than 14
  days and beyond the newest three whose manifest digests for the master key, co-signer key and keyring are identical in a newer archive that
  stays and verifies; and migration copies older than 14 days, beyond the newest three, that are not the newest copy made from their schema version
  (that newest copy is kept for ever, since a copy is the only way back across that step and none is sent off-host). Nothing whose
  keys exist nowhere else is deleted (section 27.5).
- Retention never proves that a kept backup restores (the remote prune, too, keeps the newest three: `pruneRemote` does it, tested in `server/offsite.test.ts`). Set
  `QED_DRILL_EVERY_HOURS` beside it, so a restore drill of the newest backup runs on a schedule (section 17).

### 27.2 Price ticks: thinning in the live table

The engine's hourly prune keeps every `quote_history` sample for 24 hours; from 24 hours to 14 days the LAST sample of each
5-minute window per instrument, price type and provider; older than 14 days none (`server/quote-thinning.ts`). It works in bounded
chunks (an hour of time per transaction, a 1.5 s budget a run, a watermark in `meta`), so no transaction holds the write lock long;
the first thinning passes on a large table take several hourly runs. The price chart is exactly as before up to 24 hours and has fewer
points beyond; today's change in a holding reads the last price before the day began, which thinning does not change at all (days begin on
window edges and the last sample of each window stays); a reader that asks at an instant inside a window, such as the chart, can see a
sample up to 5 minutes later than the original. **Thinning stops the database file growing and makes each backup small; it does not
shrink the file already on the volume** (its freed pages are reused; only a VACUUM would give the space back, and none is run). `server/quote-thinning.test.ts` reports the size on two weeks of generated ticks
(6 series, a sample every 15 s: the SEALED backup 41.9 MB before, 6.0 MB after; the database file itself stays 41.9 MB until a VACUUM).

### 27.3 Low-disk warning

Every minute the engine reads free space on the data folder's file system. Under 20% (`QED_LOW_DISK_PERCENT`, 1 to 90) or under
1 GB it opens the incident `disk-low` and writes one `low disk` log line (at most one a minute); it closes the incident when space
is back. The operators' `/api/health` (no public origin) carries `disk: { freeMb, totalMb, freePercent, low }`; under a public
origin the answer is still reduced to `ok`, `engine.running` and `now` (`server/disk-watch.test.ts`).

### 27.4 `QED_REDIRECT_HOSTS`

Host names that are no longer the public origin: a request whose Host is listed gets `308` to the same path and query on the
public origin, before anything else is considered. Refused at start: without `QED_PUBLIC_ORIGIN`, the public origin's own host, or a
value that is not a host name. A listed host that is also in `QED_EXTRA_HOSTS` keeps answering `/api/live`, `/api/ready` and
`/api/health`; everything else on it is redirected (`server/redirect-hosts.test.ts`). The runbook is
`docs/handoff/r17/tech-switch.md` (14 Dec 2026). Change `QED_PUBLIC_ORIGIN`,
`QED_REDIRECT_HOSTS` and `QED_PREVIOUS_RP_IDS` in one change with deploys skipped, then redeploy once: changed one at a time
with deploys on, a state in between can be refused at start (`server/core.ts:789-811`), and the site is down until the next
change. `railway variable delete` has no `--skip-deploys`; `railway variable edit --skip-deploys` makes several changes as one.

### 27.5 Room to start, and retention for wallet-service archives and migration copies

A full disk can stop a start: the wallet service's archive (`wallet-service/ar-*`, sealed at every start when its files changed) and
the migration with its sealed copy (`migration-copies/mc-*`) are never skipped, because skipping either would remove a protection.
Before each, the supervisor runs `scripts/start-room.ts`: it measures free space on every folder the step writes to: for the wallet
archive the size of the wallet files plus 64 MB, for a pending migration twice the database's live pages (the snapshot and the sealed
copy) plus 64 MB. Short, and retention on: it prunes (backups by section 17.2, archives and copies by the rules below) and measures
again. Still short: the start stops, as before, but the log line and the exit reason NAME the disk, its free space and what is
needed. **Only a measured shortage stops the start, and it is recognised by BOTH the helper's dedicated exit code 75 (`ROOM_SHORT_EXIT_CODE`; Node's own exit 1 on an uncaught error or a failed import can never mean it) AND the helper's own `no room` line on its output.** A helper that crashes, is missing, exits 1 for any other reason, is killed, cannot be spawned, exits 2 or does not
answer in 60 seconds only logs a warning naming the cause; the archive or the migration then goes on and refuses by itself if space
truly lacks. The migration check runs only when the database is not at this build's schema.

Retention for these two kinds is a rule of its own, separate from backups, run only when retention is on (after each scheduled backup,
and before a start that is short of room). Both kinds hold what cannot be made again, so it removes only what exists elsewhere that stays:

- **Base:** keep the newest three of the kind and every one younger than 14 days; older ones are candidates.
- **Wallet-service archives (`ar-*`)** hold the sealed master and co-signer keys, and none is sent off-host unless you configured it.
  What is compared: the digests recorded in each archive's manifest for the master key, the co-signer key and the keyring, entry by
  entry. A candidate is removed only if a NEWER archive that stays records identical digests for all of them AND that covering
  archive's sealed files first pass the archive's own verification (`verifyArchive`: its record and every sealed entry against its
  digest); if that fails or cannot run, the older archive stays. An archive whose keys exist in no other kept archive, whose manifest
  cannot be read, or which has no key entries, is kept for ever, on the schedule and on the no-room path.
- **Migration copies (`mc-*`)** are never sent off-host. The newest copy made from each schema version is kept for ever (a copy is the
  only way back across that step); older copies of the same version may go after 14 days. A copy whose manifest cannot be read stays.
- **A clock that disagrees refuses:** if the newest stamp of a kind (backups, archives, copies, the store's backups) is later than the
  clock by more than 5 minutes, nothing of that kind is pruned and the log says why (`retention refused`).

**Exactly what the first prune after a deploy may delete among `ar-*` and `mc-*`:** archives older than 14 days and beyond the newest
three, whose recorded key digests are identical in a newer archive that stays and verifies; and migration copies older than 14 days, beyond the newest
three, that are not the newest of their schema version. Nothing whose keys exist nowhere else.

Retention for these two is a rule of its own, separate from backups: **keep the newest three of each, and every one younger than 14
days; older ones are removed, and only when retention is on** (`server/space-retention.ts`, run after each scheduled backup with
the backups' prune, and before a start that is short of room). Nothing else in either folder is touched.

## 28. The money mode (R17 mode lane, 10 Dec 2026, `claude/r17-mode`; ADR-1 in `docs/handoff/r17/ADR-1-money-mode.md`)

`QED_MONEY_MODE` is `paper` (absent means paper: the installation behaves as before), `sandbox` or `live`. `loadConfig` is the only reader; the API and the
engine declare the mode they were given with their deployment context (a record), and the second to start refuses a mismatch with a live process. A wrong
value stops the start.

**A store has one mode for life.** One row, `money_mode`, in the database's key-value table (`meta`, where `schema_version` lives), written once by the first
start (the API, the engine, `migrate` and the operator commands all go through `bindStoreMode`): a fresh database takes the mode of the configuration that first starts it. "Fresh" is checked, not trusted:
every table must be empty except `meta`, `assets`, `instruments` and `terms` (the version row, the start records, and the reference data seeded from code), and a new
table is "must be empty" by default, so a database that holds even one person from paper can never become sandbox or live; a database that is not empty and has no row is a paper database, so a `sandbox` or `live` start refuses it, naming
both; a database with the row is started only by the configuration that equals it. Nothing updates or deletes the row. **The row is not signed until
stage 2**: someone who can write the database file can still change it. So a full stop and a restart in another mode is refused.

| | `paper` | `sandbox` | `live` |
|---|---|---|---|
| Local installation | yes | yes | refused |
| Public origin | yes | yes | required, host ends in `.tech` |
| `QED_PRESENTATION=1` | yes | refused | refused |
| `QED_TEST_STACK=1`, the scripted model, the outbox, the test files and stand-ins, a raised request limit or cost budget | local only | local only | refused |
| A wait weakened by a setting (`QED_PROTECTION_DELAY_SEC`, `QED_RECOVERY_DELAY_SEC`, `QED_COOL_OFF_SEC`, `QED_DELETION_DELAY_SEC`, `QED_NEW_PAYEE_HOLD_SEC`: shorter than production; `QED_QUOTE_TTL_SEC`: any value but 60) | local only | local only | refused whatever the value |
| Opening balances typed, money in by hand, salary, interest, instalments, a paper escrow's pay, a paper refund | as before | refused (409 or 400, sentence); zero opening, zero income | refused |

"Local" is the deployment rule of `server/deployment.ts`: no public origin, no proxy hop, a loopback bind. An empty or space-padded `QED_HOST` stops the start.
Each refusal names its setting, and one start names all of them. The lists live in `server/mode.ts` (`TEST_ONLY_SETTINGS`) and
`server/ordinary-settings.ts`; a scan fails when a setting the code reads is in neither. The production waits are in `server/production-waits.ts`.

**One exception, for tests only.** In paper and sandbox a public context may carry test-only settings when the server binds loopback, the public origin's
last label is `test`, `localhost`, `invalid` or `example` (RFC 2606, RFC 6761: names that cannot exist on the internet), and every other host named
(`QED_RP_ID`, `QED_EXTRA_HOSTS`, `QED_REDIRECT_HOSTS`, `QED_LINK_ORIGIN`) is loopback or such a name. A proxy hop with no public origin never qualifies, and
`live` has no exception. The live public site sets none of the refused settings.

Every site that posts to the ledger is classified by counterparty in `server/mode.ts` (`LEDGER_SITES`): `own` (every leg is the household's own account:
a set-aside released, a move between the wallet's own places), `outside-paper` (any leg outside the household, whichever way the value flows: a venue, a desk,
an issuer, a payee, a faucet, the house, another household), `partner` (backed by a partner movement: none yet). **In a sandbox or live store the ledger itself
(`server/ledger.ts`) accepts only an `own` kind whose legs really are the household's own accounts**; every other posting is refused with a typed error (409 at
a route; a tick skips and records one kept audit line, and raises no error). **An area with no adapter is closed in sandbox: nothing moves in sandbox until an
adapter backs it.** The routes keep their own worded 409s; the ledger is the backstop and never the first line. **`own` is a closed list**: the bank account and its earmarks (a
set-aside or goal account); a fixed deposit, a card, a loan, a position and any chain account are held at, or owed to, an outside party and are not own. **Refusal
is at the door, before any side effect**: `DOORS` in `server/mode.ts` is the one table of every route and engine step that leads to an outside posting. In a
sandbox or live store api.ts refuses those routes before their handlers run (409, `no_partner_backing`, plain words), the action engine refuses at submission and
again in its policy step, a venue takes no order, and an engine step that would post skips with one kept audit line, one action or one step at a time (a
refused chain movement is recorded once and the chain-books cursor moves on). **Every changing route is classified** (`server/mode.ts`): behind a door (every changing route under `/api/vault`, `/api/earn/chain`, `/api/bounties`,
`/api/clearing`, `/api/revocations` and `/api/chain-books` is closed by default, with no exception, because each makes the wallet service act; vault setup mints an opening
grant of test tokens), on the named list of routes that move no money and make no rail, venue or partner act (each with its reason), or a sign-in, session, passkey, profile
or settings route. A test walks the route table and fails on an unclassified route, and the dispatcher refuses one in sandbox and live (default deny). In paper
nothing changes. `meta` may hold only the schema, deployment and mode keys in a fresh store. The mode is never optional: an engine or an API given no
mode refuses to start.

`QED_MONEY_MODE=live` stops the API and the engine at start (`main.ts`, and `startApi` and the `Engine` themselves) with the list of every requirement not met
(`server/live-preflight.ts`, extending the real-money gate in `server/legal.ts`); `npm run live:check` prints the same list in any mode and exits 1 in `live`
while anything is missing, 2 when the configuration is refused. Every recorded requirement is missing in this build: the reader counts no signature and says
"no operator key is enrolled in this build". **Amendment A5's preflight-only mode (operators enrol, sign in and sign permits) arrives in stage 2 (below); in stage 1 a live
start exits 2.** The supervisor (`scripts/deploy/supervise.ts`) and the wallet service (`chain/rail`) do not read the mode yet.

### Stage 2 (11 Dec 2026): the egress door, credentials, records, every process, the page's policy, preflight-only, stamps

- **Egress door** (`server/egress.ts`): every outbound call of the server passes through it; a destination not on the mode's list is refused before a byte is sent (a typed 403 and a kept audit line). It follows redirects itself, hop by hop, checking each against the mode's list, and drops credentials when the origin changes. `*.localhost` counts as loopback only after it resolves to loopback. A scan (`server/egress-scan.r17-mode.scan.test.ts`) fails on any raw network form not at a named call site (`server/egress-exceptions.ts`). On a host with no outbound filtering (Railway) no claim is made beyond the process.
- **Credentials** (`server/environment-proof.ts`): a money credential must be proved to belong to the mode's environment, in A1's order; none is printed.
- **Records**: a new ledger entry carries `meta.moneyMode` and a new receipt carries `moneyMode` inside its hash. The entry's field is **recorded, not protected**: it is under no hash until stamps and checkpoints anchor it. The receipt's is covered by the receipt chain.
- **Every process agrees**: the wallet service and the supervisor read the mode through `processMode`, refuse their own test switches as the API does (only where a setting moves away from its documented production value, so the documented production settings still start the paper preview), and bind their stores. **The wallet service refuses `live` outright** until a mainnet adapter exists. Its registry, key files, per-workspace stores and chain state each carry the mode (`keys.mode`, `workspaces.mode`, `chain.mode` beside the material, and a row in `rail.db`); material with no binding is paper's.
- **Page policy**: `connect-src` comes from the same destinations table.
- **Preflight-only** (A5): a live API with missing requirements starts no timer, no simulator and no model catalogue, serves no money route, and denies by default everything outside the probes, the session, `/api/operators`, sign-in and the interface's static files (GET and HEAD). The operators' list and enrolment are open in every mode but only to the PERSON IDS in `QED_OPERATORS` (empty by default; a handle is never accepted), need a fresh passkey, and count nobody until an identity check; the two permit routes are live only ("Permits exist only in a live installation"); a permit signature is a passkey assertion, by the passkey recorded at enrolment, whose challenge is the permit's hash, kept with the permit; the report is for enrolled operators only.
- **Stamps** (`server/stamp.ts`): one signing interface, no suite installed; the stamp key signs stamps only.

**Notes for the next stage:** (1) the wallet service's live refusal compares the mode with the string `live` in `chain/rail/mode-guard.ts`, outside `server/mode.ts` (the scan of mode comparisons does not read that line because it asks `=== "live"` with double quotes); (2) the wallet's production delay numbers in `server/mode.ts` (72 hours, 60 and 300 seconds, 2 confirmations, the faucet amounts) are a second copy of the defaults in `chain/rail/config.ts`; (3) the `*.localhost` lookup result is cached by the door while the connection resolves the name again, so a name that changes its answer between the two is not caught. Operators: the list `QED_OPERATORS` names the person ids of accounts, which the owner records after the account exists; the permit signature is bound to the passkey recorded at enrolment and the assertion is kept with the permit (`verifyStoredPermit` re-checks it from the stored bytes).

