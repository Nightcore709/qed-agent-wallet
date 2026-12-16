/**
 * R15 clearing, the review's findings fixed (docs/research/qed-solidity-security/20261128-clearing-review.md), tests
 * first. The reviewer's own file (clearing-review.test.ts) is left as it is.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { encodeFunctionData, getAddress, toHex, type Address, type Hex } from "viem";
import { key, startHost, type TestHost } from "./helpers.ts";
import { SoftwarePasskey, passkeyApproval } from "./passkey.ts";
import type { Rail } from "../rail/host.ts";
import type { AuthorityView, EscrowQuote, Job } from "../types.ts";
import type { ClearingClaim } from "../rail/clearing.ts";

const PORT = 9420;
let t: TestHost;
let offset = 0;
const signer = new Map<string, SoftwarePasskey>();
const ok = (j: Job, outcome = "executed") => assert.equal(j.result?.outcome, outcome, `${j.kind}: ${j.error ?? j.result?.summary}`);
const refusal = (code: string, words?: RegExp) => (e: { code?: string; message?: string }) => { assert.equal(e.code, code, e.message); if (words) assert.match(e.message ?? "", words); return true; };
const acct = (ws: Rail) => getAddress(ws.a.ownerAccount!);
const W = (id: string) => t.host.workspace(id)!;
async function house(id: string): Promise<Rail> {
  const k = new SoftwarePasskey();
  const w = await t.workspace(id, [k]);
  signer.set(id, k);
  ok(await t.act(w, "provision", {}, [k]));
  return w;
}
const act = (ws: Rail, kind: Parameters<TestHost["act"]>[1], params: Record<string, unknown> = {}) => t.act(ws, kind, params, [signer.get(ws.id)!]);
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
const earned = async (ws: Rail) => BigInt(((await ws.cosigner.authority()) as AuthorityView).earned);
const PROBLEM = { kind: "custom", assets: [{ name: "Alpha", volatilityBps: 1500 }, { name: "Beta", volatilityBps: 3000 }, { name: "Gamma", volatilityBps: 800 }] };
/** One escrow job from client to provider, settled and final (two confirmations); returns what the provider earned from it. */
async function job(provider: Rail, client: Rail, price: string): Promise<bigint> {
  const e0 = await earned(provider);
  const q = await act(provider, "escrow-quote", { client: client.a.ownerAccount, price, deliverWithinHours: 2, validForMinutes: 60, problem: PROBLEM, title: `job ${price}` });
  ok(q);
  const qe = q.result!.evidence as { quote: EscrowQuote; signature: Hex; spec: Hex };
  const f = await act(client, "escrow-fund", { quote: qe.quote, signature: qe.signature, spec: qe.spec });
  ok(f);
  const id = String((f.result!.evidence as { escrowJobId: string }).escrowJobId);
  ok(await act(provider, "escrow-deliver", { jobId: id }));
  for (let i = 0; i < 20 && (await provider.escrow.job(id)).authority?.status === "pending"; i++) { await provider.rpc("evm_mine"); await provider.reconcileChain(); }
  return (await earned(provider)) - e0;
}

const HOST = { heartbeatMs: 3_600_000, wallClock: () => Date.now() + offset };
before(async () => { t = await startHost("clearing-fixes", PORT, HOST); });
after(async () => { await t?.stop(); });

