/**
 * R15: clearing between households through the release's QEDClearing (rail/clearing.ts), on the shared local chain,
 * with three households A, B and C each owned by its own passkey, and A2, a second wallet of A's person (same passkey).
 *
 * Permitted, with an independent derivation of the figure:
 *   - the cycle A→B 10.12, B→C 8.50, C→A 7.25 tINR nets 3 × min(1012, 850, 725) = 2175 paise (21.75 tINR);
 *   - after it, A→B 2.87, B→C 1.25, A→C 3.00 and a new C→A 1.00: two cycles share C→A. By conservation x(A→B) = x(B→C),
 *     x(C→A) = x(A→B) + x(A→C), so the total is 2·x(C→A) + x(A→B) ≤ 2·100 + 100 = 300, reached only with x(A→C) = 0;
 *     the naive shortest-cycle netting (the release's greedyNetting) cancels 200.
 * Refused, each by one deciding condition: a non-maximal netting (NotProvablyMaximal), one that changes a net position
 * (NetPositionChanged), one that cuts below zero (ExceedsObligation), a replay after netting (IncompleteSnapshot), a stale
 * certificate (StaleAmount), a debt the debtor never approved (none exists; the creditor cannot issue it: not_the_debtor),
 * a tampered claim, a second token (wrong_token), a used claim, a self-obligation (QED and the contract), a claim between
 * one person's wallets (same_principal), a payment approved before a netting changed the debt, leaving with debts open.
 * R7 D7: every household's authority budget is the same at the end as at the start.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { getAddress, type Hex } from "viem";
import { key, startHost, type TestHost } from "./helpers.ts";
import { SoftwarePasskey } from "./passkey.ts";
import type { Rail } from "../rail/host.ts";
import type { AuthorityView, Job } from "../types.ts";
import type { ClearingClaim, NettingIn } from "../rail/clearing.ts";

const PORT = 9400;
let t: TestHost, A: Rail, B: Rail, C: Rail, A2: Rail;
const ak = new SoftwarePasskey(), bk = new SoftwarePasskey(), ck = new SoftwarePasskey();
const ok = (j: Job, outcome = "executed") => assert.equal(j.result?.outcome, outcome, `${j.kind}: ${j.error ?? j.result?.summary}`);
const refusal = (code: string, words?: RegExp) => (e: { code?: string; message?: string }) => { assert.equal(e.code, code, e.message); if (words) assert.match(e.message ?? "", words); return true; };
const signer = new Map<Rail, SoftwarePasskey>();
const act = (ws: Rail, kind: Parameters<TestHost["act"]>[1], params: Record<string, unknown> = {}) => t.act(ws, kind, params, [signer.get(ws)!]);
const acct = (ws: Rail) => getAddress(ws.a.ownerAccount!);
const clearingAddr = () => t.host.market!.clearing;
const readC = (fn: string, args: unknown[] = []) => A.read(clearingAddr(), A.v.abi.QEDClearingAbi, fn, args) as Promise<any>;
const tinr = (ws: Rail, who: `0x${string}`) => ws.bal(t.host.market!.inr, who);
const D7 = ["granted", "earned", "used", "held", "reserved", "budget", "available"] as const;
const budget = async (ws: Rail) => { const v = (await ws.cosigner.authority()) as AuthorityView; return Object.fromEntries(D7.map((k) => [k, String(v[k])])); };
const startBudgets: Record<string, Record<string, string>> = {};

/** The creditor signs a claim; returns what the debtor needs to accept it. */
async function claim(creditor: Rail, debtor: Rail, amount: string, memo: string) {
  const j = await act(creditor, "clearing-claim", { debtor: acct(debtor), amount, dueInDays: 14, memo });
  ok(j);
  return j.result!.evidence as { claim: ClearingClaim; signature: Hex; claimHash: Hex };
}
async function owe(debtor: Rail, creditor: Rail, amount: string, memo: string) {
  const c = await claim(creditor, debtor, amount, memo);
  const j = await act(debtor, "clearing-issue", { claim: c.claim, signature: c.signature });
  ok(j);
  return String((j.result!.evidence as { obligationId: string }).obligationId);
}
/** The wallet's netting: QED computes it, the relayer sends it (the route takes no netting: review F-5). */
async function net(ws: Rail) {
  return ws.waitForJob(ws.submit("clearing-net", await ws.clearing.netParams({}), key()).jobId);
}
const outstanding = async (id: string) => { const o = await readC("getObligation", [BigInt(id)]); return [BigInt(o.amount), o.open as boolean] as const; };
/** Anyone may send the contract a netting; this one is sent as an outside account would (eth_call): the contract's own refusal. */
const OUTSIDER = getAddress(`0x${"0b".repeat(20)}`);
async function refusedBy(netting: NettingIn, error: string, args?: string[]) {
  const d = await A.pub.simulateContract({ account: OUTSIDER, address: clearingAddr(), abi: A.v.abi.QEDClearingAbi, functionName: "net", args: [netting] } as never).then(() => null, (e: unknown) => A.v.chain.decodeRevert(e));
  assert.ok(d, `the contract accepted a netting expected to be refused with ${error}`);
  assert.equal(d!.name, error);
  if (args) assert.deepEqual(d!.args.map(String), args);
}

