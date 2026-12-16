/**
 * The named exceptions to the egress door (R17, ADR-1 decision 5): every file of server/, scripts/, chain/ and shared/ that holds a raw network call or a child
 * process OUTSIDE server/egress.ts, with its reason. server/egress-scan.r17-mode.scan.test.ts fails on a raw form in any file not listed here, so a new call cannot
 * be added unseen: it goes through the door, or it is listed here with a reason someone can read.
 */
export const LOCAL_TOOL = 'starts a local program that makes no network call (git, which, node, a build step)'
export const LOCAL_DRIVER = 'a developer, gate or rehearsal script: it contacts only the local stack it starts (127.0.0.1) and local children; it is not a process of an installation'
export const ADAPTER_TRANSPORT = 'the adapters framework\'s one transport (server/adapters/outbound.ts): it checks every destination against the adapter\'s own origin set for its flavour BEFORE connecting, refuses a credential in the address, follows a read redirect only to a declared origin, and is built only by the worker (the import boundary, A7); the money-mode table does not yet name the adapters (no adapter writes an outbox row today), so the door replaces the default `fetch` here when one does'
export const ADAPTER_TEST_TOOL = 'test support: the module-graph probe imports the files a test names, so that a test can see what they reach; it makes no call and is imported by no server code'
export const WALLET_LOOPBACK = 'the wallet service and its test helpers: loopback only (its own chain socket, its Anvil, its co-signer); the service reads the money mode and enforces its own switches in stage 2 item 4'

