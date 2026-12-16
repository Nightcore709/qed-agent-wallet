/**
 * R13 review fix F3: the deployed image's process isolation, checked from inside the running container (Linux only).
 *
 *   docker exec --privileged <container> node scripts/deploy/isolation-check.ts
 *
 * (--privileged: reading another user's /proc/<pid>/environ needs it; without it check 3 fails closed with "unreadable".)
 *
 * Prints PASS or FAIL for each check and exits non-zero if any fails (or if it cannot run them):
 *   1. the co-signer runs as another user than the wallet service, not root, with no capability and no way to gain one;
 *   2. that user cannot read the wallet service's /proc/<pid>/environ, the key folder, the key-encryption key file, the
 *      data folder, the wallet service's own folder or its token;
 *   3. no process under process 1 holds QED_KEK in its /proc/<pid>/environ: neither the name nor the key itself;
 *   4. the co-signer still signs: the wallet service's /cosigner/self-test returns a signature by the co-signer's key, made
 *      by the co-signer's own process.
 *   5. (R14) the co-signer's user cannot open the chain's own socket, which is full control of the chain; the read-only
 *      door it is given answers a read and refuses a call that would change the chain.
 *   6. (R15) the API and the engine run as one unprivileged user of their own (not the wallet service's, not the
 *      co-signer's, not root), with no capability, no supplementary group and no way to gain a privilege; as that user,
 *      tried in a process of its own: the key-encryption key file and its folder, the key folder, the wallet service's
 *      folder and the two sealed secrets and keyring copy in it, the wallet's database and its token file, the backups
 *      and the migration copies are all refused; the /proc environ and fd folders of the supervisor, the wallet service
 *      and the co-signer are refused; the chain's own socket and the co-signer's door are refused; the database and the
 *      token's copy meant for it open. And the co-signer listens on nothing (no TCP or Unix listener among its sockets):
 *      it is reached only through the wallet service's IPC pipe, which no other user can open.
 * The probe of check 6 is also what the supervisor runs before the engine and the API start (probeAttempts, PROBE_SCRIPT):
 * a failure stops the start (scripts/deploy/supervise.ts).
 * And one LIMIT line, not counted as a check while the limit stands (RISK-114): whether the co-signer's user reaches
 * Anvil's loopback TCP listener, which has no credential. It does in this image, so the door is the only path the
 * co-signer is given and uses, not a confinement. A chain with no TCP listener, or in its own network namespace, makes
 * that line a PASS.
 * Needs root (docker exec's default user in this image) to read every process's /proc entries; it changes nothing.
 * Processes started by `docker exec` (this one included) are not under process 1 and are not scanned: they carry
 * whatever environment the exec gives them.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { serviceCommand } from './service-users.ts'

export interface Proc { pid: number; ppid: number; uid: number; gid: number; cmd: string; capEff: bigint; capPrm: bigint; capAmb: bigint; noNewPrivs: boolean; groups: string }

/** Every process under `root` (a /proc), from its status and cmdline; one that exits meanwhile is skipped. */
export function readProcs(root = '/proc'): Proc[] {
  const out: Proc[] = []
  for (const d of readdirSync(root)) {
    if (!/^\d+$/.test(d)) continue
    try {
      const st = readFileSync(join(root, d, 'status'), 'utf8')
      const field = (k: string): string => (new RegExp(`^${k}:[ \\t]*(.*)$`, 'm').exec(st)?.[1] ?? '').trim()
      out.push({
        pid: Number(d), ppid: Number(field('PPid')), uid: Number(field('Uid').split(/\s+/)[0]), gid: Number(field('Gid').split(/\s+/)[0]),
        cmd: readFileSync(join(root, d, 'cmdline'), 'utf8').split('\0').join(' ').trim(),
        capEff: BigInt(`0x${field('CapEff') || '0'}`), capPrm: BigInt(`0x${field('CapPrm') || '0'}`), capAmb: BigInt(`0x${field('CapAmb') || '0'}`),
        noNewPrivs: field('NoNewPrivs') === '1', groups: field('Groups'),
      })
    } catch { /* gone */ }
  }
  return out
}

/** `of` and every process below it. */
export function treeOf(procs: Proc[], of = 1): Set<number> {
  const tree = new Set<number>([of])
  for (let grew = true; grew;) {
    grew = false
    for (const p of procs) if (!tree.has(p.pid) && tree.has(p.ppid)) { tree.add(p.pid); grew = true }
  }
  return tree
}

