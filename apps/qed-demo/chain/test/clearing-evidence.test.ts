/**
 * R15 clearing review: every clearing step (claim, acceptance, netting, payment, leaving) is an evidence case in the same
 * evidence system as the other mechanisms. The cases are assembled by the server's own assembleCase from the wallet
 * service's real HTTP routes (createRailServer, as server/evidence.ts railSource reads them), sealed, verified, and shown to
 * fail verification when one figure is changed.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import { getAddress, type Hex } from "viem";
import { startHost, testPort, type TestHost } from "./helpers.ts";
import { SoftwarePasskey } from "./passkey.ts";
import { createRailServer } from "../rail/http.ts";
import type { Rail } from "../rail/host.ts";
import type { Job } from "../types.ts";
import type { ClearingClaim } from "../rail/clearing.ts";
// the server's own modules, loaded at run time (the chain package's typecheck does not cover the server's)
const SERVER = join(import.meta.dirname, "..", "..", "server");
type VaultSource = { overview(): Promise<any>; read(name: string, q?: Record<string, string>): Promise<any>; item(what: "jobs" | "proposals" | "receipts", id: string): Promise<any> };
let books: { compare: (cfg: { dbPath: string }, db: any, ws: string, now: number) => Promise<{ state: string; assets: { symbol: string; books: string; chain: string | null; difference: string | null }[]; why: string | null }> };
let S: { verifyOnChain: (c: any, rpc: (m: string, p: unknown[]) => Promise<unknown>) => Promise<{ ok: boolean; failures: string[]; chain?: { reRead: number; notFound: number; notChecked: number; partly: number; notCompared: number; verified: boolean; verdict: string; words: string } }>; sealCase: (c: any) => any; j: (x: unknown) => string; openDb: (p: string) => any; assembleCase: (o: any, id: string) => Promise<any>; listCases: (db: any, ws: string, v: VaultSource) => Promise<{ cases: { id: string; title: string }[] }>; verifyCase: (c: any) => { ok: boolean; failures: string[] } };

const PORT = 9460, HTTP = testPort(9475), TOKEN = "clearing-evidence-test-token-0001";
let t: TestHost, srv: Server;
const signer = new Map<string, SoftwarePasskey>();
const ok = (x: Job, outcome = "executed") => assert.equal(x.result?.outcome, outcome, `${x.kind}: ${x.error ?? x.result?.summary}`);
const acct = (ws: Rail) => getAddress(ws.a.ownerAccount!);
async function house(id: string) { const k = new SoftwarePasskey(); const w = await t.workspace(id, [k]); signer.set(id, k); ok(await t.act(w, "provision", {}, [k])); return w; }
const act = (ws: Rail, kind: Parameters<TestHost["act"]>[1], params: Record<string, unknown> = {}) => t.act(ws, kind, params, [signer.get(ws.id)!]);

/** What server/evidence.ts railSource reads, from the wallet service's HTTP routes. */
function source(ws: Rail): VaultSource {
  const get = async (path: string) => { const r = await fetch(`http://127.0.0.1:${HTTP}/workspaces/${ws.id}${path}`, { headers: { Authorization: `Bearer ${TOKEN}` } }); const b = await r.json(); if (!r.ok) throw Object.assign(new Error(String(b.message ?? r.status)), { status: r.status }); return b; };
  // as server/rail.ts READS maps them: the route's own name, with ?limit= where it takes one
  const READS: Record<string, (q: Record<string, string>) => string> = { decisions: (q) => (q.jobId ? `/decisions?jobId=${q.jobId}` : `/decisions?limit=${q.limit ?? 50}`), "decisions-verify": () => "/decisions/verify", capabilities: () => "/language/capabilities" };
  const path = (name: string, q: Record<string, string>) => (READS[name] ? READS[name]!(q) : `/${name}${q.limit ? `?limit=${q.limit}` : ""}`);
  // R15 review F-10: shaped as server/rail.ts railOverview builds it in production (the service's /health, the workspace,
  // its state), so a transaction of the vault's own chain is labelled as such and verifyOnChain re-reads it
  const overview = async () => ({ available: true, health: await (await fetch(`http://127.0.0.1:${HTTP}/health`)).json(), workspace: await get(""), state: await get("/state") });
  return { overview, read: (name, q = {}) => get(path(name, q)), item: (what, id) => get(`/${what}/${id}`) };
}
const dbFor = (ws: Rail) => {
  const dir = mkdtempSync(join(tmpdir(), "qed-clearing-evidence-"));
  writeFileSync(join(dir, "rail.token"), TOKEN, { mode: 0o600 });
  const db = S.openDb(join(dir, "qed.db"));
  (db as any).__path = join(dir, "qed.db");
  db.run("INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)", ws.id, ws.id.replace(/[^a-z0-9]/g, ""), `Household ${ws.id}`, "x", Date.now());
  db.run("INSERT INTO meta (key, value) VALUES (?, ?)", `vault.workspace:${ws.id}`, S.j({ railId: ws.id, request: { workspaceId: ws.id, owner: { signers: [], threshold: 1 }, rpIdHash: "0x", origin: "http://localhost:5175" }, credentialIds: [], createdAt: Date.now(), createdBy: ws.id }));
  return db;
};

