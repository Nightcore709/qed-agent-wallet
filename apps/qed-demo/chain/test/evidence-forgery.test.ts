/**
 * Re-review of the F-13 fix (server/evidence-verify.ts verifyOnChain with server/event-abis.ts decodeLog), 28 Nov 2026,
 * qed-solidity-security. Tests only. Findings: docs/research/qed-solidity-security/20261128-clearing-review.md,
 * "Re-review 3". A test titled FINDING asserts today's behaviour and passes while the finding stands.
 *
 *   1. The decoder against viem as an oracle on crafted logs: negative ints, empty and long bytes and strings, a tuple[]
 *      of two, an indexed dynamic field, an anonymous event, one topic 0 in two ABIs.
 *   2. Forgeries on case kinds the author did not cover: a passkey mandate with its transaction and a wallet payment.
 *   3. A transaction whose only logs come from QED's own contracts (a scheduled change cancelled: the owner account's
 *      events): decoded, not compared, and what the verdict then says.
 *
 * Ports: QED_TEST_ANVIL_PORT (default 11914) and the next; the wallet service's HTTP on +8.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import { decodeEventLog, encodeAbiParameters, encodeEventTopics, getAddress, toHex, type Abi } from "viem";
import { key, startHost, testPort, type TestHost } from "./helpers.ts";
import { SoftwarePasskey } from "./passkey.ts";
import { createRailServer } from "../rail/http.ts";
import type { Rail } from "../rail/host.ts";
import type { Job } from "../types.ts";

const PORT = Number(process.env.QED_TEST_ANVIL_PORT ?? 11914);
const HTTP = testPort(PORT + 8), TOKEN = "evidence-forgery-token-0000000001";
const SERVER = join(import.meta.dirname, "..", "..", "server");
let t: TestHost, srv: Server, core: any, ev: any, ver: any, abis: any;
const ok = (j: Job, outcome = "executed") => assert.equal(j.result?.outcome, outcome, `${j.kind}: ${j.error ?? j.result?.summary}`);

before(async () => {
  [core, ev, ver, abis] = await Promise.all([import(join(SERVER, "core.ts")), import(join(SERVER, "evidence.ts")), import(join(SERVER, "evidence-verify.ts")), import(join(SERVER, "event-abis.ts"))]);
  process.env.QED_RAIL_URL = `http://127.0.0.1:${HTTP}`;
  t = await startHost("evidence-forgery", PORT, { economyAnvilPort: PORT + 1, heartbeatMs: 3_600_000 });
  srv = createRailServer(t.host, { token: TOKEN, port: HTTP });
  await new Promise<void>((r) => srv.listen(HTTP, "127.0.0.1", () => r()));
});
after(async () => { await new Promise((r) => srv?.close(r)); await t?.stop(); });

test("the decoder agrees with viem on crafted logs; an indexed dynamic field and an anonymous event are not decoded (so 'not checked'); one topic 0 in two ABIs decodes with the first", () => {
  const abi = [
    { type: "event", name: "Ints", inputs: [{ name: "a", type: "int256", indexed: true }, { name: "b", type: "int64", indexed: false }, { name: "c", type: "uint8", indexed: false }] },
    { type: "event", name: "Dyn", inputs: [{ name: "who", type: "address", indexed: true }, { name: "e", type: "bytes", indexed: false }, { name: "s", type: "string", indexed: false }, { name: "l", type: "bytes", indexed: false }] },
    { type: "event", name: "Tup", inputs: [{ name: "id", type: "uint256", indexed: true }, { name: "xs", type: "tuple[]", indexed: false, components: [{ name: "k", type: "bytes32" }, { name: "v", type: "uint256" }] }, { name: "ds", type: "tuple[]", indexed: false, components: [{ name: "n", type: "string" }, { name: "q", type: "uint256" }] }] },
    { type: "event", name: "IdxStr", inputs: [{ name: "s", type: "string", indexed: true }] },
    { type: "event", name: "Anon", anonymous: true, inputs: [{ name: "x", type: "uint256", indexed: false }] },
  ] as const satisfies Abi;
  const set = [{ contract: "Crafted", abi }];
  const log = (name: string, args: Record<string, unknown>) => {
    const e = abi.find((x) => x.name === name)!;
    const topics = encodeEventTopics({ abi, eventName: name as never, args: args as never }) as string[];
    const plain = e.inputs.filter((i: any) => !i.indexed);
    const data = encodeAbiParameters(plain as never, plain.map((i: any) => args[i.name]) as never);
    return { topics, data };
  };
  const norm = (v: unknown): unknown => (typeof v === "bigint" || typeof v === "number" ? v.toString() : typeof v === "string" ? v.toLowerCase() : Array.isArray(v) ? v.map(norm) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, norm(x)])) : v);
  const cases: [string, Record<string, unknown>][] = [
    ["Ints", { a: -5n, b: -(2n ** 63n), c: 255n }],
    ["Dyn", { who: getAddress(`0x${"aa".repeat(20)}`), e: "0x", s: "a string longer than thirty-two bytes, with ünïcödé", l: toHex(new Uint8Array(70).map((_, i) => i)) }],
    ["Tup", { id: 7n, xs: [{ k: `0x${"01".repeat(32)}`, v: 1n }, { k: `0x${"02".repeat(32)}`, v: 2n }], ds: [{ n: "", q: 3n }, { n: "x".repeat(40), q: 4n }] }],
  ];
  for (const [name, args] of cases) {
    const l = log(name, args);
    const mine = abis.decodeLog(set, l);
    const oracle = decodeEventLog({ abi, data: l.data as never, topics: l.topics as never });
    assert.ok(mine, `${name}: decoded`);
    assert.deepEqual(norm(mine.args), norm(oracle.args), `${name}: the same as viem`);
  }
  // malformed logs are refused (so "not checked"): an out-of-width integer, an address with non-zero padding, trailing data
  {
    const good = log("Ints", { a: 1n, b: 2n, c: 3n });
    const d = good.data.slice(2);
    const wide = { topics: good.topics, data: `0x${d.slice(0, 64)}${(256n).toString(16).padStart(64, "0")}` };
    assert.equal(abis.decodeLog(set, wide), null, "uint8 of 256");
    assert.equal(abis.decodeLog(set, { topics: good.topics, data: `${good.data}${"00".repeat(32)}` }), null, "trailing data");
    const dyn = log("Dyn", { who: getAddress(`0x${"aa".repeat(20)}`), e: "0x", s: "x", l: "0x01" });
    const padded = [dyn.topics[0]!, `0x${"ff".repeat(12)}${"aa".repeat(20)}`];
    assert.equal(abis.decodeLog(set, { topics: padded, data: dyn.data }), null, "address with non-zero padding");
  }
  // an indexed string is a hash in its topic: not decodable as a value, so the log is "not checked", never a mismatch
  assert.equal(abis.decodeLog(set, log("IdxStr", { s: "hello" })), null);
  // an anonymous event has no topic 0 to look up
  assert.equal(abis.decodeLog(set, { topics: [], data: encodeAbiParameters([{ type: "uint256" }], [1n]) }), null);
  // one topic 0 in two ABIs: the first in the list names it
  const twin = [{ contract: "First", abi }, { contract: "Second", abi }];
  assert.equal(abis.decodeLog(twin, log("Ints", { a: 1n, b: 2n, c: 3n })).contract, "First");
  // every event of the recorded and own ABIs: no indexed dynamic field, no anonymous event (the author's claim holds for this list)
  for (const { contract, abi: a } of [...abis.RECORDED, ...abis.ownAbis()]) for (const e of a as any[]) {
    if (e.type !== "event") continue;
    assert.ok(!e.anonymous, `${contract}.${e.name} is not anonymous`);
    for (const i of e.inputs) if (i.indexed) assert.ok(!/^(string|bytes)$|\[|tuple/.test(i.type), `${contract}.${e.name}.${i.name} indexed is static`);
  }
});

function harness(ws: Rail) {
  const get = async (path: string) => { const r = await fetch(`http://127.0.0.1:${HTTP}/workspaces/${ws.id}${path}`, { headers: { Authorization: `Bearer ${TOKEN}` } }); const b = await r.json(); if (!r.ok) throw Object.assign(new Error(String(b.message ?? r.status)), { status: r.status }); return b; };
  const READS: Record<string, (q: Record<string, string>) => string> = { decisions: (q) => (q.jobId ? `/decisions?jobId=${q.jobId}` : `/decisions?limit=${q.limit ?? 50}`), "decisions-verify": () => "/decisions/verify", capabilities: () => "/language/capabilities" };
  const overview = async () => ({ available: true, health: await (await fetch(`http://127.0.0.1:${HTTP}/health`)).json(), workspace: await get(""), state: await get("/state") });
  const source = { overview, read: (name: string, q: Record<string, string> = {}) => get(READS[name] ? READS[name]!(q) : `/${name}${q.limit ? `?limit=${q.limit}` : ""}`), item: (what: string, id: string) => get(`/${what}/${id}`) };
  const dir = mkdtempSync(join(tmpdir(), "qed-evidence-forgery-"));
  writeFileSync(join(dir, "rail.token"), TOKEN, { mode: 0o600 });
  const db = core.openDb(join(dir, "qed.db"));
  db.run("INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?, ?, ?, ?, ?)", ws.id, ws.id.replace(/[^a-z0-9]/g, ""), `Household ${ws.id}`, "x", Date.now());
  db.run("INSERT INTO meta (key, value) VALUES (?, ?)", `vault.workspace:${ws.id}`, core.j({ railId: ws.id, request: { workspaceId: ws.id, owner: { signers: [], threshold: 1 }, rpIdHash: "0x", origin: "http://localhost:5175" }, credentialIds: [], createdAt: Date.now(), createdBy: ws.id }));
  const rpc = (method: string, params: unknown[]) => ws.pub.request({ method: method as never, params: params as never });
  const assemble = (jobId: string) => ev.assembleCase({ db, workspaceId: ws.id, vault: source, now: Date.now() }, `vault.${jobId}`);
  const reseal = (x: any) => { const { hashes: _h, ...u } = x; return ver.sealCase(u); };
  return { assemble, rpc, reseal };
}

test("forgeries on a wallet payment and a set-aside (a passkey mandate sends no transaction: no chain verdict): each re-sealed change of an event field, a dropped event, two events reordered, an event moved to another contract is caught on the chain", async (t2) => {
  const k = new SoftwarePasskey();
  const W = await t.workspace("forge-w", [k]);
  ok(await t.act(W, "provision", {}, [k]));
  const mandate = await t.act(W, "mandate", { maxPerPayment: "25" }, [k]);
  ok(mandate);
  const pay = await t.act(W, "pay", { payee: "CloudCo", amount: "1.23" }, [k]);
  ok(pay);
  const fence = await t.act(W, "ring-fence", { creditor: "CloudCo", amount: "2.00", dueInDays: 1 }, [k]);
  ok(fence);
  const H = harness(W);
  for (const [what, job] of [["mandate", mandate], ["payment", pay], ["set-aside", fence]] as const) {
    const c = await H.assemble(job.id);
    const txs = c.sections["6"].transactions as any[];
    const on = await ver.verifyOnChain(c, H.rpc);
    t2.diagnostic(`${what}: ${txs.length} transaction(s), events ${txs.map((x) => x.events.map((e: any) => e.name).join("+")).join(" | ")}; ${on.chain?.words}`);
    assert.equal(ver.verifyCase(c).ok, true);
    if (!txs.length) { assert.deepEqual([on.chain?.verified, on.chain?.words], [false, "no chain record to check"], `${what}: no transaction, no chain verdict`); continue; }
    // D-244: a transaction with events of QED's own contracts that are not compared is "partly compared", never verified
    const ownN = (await Promise.all(txs.map((x) => W.pub.getTransactionReceipt({ hash: x.hash })))).flatMap((r) => r.logs).filter((l) => !abis.decodeLog(abis.RECORDED, l) && abis.decodeLog(abis.ownAbis(), l)).length;
    assert.equal(on.ok, true, `${what}: the true case agrees with the chain`);
    // D-245: a receipt recorded now carries QED's own contracts' events and is verified in full; one recorded before stays partly compared
    const full = txs.every((x) => !ownN || x.eventsRecorded === "release-and-qed");
    // D-259: an execution with approvers and no signature for its digest in the case is never verified. This harness holds no
    // API approval records, so the honest verdict is asserted: "approvers-unchecked" when the receipt has an Executed with approvers
    const execWithApprovers = (await Promise.all(txs.map((x) => W.pub.getTransactionReceipt({ hash: x.hash })))).flatMap((r) => r.logs).some((l) => { const d = abis.decodeLog(abis.ownAbis(), l); return d?.name === "Executed" && (d.args.approvers as unknown[]).length > 0; });
    const want = !full ? ["partly", false] : execWithApprovers ? ["approvers-unchecked", false] : ["verified", true];
    assert.deepEqual([on.chain?.verdict, on.chain?.verified], want, `${what}: ${ownN} own-contract event(s); recorded ${txs.map((x) => x.eventsRecorded).join(",")}; ${on.chain?.words}`);
    assert.equal(full, true, `${what}: a receipt recorded now records QED's own events`);
    const tx = txs.findIndex((x) => x.events.length > 0);
    assert.ok(tx >= 0, `${what}: a transaction with events`);
    const forgeries: [string, (x: any) => boolean][] = [
      ["a numeric field +1", (x) => { for (const e of x.events) for (const [f, v] of Object.entries(e.args ?? {})) if (typeof v === "string" && /^\d+$/.test(v)) { e.args[f] = String(BigInt(v) + 1n); return true; } return false; }],
      ["an address field changed", (x) => { for (const e of x.events) for (const [f, v] of Object.entries(e.args ?? {})) if (typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v)) { e.args[f] = getAddress(`0x${"9a".repeat(20)}`); return true; } return false; }],
      ["an event dropped", (x) => { if (!x.events.length) return false; x.events.pop(); return true; }],
      ["two events reordered", (x) => { if (x.events.length < 2) return false; [x.events[0], x.events[1]] = [x.events[1], x.events[0]]; return true; }],
      ["an event moved to another contract", (x) => { if (!x.events.length) return false; x.events[0].address = getAddress(`0x${"7b".repeat(20)}`); return true; }],
      ["a field renamed", (x) => { const e = x.events.find((y: any) => Object.keys(y.args ?? {}).length); if (!e) return false; const f = Object.keys(e.args)[0]!; e.args[`${f}X`] = e.args[f]; delete e.args[f]; return true; }],
    ];
    for (const [name, change] of forgeries) {
      const bad = structuredClone(c) as any;
      if (!change(bad.sections["6"].transactions[tx])) { t2.diagnostic(`${what}: "${name}" not applicable`); continue; }
      const r = await ver.verifyOnChain(H.reseal(bad), H.rpc);
      assert.deepEqual([r.ok, r.chain?.verified, r.chain?.verdict], [false, false, "disagrees"], `${what}: "${name}" is caught on the chain`);
    }
  }
});

test("D-245: a transaction whose logs come only from QED's own contracts (a scheduled change, its cancellation) is compared in full when recorded now (the schedule, with approvers and no signature in this harness, reads approvers-unchecked; the cancellation is verified); as a receipt recorded before D-245 it is partly compared, its events counted, and says why", async (t2) => {
  const a = new SoftwarePasskey(), b = new SoftwarePasskey();
  const W = await t.workspace("forge-own", [a, b], 1);
  ok(await t.act(W, "provision", {}, [a]));
  const s = await t.act(W, "rotate-key", { role: "operator" }, [a]);
  assert.equal(s.result?.outcome, "scheduled", s.error ?? "");
  const pending = (await W.scheduled()).find((x) => x.status === "pending")!;
  const cancel = await t.act(W, "cancel-change", { changeId: pending.changeId }, [b]);
  ok(cancel);
  const H = harness(W);
  for (const [what, job] of [["schedule", s], ["cancel", cancel]] as const) {
    const c = await H.assemble(job.id);
    const txs = c.sections["6"].transactions as any[];
    const receipts = await Promise.all(txs.map((x) => W.pub.getTransactionReceipt({ hash: x.hash })));
    const own = receipts.flatMap((r) => r.logs).filter((l) => !abis.decodeLog(abis.RECORDED, l) && abis.decodeLog(abis.ownAbis(), l));
    const ownNames = own.map((l) => abis.decodeLog(abis.ownAbis(), l).name);
    const on = await ver.verifyOnChain(c, H.rpc);
    t2.diagnostic(`${what}: ${txs.length} transaction(s); logs only QED's own contracts decode: ${ownNames.join(", ") || "none"}; the case lists ${txs.map((x) => x.events.length).join("+")} event(s); ${on.chain?.words}`);
    assert.ok(own.length > 0, `${what}: its transaction logs events of QED's own contracts`);
    // D-245: recorded now, the owner account's events are in the case and compared: verified in full
    // D-259, honest verdict (no API approval records here): the schedule is an execution with approvers, so who approved is not
    // checked and it is not verified; the cancellation has no Executed (its ChangeCancelled names the cancelling signer) and is verified
    const hasExec = ownNames.includes("Executed");
    assert.deepEqual([on.ok, on.chain?.verified, on.chain?.verdict, on.chain?.notCompared], hasExec ? [true, false, "approvers-unchecked", 0] : [true, true, "verified", 0], `${what}: recorded now: ${on.chain?.words}`);
    // the same transaction as a receipt recorded before D-245 would hold it (no contract on its events, no own events): partly compared, and it says why
    const old = structuredClone(c) as any;
    for (const x of old.sections["6"].transactions) { x.eventsRecorded = "release"; x.events = x.events.filter((e: any) => e.contract !== "QEDOwnerAccount"); for (const e of x.events) delete e.contract; }
    const r = await ver.verifyOnChain(H.reseal(old), H.rpc);
    assert.deepEqual([r.ok, r.chain?.verified, r.chain?.verdict, r.chain?.notCompared], [true, false, "partly", own.length], `${what}: as an old receipt, partly compared with ${own.length} event(s) not compared`);
    assert.match(String(r.chain?.words), /QED's own contracts/);
  }
});