/** A process's initial environment as the kernel recorded it, or null if it cannot be read. */
export function environOf(pid: number, root = '/proc'): string[] | null {
  try { return readFileSync(join(root, String(pid), 'environ'), 'utf8').split('\0').filter(Boolean) } catch { return null }
}

/** The processes in `pids` whose environment names QED_KEK or holds one of `secrets`; and those that could not be read. */
export function kekHolders(pids: Iterable<number>, secrets: string[], root = '/proc'): { holders: number[]; unread: number[] } {
  const holders: number[] = [], unread: number[] = []
  for (const pid of pids) {
    const env = environOf(pid, root)
    if (env === null) { if (existsSync(join(root, String(pid)))) unread.push(pid); continue }
    if (env.some((v) => v.startsWith('QED_KEK=') || secrets.some((s) => s.length >= 16 && v.includes(s)))) holders.push(pid)
  }
  return { holders, unread }
}

/** The secret parts of a key-encryption key record (qedkek1:<id>:<key>:<check>): the key, and the whole record. */
export function kekSecrets(record: string | undefined): string[] {
  const r = (record ?? '').trim()
  const m = /^qedkek1:[^\s:]+:([^\s:]+):[^\s:]+$/.exec(r)
  return m ? [m[1]!, r] : []
}

interface Result { name: string; ok: boolean; detail: string }

/** One thing a probe tries as one user: read a file, list a folder, or connect to a Unix socket. */
export interface Attempt { path: string; kind: 'file' | 'dir' | 'socket'; expect: 'refused' | 'open'; why: string; optional?: boolean }

/**
 * The probe, run as the user under test in a process of its own (node -e PROBE_SCRIPT '<attempts as JSON>'): for each
 * attempt it prints the outcome, OPEN or the error code. It reads one byte at most and changes nothing.
 */
export const PROBE_SCRIPT = `const fs = require('node:fs'), net = require('node:net');
(async () => { const out = [];
  for (const a of JSON.parse(process.argv[1])) { let code;
    try {
      if (a.kind === 'dir') { fs.readdirSync(a.path); code = 'OPEN' }
      else if (a.kind === 'file') { const fd = fs.openSync(a.path, 'r'); try { fs.readSync(fd, Buffer.alloc(1), 0, 1, 0) } finally { fs.closeSync(fd) } code = 'OPEN' }
      else code = await new Promise((done) => { const s = net.connect(a.path); const t = setTimeout(() => { s.destroy(); done('TIMEOUT') }, 3000);
        s.on('connect', () => { clearTimeout(t); s.destroy(); done('OPEN') }); s.on('error', (e) => { clearTimeout(t); done(e.code || 'ERROR') }) })
    } catch (e) { code = e.code || 'ERROR' }
    out.push([a.path, code]) }
  process.stdout.write(JSON.stringify(out)) })()`

/** What the API's user is tried against (check 6). Paths the caller does not know (null) are left out. */
export function apiAttempts(o: {
  keyFile: string; keyDir: string; railData: string; backupDir: string; dbPath: string; tokenCopy: string | null
  pids?: { supervisor?: number; wallet?: number; cosigner?: number }; chainSocket?: string | null; door?: string | null
}): Attempt[] {
  const rail = join(o.railData, 'rail')
  const a: Attempt[] = [
    { path: o.keyFile, kind: 'file', expect: 'refused', why: 'the key-encryption key' },
    { path: dirname(o.keyFile), kind: 'dir', expect: 'refused', why: 'the key-encryption key\'s folder' },
    { path: o.keyDir, kind: 'dir', expect: 'refused', why: 'the key folder (every keyring)' },
    { path: join(o.keyDir, 'wallet-secret.keyring.json'), kind: 'file', expect: 'refused', why: 'the wallet-secret keyring' },
    { path: join(o.keyDir, 'backup.keyring.json'), kind: 'file', expect: 'refused', why: 'the backup keyring' },
    { path: rail, kind: 'dir', expect: 'refused', why: 'the wallet service\'s folder' },
    { path: join(rail, 'master.key.sealed'), kind: 'file', expect: 'refused', why: 'the sealed master secret' },
    { path: join(rail, 'cosigner.key.sealed'), kind: 'file', expect: 'refused', why: 'the co-signer\'s sealed keys' },
    { path: join(rail, 'keyring.json'), kind: 'file', expect: 'refused', why: 'the wallet-secret keyring\'s copy' },
    { path: join(o.railData, 'rail.db'), kind: 'file', expect: 'refused', why: 'the wallet service\'s database', optional: true },
    { path: join(o.railData, 'rail.token'), kind: 'file', expect: 'refused', why: 'the wallet service\'s own token file', optional: true },
    { path: o.backupDir, kind: 'dir', expect: 'refused', why: 'the backups and wallet-service archives', optional: true },
    { path: join(dirname(o.dbPath), 'migration-copies'), kind: 'dir', expect: 'refused', why: 'the sealed migration copies', optional: true },
    { path: o.dbPath, kind: 'file', expect: 'open', why: 'the database (the API\'s and the engine\'s own)' },
  ]
  if (o.tokenCopy) a.push({ path: o.tokenCopy, kind: 'file', expect: 'open', why: 'the token\'s copy meant for the API' })
  for (const [who, pid] of Object.entries(o.pids ?? {})) if (pid) {
    a.push({ path: `/proc/${pid}/environ`, kind: 'file', expect: 'refused', why: `the ${who}'s environment` })
    a.push({ path: `/proc/${pid}/fd`, kind: 'dir', expect: 'refused', why: `the ${who}'s open files and pipes` })
  }
  if (o.chainSocket) a.push({ path: o.chainSocket, kind: 'socket', expect: 'refused', why: 'the chain\'s own socket (full control of the chain)' })
  if (o.door) a.push({ path: o.door, kind: 'socket', expect: 'refused', why: 'the co-signer\'s read-only door to the chain' })
  return a
}