before(async () => {
  t = await startHost("clearing", PORT, { heartbeatMs: 3_600_000 });
  A = await t.workspace("house-a", [ak]); B = await t.workspace("house-b", [bk]); C = await t.workspace("house-c", [ck]);
  A2 = await t.workspace("house-a-second", [ak]); // A's person again: the same passkey
  for (const [ws, k] of [[A, ak], [B, bk], [C, ck], [A2, ak]] as const) { signer.set(ws, k); ok(await t.act(ws, "provision", {}, [k])); }
  for (const ws of [A, B, C, A2]) startBudgets[ws.id] = await budget(ws);
});
after(async () => { await t?.stop(); });

const ids: Record<string, string> = {};

test("joining and accepting debts: only the debtor's passkey creates a debt, over the creditor's exact signed claim, in one token", async () => {
  // a household that has not joined sees the terms and nothing else
  const v0 = await C.clearing.view();
  assert.deepEqual([v0.member, v0.obligations.length, v0.totals], [false, 0, null]);
  assert.equal(getAddress(await readC("asset")), getAddress(t.host.market!.inr), "the clearing house holds one asset: tINR");
  for (const ws of [A, B, C]) ok(await act(ws, "clearing-join"));
  await assert.rejects(() => A.propose({ kind: "clearing-join", params: {} }), refusal("already_member"));
  assert.equal(await readC("memberCount"), 3n);

  ids.ab = await owe(A, B, "10.12", "Groceries, November");
  ids.bc = await owe(B, C, "8.50", "School run fuel");
  ids.ca = await owe(C, A, "7.25", "Shared streaming");
  assert.deepEqual([ids.ab, ids.bc, ids.ca], ["1", "2", "3"]);

  // a claim the debtor never accepted is no debt; its creditor (or anyone else) cannot accept it in the debtor's place
  const unapproved = await claim(B, A, "50.00", "A debt A never accepted");
  assert.equal(await readC("openCount"), 3n, "the claim alone created nothing");
  await assert.rejects(() => B.propose({ kind: "clearing-issue", params: { claim: unapproved.claim, signature: unapproved.signature } }), refusal("not_the_debtor"));
  await assert.rejects(() => C.propose({ kind: "clearing-issue", params: { claim: unapproved.claim, signature: unapproved.signature } }), refusal("not_the_debtor"));
  // the debtor accepts exactly what was claimed: a changed amount fails the creditor's signature
  await assert.rejects(() => A.propose({ kind: "clearing-issue", params: { claim: { ...unapproved.claim, amount: "100" }, signature: unapproved.signature } }), refusal("claim_signature_invalid"));
  // one token: a claim in tUSD is refused, never converted
  await assert.rejects(() => A.propose({ kind: "clearing-issue", params: { claim: { ...unapproved.claim, token: getAddress(t.host.market!.usd) }, signature: unapproved.signature } }), refusal("wrong_token", /never across currencies/));
  // a claim is accepted once
  const first = (await A.clearing.view()).obligations.find((o) => o.id === ids.ab)!;
  const kept = B.store.meta<{ claim: ClearingClaim; signature: Hex }>(`clearing:claim:${first.memoHash}`)!;
  await assert.rejects(() => A.propose({ kind: "clearing-issue", params: { claim: kept.claim, signature: kept.signature } }), refusal("claim_used"));
  // a household cannot owe itself: QED refuses, and so does the contract
  await assert.rejects(() => A.propose({ kind: "clearing-claim", params: { debtor: acct(A), amount: "1", dueInDays: 1, memo: "self" } }), refusal("self_obligation"));
  const self = await A.pub.simulateContract({ account: acct(A), address: clearingAddr(), abi: A.v.abi.QEDClearingAbi, functionName: "issue", args: [acct(A), 1n, 0n, `0x${"0".repeat(64)}`] } as never).then(() => null, (e: unknown) => A.v.chain.decodeRevert(e).name);
  assert.equal(self, "SelfObligation");
  // two wallets of one person: no debt between them
  ok(await act(A2, "clearing-join"));
  await assert.rejects(() => A2.propose({ kind: "clearing-claim", params: { debtor: acct(A), amount: "5", dueInDays: 1, memo: "between my own wallets" } }), refusal("same_principal"));
  await assert.rejects(() => A.propose({ kind: "clearing-claim", params: { debtor: acct(A2), amount: "5", dueInDays: 1, memo: "between my own wallets" } }), refusal("same_principal"));
  // isolation: each member sees its own obligations; the claim addressed to A waits in A's view only
  const [va, vc, va2] = await Promise.all([A.clearing.view(), C.clearing.view(), A2.clearing.view()]);
  assert.deepEqual(va.obligations.map((o) => [o.id, o.role, o.counterparty]), [["1", "debtor", acct(B)], ["3", "creditor", acct(C)]]);
  assert.deepEqual(vc.obligations.map((o) => o.id), ["2", "3"]);
  assert.deepEqual([va2.member, va2.obligations.length], [true, 0]);
  assert.deepEqual(va.claims.incoming.map((c) => c.claim.memo), ["A debt A never accepted"]);
  assert.equal(vc.claims.incoming.length, 0);
  assert.equal(va.obligations[0]!.memo, "Groceries, November", "the memo is the creditor's claim, bound by its hash");
  await assert.rejects(() => C.propose({ kind: "clearing-pay", params: { obligationId: ids.ab } }), refusal("unknown_obligation"));
});