export interface EgressSite { file: string; form: string; text: string; reason: string }
export const EGRESS_SITES: EgressSite[] = [
  { file: "scripts/engine-cost.ts", form: "dynamic-import:computed", text: "import('../server/engine-sweeps.ts' as string)", reason: LOCAL_DRIVER }, // ENGINE lane (11 Dec): the cost probe and the load stream reader, 127.0.0.1 only
  { file: "scripts/engine-cost.ts", form: "child:spawn", text: "spawn(process.execPath, [new URL(import.meta.url).pathname, '--probe', '--db', dbPath, '--every', '5", reason: LOCAL_DRIVER }, // ENGINE lane (11 Dec): the cost probe and the load stream reader, 127.0.0.1 only
  { file: "scripts/engine-load/streams.ts", form: "fetch", text: "fetch(`${base}/api/events`, { headers: { Cookie: `qed_session=${token}`, Accept: 'text/event-stream'", reason: LOCAL_DRIVER }, // ENGINE lane (11 Dec): the cost probe and the load stream reader, 127.0.0.1 only
  { file: "server/adapters/outbound.ts", form: "alias:fetch", text: "fetch", reason: ADAPTER_TRANSPORT },
  { file: "server/adapters/graph-entry.mjs", form: "dynamic-import:computed", text: "import(new URL(f, `file://${process.cwd()}/`).href)", reason: ADAPTER_TEST_TOOL },
  { file: "server/db-test-proxy.ts", form: "net:connect", text: "connect({ host, port })", reason: 'a test-only TCP proxy between the test\'s Postgres bridge and a real database server it is given (host and port of that test database); it is a worker of a test, not a process of an installation' },
  { file: "server/ai.ts", form: "child:spawnSync", text: "spawnSync('which', ['claude'], { encoding: 'utf8' })", reason: LOCAL_TOOL },
  { file: "server/readiness.ts", form: "child:execFileSync", text: "execFileSync('git', args, { cwd: APP, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ig", reason: LOCAL_TOOL },
  { file: "server/start-room.ts", form: "child:spawn", text: "spawn(file, args, { cwd: o.cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })", reason: LOCAL_TOOL }, // ADR-6 round 3: the helper's env without the key descriptor's name (R17 lead, at merge)
  { file: "server/custody/pkcs11.ts", form: "child:spawn", text: "spawn(process.execPath, ['--disable-warning=ExperimentalWarning', HELPER], { env, stdio: ['pipe', 'p", reason: LOCAL_TOOL }, // R17 CUSTODY: the PKCS #11 helper (this app's own node script), PIN on stdin only, no network
  { file: "server/custody/test-support.ts", form: "child:spawnSync", text: "spawnSync('softhsm2-util', ['--version'])", reason: LOCAL_TOOL }, // R17 CUSTODY: tests only, the local SoftHSM tool
  { file: "server/custody/test-support.ts", form: "child:spawnSync", text: "spawnSync('softhsm2-util', ['--init-token', '--free', '--label', label, '--so-pin', t.soPin, '--pin'", reason: LOCAL_TOOL }, // R17 CUSTODY: tests only, makes a scratch token
  { file: "server/kek-pipe.ts", form: "child:nodeSpawn", text: "nodeSpawn(file, args, { ...opts, shell: false, env: plan.env, stdio: plan.stdio })", reason: LOCAL_TOOL }, // ADR-6: the supervisor's own children with the key pipe, never a shell (R17 lead, at merge)
  { file: "scripts/kek-switch.ts", form: "child:spawnSync", text: "spawnSync(process.execPath, [join(APP, 'scripts', 'backup.ts'), 'drill'], { encoding: 'utf8', env, t", reason: LOCAL_DRIVER }, // ADR-6: the key switch drills QED's own backup script (R17 lead, at merge)
  { file: "scripts/kek-switch.ts", form: "child:spawnSync", text: "spawnSync(process.execPath, [join(APP, 'scripts', 'backup.ts'), 'revoke', '--purpose', purpose, '--v", reason: LOCAL_DRIVER }, // ADR-6: the key switch revokes through QED's own backup script (R17 lead, at merge)
  { file: "scripts/dr-drill.ts", form: "child:spawnSync", text: "spawnSync(process.execPath, [BACKUP_CLI, 'restore', '--manifest', b.manifestPath, '--target', restor", reason: LOCAL_DRIVER }, // R17 platform: the drill restores a scratch backup with QED's own script
  { file: "scripts/dr-drill.ts", form: "child:spawnSync", text: "spawnSync(process.execPath, [MAIN, 'verify'], { encoding: 'utf8', env: { ...env, QED_DB: restored } ", reason: LOCAL_DRIVER }, // R17 platform: and verifies the restored scratch database
  { file: "scripts/load/streams.ts", form: "fetch", text: "fetch(`${base}/api/events`, { headers: { Cookie: `qed_session=${token}`, Accept: 'text/event-stream'", reason: LOCAL_DRIVER }, // R17 platform: the load's event streams, to the stack's own loopback base (the scripts refuse any other address)
  { file: "scripts/metrics-check.ts", form: "fetch", text: "fetch(url, { headers: tok ? { Authorization: `Bearer ${tok}` } : {}, signal: AbortSignal.timeout(10_", reason: LOCAL_DRIVER }, // R17 platform: reads /api/metrics of a stack on loopback
  { file: "scripts/a11y.ts", form: "fetch", text: "fetch(u)", reason: LOCAL_DRIVER },
  { file: "scripts/a11y.ts", form: "fetch", text: "fetch('/api/vault/jobs?limit=30')", reason: LOCAL_DRIVER },
  { file: "scripts/adversarial-ask.ts", form: "child:spawnSync", text: "spawnSync('git', a, { cwd: APP, encoding: 'utf8' })", reason: LOCAL_DRIVER },
  { file: "scripts/adversarial-ask.ts", form: "child:spawnSync", text: "spawnSync('grep', ['-rln', '-e', 'dangerouslySetInnerHTML', '-e', '\\\\.innerHTML', join(APP, 'src')],", reason: LOCAL_DRIVER },
  { file: "scripts/adversarial-ask.ts", form: "fetch", text: "fetch(API + path, { method, signal: AbortSignal.timeout(240_000), headers: { ...(cookie ", reason: LOCAL_DRIVER },
  { file: "scripts/adversarial-ask.ts", form: "fetch", text: "fetch(`http://127.0.0.1:${p}/`, { signal: AbortSignal.timeout(800) })", reason: LOCAL_DRIVER },
  { file: "scripts/adversarial-ask.ts", form: "child:spawnSync", text: "spawnSync(process.execPath, [join(APP, 'server', 'main.ts'), 'verify'], { cwd: APP, env: { ...proces", reason: LOCAL_DRIVER },
  { file: "scripts/adversarial-ask.ts", form: "fetch", text: "fetch(`http://127.0.0.1:${PORT + 1}/health`)", reason: LOCAL_DRIVER },
  { file: "scripts/adversarial-ask.ts", form: "child:spawnSync", text: "spawnSync('npx', ['vitest', 'run', 'server/adversarial.test.ts', '--reporter=json', `--outputFile=${", reason: LOCAL_DRIVER },
  { file: "scripts/ask-careful-measure.ts", form: "dynamic-import:computed", text: "import(process.argv[2] ?? '../server/ask-claims.ts')", reason: LOCAL_DRIVER },
  { file: "scripts/away.ts", form: "child:spawn", text: "spawn(process.execPath, [join(app, 'server', 'main.ts'), cmd], { cwd: app, env, stdio: ['ignore', 'p", reason: LOCAL_DRIVER },
  { file: "scripts/away.ts", form: "fetch", text: "fetch(`${base}/api/health`)", reason: LOCAL_DRIVER },
  { file: "scripts/away.ts", form: "fetch", text: "fetch('/api/system')", reason: LOCAL_DRIVER },
  { file: "scripts/backup-offsite.ts", form: "child:spawnSync", text: "spawnSync(process.execPath, [join(APP, 'scripts', 'backup.ts'), 'drill', '--manifest', manifest], { ", reason: LOCAL_TOOL },
  { file: "scripts/backup.ts", form: "child:spawnSync", text: "spawnSync(process.execPath, [join(APP_ROOT, 'server', 'main.ts'), 'verify'], { encoding: 'utf8', env", reason: LOCAL_TOOL },
  { file: "scripts/blocked-ports-check.ts", form: "new WebSocket", text: "new WebSocket(`ws://${host}:${port}`)", reason: LOCAL_DRIVER },
  { file: "scripts/blocked-ports-check.ts", form: "fetch", text: "fetch(`http://${host}:${port}/`, { method: 'POST', mode: 'no-cors', body: 'x' })", reason: LOCAL_DRIVER },
  { file: "scripts/coverage-differential.ts", form: "child:spawnSync", text: "spawnSync('git', ['-C', REPO, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding", reason: LOCAL_DRIVER },
  { file: "scripts/coverage-differential.ts", form: "child:spawnSync", text: "spawnSync('uv', ['run', '--directory', ENV, 'python', '-I', WIRE, ...args], { encoding: 'utf8', maxB", reason: LOCAL_DRIVER },
  { file: "scripts/demo-record.ts", form: "child:spawnSync", text: "spawnSync('git', a, { cwd: APP, encoding: 'utf8' })", reason: LOCAL_DRIVER },
  { file: "scripts/deploy/healthcheck.ts", form: "net:request", text: "request({ host: '127.0.0.1', port: t.port, path: t.path, method: 'GET', headers: t.host ? { host: t.", reason: "the container health check: one request to this container on loopback" },
  { file: "scripts/deploy/isolation-check.ts", form: "child:spawnSync", text: "spawnSync(how.file, [...how.args], { encoding: 'utf8', timeout: 20_000, env })", reason: LOCAL_DRIVER },
  { file: "scripts/deploy/isolation-check.ts", form: "child:spawnSync", text: "spawnSync(process.execPath, ['-e', PROBE_SCRIPT, json], { uid: how.uid, gid: how.gid, encoding: 'utf", reason: LOCAL_DRIVER },
  { file: "scripts/deploy/isolation-check.ts", form: "child:spawnSync", text: "spawnSync(process.execPath, ['-e', ` const fs = require('node:fs'); const out = []; for (con", reason: LOCAL_DRIVER },
  { file: "scripts/deploy/isolation-check.ts", form: "fetch", text: "fetch(`http://127.0.0.1:${port}/cosigner/self-test`, { headers: { authorization: `Bearer ${token}` }", reason: LOCAL_DRIVER },
  { file: "scripts/deploy/isolation-check.ts", form: "child:spawnSync", text: "spawnSync(process.execPath, ['-e', ` const net = require('node:net'); const [own, door, url] =", reason: LOCAL_DRIVER },
  { file: "scripts/deploy/isolation-check.ts", form: "child:spawnSync", text: "spawnSync(process.execPath, ['-e', `const s = require('node:net').connect(${Number(u.port)}, ${JSON.", reason: LOCAL_DRIVER },
  { file: "scripts/deploy/smoke.ts", form: "net:request", text: "request({ host: base.hostname, port: Number(base.port), method, path, headers, agent: false }, (res)", reason: LOCAL_DRIVER },
  { file: "scripts/deploy/supervise.ts", form: "fetch", text: "fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1500) })", reason: "the supervisor starts the API, the engine and the wallet service as children and probes them on loopback; it reads the money mode and passes it on in stage 2 item 4" },
  { file: "scripts/design-shots.ts", form: "fetch", text: "fetch(`${base}/api/conversations`, { headers: { cookie: fx.cookie } })", reason: LOCAL_DRIVER },
  { file: "scripts/design-shots.ts", form: "fetch", text: "fetch(`${base}/api/evidence/cases`, { headers: { cookie: fx.cookie } })", reason: LOCAL_DRIVER },
  { file: "scripts/dump-snapshot.ts", form: "fetch", text: "fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-", reason: LOCAL_DRIVER },
  { file: "scripts/dump-snapshot.ts", form: "fetch", text: "fetch(base + p, { headers: { cookie } })", reason: LOCAL_DRIVER },
  { file: "scripts/glass-contrast.ts", form: "fetch", text: "fetch('/api/session', { credentials: 'same-origin' })", reason: LOCAL_DRIVER },
  { file: "scripts/judge-journey.ts", form: "child:spawnSync", text: "spawnSync('git', a, { cwd: APP, encoding: 'utf8' })", reason: LOCAL_DRIVER },
  { file: "scripts/judge-journey.ts", form: "child:spawnSync", text: "spawnSync(process.execPath, [join(APP, 'scripts', 'verify-evidence.ts'), join(OUT, 'cases', `${Strin", reason: LOCAL_DRIVER },
  { file: "scripts/judge-journey.ts", form: "child:spawnSync", text: "spawnSync(process.execPath, [join('scripts', 'evidence-proposal.ts'), String(ids.program), relative(", reason: LOCAL_DRIVER },
  { file: "scripts/judge-live.ts", form: "child:spawnSync", text: "spawnSync('git', a, { cwd: APP, encoding: 'utf8' })", reason: LOCAL_DRIVER },
  { file: "scripts/lib/demo-kit.ts", form: "fetch", text: "fetch(base + path, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'con", reason: LOCAL_DRIVER },
  { file: "scripts/lib/migrate-first.ts", form: "child:spawnSync", text: "spawnSync(process.execPath, [join(app, 'server', 'main.ts'), 'migrate'], { cwd: app, env, encoding: ", reason: LOCAL_DRIVER }, // R17 G-START (O-26): migrate to completion before a script or the browser suite starts its own engine and API
  { file: "scripts/lib/journey-kit.ts", form: "fetch", text: "fetch(base + path, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'con", reason: LOCAL_DRIVER },
  { file: "scripts/migration-rehearsal.ts", form: "child:spawnSync", text: "spawnSync(process.execPath, [mainTs, 'verify'], { env, encoding: 'utf8', cwd: dirname(dirname(mainTs", reason: LOCAL_DRIVER },
  { file: "scripts/never-appear.ts", form: "child:execFileSync", text: "execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: root, m", reason: LOCAL_DRIVER },
  { file: "scripts/never-appear.ts", form: "child:execFileSync", text: "execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: import.meta.dirname })", reason: LOCAL_DRIVER },
  { file: "scripts/password-shots.ts", form: "fetch", text: "fetch(`${base}${path}`, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? {", reason: LOCAL_DRIVER },
  { file: "scripts/prod-rehearsal.ts", form: "child:spawnSync", text: "spawnSync(process.env.QED_OPENSSL ?? 'openssl', ['req', '-new', '-x509', '-key', keyFile, '-out', ce", reason: LOCAL_DRIVER },
  { file: "scripts/prod-rehearsal.ts", form: "child:spawn", text: "spawn(process.execPath, [join(APP, 'server', 'main.ts'), cmd], { cwd: APP, env, stdio: ['ignore', 'p", reason: LOCAL_DRIVER },
  { file: "scripts/prod-rehearsal.ts", form: "net:httpsRequest", text: "httpsRequest({ host: '127.0.0.1', port: PORT, servername: HOSTNAME, ca: cert, method, path, he", reason: LOCAL_DRIVER },
  { file: "scripts/prod-rehearsal.ts", form: "new Agent", text: "new Agent({ keepAlive: false })", reason: LOCAL_DRIVER },
  { file: "scripts/prod-rehearsal.ts", form: "net:httpRequest", text: "httpRequest({ host: '127.0.0.1', port: PORT, path: '/api/health', headers: { host: HOST } }, (res) =", reason: LOCAL_DRIVER },
  { file: "scripts/prod-rehearsal.ts", form: "fetch", text: "fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', ...(csrf ? { 'x-qed-csr", reason: LOCAL_DRIVER },
  { file: "scripts/prod-rehearsal.ts", form: "fetch", text: "fetch('/api/household/defaults?currency=INR', { headers: { 'x-qed-client': 'web' } })", reason: LOCAL_DRIVER },
  { file: "scripts/prod-rehearsal.ts", form: "fetch", text: "fetch('/api/household', { method: 'POST', headers: { 'content-type': 'application/json', ...headers ", reason: LOCAL_DRIVER },
  { file: "scripts/prod-rehearsal.ts", form: "fetch", text: "fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', ...(csrf ? { 'x-qed-csr", reason: LOCAL_DRIVER },
  { file: "scripts/prod-rehearsal.ts", form: "fetch", text: "fetch('/api/session')", reason: LOCAL_DRIVER },
  { file: "scripts/prod-rehearsal.ts", form: "fetch", text: "fetch('/api/session')", reason: LOCAL_DRIVER },
  { file: "scripts/prod-rehearsal.ts", form: "child:spawnSync", text: "spawnSync(process.env.QED_OPENSSL ?? 'openssl', ['version'], { encoding: 'utf8' })", reason: LOCAL_DRIVER },
  { file: "scripts/r14-spend-save-fixture.ts", form: "fetch", text: "fetch(s.base + path, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'c", reason: LOCAL_DRIVER },
  { file: "scripts/r15-ux-b-fresh.ts", form: "fetch", text: "fetch(s.base + path, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'c", reason: LOCAL_DRIVER },
  { file: "scripts/r16-nav-walk.ts", form: "fetch", text: "fetch('/api/programs', { credentials: 'same-origin' })", reason: LOCAL_DRIVER },
  { file: "scripts/recovery.ts", form: "child:spawn", text: "spawn(process.execPath, [join(app, 'server', 'main.ts'), cmd], { cwd: app, env, stdio: ['ignore', 'p", reason: LOCAL_DRIVER },
  { file: "scripts/recovery.ts", form: "fetch", text: "fetch(base + path, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'con", reason: LOCAL_DRIVER },
  { file: "scripts/recovery.ts", form: "fetch", text: "fetch(`${base}/api/health`)", reason: LOCAL_DRIVER },
  { file: "scripts/restore-drill.ts", form: "child:spawnSync", text: "spawnSync(process.execPath, [BACKUP_CLI, 'restore', '--manifest', b2.manifestPath, '--target', liveB", reason: LOCAL_DRIVER },
  { file: "scripts/restore-drill.ts", form: "child:spawnSync", text: "spawnSync(process.execPath, [MAIN, 'verify'], { encoding: 'utf8', env: { ...env, QED_DB: liveB } })", reason: LOCAL_DRIVER },
  { file: "scripts/restore-drill.ts", form: "child:spawnSync", text: "spawnSync(process.execPath, [BACKUP_CLI, 'restore', '--manifest', b2.manifestPath, '--target', liveB", reason: LOCAL_DRIVER },
  { file: "scripts/restore-drill.ts", form: "child:spawnSync", text: "spawnSync(process.execPath, [BACKUP_CLI, 'restore', '--manifest', b2.manifestPath, '--target', t1, '", reason: LOCAL_DRIVER },
  { file: "scripts/security.ts", form: "child:spawn", text: "spawn(process.execPath, [join(app, 'server', 'main.ts'), cmd], { cwd: app, env, stdio: ['ignore', 'p", reason: LOCAL_DRIVER },
  { file: "scripts/security.ts", form: "net:request", text: "request({ host: '127.0.0.1', port, method, path, headers }, (res) => { const chunks: Buffer[] ", reason: LOCAL_DRIVER },
  { file: "scripts/security.ts", form: "net:request", text: "request({ host: '127.0.0.1', port, method: 'GET', path: '/api/events', headers: { Host: host, Cookie", reason: LOCAL_DRIVER },
  { file: "scripts/security.ts", form: "child:spawnSync", text: "spawnSync(process.execPath, [join(app, 'node_modules', 'vitest', 'vitest.mjs'), 'run', ...files, '-t", reason: LOCAL_DRIVER },
  { file: "scripts/security.ts", form: "child:spawn", text: "spawn(process.execPath, ['serve.ts'], { cwd: join(app, 'chain'), stdio: 'ignore', env: { ...inherite", reason: LOCAL_DRIVER },
  { file: "scripts/security.ts", form: "child:execFileSync", text: "execFileSync('lsof', ['-nP', '-a', '-p', String(chainPid), '-iTCP', '-sTCP:LISTEN', '-Fn'])", reason: LOCAL_DRIVER },
  { file: "scripts/security.ts", form: "fetch", text: "fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({", reason: LOCAL_DRIVER },
  { file: "scripts/security.ts", form: "new WebSocket", text: "new WebSocket(`ws://${host}:${p}`)", reason: LOCAL_DRIVER },
  { file: "scripts/security.ts", form: "fetch", text: "fetch('/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({", reason: LOCAL_DRIVER },
  { file: "scripts/seed-review.ts", form: "fetch", text: "fetch(base + path, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'con", reason: LOCAL_DRIVER },
  { file: "scripts/smoke.ts", form: "child:spawn", text: "spawn(process.execPath, [join(app, 'server', 'main.ts'), cmd], { cwd: app, env, stdio: ['ignore', 'p", reason: LOCAL_DRIVER },
  { file: "scripts/smoke.ts", form: "fetch", text: "fetch(base + path, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ", reason: LOCAL_DRIVER },
  { file: "scripts/smoke.ts", form: "fetch", text: "fetch(`${base}/api/health`)", reason: LOCAL_DRIVER },
  { file: "scripts/smoke.ts", form: "fetch", text: "fetch(`${base}/api/stop`, { method: 'POST', headers: { cookie, 'content-type': 'application/json', '", reason: LOCAL_DRIVER },
  { file: "scripts/smoke.ts", form: "net:request", text: "request({ host: '127.0.0.1', port, path: '/api/session', headers: { host: 'evil.example' } }, (rs) =", reason: LOCAL_DRIVER },
  { file: "scripts/smoke.ts", form: "fetch", text: "fetch(`${base}/api/approvals/${preview.approvalId}/confirm`, { method: 'POST', headers: { cookie, 'c", reason: LOCAL_DRIVER },
  { file: "scripts/smoke.ts", form: "fetch", text: "fetch(`${base}/api/actions`, { method: 'POST', headers: { cookie, 'content-type': 'application/json'", reason: LOCAL_DRIVER },
  { file: "scripts/unattended.ts", form: "net:connect", text: "connect({ host: '127.0.0.1', port })", reason: LOCAL_DRIVER },
  { file: "scripts/unattended.ts", form: "fetch", text: "fetch(`http://127.0.0.1:${cfg.apiPort}/api/health`, { headers: { Host: `127.0.0.1:${cfg.apiPort}` } ", reason: LOCAL_DRIVER },
  { file: "scripts/vault-journey.ts", form: "child:spawn", text: "spawn(process.execPath, ['serve.ts'], { cwd: join(app, 'chain'), env, stdio: 'ignore' })", reason: LOCAL_DRIVER },
  { file: "scripts/vault-journey.ts", form: "fetch", text: "fetch(`http://127.0.0.1:${ports.rail}/health`)", reason: LOCAL_DRIVER },
  { file: "scripts/vault-journey.ts", form: "child:spawn", text: "spawn(process.execPath, [join(app, 'server', 'main.ts'), cmd], { cwd: app, env, stdio: 'ignore' })", reason: LOCAL_DRIVER },
  { file: "scripts/vault-journey.ts", form: "fetch", text: "fetch(`${base}/api/health`)", reason: LOCAL_DRIVER },
  { file: "scripts/vault-journey.ts", form: "fetch", text: "fetch(base + path, { method, headers: { ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'con", reason: LOCAL_DRIVER },
  { file: "scripts/wallet-sealing.ts", form: "net:connect", text: "connect({ host: '127.0.0.1', port }, () => { s.destroy(); res(true) })", reason: LOCAL_DRIVER },
  { file: "chain/accounts/test-ts/helpers.ts", form: "child:spawn", text: "spawn( 'anvil', ['--host', '127.0.0.1', '--port', String(port), '--hardfork', opts.hardfork,", reason: WALLET_LOOPBACK },
  { file: "chain/accounts/test-ts/helpers.ts", form: "fetch", text: "fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON", reason: WALLET_LOOPBACK },
  { file: "chain/bounties/scripts/export-artifacts.mjs", form: "child:execFileSync", text: "execFileSync(\"forge\", [\"--version\"], { encoding: \"utf8\" })", reason: LOCAL_TOOL },
  { file: "chain/disputes/scripts/export-artifacts.mjs", form: "child:execFileSync", text: "execFileSync(\"forge\", [\"--version\"], { encoding: \"utf8\" })", reason: LOCAL_TOOL },
  { file: "chain/language/index.ts", form: "dynamic-import:computed", text: "import(new URL(rel, import.meta.url).href)", reason: "loads a file of this repository by its own path (the vendored release or a language file): no network" },
  { file: "chain/rail/anvil.ts", form: "child:execFileSync", text: "execFileSync(\"ps\", [\"-p\", String(pid), \"-o\", \"command=\"])", reason: WALLET_LOOPBACK },
  { file: "chain/rail/anvil.ts", form: "child:execFileSync", text: "execFileSync(this.bin, [\"--version\"])", reason: WALLET_LOOPBACK },
  { file: "chain/rail/anvil.ts", form: "child:spawn", text: "spawn(cmd.file, cmd.args, { stdio: [\"ignore\", \"ignore\", \"pipe\"], env: { PATH: process.env.PATH", reason: WALLET_LOOPBACK },
  { file: "chain/rail/chain-socket.ts", form: "net:connect", text: "connect(this.path)", reason: WALLET_LOOPBACK },
  { file: "chain/rail/cosigner-client.ts", form: "child:spawn", text: "spawn(cmd.file, cmd.args, { cwd: CHAIN_DIR, // Exactly what it needs: no other varia", reason: WALLET_LOOPBACK },
  { file: "chain/rail/cosigner.ts", form: "package:viem.createPublicClient", text: "import { createPublicClient, getAddress, hashMessage, http, recoverMessageAddress, type Address, typ", reason: WALLET_LOOPBACK },
  { file: "chain/rail/cosigner.ts", form: "package:viem.http", text: "import { createPublicClient, getAddress, hashMessage, http, recoverMessageAddress, type Address, typ", reason: WALLET_LOOPBACK },
  { file: "chain/rail/economies.ts", form: "child:spawn", text: "spawn(cmd.file, cmd.args, { cwd: runDir, env, stdio: [\"ignore\", \"pipe\", \"pipe\"] })", reason: WALLET_LOOPBACK },
  { file: "chain/rail/economies.ts", form: "child:execFileSync", text: "execFileSync(\"ps\", [\"-p\", String(pid), \"-o\", \"command=\"])", reason: WALLET_LOOPBACK },
  { file: "chain/rail/host.ts", form: "dynamic-import:computed", text: "import(assembler)", reason: WALLET_LOOPBACK },
  { file: "chain/rail/host.ts", form: "child:execFileSync", text: "execFileSync(\"ps\", [\"-p\", String(pid), \"-o\", \"command=\"])", reason: WALLET_LOOPBACK },
  { file: "chain/rail/vendored.ts", form: "dynamic-import:computed", text: "import(pathToFileURL(join(root, rel)).href)", reason: "loads a file of this repository by its own path (the vendored release or a language file): no network" },
  { file: "chain/scripts/parity-gate.mjs", form: "child:execFileSync", text: "execFileSync(NODE, [\"--version\"])", reason: WALLET_LOOPBACK },
  { file: "chain/scripts/parity-gate.mjs", form: "child:spawn", text: "spawn(cmd, argv, { cwd: treeDir, env, stdio: [\"ignore\", \"pipe\", \"pipe\"] })", reason: WALLET_LOOPBACK },
  { file: "chain/scripts/parity-gate.mjs", form: "child:execFileSync", text: "execFileSync(\"lsof\", [\"-nP\", `-iTCP:${port}`, \"-sTCP:LISTEN\", \"-t\"])", reason: WALLET_LOOPBACK },
  { file: "chain/scripts/parity-gate.mjs", form: "child:execFileSync", text: "execFileSync(\"ps\", [\"-p\", pid, \"-o\", \"comm=\"])", reason: WALLET_LOOPBACK },
  { file: "chain/scripts/parity-gate.mjs", form: "child:execFileSync", text: "execFileSync(\"forge\", [\"--version\"], { env })", reason: WALLET_LOOPBACK },
  { file: "chain/scripts/parity-gate.mjs", form: "child:execFileSync", text: "execFileSync(\"anvil\", [\"--version\"], { env })", reason: WALLET_LOOPBACK },
  { file: "server/risk/cert-in.ts", form: "net:createSocket", text: "createSocket('udp4')", reason: "the CERT-In clock check: ONE 48-byte SNTP query (RFC 4330) to a time server the owner names in QED_NTP_SERVERS, made only by an operator's compliance check, never in a household's request; it carries no household data and the check takes an injectable probe, which every test uses" },
]