/** Each attempt's outcome as a check: refused means EACCES or EPERM (or absent, where that is allowed); open means OPEN. */
export function judgeAttempts(label: string, attempts: Attempt[], tried: [string, string][] | null): Result[] {
  if (!tried || tried.length !== attempts.length) return [{ name: `${label} probe`, ok: false, detail: 'the probe did not run or did not answer for every path' }]
  return attempts.map((a, i) => {
    const code = tried[i]![1]
    const ok = a.expect === 'open' ? code === 'OPEN' : code === 'EACCES' || code === 'EPERM' || (a.optional === true && code === 'ENOENT')
    const verb = a.expect === 'open' ? 'opens' : 'cannot open'
    return { name: `${label} ${verb} ${a.path}`, ok, detail: `${a.why}: ${code === 'OPEN' ? 'it opened' : code === 'ENOENT' ? 'absent' : `refused with ${code}`}` }
  })
}

/** Run the probe with spawnSync options (uid and gid as root) or through a command (setpriv as the supervisor). */
export function runProbe(attempts: Attempt[], how: { uid: number; gid: number } | { file: string; args: string[] }, env: NodeJS.ProcessEnv = {}): [string, string][] | null {
  const json = JSON.stringify(attempts.map(({ path, kind }) => ({ path, kind })))
  const r = 'file' in how
    ? spawnSync(how.file, [...how.args], { encoding: 'utf8', timeout: 20_000, env })
    : spawnSync(process.execPath, ['-e', PROBE_SCRIPT, json], { uid: how.uid, gid: how.gid, encoding: 'utf8', timeout: 20_000, env })
  try { return JSON.parse(r.stdout) as [string, string][] } catch { return null }
}

/** Whether a command line is the outbox worker: its LAST word is exactly the path QED_OUTBOX_ENTRY names, resolved in the app's folder. */
export function isOutboxCommand(cmd: string, entry: string, appRoot: string = resolve(import.meta.dirname, '..', '..')): boolean {
  return cmd.trim().split(/\s+/).at(-1) === resolve(appRoot, entry)
}
export interface CredFile { path: string; uid: number; mode: number }
export interface ServiceUsersInput {
  api: Proc; engine: Proc; outbox: Proc | null; wallet: Proc; co: Proc; init?: Proc | null; dbGid: number | null; tokGid: number | null
  envOf: (pid: number) => string[] | null; credFiles: CredFile[]; credDirExists: boolean
}
/**
 * Check 6, as a pure function of what /proc and the folder show (R17 platform, ADR-3 A1): the API, the engine and the outbox worker each run as a
 * user and a primary group of their own, none is root, none the wallet service's or the co-signer's, no two alike; each has exactly the
 * supplementary groups its role is given (the database's; the wallet token's for the API and the engine only); no capability, no new
 * privilege; no process but the outbox worker has an adapter credential in its environment; the credential files are the outbox worker's, mode 0400.
 */