test("netting: QED's maximal netting of the cycle executes and cancels exactly 21.75 tINR; non-maximal, position-changing, below-zero, replayed and stale nettings are refused by the contract", async () => {
  const who = [A, B, C];
  const vaults0 = await Promise.all(who.map((w) => tinr(w, w.a.vault)));
  const accts0 = await Promise.all(who.map((w) => tinr(w, acct(w))));
  const snap = await A.clearing.snapshot();
  const cert = A.clearing.certify(snap.members, snap.list);
  // independent derivation: one cycle, so the most that can be cancelled is three times its smallest debt
  const expected = 3n * [1012n, 850n, 725n].reduce((m, v) => (v < m ? v : m));
  assert.equal(expected, 2175n);
  assert.deepEqual([cert.cleared, cert.bound, cert.report.ok], [expected, expected, true]);
  const base = cert.netting;
  // refused alternatives, each by the contract's own check; nothing is sent and nothing changes
  await refusedBy({ ...base, x: base.x.map((v) => v - 1n) }, "NotProvablyMaximal", ["2172", "2175"]);
  await refusedBy({ ...base, x: [725n, 724n, 725n] }, "NetPositionChanged");
  await refusedBy({ ...base, x: [726n, 726n, 726n] }, "ExceedsObligation", [ids.ca, "726", "725"]);
  assert.deepEqual([await readC("rounds"), await readC("grossOpen")], [0n, 1012n + 850n + 725n], "nothing changed");
  // the permitted netting: computed by QED, checked by the contract, relayed with no one's signature
  const j = await net(C);
  ok(j);
  const ev = j.result!.evidence as { cleared: string; reconciled: boolean; round: string };
  assert.deepEqual([ev.cleared, ev.reconciled, ev.round], ["2175", true, "1"]);
  assert.deepEqual(await outstanding(ids.ab), [287n, true]);
  assert.deepEqual(await outstanding(ids.bc), [125n, true]);
  assert.deepEqual(await outstanding(ids.ca), [0n, false]);
  const [pw, rec, pay] = (await readC("positions")) as [string[], bigint[], bigint[]];
  assert.deepEqual(pw.map((w, i) => [getAddress(w), rec[i]! - pay[i]!]).slice(0, 3), [[acct(A), -287n], [acct(B), 162n], [acct(C), 125n]], "net positions as before: A −10.12+7.25, B +10.12−8.50, C +8.50−7.25");
  assert.deepEqual(await Promise.all(who.map((w) => tinr(w, w.a.vault))), vaults0, "no vault moved");
  assert.deepEqual(await Promise.all(who.map((w) => tinr(w, acct(w)))), accts0, "no owner account moved");
  // replay of the applied certificate, and a second netting at once: one outcome
  await refusedBy(base, "IncompleteSnapshot", ["3", "2"]);
  ok(await net(B), "no-action");
  // a stale certificate: an obligation changed after it was made
  ids.ac = await owe(A, C, "3.00", "Birthday present share");
  await refusedBy(base, "StaleAmount", [ids.ab, "1012", "287"]);
  ok(await net(A), "no-action");
  assert.equal(await readC("rounds"), 1n, "exactly one netting applied");
  // the records: the netting is in each touched household's view and history, with its transaction
  const va = await A.clearing.view();
  assert.deepEqual(va.nettings.map((n) => [n.round, n.cancelledHere]), [["1", "1450"]], "A's two obligations lost 7.25 each");
  assert.ok(A.history(50).some((h) => h.kind === "clearing" && /Netting round 1/.test(h.title) && h.tx?.hash === j.result!.tx!.hash), "A has the line and the transaction");
  assert.ok((await A.receipt(j.result!.tx!.hash)).stored, "A can open the receipt");
  assert.equal((await A2.clearing.view()).nettings.length, 0, "A2 had nothing changed and sees nothing");
});

