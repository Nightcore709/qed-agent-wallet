/**
 * Independent re-review of the clearing lane after its fixes (merge ef05a7ee), 28 Nov 2026, qed-solidity-security.
 * Tests only. Findings: docs/research/qed-solidity-security/20261128-clearing-review.md, section "Re-review".
 * A test titled FINDING asserts today's behaviour and passes while the finding stands.
 *
 * Ports: QED_TEST_ANVIL_PORT (default 11912) and the next; the evidence HTTP server on +8; the release-12 host on +6, +7.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import { getAddress, type Hex } from "viem";
import { key, startHost, testPort, type TestHost } from "./helpers.ts";
import { SoftwarePasskey, passkeyApproval } from "./passkey.ts";
import { createRailServer } from "../rail/http.ts";
import type { Rail } from "../rail/host.ts";
import type { AuthorityView, EscrowQuote, Job } from "../types.ts";
import type { ClearingClaim } from "../rail/clearing.ts";

const PORT = Number(process.env.QED_TEST_ANVIL_PORT ?? 11912);
const HTTP = testPort(PORT + 8), TOKEN = "clearing-rereview-token-000000001";
const SERVER = join(import.meta.dirname, "..", "..", "server");
let t: TestHost, srv: Server;
const signer = new Map<Rail, SoftwarePasskey>();
const ok = (j: Job, outcome = "executed") => assert.equal(j.result?.outcome, outcome, `${j.kind}: ${j.error ?? j.result?.summary}`);
const refusal = (code: string) => (e: { code?: string; message?: string }) => { assert.equal(e.code, code, e.message); return true; };
const acct = (ws: Rail) => getAddress(ws.a.ownerAccount!);
async function house(h: TestHost, id: string, k = new SoftwarePasskey()): Promise<Rail> { const w = await h.workspace(id, [k]); signer.set(w, k); ok(await h.act(w, "provision", {}, [k])); return w; }
const act = (h: TestHost, ws: Rail, kind: Parameters<TestHost["act"]>[1], params: Record<string, unknown> = {}) => h.act(ws, kind, params, [signer.get(ws)!]);
async function claim(h: TestHost, creditor: Rail, debtor: Rail, amount: string, memo: string) {
  const j = await act(h, creditor, "clearing-claim", { debtor: acct(debtor), amount, dueInDays: 14, memo });
  ok(j);
  return { ...(j.result!.evidence as { claim: ClearingClaim; signature: Hex }), jobId: j.id };
}
async function owe(h: TestHost, debtor: Rail, creditor: Rail, amount: string, memo: string) {
  const c = await claim(h, creditor, debtor, amount, memo);
  const j = await act(h, debtor, "clearing-issue", { claim: c.claim, signature: c.signature });
  ok(j);
  return { id: String((j.result!.evidence as { obligationId: string }).obligationId), claimJob: c.jobId, issueJob: j.id };
}
const readC = (ws: Rail, fn: string, args: unknown[] = []) => ws.read(ws.host.market!.clearing, ws.v.abi.QEDClearingAbi as never, fn, args) as Promise<any>;
const partyTo = async (ws: Rail, a: string) => { const [, obs] = (await readC(ws, "openObligations")) as [bigint[], { debtor: string; creditor: string }[]]; return obs.filter((o) => getAddress(o.debtor) === a || getAddress(o.creditor) === a).length; };

before(async () => {
  t = await startHost("clearing-rereview", PORT, { economyAnvilPort: PORT + 1, heartbeatMs: 3_600_000 });
  srv = createRailServer(t.host, { token: TOKEN, port: HTTP });
  await new Promise<void>((r) => srv.listen(HTTP, "127.0.0.1", () => r()));
});
after(async () => { await new Promise((r) => srv?.close(r)); await t?.stop(); });

test("the per-household cap through acceptance, and a race: two acceptances for a creditor at 7 prepared together, executed together", async (t2) => {
  const X = await house(t, "cap-x");
  const D = await Promise.all(Array.from({ length: 9 }, (_, i) => house(t, `cap-d${i}`)));
  for (let i = 0; i < 7; i++) await owe(t, D[i]!, X, "1.00", `cap ${i}`);
  assert.equal(await partyTo(X, acct(X)), 7);
  // X signs two claims while it is party to 7 (a claim is not an open debt), on two more debtors
  const c7 = await claim(t, X, D[7]!, "1.00", "cap 7"), c8 = await claim(t, X, D[8]!, "1.00", "cap 8");
  const p7 = await D[7]!.propose({ kind: "clearing-issue", params: { claim: c7.claim, signature: c7.signature } });
  const p8 = await D[8]!.propose({ kind: "clearing-issue", params: { claim: c8.claim, signature: c8.signature } });
  assert.deepEqual([p7.allowed, p8.allowed], [true, true], "each proposal alone fits: X is party to 7");
  const [a7, a8] = await Promise.all([D[7]!.executeChecked(p7.id, passkeyApproval(p7, [signer.get(D[7]!)!], D[7]!.now()), key()), D[8]!.executeChecked(p8.id, passkeyApproval(p8, [signer.get(D[8]!)!], D[8]!.now()), key())]);
  const [j7, j8] = await Promise.all([D[7]!.waitForJob(a7.jobId), D[8]!.waitForJob(a8.jobId)]);
  const n = await partyTo(X, acct(X));
  t2.diagnostic(`two acceptances executed together: ${j7.result?.outcome} (${j7.result?.summary?.slice(0, 90)}), ${j8.result?.outcome} (${j8.result?.summary?.slice(0, 90)}); X is now party to ${n}`);
  assert.ok(n <= 8, `the cap held under the race: X is party to ${n}`);
  assert.deepEqual([j7.result?.outcome, j8.result?.outcome].sort(), ["executed", "refused"]);
});

test("dust made by netting: a remainder below 1.00 stays open, counts toward the cap, and can be paid", async (t2) => {
  const A = await house(t, "dust-a"), B = await house(t, "dust-b");
  const ab = await owe(t, A, B, "1.50", "dust ab");
  await owe(t, B, A, "1.00", "dust ba");
  ok(await A.waitForJob(A.submit("clearing-net", await A.clearing.netParams({}), key()).jobId));
  const o = await readC(A, "getObligation", [BigInt(ab.id)]);
  t2.diagnostic(`after netting: obligation #${ab.id} ${o.amount} paise, open ${o.open}; A party to ${await partyTo(A, acct(A))}`);
  assert.deepEqual([BigInt(o.amount), o.open], [50n, true], "0.50 tINR remains: below the 1.00 minimum, made by the netting");
  ok(await act(t, A, "clearing-pay", { obligationId: ab.id }));
  assert.equal((await readC(A, "getObligation", [BigInt(ab.id)])).open, false);
});

const PROBLEM = { kind: "custom", assets: [{ name: "Alpha", volatilityBps: 1500 }, { name: "Beta", volatilityBps: 3000 }, { name: "Gamma", volatilityBps: 800 }] };
async function job(provider: Rail, client: Rail, price: string) {
  const before = ((await provider.cosigner.authority()) as AuthorityView).earned;
  const q = await act(t, provider, "escrow-quote", { client: client.a.ownerAccount, price, deliverWithinHours: 2, validForMinutes: 60, problem: PROBLEM, title: "rereview job" });
  ok(q);
  const qe = q.result!.evidence as { quote: EscrowQuote; signature: Hex; spec: Hex };
  const f = await act(t, client, "escrow-fund", { quote: qe.quote, signature: qe.signature, spec: qe.spec });
  ok(f);
  ok(await act(t, provider, "escrow-deliver", { jobId: String((f.result!.evidence as { escrowJobId: string }).escrowJobId) }));
  for (let i = 0; i < 4; i++) await provider.rpc("evm_mine");
  await new Promise((r) => setTimeout(r, 300));
  return BigInt(((await provider.cosigner.authority()) as AuthorityView).earned) - BigInt(before);
}

test("F-3 (a): repaid to the paying address, K1 nets the next job (0 earned); FINDING F-3b (Medium): repaid to a second household of the client's person, the next job of the same size earns in full", async (t2) => {
  const P = await house(t, "d7-provider"), Q = await house(t, "d7-provider-2");
  const ck = new SoftwarePasskey();
  const C1 = await house(t, "d7-client-home", ck), C2 = await house(t, "d7-client-shop", ck); // one person, one passkey, two households
  // the control: repaid to the same address
  const e1 = await job(P, C1, "100.00");
  const r1 = await owe(t, P, C1, "100.00", "the price back, same household");
  ok(await act(t, P, "clearing-pay", { obligationId: r1.id }));
  const e2 = await job(P, C1, "100.00");
  t2.diagnostic(`repaid to the paying household: first job earned ${e1}, the next same-size job earned ${e2}`);
  assert.deepEqual([e1, e2], [5000n, 0n]);
  // the dodge: paid from C1, repaid to C2 (same person), then C1 pays again
  const f1 = await job(Q, C1, "100.00");
  const r2 = await owe(t, Q, C2, "100.00", "the price back, to the other household");
  ok(await act(t, Q, "clearing-pay", { obligationId: r2.id }));
  const f2 = await job(Q, C1, "100.00");
  t2.diagnostic(`repaid to the client person's other household: first job earned ${f1}, the next same-size job earned ${f2}`);
  assert.equal(f1, 5000n);
  assert.equal(f2, 5000n, "FINDING F-3b: the round trip is not netted when the repayment reaches another household of the same person");
});

test("evidence cases of every clearing step re-read on the chain (verifyOnChain): each re-sealed field tamper fails; F-11 fixed; a stripped case fails offline and has no chain verdict; F-13 fixed (swapped or dropped event figures caught)", async (t2) => {
  const [core, ev, ver] = await Promise.all([import(join(SERVER, "core.ts")), import(join(SERVER, "evidence.ts")), import(join(SERVER, "evidence-verify.ts"))]);
  process.env.QED_RAIL_URL = `http://127.0.0.1:${HTTP}`;
  const A = await house(t, "ev2-a"), B = await house(t, "ev2-b"), C = await house(t, "ev2-c");
  const ab = await owe(t, A, B, "5.00", "ev ab");
  await owe(t, B, C, "4.00", "ev bc");
  await owe(t, C, A, "3.00", "ev ca");
  const net = await C.waitForJob(C.submit("clearing-net", await C.clearing.netParams({}), key()).jobId);
  ok(net);
  const pay = await act(t, A, "clearing-pay", { obligationId: ab.id });
  ok(pay);
  const source = (ws: Rail) => {
    const get = async (path: string) => { const r = await fetch(`http://127.0.0.1:${HTTP}/workspaces/${ws.id}${path}`, { headers: { Authorization: `Bearer ${TOKEN}` } }); const b = await r.json(); if (!r.ok) throw Object.assign(new Error(String(b.message ?? r.status)), { status: r.status }); return b; };
    const READS: Record<string, (q: Record<string, string>) => string> = { decisions: (q) => (q.jobId ? `/decisions?jobId=${q.jobId}` : `/decisions?limit=${q.limit ?? 50}`), "decisions-verify": () => "/decisions/verify", capabilities: () => "/language/capabilities" };
    // as server/rail.ts railOverview builds it in production: the service's /health, the workspace and its state
    const overview = async () => { const health = await (await fetch(`http://127.0.0.1:${HTTP}/health`)).json(); return { available: true, health, workspace: await get(""), state: await get("/state") }; };
    return { overview, read: (name: string, q: Record<string, string> = {}) => get(READS[name] ? READS[name]!(q) : `/${name}${q.limit ? `?limit=${q.limit}` : ""}`), item: (what: string, id: string) => get(`/${what}/${id}`) };
  };
  const dbFor = (ws: Rail) => {
    const dir = mkdtempSync(join(tmpdir(), "qed-clearing-rereview-"));
    writeFileSync(join(dir, "rail.token"), TOKEN, { mode: 0o600 });
    const db = core.openDb(join(dir, "qed.db"));
    db.run("INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)", ws.id, ws.id.replace(/[^a-z0-9]/g, ""), `Household ${ws.id}`, "x", Date.now());
    db.run("INSERT INTO meta (key, value) VALUES (?, ?)", `vault.workspace:${ws.id}`, core.j({ railId: ws.id, request: { workspaceId: ws.id, owner: { signers: [], threshold: 1 }, rpIdHash: "0x", origin: "http://localhost:5175" }, credentialIds: [], createdAt: Date.now(), createdBy: ws.id }));
    return db;
  };
  const rpc = (ws: Rail) => (method: string, params: unknown[]) => ws.pub.request({ method: method as never, params: params as never });
  const steps: [Rail, string, string][] = [[B, ab.claimJob, "claim"], [A, ab.issueJob, "acceptance"], [C, net.id, "netting"], [A, pay.id, "payment"]];
  for (const [ws, jobId, what] of steps) {
    const c = await ev.assembleCase({ db: dbFor(ws), workspaceId: ws.id, vault: source(ws), now: Date.now() }, `vault.${jobId}`);
    const txs = ((c.sections["6"] ?? {}).transactions ?? []) as { hash: string; status: string; block: string; from?: string; to?: string; gasUsed: string; events: { name: string; args: Record<string, unknown> }[] }[];
    const on = await ver.verifyOnChain(c, rpc(ws));
    t2.diagnostic(`${what}: ${txs.length} transaction(s) in the case; offline ${ver.verifyCase(c).ok}, on chain ${on.ok}${on.ok ? "" : ": " + on.failures.join("; ")}`);
    assert.equal(ver.verifyCase(c).ok, true, `${what}: offline`);
    assert.equal(on.ok, true, `${what}: every transaction re-read on the chain agrees`);
    if (what === "claim") continue; // a claim sends nothing (unless it joins)
    assert.ok(txs.length >= 1, `${what}: the case lists its transaction`);
    const fields: [string, (x: any) => void][] = [["status", (x) => (x.status = x.status === "success" ? "reverted" : "success")], ["block", (x) => (x.block = String(BigInt(x.block) + 1n))], ["from", (x) => (x.from = getAddress(`0x${"12".repeat(20)}`))], ["to", (x) => (x.to = getAddress(`0x${"34".repeat(20)}`))], ["gasUsed", (x) => (x.gasUsed = String(BigInt(x.gasUsed) + 1n))], ["an event figure", (x) => { const e = x.events.find((y: any) => Object.keys(y.args ?? {}).length); const k = Object.keys(e.args)[0]!; e.args[k] = typeof e.args[k] === "string" && /^\d+$/.test(e.args[k]) ? String(BigInt(e.args[k]) + 1n) : getAddress(`0x${"56".repeat(20)}`); }]];
    const reseal = (x: any) => { const { hashes: _h, ...unsealed } = x; return ver.sealCase(unsealed); };
    const chainOf = async (x: any) => { const r = await ver.verifyOnChain(reseal(x), rpc(ws)); return { ok: r.ok, verified: r.chain?.verified ?? null, notFound: r.chain?.notFound ?? null, words: r.chain?.words ?? null }; };
    {
      // F-11 fixed: a transaction relabelled "ephemeral" with a false status is re-read and fails
      const bad = structuredClone(c) as any;
      const target = bad.sections["6"].transactions.find((x: any) => x.chain === "vault");
      target.status = target.status === "success" ? "reverted" : "success";
      target.chain = "ephemeral";
      const r = await chainOf(bad);
      t2.diagnostic(`${what}: relabelled "ephemeral" with a false status: ${JSON.stringify(r)}`);
      assert.equal(r.ok, false, "F-11 fixed: the label no longer skips the re-read");
    }
    {
      // a vanished transaction next to live ones: not found, not verified
      const bad = structuredClone(c) as any;
      bad.sections["6"].transactions.push({ ...bad.sections["6"].transactions[0], hash: `0x${"ab".repeat(32)}`, chain: "ephemeral" });
      const r = await chainOf(bad);
      t2.diagnostic(`${what}: plus a vanished transaction: ${JSON.stringify(r)}`);
      assert.deepEqual([r.ok, r.verified, r.notFound], [false, false, 1]);
    }
    {
      // the same hash twice, the second with another status
      const bad = structuredClone(c) as any;
      const t0 = bad.sections["6"].transactions[0];
      bad.sections["6"].transactions.push({ ...t0, status: t0.status === "success" ? "reverted" : "success" });
      assert.equal((await chainOf(bad)).ok, false, "a duplicate with other fields fails");
    }
    {
      // every transaction removed and the case re-sealed: the on-chain re-read has nothing to read (and says nothing), but the
      // offline check catches the gap from the case's other sections
      const bad = structuredClone(c) as any;
      bad.sections["6"].transactions = [];
      const off = ver.verifyCase(reseal(bad)).ok, r = await chainOf(bad);
      t2.diagnostic(`${what}: transactions removed: offline ${off}, on chain ${JSON.stringify(r)}`);
      assert.equal(off, false, "a case stripped of its transactions fails offline");
      assert.deepEqual([r.verified, r.words], [false, "no chain record to check"], "a case with no transaction is never verified against the chain");
    }
    {
      // FINDING F-13: an event's figures are matched as a set of words, not by name: swapping two of its figures passes
      const bad = structuredClone(c) as any;
      const target = bad.sections["6"].transactions.find((x: any) => x.chain === "vault");
      const e = target.events.find((y: any) => { const k = Object.keys(y.args ?? {}); return k.filter((n) => typeof y.args[n] === "string" && /^0x[0-9a-fA-F]{40}$/.test(y.args[n])).length >= 2 || k.filter((n) => /^\d+$/.test(String(y.args[n]))).length >= 2; });
      if (e) {
        const keys = Object.keys(e.args);
        const addrs = keys.filter((n) => typeof e.args[n] === "string" && /^0x[0-9a-fA-F]{40}$/.test(e.args[n]));
        const nums = keys.filter((n) => /^\d+$/.test(String(e.args[n])));
        const [x, y] = addrs.length >= 2 ? addrs : nums;
        if (e.args[x!] !== e.args[y!]) {
          [e.args[x!], e.args[y!]] = [e.args[y!], e.args[x!]];
          const r = await chainOf(bad);
          t2.diagnostic(`${what}: ${e.name}.${x} and .${y} swapped: offline ${ver.verifyCase(reseal(bad)).ok}, on chain ${JSON.stringify(r)}`);
          assert.deepEqual([r.ok, r.verified], [false, false], `F-13 fixed: swapping ${e.name}.${x} and ${e.name}.${y} is caught on the chain`);
        }
      }
      // and an event dropped altogether
      const bad2 = structuredClone(c) as any;
      for (const tx of bad2.sections["6"].transactions) tx.events = [];
      const r2 = await chainOf(bad2);
      t2.diagnostic(`${what}: every event dropped: offline ${ver.verifyCase(reseal(bad2)).ok}, on chain ${JSON.stringify(r2)}`);
      assert.deepEqual([r2.ok, r2.verified], [false, false], "F-13 fixed: a case whose events are dropped is caught on the chain");
    }
    for (const [field, change] of fields) {
      const bad = structuredClone(c) as any;
      const target = bad.sections["6"].transactions.find((x: any) => x.chain === "vault");
      assert.ok(target, `${what}: a transaction on the vault's chain`);
      change(target);
      const { hashes: _h, ...unsealed } = bad;
      const resealed = ver.sealCase(unsealed);
      const off = ver.verifyCase(resealed).ok, chain = (await ver.verifyOnChain(resealed, rpc(ws))).ok;
      assert.equal(off, true, `${what}/${field}: a re-sealed case is self-consistent offline (only an anchor or the chain catches it)`);
      if (chain) t2.diagnostic(`NOT CAUGHT ${what}/${field}: ${JSON.stringify(target).slice(0, 400)}`);
      assert.equal(chain, false, `${what}/${field}: the chain catches the re-sealed tamper`);
    }
  }
});

test("the release-12 store on the merged tree: a claim, an acceptance, a netting and a payment", { skip: !process.env.QED_R12_DIR || !existsSync(process.env.QED_R12_DIR) ? "QED_R12_DIR names no folder made by release 12" : false }, async (t2) => {
  const dir = mkdtempSync(join(tmpdir(), "qed-r12-copy-"));
  cpSync(process.env.QED_R12_DIR!, dir, { recursive: true });
  const h = await startHost("from-release-12", PORT + 6, { dataDir: dir, economyAnvilPort: PORT + 7, heartbeatMs: 3_600_000 });
  try {
    const old = h.host.workspace("r12-house")!;
    assert.ok(old);
    const before = await old.state();
    // the release-12 household's passkey did not survive its making script, so two households created on the merged tree
    // act on the release-12 chain, next to it
    const fresh = await house(h, "after-merge"), other = await house(h, "after-merge-2");
    const o1 = await owe(h, fresh, other, "2.00", "r12 one");
    await owe(h, other, fresh, "1.00", "r12 two");
    const net = await fresh.waitForJob(fresh.submit("clearing-net", await fresh.clearing.netParams({}), key()).jobId);
    ok(net);
    ok(await act(h, fresh, "clearing-pay", { obligationId: o1.id }));
    const after = await old.state();
    t2.diagnostic(`release-12 household: treasury ${before.treasury.balance} → ${after.treasury.balance}; netting ${net.result?.summary?.slice(0, 80)}`);
    assert.equal(after.treasury.balance, before.treasury.balance, "the release-12 household is untouched");
    assert.equal((await readC(fresh, "getObligation", [BigInt(o1.id)])).open, false);
  } finally { await h.stop(); rmSync(dir, { recursive: true, force: true }); }
});