before(async () => {
  const [core, ev, ver, cb] = await Promise.all([import(join(SERVER, "core.ts")), import(join(SERVER, "evidence.ts")), import(join(SERVER, "evidence-verify.ts")), import(join(SERVER, "chain-books.ts"))]);
  books = { compare: cb.compareChainBooks };
  process.env.QED_RAIL_URL = `http://127.0.0.1:${HTTP}`;
  S = { verifyOnChain: ver.verifyOnChain, sealCase: ver.sealCase, j: core.j, openDb: core.openDb, assembleCase: ev.assembleCase, listCases: ev.listCases, verifyCase: ver.verifyCase };
  t = await startHost("clearing-evidence", PORT, { heartbeatMs: 3_600_000 }); srv = createRailServer(t.host, { token: TOKEN, port: HTTP }); await new Promise<void>((r) => srv.listen(HTTP, "127.0.0.1", () => r())); });
after(async () => { await new Promise((r) => srv?.close(r)); await t?.stop(); });

test("each clearing step is an evidence case: listed, assembled from the wallet service, sealed and verified; one changed figure fails verification", async () => {
  const A = await house("ev-a"), B = await house("ev-b"), C = await house("ev-c"), D = await house("ev-d");
  const owe = async (debtor: Rail, creditor: Rail, amount: string, memo: string) => {
    const c = await act(creditor, "clearing-claim", { debtor: acct(debtor), amount, dueInDays: 7, memo });
    ok(c);
    const k = c.result!.evidence as { claim: ClearingClaim; signature: Hex };
    const i = await act(debtor, "clearing-issue", { claim: k.claim, signature: k.signature });
    ok(i);
    return { claimJob: c.id, issueJob: i.id, obligationId: String((i.result!.evidence as { obligationId: string }).obligationId) };
  };
  const ab = await owe(A, B, "10.12", "groceries");
  await owe(B, C, "8.50", "fuel");
  await owe(C, A, "7.25", "streaming");
  const net = await C.waitForJob(C.submit("clearing-net", await C.clearing.netParams({}), "ev-net-0001").jobId);
  ok(net);
  const pay = await act(A, "clearing-pay", { obligationId: ab.obligationId });
  ok(pay);
  ok(await act(D, "clearing-claim", { debtor: acct(A), amount: "1.00", dueInDays: 1, memo: "never accepted" }));
  const leave = await act(D, "clearing-leave");
  ok(leave);
  const steps: [Rail, string, string, RegExp][] = [
    [B, ab.claimJob, "claim", /Signed a claim of 10\.12 tINR/],
    [A, ab.issueJob, "acceptance", /Accepted obligation #1/],
    [C, net.id, "netting", /Netting round 1: cancelled 21\.75 tINR/],
    [A, pay.id, "payment", /Paid obligation #1: 2\.87 tINR/],
    [D, leave.id, "leaving", /Left the clearing house/],
  ];
  for (const [ws, jobId, what, title] of steps) {
    const db = dbFor(ws), V = source(ws);
    const listed = (await S.listCases(db, ws.id, V)).cases.find((x) => x.id === `vault.${jobId}`);
    assert.ok(listed, `the ${what} is listed as a case`);
    assert.match(listed!.title, title);
    const c = await S.assembleCase({ db, workspaceId: ws.id, vault: V, now: Date.now() }, `vault.${jobId}`);
    const v = S.verifyCase(c);
    assert.equal(v.ok, true, `the ${what}'s case verifies: ${v.failures.join("; ")}`);
    const bad = structuredClone(c) as any;
    const sec = Object.keys(bad.sections).find((k) => JSON.stringify(bad.sections[k]).includes(jobId))!;
    bad.sections[sec] = JSON.parse(JSON.stringify(bad.sections[sec]).replace(jobId, `${jobId.slice(0, -4)}0000`));
    assert.equal(S.verifyCase(bad).ok, false, `the ${what}'s case fails once one figure in section ${sec} is changed`);
    // F-10: re-read on the chain, every transaction, and a re-sealed tamper of each of its fields fails there
    const rpc = (m: string, p: unknown[]) => ws.pub.request({ method: m as never, params: p as never });
    const txs = ((c.sections["6"] ?? {}).transactions ?? []) as any[];
    const on = await S.verifyOnChain(c, rpc);
    assert.equal(on.ok, true, `the ${what}: ${on.failures.join("; ")}`);
    if (!txs.length) { assert.equal(what, "leaving", "only leaving sends nothing"); continue; }
    assert.deepEqual([on.chain?.reRead, on.chain?.notFound, on.chain?.notChecked], [txs.length, 0, 0], `the ${what}: every transaction re-read on the chain`);
    // D-245: the receipt records the owner account's own events too, so every step is compared in full. D-259 (F-15): this
    // harness holds no approval records (they are the API's), so an execution the owner account recorded with approvers
    // reads "who approved was not checked"; the relayer's netting has no Executed event and reads verified
    assert.equal(on.chain?.verdict, what === "netting" ? "verified" : "approvers-unchecked", `the ${what}: ${on.chain?.words}`);
    assert.ok(txs.every((x) => x.chain === "vault"), `the ${what}: its transactions are labelled the vault's chain`);
    const fields: [string, (x: any) => void][] = [
      ["status", (x) => (x.status = x.status === "success" ? "reverted" : "success")], ["block", (x) => (x.block = String(BigInt(x.block) + 1n))],
      ["from", (x) => (x.from = getAddress(`0x${"12".repeat(20)}`))], ["to", (x) => (x.to = getAddress(`0x${"34".repeat(20)}`))], ["gasUsed", (x) => (x.gasUsed = String(BigInt(x.gasUsed) + 1n))],
      ["an event figure", (x) => { const e = x.events.find((y: any) => Object.keys(y.args ?? {}).length); const k = Object.keys(e.args)[0]!; e.args[k] = typeof e.args[k] === "string" && /^\d+$/.test(e.args[k]) ? String(BigInt(e.args[k]) + 1n) : getAddress(`0x${"56".repeat(20)}`); }],
      ["relabelled ephemeral with a false status (F-11)", (x) => { x.chain = "ephemeral"; x.status = x.status === "success" ? "reverted" : "success"; }],
    ];
    for (const [field, change] of fields) {
      const t2 = structuredClone(c) as any;
      change(t2.sections["6"].transactions[t2.sections["6"].transactions.length - 1]);
      const { hashes: _h, ...unsealed } = t2;
      const r = await S.verifyOnChain(S.sealCase(unsealed), rpc);
      assert.equal(r.ok, false, `the ${what}/${field}: the chain catches the re-sealed tamper`);
    }
  }
});

test("the wallet's chain books record the clearing payment and agree with the chain: the vault's balance and the owner account's, for the payer and the payee", async () => {
  for (const id of ["ev-a", "ev-b"]) {
    const ws = t.host.workspace(id)!, db = dbFor(ws);
    const c = await books.compare({ dbPath: (db as any).__path }, db, ws.id, Date.now());
    const tinr = c.assets.find((a) => a.symbol === "tINR");
    assert.equal(c.state, "agrees", `${id}: ${c.why ?? JSON.stringify(c.assets)}`);
    assert.equal(tinr?.difference, "0", `${id}: books ${tinr?.books}, chain ${tinr?.chain}`);
    const paid = db.get("SELECT COUNT(*) n FROM chain_movements WHERE user_id = ?", ws.id) as { n: number };
    assert.ok(paid.n > 0, "the movements were booked");
  }
});

test("F-9: with Settle up switched off, a debt already accepted is not stranded: the member reads it, pays it and leaves; nothing new can be asked, accepted or netted", async () => {
  const C2 = await import(join(SERVER, "clearing.ts"));
  const { passkeyApproval } = await import("./passkey.ts");
  const E = await house("off-e"), F = await house("off-f"), G = await house("off-g");
  const c = await act(F, "clearing-claim", { debtor: acct(E), amount: "6.00", dueInDays: 7, memo: "open when switched off" });
  ok(c);
  const k = c.result!.evidence as { claim: ClearingClaim; signature: Hex };
  const issued = await act(E, "clearing-issue", { claim: k.claim, signature: k.signature });
  ok(issued);
  const id = String((issued.result!.evidence as { obligationId: string }).obligationId);
  const pending = await act(G, "clearing-claim", { debtor: acct(F), amount: "2.00", dueInDays: 7, memo: "asked before the switch" });
  ok(pending);
  // switched off
  const dbE = dbFor(E), dbF = dbFor(F);
  const off = (db: any) => ({ dbPath: db.__path, settleUp: false });
  const who = (ws: Rail) => ({ workspaceId: ws.id, personId: ws.id, role: "owner", session: { id: "s", userId: ws.id } });
  const view = await C2.clearingView(off(dbE), dbE, who(E));
  assert.deepEqual([view.offered, view.closed, view.obligations.map((o: any) => [o.id, o.role, o.outstanding, o.open])], [false, true, [[id, "debtor", "600", true]]]);
  assert.match(String(view.closedWords), /closed on this installation: nothing new can be asked for, accepted or netted/);
  assert.equal((await C2.clearingOffer(off(dbE), dbE, E.id)).closed, true, "the links still lead the member to what it owes");
  const notOffered = (e: any) => e?.code === "not_offered";
  await assert.rejects(() => C2.claimClearing(off(dbF), dbF, who(F), { debtor: "@offe", amount: "1.00", dueInDays: 1, memo: "new" }, Date.now()), notOffered);
  await assert.rejects(() => C2.acceptClearingClaim(off(dbF), dbF, who(F), String((pending.result!.evidence as { claimHash: string }).claimHash), Date.now()), notOffered);
  await assert.rejects(() => C2.netClearing(off(dbE), dbE, who(E), { key: "switched-off-0001" }, Date.now()), notOffered);
  // paying what is owed still works, through the server and the passkey, and so does leaving
  const [v0, f0] = [await E.bal(E.a.asset!, E.a.vault), await E.bal(E.a.asset!, acct(F))];
  const pay = await C2.payClearing(off(dbE), dbE, who(E), id, Date.now());
  const pj = await E.waitForJob((await E.executeChecked(pay.proposal.id, passkeyApproval(pay.proposal, [signer.get(E.id)!], E.now()), "off-pay-00001")).jobId);
  ok(pj);
  assert.deepEqual([v0 - (await E.bal(E.a.asset!, E.a.vault)), (await E.bal(E.a.asset!, acct(F))) - f0], [600n, 600n], "paid from E's vault to F's account");
  const leave = await C2.leaveClearing(off(dbE), dbE, who(E), Date.now());
  ok(await E.waitForJob((await E.executeChecked(leave.proposal.id, passkeyApproval(leave.proposal, [signer.get(E.id)!], E.now()), "off-leave-0001")).jobId));
  assert.equal((await C2.clearingView(off(dbE), dbE, who(E))).left, true);
});

test("F-13 on every kind of case this chain makes: each re-reads verified; a swap of two address fields, every event dropped, and any single-field change to any event, re-sealed, fails against the chain; the decoding order equals the wallet service's", async () => {
  const { ALL_ABIS } = await import("../vendor/agent/src/chain.ts");
  const abis = await import(join(SERVER, "event-abis.ts"));
  assert.deepEqual(abis.RECORDED.map((x: { abi: unknown }) => x.abi), ALL_ABIS, "the verifier decodes with exactly the wallet service's ABIs, in its order");
  const re = await import("../rail/receipt-events.ts");
  assert.deepEqual(abis.RECORDED.map((x: { contract: string }) => x.contract), [...re.RELEASE_NAMES], "the receipts and the verifier name the release's contracts alike");
  assert.deepEqual(abis.ownAbis().map((x: { contract: string; abi: unknown }) => [x.contract, x.abi]), re.ownContractAbis().map((x) => [x.contract, x.abi]), "and QED's own contracts, with the same ABIs, in the same order");
  const P = await house("kinds-p"), Q = await house("kinds-q");
  const PROBLEM = { kind: "custom", assets: [{ name: "Alpha", volatilityBps: 1500 }, { name: "Beta", volatilityBps: 3000 }] };
  const q = await act(P, "escrow-quote", { client: Q.a.ownerAccount, price: "20.00", deliverWithinHours: 2, validForMinutes: 60, problem: PROBLEM, title: "kinds" });
  ok(q);
  const qe = q.result!.evidence as { quote: unknown; signature: Hex; spec: Hex };
  const fund = await act(Q, "escrow-fund", { quote: qe.quote, signature: qe.signature, spec: qe.spec });
  ok(fund);
  const deliver = await act(P, "escrow-deliver", { jobId: String((fund.result!.evidence as { escrowJobId: string }).escrowJobId) });
  ok(deliver);
  const kinds: [Rail, string, string][] = [[P, P.jobs(200).find((x) => x.kind === "provision")!.id, "provisioning"], [Q, fund.id, "Earn: escrow funded"], [P, deliver.id, "Earn: escrow delivered and settled"]];
  const mandate = await act(P, "mandate", { maxPerPayment: "25" }).catch(() => null);
  if (mandate?.result?.outcome === "executed") { const conv = await act(P, "convert", { amount: "5" }).catch(() => null); if (conv?.result?.outcome === "executed") kinds.push([P, conv.id, "the wallet: a conversion"]); }
  // D-245: a set-aside, and a change scheduled behind the owner account's delay and then cancelled by its other passkey
  ok(await act(P, "ring-fence", { creditor: "CloudCo", amount: "2.00", dueInDays: 1 }));
  kinds.push([P, P.jobs(200).find((x) => x.kind === "ring-fence")!.id, "a set-aside"]);
  const a2 = new SoftwarePasskey(), b2 = new SoftwarePasskey();
  const Wt = await t.workspace("kinds-two-keys", [a2, b2], 1);
  ok(await t.act(Wt, "provision", {}, [a2]));
  const sch = await t.act(Wt, "rotate-key", { role: "operator" }, [a2]);
  assert.equal(sch.result?.outcome, "scheduled", sch.error ?? "");
  const pend = (await Wt.scheduled()).find((x) => x.status === "pending")!;
  const can = await t.act(Wt, "cancel-change", { changeId: pend.changeId }, [b2]);
  ok(can);
  kinds.push([Wt, sch.id, "a scheduled change"], [Wt, can.id, "its cancellation"]);
  // the clearing steps of the first test
  for (const [id, step] of [["ev-a", "clearing-issue"], ["ev-c", "clearing-net"], ["ev-a", "clearing-pay"]] as const) { const w = t.host.workspace(id)!; kinds.push([w, w.jobs(200).find((x) => x.kind === step)!.id, `clearing: ${step}`]); }
  const seen: string[] = [], classes: string[] = [];
  for (const [ws, jobId, what] of kinds) {
    const db = dbFor(ws), rpc = (m: string, p: unknown[]) => ws.pub.request({ method: m as never, params: p as never });
    const c = await S.assembleCase({ db, workspaceId: ws.id, vault: source(ws), now: Date.now() }, `vault.${jobId}`);
    const on = await S.verifyOnChain(c, rpc);
    // sent by the service's own keys (no Executed): verified; through the owner account: its approvers were not checked here
    const viaKeys = /conversion|clearing-net|cancellation/.test(what); // a cancellation is QEDOwnerAccount.cancel: no Executed event
    assert.equal(on.chain?.verdict, viaKeys ? "verified" : "approvers-unchecked", `${what}: ${on.chain?.words}; ${on.failures.join("; ")}`);
    classes.push(`${what}: ${on.chain?.verdict} (${on.chain?.words})`);
    const reseal = (x: any) => { const { hashes: _h, ...u } = x; return S.sealCase(u); };
    const txs = c.sections["6"].transactions as { events: { name: string; args: Record<string, unknown> }[] }[];
    for (let ti = 0; ti < txs.length; ti++) {
      if (!txs[ti]!.events.length) continue;
      const fails = async (label: string, m: (x: any) => void) => { const f = structuredClone(c) as any; m(f.sections["6"].transactions[ti]); const r = await S.verifyOnChain(reseal(f), rpc); assert.equal(r.ok, false, `${what}: ${label} passed the chain`); };
      await fails("every event dropped", (x) => { x.events = []; });
      const evs = txs[ti]!.events as { contract?: string }[];
      await fails("an event added", (x) => { x.events.push(structuredClone(x.events[0])); });
      if (evs.length >= 2) await fails("two events reordered", (x) => { [x.events[0], x.events[1]] = [x.events[1], x.events[0]]; });
      for (let ei = 0; ei < evs.length; ei++) await fails(`event ${ei + 1} moved to another contract`, (x) => { x.events[ei].contract = x.events[ei].contract === "QEDOwnerAccount" ? "QEDDisputeEscrow" : "QEDOwnerAccount"; });
      for (let ei = 0; ei < txs[ti]!.events.length; ei++) {
        const e = txs[ti]!.events[ei]!, keys = Object.keys(e.args), addrs = keys.filter((k) => /^0x[0-9a-fA-F]{40}$/.test(String(e.args[k])) && String(e.args[k]).toLowerCase() !== String(e.args[keys.find((j) => j !== k && /^0x[0-9a-fA-F]{40}$/.test(String(e.args[j]))) ?? k]).toLowerCase());
        if (addrs.length >= 2) { await fails(`${e.name}.${addrs[0]} and ${e.name}.${addrs[1]} swapped`, (x) => { const a = x.events[ei].args; [a[addrs[0]!], a[addrs[1]!]] = [a[addrs[1]!], a[addrs[0]!]]; }); seen.push(`${what}: ${e.name} (${addrs[0]}/${addrs[1]} swapped)`); }
        for (const k of keys) await fails(`${e.name}.${k} changed`, (x) => { const a = x.events[ei].args, v = a[k]; a[k] = typeof v === "boolean" ? !v : /^-?\d+$/.test(String(v)) ? String(BigInt(String(v)) + 1n) : /^0x[0-9a-fA-F]{40}$/.test(String(v)) ? getAddress(`0x${"ab".repeat(20)}`) : /^0x[0-9a-fA-F]+$/.test(String(v)) ? `${String(v).slice(0, -1)}${String(v).endsWith("0") ? "1" : "0"}` : `${String(v)}x`; });
      }
    }
    seen.push(`${what}: ${txs.flatMap((x) => x.events.map((e) => e.name)).join(", ")}`);
  }
  console.log(`F-13 kinds:\n  ${seen.join("\n  ")}`);
  console.log(`F-14 classes:\n  ${classes.join("\n  ")}`);
  assert.ok(seen.some((x) => /clearing-issue: Issued \(debtor\/creditor swapped\)/.test(x)), "the acceptance's Issued debtor and creditor swapped is caught");
  assert.ok(seen.some((x) => /clearing-pay: Transfer \(from\/to swapped\)/.test(x)), "the payment's Transfer from and to swapped is caught");
});

test("D-245: a receipt stored before QED kept its own contracts' events is never rewritten (the store refuses) and its case stays partly compared, and says why", async () => {
  const P = t.host.workspace("kinds-p")!;
  const job = P.jobs(200).find((x) => x.kind === "provision")!;
  const hash = (P.store.db.prepare("SELECT tx_hash FROM receipts WHERE job_id = ? LIMIT 1").get(job.id) as { tx_hash: string }).tx_hash;
  assert.throws(() => P.store.db.prepare("UPDATE receipts SET events = '[]' WHERE tx_hash = ?").run(hash), /append-only/, "a stored receipt is never rewritten");
  // a case as the assembler made it before D-245: format v1, the release's events only, without their contract
  const c = await S.assembleCase({ db: dbFor(P), workspaceId: P.id, vault: source(P), now: Date.now() }, `vault.${job.id}`);
  const old = structuredClone(c) as any;
  old.format = "qed-evidence-case/v1";
  for (const tx of old.sections["6"].transactions) { delete tx.eventsRecorded; tx.events = tx.events.filter((e: any) => !["QEDOwnerAccount", "QEDDisputeEscrow", "QEDBountyBoard"].includes(e.contract)).map(({ contract: _c, ...e }: any) => e); }
  const { hashes: _h, ...unsealed } = old;
  const sealed = S.sealCase(unsealed);
  assert.equal(S.verifyCase(sealed).ok, true, "an old-format case verifies offline as before");
  const on = await S.verifyOnChain(sealed, (m: string, p: unknown[]) => P.pub.request({ method: m as never, params: p as never }));
  assert.equal(on.chain?.verdict, "partly", on.chain?.words);
  assert.match(String(on.chain?.words), /recorded before QED kept its own contracts' events\), so NOT verified against the chain/);
});