test("two cycles: the naive netting is refused, the maximal one cancels 3.00; a payment approved before the netting is refused, the remainder is paid from the debtor's vault", async () => {
  const payOld = await B.propose({ kind: "clearing-pay", params: { obligationId: ids.bc } });
  assert.equal(payOld.terms.amountRaw, "125");
  ids.ca2 = await owe(C, A, "1.00", "Bakery order");
  const snap = await A.clearing.snapshot();
  const cert = A.clearing.certify(snap.members, snap.list);
  const naive = A.v.netting.greedyNetting(snap.members.length, snap.list) as bigint[];
  assert.equal(naive.reduce((s, v) => s + v, 0n), 200n, "the shortest cycle first: C→A→C, 1.00 each way");
  assert.deepEqual([cert.cleared, cert.bound], [300n, 300n], "derived above: 2·100 + 100");
  await refusedBy({ ...cert.netting, x: naive }, "NotProvablyMaximal", ["200", "300"]);
  ok(await net(C));
  assert.deepEqual(await Promise.all([ids.ab, ids.bc, ids.ac, ids.ca2].map(outstanding)), [[187n, true], [25n, true], [300n, true], [0n, false]]);
  // the payment B approved for 1.25 would now take more than is owed: refused, nothing sent
  const vB0 = await tinr(B, B.a.vault), aC0 = await tinr(C, acct(C));
  const old = await B.waitForJob((await B.executeChecked(payOld.id, (await import("./passkey.ts")).passkeyApproval(payOld, [bk], B.now()), key())).jobId);
  ok(old, "refused");
  assert.match(old.result!.summary, /reduced it from 1\.25 tINR to 0\.25 tINR/);
  assert.deepEqual([await tinr(B, B.a.vault), await tinr(C, acct(C))], [vB0, aC0]);
  // only the debtor pays
  await assert.rejects(() => C.propose({ kind: "clearing-pay", params: { obligationId: ids.bc } }), refusal("not_the_debtor"));
  ok(await act(B, "clearing-pay", { obligationId: ids.bc }));
  assert.deepEqual([vB0 - (await tinr(B, B.a.vault)), (await tinr(C, acct(C))) - aC0], [25n, 25n], "0.25 from B's vault to C's owner account");
  assert.deepEqual(await outstanding(ids.bc), [0n, false]);
  const vA0 = await tinr(A, A.a.vault), aB0 = await tinr(B, acct(B));
  ok(await act(A, "clearing-pay", { obligationId: ids.ab }));
  assert.deepEqual([vA0 - (await tinr(A, A.a.vault)), (await tinr(B, acct(B))) - aB0], [187n, 187n]);
  await assert.rejects(() => A.propose({ kind: "clearing-pay", params: { obligationId: ids.ab } }), refusal("obligation_closed"));
  // leaving: not with debts open; with nothing open, QED takes no new claims to or from it
  await assert.rejects(() => C.propose({ kind: "clearing-leave", params: {} }), refusal("obligations_open", new RegExp(`#${ids.ac}`)));
  ok(await act(A2, "clearing-leave"));
  await assert.rejects(() => B.propose({ kind: "clearing-claim", params: { debtor: acct(A2), amount: "1", dueInDays: 1, memo: "after leaving" } }), refusal("member_left"));
});

