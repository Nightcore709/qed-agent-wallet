/**
 * Review of D-245 (QED's own contracts' events recorded in receipts and compared; the approval check), 28 Nov 2026,
 * qed-solidity-security. Tests only. Findings: docs/research/qed-solidity-security/20261128-clearing-review.md,
 * "Re-review 5". A test titled FINDING asserts today's behaviour and passes while the finding stands.
 *
 * Ports: QED_TEST_ANVIL_PORT (default 11916) and the next; the wallet service's HTTP on +8; a release-12 host on +4/+5
 * with its HTTP on +9 (QED_R12_DIR).
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import { getAddress, keccak256, toHex, type Hex } from "viem";
import { startHost, testPort, type TestHost } from "./helpers.ts";
import { SoftwarePasskey } from "./passkey.ts";
import { createRailServer } from "../rail/http.ts";
import type { Rail } from "../rail/host.ts";
import type { Job } from "../types.ts";

const PORT = Number(process.env.QED_TEST_ANVIL_PORT ?? 11916);
const TOKEN = "evidence-d245-token-000000000001";
const SERVER = join(import.meta.dirname, "..", "..", "server");
let t: TestHost, srv: Server, core: any, ev: any, ver: any, abis: any;
const ok = (j: Job, outcome = "executed") => assert.equal(j.result?.outcome, outcome, `${j.kind}: ${j.error ?? j.result?.summary}`);
const a = new SoftwarePasskey(), b = new SoftwarePasskey(), c3 = new SoftwarePasskey(), k = new SoftwarePasskey();
let W2: Rail, W1: Rail, fence2: Job, pay1: Job, fence1: Job;

function harness(host: TestHost, ws: Rail, http: number) {
  const get = async (path: string) => { const r = await fetch(`http://127.0.0.1:${http}/workspaces/${ws.id}${path}`, { headers: { Authorization: `Bearer ${TOKEN}` } }); const j = await r.json(); if (!r.ok) throw Object.assign(new Error(String(j.message ?? r.status)), { status: r.status }); return j; };
  const READS: Record<string, (q: Record<string, string>) => string> = { decisions: (q) => (q.jobId ? `/decisions?jobId=${q.jobId}` : `/decisions?limit=${q.limit ?? 50}`), "decisions-verify": () => "/decisions/verify", capabilities: () => "/language/capabilities" };
  const overview = async () => ({ available: true, health: await (await fetch(`http://127.0.0.1:${http}/health`)).json(), workspace: await get(""), state: await get("/state") });
  const source = { overview, read: (name: string, q: Record<string, string> = {}) => get(READS[name] ? READS[name]!(q) : `/${name}${q.limit ? `?limit=${q.limit}` : ""}`), item: (what: string, id: string) => get(`/${what}/${id}`) };
  const dir = mkdtempSync(join(tmpdir(), "qed-evidence-d245-"));
  writeFileSync(join(dir, "rail.token"), TOKEN, { mode: 0o600 });
  const db = core.openDb(join(dir, "qed.db"));
  db.run("INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)", ws.id, ws.id.replace(/[^a-z0-9]/g, ""), `Household ${ws.id}`, "x", Date.now());
  db.run("INSERT INTO meta (key, value) VALUES (?, ?)", `vault.workspace:${ws.id}`, core.j({ railId: ws.id, request: { workspaceId: ws.id, owner: { signers: [], threshold: 1 }, rpIdHash: "0x", origin: "http://localhost:5175" }, credentialIds: [], createdAt: Date.now(), createdBy: ws.id }));
  const rpc = (method: string, params: unknown[]) => ws.pub.request({ method: method as never, params: params as never });
  const assemble = (jobId: string) => { process.env.QED_RAIL_URL = `http://127.0.0.1:${http}`; return ev.assembleCase({ db, workspaceId: ws.id, vault: source, now: Date.now() }, `vault.${jobId}`); };
  const reseal = (x: any) => { const { hashes: _h, ...u } = x; return ver.sealCase(u); };
  const chainOf = async (x: any, resealIt = true) => { const r = await ver.verifyOnChain(resealIt ? reseal(x) : x, rpc); return { ok: r.ok, verdict: r.chain?.verdict, verified: r.chain?.verified, approvals: r.chain?.approvalsChecked ?? 0, words: r.chain?.words, failures: r.failures }; };
  return { assemble, rpc, reseal, chainOf };
}
const HTTP = testPort(PORT + 8);
let H2: ReturnType<typeof harness>, H1: ReturnType<typeof harness>;

before(async () => {
  [core, ev, ver, abis] = await Promise.all([import(join(SERVER, "core.ts")), import(join(SERVER, "evidence.ts")), import(join(SERVER, "evidence-verify.ts")), import(join(SERVER, "event-abis.ts"))]);
  t = await startHost("evidence-d245", PORT, { economyAnvilPort: PORT + 1, heartbeatMs: 3_600_000 });
  srv = createRailServer(t.host, { token: TOKEN, port: HTTP });
  await new Promise<void>((r) => srv.listen(HTTP, "127.0.0.1", () => r()));
  W2 = await t.workspace("d245-two", [a, b], 2);
  ok(await t.act(W2, "provision", {}, [a, b]));
  fence2 = await t.act(W2, "ring-fence", { creditor: "CloudCo", amount: "3.00", dueInDays: 1 }, [a, b]);
  ok(fence2);
  W1 = await t.workspace("d245-one", [k]);
  ok(await t.act(W1, "provision", {}, [k]));
  ok(await t.act(W1, "mandate", { maxPerPayment: "25" }, [k]));
  pay1 = await t.act(W1, "pay", { payee: "CloudCo", amount: "1.00" }, [k]);
  ok(pay1);
  fence1 = await t.act(W1, "ring-fence", { creditor: "CloudCo", amount: "2.00", dueInDays: 1 }, [k]);
  ok(fence1);
  H2 = harness(t, W2, HTTP); H1 = harness(t, W1, HTTP);
});
after(async () => { await new Promise((r) => srv?.close(r)); await t?.stop(); });

const ownEvent = (x: any) => x.events.findIndex((e: any) => e.contract === "QEDOwnerAccount");
async function executedOf(ws: Rail, hash: Hex) {
  const r = await ws.pub.getTransactionReceipt({ hash });
  for (const l of r.logs) { const d = abis.decodeLog(abis.ownAbis(), l); if (d && d.name === "Executed") return { address: getAddress(l.address), digest: String(d.args.digest) as Hex, approvers: (d.args.approvers as string[]).map((x) => x.toLowerCase()) }; }
  return null;
}

async function signedCase(c: any, pks: SoftwarePasskey[]) {
  const ex = await executedOf(W2, c.sections["6"].transactions[0].hash);
  const inst = (c.sections["1"].instruments as any[]).find((x) => ((x.terms?.toSign ?? []) as any[]).some((d) => String(d.digest).toLowerCase() === ex!.digest.toLowerCase()));
  const x = structuredClone(c) as any;
  const i = (x.sections["1"].instruments as any[]).findIndex((y) => y.id === inst.id);
  x.sections["1"].instruments[i].signatures = [...(x.sections["1"].instruments[i].signatures ?? []).filter((s: any) => !String(s.challengeIs).startsWith("owner-account")), ...pks.map((pk) => { const s = pk.assert(ex!.digest); return { type: "webauthn-es256", credential: `sha256:${keccak256(toHex(pk.publicKey.x)).slice(2, 18)}`, publicKey: pk.publicKey, challenge: ex!.digest, challengeIs: "owner-account digest terms.toSign[0]", authenticatorData: s.authenticatorData, clientDataJSON: s.clientDataJSON, signature: s.signature, rpId: "localhost" }; })];
  return x;
}

test("a receipt recorded now (D-245), with its approvers' signatures, is verified in full; unsigned it reads approvers-unchecked; every forgery of an owner-account event is a disagreement", async (t2) => {
  const c = await H2.assemble(fence2.id);
  const tx = c.sections["6"].transactions[0];
  t2.diagnostic(`set-aside by two approvers: eventsRecorded ${tx.eventsRecorded}; events ${tx.events.map((e: any) => `${e.contract}.${e.name}`).join(", ")}`);
  assert.equal(tx.eventsRecorded, "release-and-qed");
  // D-259: unsigned (this harness holds no API approval records) the honest verdict is approvers-unchecked; with the two
  // approvers' genuine signatures injected it is verified in full, and each forgery below is applied to the signed case
  const unsigned = await H2.chainOf(c, false);
  assert.deepEqual([unsigned.ok, unsigned.verdict], [true, "approvers-unchecked"], unsigned.words);
  const signed = await signedCase(c, [a, b]);
  const truth = await H2.chainOf(signed);
  assert.deepEqual([truth.ok, truth.verdict, truth.approvals], [true, "verified", 2], truth.words);
  const i = ownEvent(tx);
  assert.ok(i >= 0, "the owner account's Executed is in the record");
  const forgeries: [string, (x: any) => void][] = [
    ["a field changed (nonce + 1)", (x) => { const e = x.events[i]; e.args.nonce = String(BigInt(e.args.nonce) + 1n); }],
    ["two fields swapped (nonce and callCount)", (x) => { const e = x.events[i]; [e.args.nonce, e.args.callCount] = [e.args.callCount, e.args.nonce]; }],
    ["an approver removed", (x) => { const e = x.events[i]; e.args.approvers = e.args.approvers.slice(1); }],
    ["the event dropped", (x) => { x.events.splice(i, 1); }],
    ["one added", (x) => { x.events.push(structuredClone(x.events[i])); }],
    ["two reordered", (x) => { const j = i === 0 ? 1 : i - 1; [x.events[i], x.events[j]] = [x.events[j], x.events[i]]; }],
    ["moved to another contract", (x) => { x.events[i].address = getAddress(`0x${"6c".repeat(20)}`); }],
    ["relabelled as another contract's", (x) => { x.events[i].contract = "QEDDisputeEscrow"; }],
  ];
  for (const [name, f] of forgeries) {
    const bad = structuredClone(signed) as any;
    if (name === "two reordered" && bad.sections["6"].transactions[0].events.length < 2) continue;
    if (name === "two fields swapped (nonce and callCount)" && bad.sections["6"].transactions[0].events[i].args.nonce === bad.sections["6"].transactions[0].events[i].args.callCount) continue;
    f(bad.sections["6"].transactions[0]);
    const r = await H2.chainOf(bad);
    assert.deepEqual([r.ok, r.verdict], [false, "disagrees"], `${name}: ${r.words}`);
  }
});

test("eventsRecorded flipped: 'release' with the own events dropped is only partly compared; 'release-and-qed' on a record without them is a disagreement; never verified", async () => {
  const c = await H1.assemble(fence1.id);
  const down = structuredClone(c) as any, tx = down.sections["6"].transactions[0];
  tx.eventsRecorded = "release";
  tx.events = tx.events.filter((e: any) => e.contract !== "QEDOwnerAccount");
  for (const e of tx.events) delete e.contract;
  const r1 = await H1.chainOf(down);
  assert.deepEqual([r1.verified, r1.verdict], [false, "partly"], r1.words);
  const up = structuredClone(c) as any, tx2 = up.sections["6"].transactions[0];
  tx2.events = tx2.events.filter((e: any) => e.contract !== "QEDOwnerAccount");
  const r2 = await H1.chainOf(up);
  assert.deepEqual([r2.verified, r2.verdict], [false, "disagrees"], r2.words);
});

test("the approval check with two approvers: both passkeys' signatures in the case pass; one missing, or a third passkey's, is a disagreement; F-15 fixed: with no signature in the case it reads approvers-unchecked, never verified", async (t2) => {
  const c = await H2.assemble(fence2.id);
  const ex = await executedOf(W2, c.sections["6"].transactions[0].hash);
  assert.ok(ex && ex.approvers.length === 2, "the chain records two approvers");
  const inst = (c.sections["1"].instruments as any[]).find((x) => ((x.terms?.toSign ?? []) as any[]).some((d) => String(d.digest).toLowerCase() === ex!.digest.toLowerCase()));
  assert.ok(inst, "the instrument whose terms list the executed digest");
  const entry = (pk: SoftwarePasskey) => { const s = pk.assert(ex!.digest); return { type: "webauthn-es256", credential: `sha256:${keccak256(toHex(pk.publicKey.x)).slice(2, 18)}`, publicKey: pk.publicKey, challenge: ex!.digest, challengeIs: "owner-account digest terms.toSign[0]", authenticatorData: s.authenticatorData, clientDataJSON: s.clientDataJSON, signature: s.signature, rpId: "localhost" }; };
  const withSigs = (pks: SoftwarePasskey[]) => { const x = structuredClone(c) as any; const i = (x.sections["1"].instruments as any[]).findIndex((y) => y.id === inst.id); x.sections["1"].instruments[i].signatures = [...(x.sections["1"].instruments[i].signatures ?? []).filter((s: any) => !String(s.challengeIs).startsWith("owner-account")), ...pks.map(entry)]; return x; };
  const sigsBefore = ((inst.signatures ?? []) as any[]).filter((s) => String(s.challengeIs).startsWith("owner-account")).length;
  const none = await H2.chainOf(c, false);
  t2.diagnostic(`the case as assembled carries ${sigsBefore} owner-account signature(s); verdict ${none.verdict}, approvals checked ${none.approvals}; ${none.words}`);
  const both = withSigs([a, b]);
  assert.equal(ver.verifyCase(H2.reseal(both)).ok, true, "the injected signatures are genuine ES256 assertions over a listed digest");
  const rBoth = await H2.chainOf(both);
  assert.deepEqual([rBoth.ok, rBoth.verdict, rBoth.approvals], [true, "verified", 2], rBoth.words);
  const rOne = await H2.chainOf(withSigs([a]));
  assert.deepEqual([rOne.ok, rOne.verdict], [false, "disagrees"], `one of two: ${rOne.words}`);
  const rThird = await H2.chainOf(withSigs([a, c3]));
  assert.deepEqual([rThird.ok, rThird.verdict], [false, "disagrees"], `a third passkey: ${rThird.words}`);
  assert.equal(sigsBefore, 0, "this harness holds no API approval records");
  assert.deepEqual([none.ok, none.verdict, none.verified, none.approvals], [true, "approvers-unchecked", false, 0], "F-15 fixed (D-259): with no signature for the executed digest, never verified");
  assert.match(String(none.words), /who approved was not checked/);
});

test("F-16 fixed: the Executed event is held to the case's own owner account; renaming the account fails offline; a case naming none is not verified", async (t2) => {
  const mine = await H1.assemble(fence1.id), theirs = await H2.assemble(fence2.id);
  const bad = structuredClone(mine) as any;
  bad.sections["6"].transactions = structuredClone(theirs.sections["6"].transactions);
  const off = ver.verifyCase(H1.reseal(bad)).ok, on = await H1.chainOf(bad);
  const ex = await executedOf(W2, theirs.sections["6"].transactions[0].hash);
  t2.diagnostic(`household one's case with household two's transaction (Executed by ${ex?.address}, not ${W1.a.ownerAccount}): offline ${off}; on chain ${on.verdict}; ${on.words}`);
  assert.notEqual(ex?.address, getAddress(W1.a.ownerAccount!));
  assert.equal(off && on.verdict === "verified", false, "a transplanted transaction must not pass both");
  assert.equal(on.verdict, "disagrees", "F-16 fixed: the chain check alone refuses another account's Executed");
  // the case renames its owner account to household two's: the binding then holds, so the chain check alone cannot tell;
  // with no signature for the digest it is approvers-unchecked, and the offline check fails
  const renamed = structuredClone(bad) as any;
  renamed.sections["6"].ownerAccount = { ...(renamed.sections["6"].ownerAccount ?? {}), address: getAddress(W2.a.ownerAccount!) };
  const off2 = ver.verifyCase(H1.reseal(renamed)).ok, on2 = await H1.chainOf(renamed);
  t2.diagnostic(`…and its section 6 names household two's owner account: offline ${off2}; on chain ${on2.verdict}`);
  assert.equal(on2.verified, false);
  assert.equal(off2, false, "the renamed case fails offline");
  // a case that names no owner account: the Executed cannot be held to it: not checked, never verified
  const anon = structuredClone(theirs) as any;
  delete anon.sections["6"].ownerAccount;
  const on3 = await H2.chainOf(anon);
  t2.diagnostic(`a case with no owner account named: ${on3.verdict}; ${on3.words}`);
  assert.deepEqual([on3.verified, on3.verdict], [false, "unverified"]);
});

test("a receipt recorded before D-245 (a store made by release 12) stays partly compared and says why", { skip: !process.env.QED_R12_DIR || !existsSync(process.env.QED_R12_DIR) ? "QED_R12_DIR names no folder made by release 12" : false }, async (t2) => {
  const dir = mkdtempSync(join(tmpdir(), "qed-r12-d245-"));
  cpSync(process.env.QED_R12_DIR!, dir, { recursive: true });
  const h = await startHost("d245-r12", PORT + 4, { dataDir: dir, economyAnvilPort: PORT + 5, heartbeatMs: 3_600_000 });
  const http = testPort(PORT + 9);
  const s2 = createRailServer(h.host, { token: TOKEN, port: http });
  await new Promise<void>((r) => s2.listen(http, "127.0.0.1", () => r()));
  try {
    const old = h.host.workspace("r12-house")!;
    const H = harness(h, old, http);
    const jobs = old.jobs(50).filter((j) => j.result?.tx);
    let seen = 0;
    for (const j of jobs) {
      const c = await H.assemble(j.id);
      const txs = c.sections["6"].transactions as any[];
      if (!txs.length) continue;
      const r = await H.chainOf(c, false);
      t2.diagnostic(`release-12 ${j.kind}: eventsRecorded ${txs.map((x) => x.eventsRecorded ?? "absent").join(",")}; ${r.verdict}; ${r.words}`);
      assert.notEqual(txs[0].eventsRecorded, "release-and-qed", "an old receipt is not rewritten");
      const own = (await old.pub.getTransactionReceipt({ hash: txs[0].hash })).logs.filter((l: any) => !abis.decodeLog(abis.RECORDED, l) && abis.decodeLog(abis.ownAbis(), l)).length;
      if (own) { assert.deepEqual([r.verdict, r.verified], ["partly", false]); assert.match(String(r.words), /QED's own contracts/); seen++; }
      else assert.equal(r.verdict, "verified");
    }
    assert.ok(seen >= 1, "at least one old owner-account step");
  } finally { await new Promise((r) => s2.close(r)); await h.stop(); rmSync(dir, { recursive: true, force: true }); }
});