test("F-3: money a provider pays back to a client through a clearing debt (to the client's owner account, the address its escrow jobs are paid from) is set against that client's later settlements; a client never paid back earns as before; a restart replays the same credits", async () => {
  const P = await house("f3-provider"), Cl = await house("f3-client"), Other = await house("f3-other-client");
  assert.equal(await job(P, Cl, "100.00"), 5000n, "the first job earns ⌊10000/2⌋");
  // the round trip: the client claims the price back, the provider accepts and pays it from its vault
  // the acceptance says, in one sentence, what paying back does to authority earned from this client
  const c1 = await claim(Cl, P, "100.00", "the price, returned");
  const p1 = await P.propose({ kind: "clearing-issue", params: { claim: c1.claim, signature: c1.signature } });
  assert.match(String(p1.terms.effect), /This household has paid you for work\. Paying it back here does not take away authority your agent already earned from that work; what you return to this household is set against this household's later payments for work, which count toward that authority only beyond it\./);
  const cOther = await claim(Other, P, "1.00", "never paid P for work");
  const pOther = await P.propose({ kind: "clearing-issue", params: { claim: cOther.claim, signature: cOther.signature } });
  assert.doesNotMatch(String(pOther.terms.effect), /has paid you for work/, "said only when it is so");
  P.cancelProposal(pOther.id);
  const j1 = await P.waitForJob((await P.executeChecked(p1.id, passkeyApproval(p1, [signer.get(P.id)!], P.now()), key())).jobId);
  ok(j1);
  const back = String((j1.result!.evidence as { obligationId: string }).obligationId);
  ok(await act(P, "clearing-pay", { obligationId: back }));
  assert.equal(await earned(P), 5000n, "Lemma N: what was earned stays");
  assert.equal(await job(P, Cl, "100.00"), 0n, "a second job of the same size from the same client earns nothing");
  const back2 = await owe(P, Cl, "100.00", "returned again");
  ok(await act(P, "clearing-pay", { obligationId: back2 }));
  assert.equal(await job(P, Cl, "150.00"), 2500n, "a larger one earns only on the excess: ⌊(15000 − 10000)/2⌋");
  assert.equal(await job(P, Other, "100.00"), 5000n, "a client never paid back earns as before");
  const before = await earned(P);
  const dir = t.dir;
  await t.stop({ keep: true });
  t = await startHost("clearing-fixes", PORT, { ...HOST, dataDir: dir });
  assert.equal(await earned(W("f3-provider")), before, "replayed from the chain's history after a restart: the same credits");
});

// ───────────── F-3 at the ledger: what K1 nets today (no chain) ─────────────
import { buildLedger, type ChainEvent, type D7Config } from "../rail/authority-ledger.ts";

const A0 = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as `0x${string}`;
const VAULT = A0(1), OWNER = A0(2), TOKEN = A0(9), H_VAULT = A0(21), H_OWNER = A0(22);
const CFG: D7Config = { vault: VAULT, asset: TOKEN, symbol: "tINR", decimals: 2, execution: [], escrow: A0(8), base: "1000", rate: "1/2", confirmations: 2, control: [VAULT, OWNER], principal: [], references: [] };
const settled = (block: bigint, jobId: bigint, client: `0x${string}`, price: bigint): ChainEvent => ({ type: "job-settled", block, index: 0, jobId, payee: VAULT, price, client, token: TOKEN, time: block * 12n });
const earnedOf = (ev: ChainEvent[]) => buildLedger(CFG, ev, { latestBlock: 100n, grants: [], reservations: [], now: 2000n, epoch: 0n }).earned;

test("F-3 at the ledger, as it stands: money returned to the address a client pays from is netted; returned to ANOTHER address of the same household, it is not (K1 nets per address; grouping a household's addresses was tried and withdrawn, see the report)", () => {
  const back = (to: `0x${string}`): ChainEvent[] => [settled(1n, 1n, H_OWNER, 10_000n), { type: "sent", block: 2n, index: 0, from: OWNER, to, amount: 10_000n }, settled(3n, 2n, H_OWNER, 10_000n)];
  assert.equal(earnedOf(back(H_OWNER)), 5_000n, "returned to the owner account that pays (the clearing route): the second job earns nothing");
  assert.equal(earnedOf(back(H_VAULT)), 10_000n, "returned to the household's vault instead: not netted (no wallet route returns money there today)");
});

// ───────────── helpers for the limits: an account outside this wallet service, as anyone on the chain could be ─────────────
const clearingOf = (ws: Rail) => ws.host.market!.clearing;
const readC = (ws: Rail, fn: string, args: unknown[] = []) => ws.read(clearingOf(ws), ws.v.abi.QEDClearingAbi as never, fn, args) as Promise<any>;
async function outside(ws: Rail, from: Address, fn: string, args: unknown[]) {
  await ws.rpc("anvil_impersonateAccount", [from]);
  await ws.rpc("anvil_setBalance", [from, toHex(10n ** 20n)]);
  const hash = (await ws.rpc("eth_sendTransaction", [{ from, to: clearingOf(ws), data: encodeFunctionData({ abi: ws.v.abi.QEDClearingAbi as never, functionName: fn, args } as never), gas: toHex(25_000_000n) }])) as Hex;
  const r = await ws.pub.waitForTransactionReceipt({ hash });
  assert.equal(r.status, "success", `${fn} from outside`);
}
/** QED's own maximal netting of the house, sent by an outside account (anyone may). */
async function outsideNet(ws: Rail) {
  const snap = await ws.clearing.snapshot();
  const cert = ws.clearing.certify(snap.members, snap.list);
  await outside(ws, getAddress(`0x${"0e".repeat(20)}`), "net", [cert.netting]);
}
const tinr = (ws: Rail, who: Address) => ws.bal(ws.host.market!.inr, who);
const allowance = (ws: Rail) => ws.read(ws.host.market!.inr, ws.v.abi.TestTokenAbi, "allowance", [acct(ws), clearingOf(ws)]) as Promise<bigint>;

test("F-2: a household joins with its first claim or acceptance, in the same passkey approval; the view says how many of 64 have joined", async () => {
  const G = await house("f2-creditor"), H = await house("f2-debtor");
  const v0 = await G.clearing.view();
  assert.deepEqual([v0.member, v0.house.maxMembers, v0.house.maxOpen, v0.house.perHousehold], [false, 64, 128, 8]);
  const before = Number(await readC(G, "memberCount"));
  // re-review F-2b, stated: a first claim takes a permanent place whether or not it is accepted, and says so in what is signed
  const first = await G.propose({ kind: "clearing-claim", params: { debtor: acct(H), amount: "4.00", dueInDays: 14, memo: "lazy join" } });
  assert.match(String(first.terms.effect), /^Signing this first request takes one of the clearing house's 64 places for good, whether or not anyone accepts it\./);
  G.cancelProposal(first.id);
  const c = await claim(G, H, "4.00", "lazy join");
  const later = await G.propose({ kind: "clearing-claim", params: { debtor: acct(H), amount: "1.00", dueInDays: 14, memo: "a member's second" } });
  assert.doesNotMatch(String(later.terms.effect), /takes one of the clearing house's 64 places/, "said only of a first claim");
  G.cancelProposal(later.id);
  assert.equal((await G.clearing.view()).member, true, "the creditor joined with its claim");
  assert.equal((await H.clearing.view()).member, false, "the debtor has not joined yet");
  const p = await H.propose({ kind: "clearing-issue", params: { claim: c.claim, signature: c.signature } });
  assert.deepEqual((p.terms.toSign as { calls: { action: string }[] }[])[0]!.calls.map((x) => x.action), ["QEDClearing.join", "QEDClearing.issue"], "one execute: join, then accept");
  assert.ok((p.terms as { join?: { termsText: string } }).join?.termsText.startsWith("QED Clearing v1"), "the terms it accepts are in the document it signs");
  ok(await H.waitForJob((await H.executeChecked(p.id, passkeyApproval(p, [signer.get(H.id)!], H.now()), key())).jobId));
  assert.equal(Number(await readC(G, "memberCount")), before + 2);
  assert.equal((await H.clearing.view()).house.members, before + 2);
});

test("F-1: at most 8 open debts per household and none under 1.00, refused with the figures when the terms are prepared AND when they are sent", async () => {
  const D = await house("f1-d"), E = await house("f1-e");
  await assert.rejects(() => act(D, "clearing-claim", { debtor: acct(E), amount: "0.99", dueInDays: 1, memo: "too small" }), refusal("clearing_limit", /at least 1\.00 tINR; this one is 0\.99 tINR/));
  for (let i = 0; i < 7; i++) await owe(E, D, "1.00", `small ${i}`);
  // E prepares its acceptance while both are at 7; then D reaches 8 through a debt to a third household; then E sends
  const F = await house("f1-f");
  const c8 = await claim(D, E, "1.00", "eighth");
  const p8 = await E.propose({ kind: "clearing-issue", params: { claim: c8.claim, signature: c8.signature } });
  await owe(D, F, "1.00", "D's eighth, to someone else");
  const late = await E.waitForJob((await E.executeChecked(p8.id, passkeyApproval(p8, [signer.get(E.id)!], E.now()), key())).jobId);
  ok(late, "refused");
  assert.match(late.result!.summary, /The other household is already party to 8 open debts in the clearing house; a household may be party to at most 8 at once/);
  await assert.rejects(() => act(D, "clearing-claim", { debtor: acct(E), amount: "1.00", dueInDays: 1, memo: "ninth" }), refusal("clearing_limit", /This household is already party to 8 open debts/));
  await assert.rejects(() => act(F, "clearing-claim", { debtor: acct(D), amount: "1.00", dueInDays: 1, memo: "ninth for D" }), refusal("clearing_limit", /The other household is already party to 8 open debts/));
  assert.deepEqual([(await D.clearing.view()).house.mine, (await E.clearing.view()).house.mine], [8, 7]);
});

test("F-5: the wallet service's netting route takes no netting: QED computes it by its one rule", async () => {
  const D = W("f1-d");
  await assert.rejects(() => D.clearing.netParams({ netting: { ids: [], amounts: [], x: [], potential: [], y: [] } }), refusal("invalid_params", /takes no parameters/));
  assert.deepEqual(await D.clearing.netParams({}), {});
});

test("pay is all-or-nothing when a netting lands between the check and the batch: vanished, the whole batch reverts and nothing moves; shrunk, the house takes only what is owed, no allowance is left, and the rest goes back to the vault by the deposit step named in the result", async () => {
  const K = await house("pay-k"), L = await house("pay-l");
  // vanished: K owes L 2.00 and L owes K 2.00; an outside netting cancels both after the rail's check
  const gone = await owe(K, L, "2.00", "vanishes");
  await owe(L, K, "2.00", "the other way");
  const orig = K.send.bind(K);
  let armed = true;
  (K as any).send = async (ctx: any, purpose: string, ...rest: any[]) => { if (armed && purpose.startsWith("owner:")) { armed = false; await outsideNet(K); } return (orig as any)(ctx, purpose, ...rest); };
  const [v0, a0] = [await tinr(K, K.a.vault), await tinr(K, acct(K))];
  const j1 = await act(K, "clearing-pay", { obligationId: gone });
  assert.notEqual(j1.result?.outcome, "executed", "the batch could not pay a debt that no longer exists");
  assert.deepEqual([await tinr(K, K.a.vault), await tinr(K, acct(K)), await allowance(K)], [v0, a0, 0n], "nothing left the vault, nothing is left in the owner account, no allowance");
  // shrunk: K owes L 5.00 and L owes K 2.00; the outside netting leaves 3.00
  const shrinks = await owe(K, L, "5.00", "shrinks");
  await owe(L, K, "2.00", "part of it back");
  armed = true;
  const [v1, a1, l1] = [await tinr(K, K.a.vault), await tinr(K, acct(K)), await tinr(L, acct(L))];
  const j2 = await act(K, "clearing-pay", { obligationId: shrinks });
  const ev = j2.result!.evidence as { paid: string; leftover: string; unwind: { kind: string; params: { amount: string } } };
  assert.deepEqual([ev.paid, ev.leftover, ev.unwind.kind, ev.unwind.params.amount], ["300", "200", "deposit", "2.00"]);
  assert.deepEqual([v1 - (await tinr(K, K.a.vault)), (await tinr(K, acct(K))) - a1, (await tinr(L, acct(L))) - l1, await allowance(K)], [500n, 200n, 300n, 0n], "the house took 3.00; 2.00 waits in the owner account; no allowance");
  (K as any).send = orig;
  ok(await act(K, ev.unwind.kind as "deposit", ev.unwind.params));
  assert.deepEqual([v1 - (await tinr(K, K.a.vault)), (await tinr(K, acct(K))) - a1], [300n, 0n], "after the deposit step: the vault paid exactly what was owed, nothing stray");
});

test("F-4: an acceptance prepared before a claim lapsed and sent after it is refused by the handler, against the chain's time", async () => {
  const M = await house("f4-m"), N = await house("f4-n");
  const c = await act(M, "clearing-claim", { debtor: acct(N), amount: "3.00", dueInDays: 1, memo: "lapses", validForDays: 1 });
  ok(c);
  const k = c.result!.evidence as { claim: ClearingClaim; signature: Hex };
  offset += 86_400_000 - 240_000; // four minutes before it lapses
  const p = await N.propose({ kind: "clearing-issue", params: { claim: k.claim, signature: k.signature } });
  offset += 360_000; // sent six minutes later, inside the proposal's ten minutes
  const j = await N.waitForJob((await N.executeChecked(p.id, passkeyApproval(p, [signer.get(N.id)!], N.now()), key())).jobId);
  ok(j, "refused");
  assert.match(j.result!.summary, /it has lapsed, so it was not accepted/);
});

test("F-1 and F-2 at the contract's limits: with 64 households joined no other can join, and with 128 open debts none can be added; both refused with a plain sentence when the terms are prepared, not at the chain", { timeout: 600_000 }, async () => {
  const h = await startHost("clearing-fixes-full", PORT + 20, { heartbeatMs: 3_600_000 });
  const hact = (ws: Rail, kind: Parameters<TestHost["act"]>[1], params: Record<string, unknown> = {}) => h.act(ws, kind, params, [signer.get(ws.id)!]);
  const hhouse = async (id: string) => { const k2 = new SoftwarePasskey(); const w = await h.workspace(id, [k2]); signer.set(id, k2); ok(await h.act(w, "provision", {}, [k2])); return w; };
  try {
    const X = await hhouse("full-x"), Y = await hhouse("full-y"), Z = await hhouse("full-z");
    const c = await hact(X, "clearing-claim", { debtor: acct(Y), amount: "1.00", dueInDays: 1, memo: "first" });
    ok(c);
    const k = c.result!.evidence as { claim: ClearingClaim; signature: Hex };
    ok(await hact(Y, "clearing-issue", { claim: k.claim, signature: k.signature }));
    // 62 accounts outside this wallet service join: the house holds 64 of 64
    const eoa = (i: number) => getAddress(`0x${(0xa000 + i).toString(16).padStart(40, "0")}`);
    for (let i = 0; i < 62; i++) await outside(X, eoa(i), "join", []);
    assert.equal(await readC(X, "memberCount"), 64n);
    await assert.rejects(() => Z.propose({ kind: "clearing-claim", params: { debtor: acct(X), amount: "1.00", dueInDays: 1, memo: "no room" } }), refusal("clearing_limit", /already has 64 of its 64 households, a fixed limit, and the contract cannot give a place back/));
    await assert.rejects(() => Z.propose({ kind: "clearing-join", params: {} }), refusal("clearing_full", /64 of its 64/));
    assert.equal((await Z.clearing.view()).house.members, 64);
    // 127 debts between the outside accounts: 128 open for the whole installation
    for (let i = 0; i < 127; i++) await outside(X, eoa(i % 62), "issue", [eoa((i + 1) % 62), 100n, 0n, `0x${(i + 1).toString(16).padStart(64, "0")}`]);
    assert.equal(await readC(X, "openCount"), 128n);
    await assert.rejects(() => X.propose({ kind: "clearing-claim", params: { debtor: acct(Y), amount: "1.00", dueInDays: 1, memo: "house full" } }), refusal("clearing_limit", /holds 128 open debts, its limit of 128 for the whole installation/));
    assert.equal((await X.clearing.view()).house.open, 128);
  } finally { await h.stop(); }
});