test("R7 D7: joining, claims, two nettings and the payments left every household's authority budget exactly where it started", async () => {
  for (const ws of [A, B, C, A2]) assert.deepEqual(await budget(ws), startBudgets[ws.id], `${ws.id}: the authority budget is unchanged`);
});

test("a restart between the netting's submission and its result: the transaction is found on the restored chain and not sent again", async () => {
  ids.ca3 = await owe(C, A, "1.50", "Taxi");
  const j = await net(B);
  ok(j);
  assert.equal(j.result!.evidence && (j.result!.evidence as { cleared: string }).cleared, "300", "A→C 3.00 against C→A 1.50: 1.50 each way");
  // the crash point: the job as it stood after its transaction was broadcast and before its result was written
  B.store.db.prepare("UPDATE jobs SET status = 'running', result = NULL, finished_at = NULL WHERE id = ?").run(j.id);
  const dir = t.dir;
  await t.stop({ keep: true });
  t = await startHost("clearing", PORT, { dataDir: dir, heartbeatMs: 3_600_000 });
  const B2 = t.host.workspace("house-b")!;
  const r = await B2.waitForJob(j.id);
  assert.equal(r.status, "done", r.error ?? "");
  assert.ok(r.steps.some((s) => s.label === "Recovered by lookup after a restart"));
  assert.equal(r.result!.tx!.hash, j.result!.tx!.hash, "the same transaction");
  assert.equal(await B2.read(t.host.market!.clearing, B2.v.abi.QEDClearingAbi, "rounds"), 3n, "three nettings in all; none applied twice");
  assert.equal(await B2.read(t.host.market!.clearing, B2.v.abi.QEDClearingAbi, "totalCleared"), 2175n + 300n + 300n);
});