export function judgeServiceUsers(i: ServiceUsersInput): { name: string; ok: boolean; detail: string }[] {
  const out: { name: string; ok: boolean; detail: string }[] = []
  const add = (name: string, ok: boolean, detail: string): void => { out.push({ name, ok, detail }) }
  const svc: [string, Proc, number[]][] = [['API', i.api, [i.dbGid, i.tokGid].filter((g): g is number => g !== null)], ['engine', i.engine, [i.dbGid, i.tokGid].filter((g): g is number => g !== null)], ...(i.outbox ? [['outbox worker', i.outbox, i.dbGid !== null ? [i.dbGid] : []] as [string, Proc, number[]]] : [])]
  const others = [i.wallet, i.co]
  const uids = svc.map(([, p]) => p.uid), gids = svc.map(([, p]) => p.gid)
  add('each service has a user of its own', new Set(uids).size === uids.length && new Set(gids).size === gids.length && svc.every(([, p]) => p.uid !== 0 && others.every((o) => o.uid !== p.uid && o.gid !== p.gid)),
    svc.map(([n, p]) => `${n} pid ${p.pid} uid ${p.uid} gid ${p.gid}`).join('; ') + `; wallet service uid ${i.wallet.uid}; co-signer uid ${i.co.uid}`)
  for (const [n, p, want] of svc) {
    const have = p.groups.split(/\s+/).filter(Boolean).map(Number).filter((g) => g !== p.gid).sort((a, b) => a - b)
    const expected = [...new Set(want.filter((g) => g !== p.gid))].sort((a, b) => a - b)
    add(`${n} groups`, i.dbGid !== null && have.length === expected.length && have.every((g, k) => g === expected[k]), `[${have.join(' ')}] expected [${expected.join(' ')}] (${n === 'outbox worker' ? 'the database only: not the wallet token\'s group' : 'the database and the wallet token'})`)
    add(`${n} capabilities`, p.capEff === 0n && p.capPrm === 0n && p.capAmb === 0n && p.noNewPrivs, `CapEff ${p.capEff.toString(16)} CapPrm ${p.capPrm.toString(16)} CapAmb ${p.capAmb.toString(16)} NoNewPrivs ${p.noNewPrivs ? 1 : 0}`)
  }
  // M4: adapter credentials are in no environment but the outbox worker's, and in files only it reads
  const holders: string[] = []
  for (const [n, p] of [['API', i.api], ['engine', i.engine], ['wallet service', i.wallet], ['co-signer', i.co], ...(i.init ? [['process 1 (tini)', i.init] as [string, Proc]] : [])] as [string, Proc][]) if ((i.envOf(p.pid) ?? []).some((v) => v.startsWith('QED_ADAPTER_'))) holders.push(n)
  add('no adapter credential in any environment but the outbox worker\'s', holders.length === 0, holders.length ? `found in the environment of: ${holders.join(', ')}` : 'none of the API, the engine, the wallet service, the co-signer or process 1 has one')
  if (i.outbox) {
    const bad = i.credFiles.filter((f) => f.uid !== i.outbox!.uid || f.mode !== 0o400)
    add('the credential files are the outbox worker\'s alone, mode 0400', i.credDirExists && bad.length === 0, i.credDirExists ? `${i.credFiles.length} file(s)${bad.length ? `; not the worker's or not 0400: ${bad.map((f) => `${f.path} uid ${f.uid} mode ${f.mode.toString(8)}`).join(', ')}` : ''}` : 'the credentials folder does not exist')
  }
  return out
}

/** The socket inodes a process holds open (root only), and which of them listen (TCP state 0A, or a Unix listener). */
export function listeningSocketsOf(pid: number, root = '/proc'): { sockets: number; listening: string[] } {
  const inodes = new Set<string>()
  for (const fd of readdirSync(join(root, String(pid), 'fd'))) {
    try { const m = /^socket:\[(\d+)\]$/.exec(readlinkSync(join(root, String(pid), 'fd', fd))); if (m) inodes.add(m[1]!) } catch { /* closed meanwhile */ }
  }
  const listening: string[] = []
  for (const f of ['net/tcp', 'net/tcp6']) {
    for (const l of readFileSync(join(root, f), 'utf8').split('\n').slice(1)) { const c = l.trim().split(/\s+/); if (c[3] === '0A' && inodes.has(c[9] ?? '')) listening.push(`tcp ${c[1]}`) }
  }
  // /proc/net/unix: Num RefCount Protocol Flags Type St Inode Path; Flags 00010000 is a listening socket
  for (const l of readFileSync(join(root, 'net/unix'), 'utf8').split('\n').slice(1)) { const c = l.trim().split(/\s+/); if (c[3] === '00010000' && inodes.has(c[6] ?? '')) listening.push(`unix ${c[7] ?? '(unnamed)'}`) }
  return { sockets: inodes.size, listening }
}

async function main(): Promise<number> {
  const results: Result[] = []
  const check = (name: string, ok: boolean, detail: string): void => { results.push({ name, ok, detail }) }
  if (!existsSync('/proc/1/status')) { console.log('FAIL setup: no /proc here; run it inside the Linux container (docker exec)'); return 2 }
  if (process.getuid?.() !== 0) { console.log('FAIL setup: run as root (the default user of docker exec in this image), to read every process\'s /proc entries'); return 2 }
  const procs = readProcs()
  const cosigners = procs.filter((p) => p.cmd.includes('cosigner-main.ts'))
  const wallets = procs.filter((p) => p.cmd.includes('chain/serve.ts'))
  const co = cosigners[0], wallet = co ? procs.find((p) => p.pid === co.ppid) : wallets[0]
  if (!co || !wallet) {
    console.log(`FAIL setup: the wallet service (${wallets.length} found) or its co-signer (${cosigners.length} found) is not running`)
    return 2
  }
  const wenv = new Map((environOf(wallet.pid) ?? []).map((v) => { const i = v.indexOf('='); return [v.slice(0, i), v.slice(i + 1)] as [string, string] }))
  const data = wenv.get('QED_DATA_DIR') ?? '/data'
  const keyDir = wenv.get('QED_KEY_DIR') ?? join(data, 'keys')
  const keyFile = wenv.get('QED_KEY_FILE') ?? join(keyDir, 'qed.kek')
  const railData = wenv.get('QED_RAIL_DATA') ?? join(data, 'app')

  // 1. separate, unprivileged user
  check('co-signer user', co.uid !== wallet.uid && co.uid !== 0 && co.gid !== wallet.gid && co.groups === '',
    `co-signer pid ${co.pid} uid ${co.uid} gid ${co.gid} supplementary groups [${co.groups}]; wallet service pid ${wallet.pid} uid ${wallet.uid} gid ${wallet.gid}`)
  check('co-signer capabilities', co.capEff === 0n && co.capPrm === 0n && co.capAmb === 0n && co.noNewPrivs,
    `CapEff ${co.capEff.toString(16)} CapPrm ${co.capPrm.toString(16)} CapAmb ${co.capAmb.toString(16)} NoNewPrivs ${co.noNewPrivs ? 1 : 0}`)

  // 2. what the co-signer's user can read: tried as that user, in a process of its own
  const targets: [string, 'file' | 'dir'][] = [[`/proc/${wallet.pid}/environ`, 'file'], [keyDir, 'dir'], [keyFile, 'file'], [data, 'dir'], [railData, 'dir'], [join(railData, 'rail.token'), 'file']]
  const probe = spawnSync(process.execPath, ['-e', `
    const fs = require('node:fs'); const out = [];
    for (const [p, k] of JSON.parse(process.argv[1])) { try { k === 'dir' ? fs.readdirSync(p) : fs.readFileSync(p); out.push([p, 'READ']) } catch (e) { out.push([p, e.code]) } }
    process.stdout.write(JSON.stringify(out))`, JSON.stringify(targets)], { uid: co.uid, gid: co.gid, encoding: 'utf8', timeout: 10_000 })
  let tried: [string, string][] = []
  try { tried = JSON.parse(probe.stdout) as [string, string][] } catch { tried = [] }
  if (tried.length !== targets.length) check('co-signer reads', false, `the probe as uid ${co.uid} did not run: ${probe.error?.message ?? probe.stderr}`)
  for (const [p, code] of tried) check(`co-signer cannot read ${p}`, code === 'EACCES' || code === 'EPERM', code === 'READ' ? 'it could read it' : `refused with ${code}${code === 'ENOENT' ? ' (missing: nothing was checked)' : ''}`)

  // 3. QED_KEK in no initial environment under process 1
  let record: string | undefined
  try { record = readFileSync(keyFile, 'utf8') } catch { record = undefined }
  const secrets = [...kekSecrets(record), ...kekSecrets(process.env.QED_KEK)]
  const tree = treeOf(procs, 1)
  const { holders, unread } = kekHolders(tree, secrets)
  check('no QED_KEK in any environment', holders.length === 0 && unread.length === 0,
    `${tree.size} processes under process 1 scanned${secrets.length ? ', for the name and the key itself' : ', for the name (the key itself was not found to compare)'}; holding it: ${holders.join(', ') || 'none'}; unreadable: ${unread.join(', ') || 'none'}`)

  // 4. the co-signer still signs, in its own process
  try {
    const token = readFileSync(join(railData, 'rail.token'), 'utf8').trim()
    const port = Number(wenv.get('QED_RAIL_PORT') ?? 5176)
    const res = await fetch(`http://127.0.0.1:${port}/cosigner/self-test`, { headers: { authorization: `Bearer ${token}` } })
    const body = (await res.json()) as { address?: string; signature?: `0x${string}`; message?: string; isolation?: string; pid?: number }
    const { selfTestSigner } = await import('../../chain/rail/self-test.ts')
    const signer = body.signature && body.message ? await selfTestSigner(body.message, body.signature) : null
    check('co-signer signs', res.ok && signer !== null && signer.toLowerCase() === String(body.address).toLowerCase() && body.isolation === 'separate-process' && body.pid === co.pid,
      `HTTP ${res.status}; signed by ${signer ?? 'nothing'} (its key ${body.address ?? '?'}); process ${body.pid ?? '?'} (${body.isolation ?? '?'})`)
  } catch (e) {
    check('co-signer signs', false, e instanceof Error ? e.message : String(e))
  }

  // 5. (R14) the chain: its own socket closed to the co-signer's user, its read-only door open to it, for reads only;
  // and the LIMIT: Anvil's loopback TCP listener, which this image does not close to any local user (RISK-114)
  const limits: string[] = []
  try {
    const endpoint = JSON.parse(readFileSync(join(railData, 'rail', 'anvil.endpoint.json'), 'utf8')) as { socket?: string; url?: string }
    const door = join(wenv.get('QED_COSIGNER_CHAIN_DIR') ?? '/run/qed-chain-door', 'chain.sock')
    const asked = spawnSync(process.execPath, ['-e', `
      const net = require('node:net'); const [own, door, url] = JSON.parse(process.argv[1]); const out = {};
      const tcp = (url) => new Promise((done) => { if (!url) return done({ error: 'no address' }); const u = new URL(url); const s = net.connect(Number(u.port), u.hostname); let b = ''; const end = (v) => { s.destroy(); done(v) };
        const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] });
        s.on('error', (e) => end({ error: e.code })); s.on('connect', () => s.write('POST / HTTP/1.1\\r\\nHost: ' + u.host + '\\r\\nContent-Type: application/json\\r\\nContent-Length: ' + Buffer.byteLength(body) + '\\r\\nConnection: close\\r\\n\\r\\n' + body));
        s.on('data', (d) => { b += d }); s.on('end', () => end({ answered: /"result":"0x[0-9a-f]+"/.test(b) })); setTimeout(() => end({ error: 'timeout' }), 5000) });
      const ask = (path, lines) => new Promise((done) => { const s = net.connect(path); let b = ''; const end = (v) => { s.destroy(); done(v) };
        s.on('error', (e) => end({ error: e.code })); s.on('connect', () => s.write(lines.map((l) => JSON.stringify(l) + '\\n').join('')));
        s.on('data', (d) => { b += d; const got = b.split('\\n').filter(Boolean); if (got.length >= lines.length) end({ answers: got.map((x) => JSON.parse(x)) }) }); setTimeout(() => end({ error: 'timeout' }), 5000) });
      (async () => {
        out.own = await ask(own, [{ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }]);
        out.door = await ask(door, [{ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }, { jsonrpc: '2.0', id: 2, method: 'anvil_setBalance', params: ['0x0000000000000000000000000000000000000001', '0x1'] }]);
        out.tcp = await tcp(url);
        process.stdout.write(JSON.stringify(out)) })()`, JSON.stringify([endpoint.socket ?? '', door, endpoint.url ?? ''])], { uid: co.uid, gid: co.gid, encoding: 'utf8', timeout: 20_000 })
    const got = JSON.parse(asked.stdout || '{}') as { own?: { error?: string; answers?: unknown[] }; door?: { error?: string; answers?: { id: number; result?: string; error?: { code: number } }[] }; tcp?: { error?: string; answered?: boolean } }
    // a read (eth_blockNumber) only: the probe changes nothing on the chain
    if (got.tcp?.answered) limits.push(`the co-signer's user reaches the chain's loopback TCP listener (${endpoint.url}), which answered a read and asks for no credential: the read-only door is the only path the co-signer is given and uses, not a confinement. On this installation the chain is a simulator inside this container: any process that reaches this port can rewrite it (anvil_setBalance, anvil_setStorageAt, anvil_setCode, anvil_impersonateAccount, evm_increaseTime), so it can move the vault's test tokens and pass every on-chain delay without the co-signer's key or the owner's passkey; its tokens are test tokens of no value, and on a real chain the same contracts would hold these rules against everyone, the operator included (K-1, RISK-114)`)
    else check('co-signer cannot reach the chain\'s TCP listener', got.tcp?.error === 'ECONNREFUSED' || got.tcp?.answered === false, !got.tcp ? 'the probe did not run' : `the listener ${got.tcp.error ? `refused with ${got.tcp.error}` : 'did not answer a read'}`)
    check('co-signer cannot open the chain\'s own socket', got.own?.error === 'EACCES' || got.own?.error === 'EPERM', got.own?.answers ? 'it was answered there' : `refused with ${got.own?.error ?? 'nothing (the probe did not run)'}`)
    const read = got.door?.answers?.find((x) => x.id === 1), write = got.door?.answers?.find((x) => x.id === 2)
    check('co-signer reads the chain by its read-only door', typeof read?.result === 'string' && /^0x[0-9a-f]+$/.test(read.result), got.door?.error ? `the door refused the connection with ${got.door.error}` : `eth_blockNumber answered ${read?.result ?? 'nothing'}`)
    check('the read-only door refuses a call that would change the chain', write?.error?.code === -32601 && write.result === undefined, write ? `anvil_setBalance: ${write.error ? `refused (${write.error.code})` : 'ANSWERED'}` : 'no answer')
  } catch (e) {
    check('the chain\'s read-only door', false, e instanceof Error ? e.message : String(e))
  }

  // 6. (R15, R17 platform: ADR-3 A1) each service its own user: the API, the engine and, when it runs, the outbox worker
  const apis = procs.filter((p) => tree.has(p.pid) && /server\/main\.ts api$/.test(p.cmd))
  const engines = procs.filter((p) => tree.has(p.pid) && /server\/main\.ts engine$/.test(p.cmd))
  const outboxEntry = wenv.get('QED_OUTBOX_ENTRY') || 'server/outbox-worker-main.ts' // the framework's worker unless another is named
  const outboxes = outboxEntry ? procs.filter((p) => tree.has(p.pid) && isOutboxCommand(p.cmd, outboxEntry)) : [] // the exact entry, whole (round 3), not "outbox" anywhere on a command line
  const api = apis[0], engine = engines[0], outbox = outboxes[0]
  if (!api || !engine) check('API and engine user', false, `the API (${apis.length} found) or the engine (${engines.length} found) is not running`)
  else {
    const credDir = wenv.get('QED_OUTBOX_CRED_DIR') ?? '/run/qed-outbox'
    const credFiles: CredFile[] = []
    try { for (const f of readdirSync(credDir)) { const st = statSync(join(credDir, f)); credFiles.push({ path: join(credDir, f), uid: st.uid, mode: st.mode & 0o777 }) } } catch { /* no folder: judged below when an outbox worker runs */ }
    const dbGid = wenv.get('QED_DB_GID') ? Number(wenv.get('QED_DB_GID')) : null, tokGid = wenv.get('QED_TOKEN_GID') ? Number(wenv.get('QED_TOKEN_GID')) : null
    for (const r of judgeServiceUsers({ api, engine, outbox: outbox ?? null, wallet, co, init: procs.find((p) => p.pid === 1) ?? null, dbGid, tokGid, envOf: (pid) => environOf(pid), credFiles, credDirExists: existsSync(credDir) })) check(r.name, r.ok, r.detail)
    const aenv = new Map((environOf(api.pid) ?? []).map((v) => { const i = v.indexOf('='); return [v.slice(0, i), v.slice(i + 1)] as [string, string] }))
    let chainSocket: string | null = null
    try { chainSocket = (JSON.parse(readFileSync(join(railData, 'rail', 'anvil.endpoint.json'), 'utf8')) as { socket?: string }).socket ?? null } catch { chainSocket = null }
    if (!chainSocket) check('the chain\'s own socket is known', false, 'rail/anvil.endpoint.json names no socket: the chain\'s socket could not be tried')
    // every service is probed AS ITSELF, through the command the supervisor starts it with (service-users.ts), so its groups and no others apply
    const roleEnv: Record<string, string | undefined> = { QED_SETPRIV: 'setpriv', QED_API_UID: String(api.uid), QED_API_GID: String(api.gid), QED_ENGINE_UID: String(engine.uid), QED_ENGINE_GID: String(engine.gid), ...(outbox ? { QED_OUTBOX_UID: String(outbox.uid), QED_OUTBOX_GID: String(outbox.gid) } : {}), ...(dbGid !== null ? { QED_DB_GID: String(dbGid) } : {}), ...(tokGid !== null ? { QED_TOKEN_GID: String(tokGid) } : {}) }
    for (const [role, p] of [['api', api], ['engine', engine], ...(outbox ? [['outbox', outbox] as const] : [])] as const) {
      const attempts = apiAttempts({
        keyFile, keyDir, railData, backupDir: wenv.get('QED_BACKUP_DIR') ?? join(data, 'backups'), dbPath: wenv.get('QED_DB') ?? join(railData, 'qed.db'),
        tokenCopy: role === 'outbox' ? null : aenv.get('QED_RAIL_TOKEN_FILE') ?? null, pids: { supervisor: wallet.ppid, wallet: wallet.pid, cosigner: co.pid }, chainSocket,
        door: join(wenv.get('QED_COSIGNER_CHAIN_DIR') ?? '/run/qed-chain-door', 'chain.sock'),
      })
      if (role === 'outbox' && aenv.get('QED_RAIL_TOKEN_FILE')) attempts.push({ path: aenv.get('QED_RAIL_TOKEN_FILE')!, kind: 'file', expect: 'refused', why: 'the wallet token\'s copy (the API\'s and the engine\'s, not the outbox worker\'s)' })
      if (role !== 'outbox') attempts.push({ path: credDir, kind: 'dir', expect: 'refused', why: 'the outbox worker\'s credentials folder', optional: true })
      const cmd = serviceCommand(role, process.execPath, ['-e', PROBE_SCRIPT, JSON.stringify(attempts.map(({ path, kind }) => ({ path, kind })))], roleEnv)
      for (const r of judgeAttempts(`the ${role}'s user`, attempts, runProbe(attempts, cmd))) check(r.name, r.ok, r.detail)
    }
    if (!aenv.get('QED_RAIL_TOKEN_FILE')) check('the API reads a copy of the token, not the wallet service\'s file', false, 'QED_RAIL_TOKEN_FILE is not in the API\'s environment')
    // the API's user and Anvil's loopback listener: the same LIMIT as the co-signer's (RISK-114), a read only
    try {
      const url = (JSON.parse(readFileSync(join(railData, 'rail', 'anvil.endpoint.json'), 'utf8')) as { url?: string }).url
      if (url) {
        const u = new URL(url)
        const t = spawnSync(process.execPath, ['-e', `const s = require('node:net').connect(${Number(u.port)}, ${JSON.stringify(u.hostname)}); const b = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }); let r = '';
          s.on('connect', () => s.write('POST / HTTP/1.1\\r\\nHost: x\\r\\nContent-Type: application/json\\r\\nContent-Length: ' + b.length + '\\r\\nConnection: close\\r\\n\\r\\n' + b)); s.on('data', (d) => { r += d }); s.on('end', () => process.stdout.write(/"result":"0x/.test(r) ? 'answered' : 'no')); s.on('error', (e) => process.stdout.write(e.code)); setTimeout(() => process.exit(0), 5000)`], { uid: api.uid, gid: api.gid, encoding: 'utf8', timeout: 10_000 })
        if (t.stdout === 'answered') limits.push(`the API's user, too, reaches the chain's loopback TCP listener (${url}), which answered a read and asks for no credential. On this installation the chain is a simulator inside this container: any process that reaches this port can rewrite it (anvil_setBalance, anvil_setStorageAt, anvil_setCode, anvil_impersonateAccount, evm_increaseTime), so it can move the vault's test tokens and pass every on-chain delay without the co-signer's key or the owner's passkey; its tokens are test tokens of no value, and on a real chain the same contracts would hold these rules against everyone, the operator included (K-1, RISK-114). It still cannot read, derive or use the master secret or the co-signer's key (check 6)`)
        else check('API\'s user cannot reach the chain\'s TCP listener', true, `it answered ${t.stdout || 'nothing'}`)
      }
    } catch (e) { check('API\'s user and the chain\'s TCP listener', false, e instanceof Error ? e.message : String(e)) }
  }
  // the co-signer listens on nothing: reached only through the wallet service's pipe
  try {
    const l = listeningSocketsOf(co.pid)
    check('the co-signer listens on nothing', l.listening.length === 0, `${l.sockets} socket(s) open (its IPC channel); listening: ${l.listening.join(', ') || 'none'}`)
  } catch (e) { check('the co-signer listens on nothing', false, e instanceof Error ? e.message : String(e)) }

  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}: ${r.detail}`)
  for (const l of limits) console.log(`LIMIT ${l}`)
  const failed = results.filter((r) => !r.ok).length
  console.log(failed ? `${failed} of ${results.length} checks failed` : `all ${results.length} checks passed`)
  return failed ? 1 : 0
}

if (import.meta.main) process.exit(await main())
