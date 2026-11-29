/**
 * Independent review of the R15 clearing lane (rail/clearing.ts), 28 Nov 2026, by qed-solidity-security. Tests only;
 * findings are in docs/research/qed-solidity-security/20261128-clearing-review.md. A test here that asserts a FINDING
 * says so in its title and passes while the finding stands (it documents current behaviour); the finding's fix would
 * turn it into a refusal and the assertion must then be inverted.
 *
 * Ports: QED_TEST_ANVIL_PORT (default 11904) for the main host, +2 for the limits host; each with an economy port +1.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { encodeFunctionData, getAddress, type Address, type Hex } from "viem";
import { key, startHost, type TestHost } from "./helpers.ts";
import { SoftwarePasskey, passkeyApproval } from "./passkey.ts";
import type { Rail } from "../rail/host.ts";
import type { AuthorityView, EscrowQuote, Job } from "../types.ts";
import type { ClearingClaim, NettingIn } from "../rail/clearing.ts";

const PORT = Number(process.env.QED_TEST_ANVIL_PORT ?? 11904);
const REPO = resolve(import.meta.dirname, "..", "..", "..", "..");
const OUT = process.env.QED_REVIEW_OUT ?? join(tmpdir(), "qed-clearing-review");
let offset = 0;
let t: TestHost;
const signer = new Map<Rail, SoftwarePasskey>();
const ok = (j: Job, outcome = "executed") => assert.equal(j.result?.outcome, outcome, `${j.kind}: ${j.error ?? j.result?.summary}`);
const refusal = (code: string) => (e: { code?: string; message?: string }) => { assert.equal(e.code, code, e.message); return true; };
const acct = (ws: Rail) => getAddress(ws.a.ownerAccount!);

async function house(h: TestHost, id: string): Promise<Rail> {
  const k = new SoftwarePasskey();
  const w = await h.workspace(id, [k]);
  signer.set(w, k);
  ok(await h.act(w, "provision", {}, [k]));
  return w;
}
const act = (h: TestHost, ws: Rail, kind: Parameters<TestHost["act"]>[1], params: Record<string, unknown> = {}) => h.act(ws, kind, params, [signer.get(ws)!]);
async function claim(h: TestHost, creditor: Rail, debtor: Rail, amount: string, memo: string, validForDays?: number) {
  const j = await act(h, creditor, "clearing-claim", { debtor: acct(debtor), amount, dueInDays: 14, memo, ...(validForDays ? { validForDays } : {}) });
  ok(j);
  return j.result!.evidence as { claim: ClearingClaim; signature: Hex; claimHash: Hex };
}
async function owe(h: TestHost, debtor: Rail, creditor: Rail, amount: string, memo: string) {
  const c = await claim(h, creditor, debtor, amount, memo);
  const j = await act(h, debtor, "clearing-issue", { claim: c.claim, signature: c.signature });
  ok(j);
  return String((j.result!.evidence as { obligationId: string }).obligationId);
}
const readC = (ws: Rail, fn: string, args: unknown[] = []) => ws.read(ws.host.market!.clearing, ws.v.abi.QEDClearingAbi as never, fn, args) as Promise<any>;

before(async () => { t = await startHost("clearing-review", PORT, { economyAnvilPort: PORT + 1, wallClock: () => Date.now() + offset, heartbeatMs: 3_600_000 }); });
after(async () => { await t?.stop(); });

test("authority: the relayer and the agent key alone can neither issue nor pay; a claim moved to another debtor fails the signature; after paying, the clearing house keeps no allowance", async () => {
  const P = await house(t, "rv-payer"), Q = await house(t, "rv-payee"), R = await house(t, "rv-other");
  for (const w of [P, Q, R]) ok(await act(t, w, "clearing-join"));
  const C = t.host.market!.clearing, abi = P.v.abi.QEDClearingAbi;
  const issue = encodeFunctionData({ abi: abi as never, functionName: "issue", args: [acct(Q), 100n, 0n, `0x${"11".repeat(32)}`] } as never);
  assert.equal((await P.c.simulateError(P.relayer!.address, C, issue))?.name, "NotMember", "the rail's relayer");
  assert.equal((await P.c.simulateError(P.K.OPERATOR.address, C, issue))?.name, "NotMember", "the agent key");
  const id = await owe(t, P, Q, "3.00", "review: pay path");
  const pay = encodeFunctionData({ abi: abi as never, functionName: "pay", args: [BigInt(id)] } as never);
  for (const who of [P.relayer!.address, P.K.OPERATOR.address, acct(Q)]) assert.equal((await P.c.simulateError(who, C, pay))?.name, "NotDebtor");
  // a claim for P, presented by R as if R were the debtor
  const c = await claim(t, Q, P, "1.00", "review: moved claim");
  await assert.rejects(() => R.propose({ kind: "clearing-issue", params: { claim: { ...c.claim, debtor: acct(R) }, signature: c.signature } }), refusal("claim_signature_invalid"));
  await assert.rejects(() => P.propose({ kind: "clearing-issue", params: { claim: { ...c.claim, chainId: 11155111 }, signature: c.signature } }), refusal("wrong_chain"));
  // the debtor's own payment: exact, from free funds, and no standing allowance left
  const v0 = await P.bal(P.a.asset!, P.a.vault), q0 = await P.bal(P.a.asset!, acct(Q));
  ok(await act(t, P, "clearing-pay", { obligationId: id }));
  assert.deepEqual([v0 - (await P.bal(P.a.asset!, P.a.vault)), (await P.bal(P.a.asset!, acct(Q))) - q0], [300n, 300n]);
  const allowance = (await P.read(P.a.asset!, P.v.abi.TestTokenAbi as never, "allowance", [acct(P), C])) as bigint;
  assert.equal(allowance, 0n, "no allowance is left on the clearing house");
});

test("F-4 fixed: a claim that lapses between the acceptance's preparation and its execution is refused by the handler, against the chain's time; nothing is issued", async (t2) => {
  const P = await house(t, "rv-exp-debtor"), Q = await house(t, "rv-exp-creditor");
  const c = await claim(t, Q, P, "1.00", "review: expiry", 1);
  const until = BigInt(c.claim.validUntil);
  offset += Number(until - (await P.chainNow()) - 240n) * 1000; // four minutes before it lapses
  const p = await P.propose({ kind: "clearing-issue", params: { claim: c.claim, signature: c.signature } });
  offset += 360_000; // six minutes later: two minutes after the claim lapsed, inside the proposal's ten minutes
  const open0 = await readC(P, "openCount");
  const j = await P.waitForJob((await P.executeChecked(p.id, passkeyApproval(p, [signer.get(P)!], P.now()), key())).jobId);
  t2.diagnostic(`claim valid until ${until}; handler ran at chain time ${await P.chainNow()}: ${j.result?.outcome}: ${j.result?.summary}`);
  assert.equal(j.result?.outcome, "refused");
  assert.equal(j.result?.tx, undefined, "nothing was sent");
  assert.equal(await readC(P, "openCount"), open0, "no obligation was issued");
});

test("F-5 fixed: the netting route takes no netting from a caller; QED's one rule decides which maximal netting is applied", async () => {
  const V = await house(t, "rv-net-v"), B = await house(t, "rv-net-b");
  ok(await act(t, V, "clearing-join"));
  await owe(t, V, B, "10.00", "rv vb");
  const snap = await V.clearing.snapshot();
  const cert = V.clearing.certify(snap.members, snap.list);
  await assert.rejects(() => V.clearing.netParams({ netting: V.clearing.nettingOut(cert.netting) }), refusal("invalid_params"));
  await assert.rejects(() => V.clearing.netParams([] as never), refusal("invalid_params"));
  assert.deepEqual(await V.clearing.netParams({}), {});
});

test("the maximal netting re-derived by an independent LP equals the release solver's, on adversarial graphs (two disjoint cycles, a chain, parallel debts, one-unit differences, 128 random obligations)", async (t2) => {
  const W = await house(t, "rv-lp");
  const rnd = (() => { let s = 1128; return () => (s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31; })();
  const cases: Record<string, { members: number; obligations: [number, number, number][] }> = {
    disjointCycles: { members: 6, obligations: [[0, 1, 500], [1, 2, 300], [2, 0, 400], [3, 4, 7], [4, 5, 9], [5, 3, 8]] },
    chainNoCycle: { members: 5, obligations: [[0, 1, 10], [1, 2, 10], [2, 3, 10], [3, 4, 10]] },
    parallelSamePair: { members: 2, obligations: [[0, 1, 5], [0, 1, 7], [1, 0, 3], [1, 0, 4]] },
    oneUnitApart: { members: 3, obligations: [[0, 1, 1000], [1, 2, 999], [2, 0, 1001], [0, 2, 1]] },
    authorsSecond: { members: 3, obligations: [[0, 1, 287], [1, 2, 125], [0, 2, 300], [2, 0, 100]] },
    random128: { members: 64, obligations: Array.from({ length: 128 }, () => { const u = Math.floor(rnd() * 64); let v = Math.floor(rnd() * 63); if (v >= u) v++; return [u, v, 1 + Math.floor(rnd() * 100_000)] as [number, number, number]; }) },
  };
  mkdirSync(OUT, { recursive: true });
  const input = join(OUT, "netting-cases.json");
  writeFileSync(input, JSON.stringify({ cases }));
  const lp = JSON.parse(execFileSync("uv", ["run", "--directory", join(REPO, "envs", "quant"), "python", "-I", join(REPO, "docs", "research", "qed-solidity-security", "20261128-parity", "max_netting_lp.py"), input], { encoding: "utf8" })) as Record<string, { opt: number }>;
  for (const [name, c] of Object.entries(cases)) {
    const members = Array.from({ length: c.members }, (_, i) => getAddress(`0x${(i + 1).toString(16).padStart(40, "0")}`) as Address);
    const list = c.obligations.map(([u, v, d], i) => ({ id: BigInt(i + 1), debtor: u, creditor: v, amount: BigInt(d) }));
    const r = W.clearing.certify(members, list);
    t2.diagnostic(`${name}: LP ${lp[name]!.opt}, release solver ${r.cleared} (bound ${r.bound}, its contract-replica check ${r.report.ok ? "passes" : "fails: " + r.report.violations.join("; ")})`);
    assert.equal(r.cleared, BigInt(lp[name]!.opt), name);
    assert.equal(r.bound, r.cleared, `${name}: certificate tight`);
    if (r.cleared > 0n) assert.equal(r.report.ok, true, name);
  }
});

test("D7 FINDING F-3 (Medium): an Earn payment from an outside client earns the provider ⌊price/2⌋ of authority; the provider returns the money through a clearing debt the client claims; the client is whole and the authority stays", async (t2) => {
  const P = await house(t, "rv-d7-provider"), Cl = await house(t, "rv-d7-client");
  for (const w of [P, Cl]) ok(await act(t, w, "clearing-join"));
  const PROBLEM = { kind: "custom", assets: [{ name: "Alpha", volatilityBps: 1500 }, { name: "Beta", volatilityBps: 3000 }, { name: "Gamma", volatilityBps: 800 }] };
  const b0 = (await P.cosigner.authority()) as AuthorityView;
  const cl0 = await P.bal(P.a.asset!, Cl.a.vault);
  const q = await act(t, P, "escrow-quote", { client: Cl.a.ownerAccount, price: "100.00", deliverWithinHours: 2, validForMinutes: 60, problem: PROBLEM, title: "review round trip" });
  ok(q);
  const qe = q.result!.evidence as { quote: EscrowQuote; signature: Hex; spec: Hex };
  const f = await act(t, Cl, "escrow-fund", { quote: qe.quote, signature: qe.signature, spec: qe.spec });
  ok(f);
  const jobId = String((f.result!.evidence as { escrowJobId: string }).escrowJobId);
  ok(await act(t, P, "escrow-deliver", { jobId }));
  for (let i = 0; i < 6 && ((await P.cosigner.authority()) as AuthorityView).earned === b0.earned; i++) { await P.rpc("evm_mine"); await new Promise((r) => setTimeout(r, 200)); }
  const b1 = (await P.cosigner.authority()) as AuthorityView;
  t2.diagnostic(`provider's authority: earned ${b0.earned} → ${b1.earned}, available ${b0.available} → ${b1.available}`);
  assert.equal(BigInt(b1.earned) - BigInt(b0.earned), 5000n, "⌊10000/2⌋ earned from an outside client");
  // the round trip: the client claims the price back as a debt; the provider accepts and pays it from its vault
  const id = await owe(t, P, Cl, "100.00", "review: the price, returned");
  // the escrow paid the provider's vault; the debt is paid from the vault's free funds
  ok(await act(t, P, "clearing-pay", { obligationId: id }));
  const clAcct = await P.bal(P.a.asset!, acct(Cl));
  const b2 = (await P.cosigner.authority()) as AuthorityView;
  t2.diagnostic(`client: vault ${cl0} → ${await P.bal(P.a.asset!, Cl.a.vault)}, owner account +${clAcct}; provider's earned after paying back: ${b2.earned}`);
  assert.equal(clAcct >= 10_000n, true, "the client received the price back");
  assert.equal(b2.earned, b1.earned, "FINDING: the authority earned from the round trip stays");
});

test("leaving is permanent in QED: a household that left can neither rejoin nor take part again, though the contract still lists it", async () => {
  const L = await house(t, "rv-leaver");
  ok(await act(t, L, "clearing-join"));
  ok(await act(t, L, "clearing-leave"));
  await assert.rejects(() => L.propose({ kind: "clearing-join", params: {} }), refusal("already_member"));
  await assert.rejects(() => L.propose({ kind: "clearing-leave", params: {} }), refusal("member_left"));
  assert.ok(((await readC(L, "memberIndex", [acct(L)])) as bigint) > 0n, "still a member on the chain");
});

test("F-1 fixed: a debt is at least 1.00 and a household is party to at most 8 open debts, from either side; two households alone can no longer fill the house", { timeout: 900_000 }, async (t2) => {
  const h = await startHost("clearing-review-limits", PORT + 2, { economyAnvilPort: PORT + 3, heartbeatMs: 3_600_000 });
  try {
    const X = await house(h, "lim-x"), Y = await house(h, "lim-y"), Z = await house(h, "lim-z");
    ok(await act(h, X, "clearing-join"));
    await assert.rejects(() => X.propose({ kind: "clearing-claim", params: { debtor: acct(Y), amount: "0.99", dueInDays: 1, memo: "dust" } }), refusal("clearing_limit"));
    for (let i = 0; i < 8; i++) await owe(h, Y, X, "1.00", `filler ${i}`);
    assert.equal(await readC(X, "openCount"), 8n);
    // creditor side: X is party to 8, so X can sign no ninth claim
    await assert.rejects(() => X.propose({ kind: "clearing-claim", params: { debtor: acct(Z), amount: "1.00", dueInDays: 1, memo: "a ninth for X" } }), refusal("clearing_limit"));
    // debtor side: Y is party to 8, so a claim by Z on Y is refused when Z signs it
    await assert.rejects(() => Z.propose({ kind: "clearing-claim", params: { debtor: acct(Y), amount: "1.00", dueInDays: 1, memo: "a ninth for Y" } }), refusal("clearing_limit"));
    t2.diagnostic(`two households: ${await readC(X, "openCount")} open of 128; each is party to 8`);
  } finally { await h.stop(); }
});

test("FINDING F-2b (Medium): a creditor joins the clearing house, taking one of its 64 permanent places, by signing a single claim that is never accepted", async (t2) => {
  const victim = await house(t, "mem-victim");
  const m0 = (await readC(victim, "memberCount")) as bigint, o0 = (await readC(victim, "openCount")) as bigint;
  for (let i = 0; i < 3; i++) { const w = await house(t, `mem-fill-${i}`); const c = await claim(t, w, victim, "1.00", "never accepted"); assert.ok(c.claim); }
  const m1 = (await readC(victim, "memberCount")) as bigint, o1 = (await readC(victim, "openCount")) as bigint;
  t2.diagnostic(`members ${m0} → ${m1} after three claims nobody accepted; open debts ${o0} → ${o1}; the victim never joined (member: ${((await readC(victim, "memberIndex", [acct(victim)])) as bigint) > 0n})`);
  assert.equal(m1 - m0, 3n, "FINDING F-2b: three places taken");
  assert.equal(o1, o0, "and not one debt exists");
});

test("an existing chain and store made by release 12: today's code starts on it, the household is intact and clearing works there", { skip: !process.env.QED_R12_DIR || !existsSync(process.env.QED_R12_DIR) ? "QED_R12_DIR names no folder made by release 12" : false }, async (t2) => {
  const dir = process.env.QED_R12_DIR!;
  const h = await startHost("from-release-12", PORT + 4, { dataDir: dir, economyAnvilPort: PORT + 5, heartbeatMs: 3_600_000 });
  try {
    const ids = h.host.all().map((w) => w.id).sort();
    t2.diagnostic(`workspaces restored: ${ids.join(", ")}`);
    const old = h.host.workspace(process.env.QED_R12_WS ?? "r12-house")!;
    assert.ok(old, "the release-12 household is restored");
    const s = await old.state();
    t2.diagnostic(`release-12 household: treasury ${s.treasury.balance}, mandate ${s.mandate ? "in force" : "none"}`);
    assert.equal(s.treasury.balance, process.env.QED_R12_BALANCE ?? s.treasury.balance);
    const k = new SoftwarePasskey();
    const fresh = await h.workspace("after-upgrade", [k]);
    signer.set(fresh, k);
    ok(await h.act(fresh, "provision", {}, [k]));
    ok(await h.act(fresh, "clearing-join", {}, [k]));
    assert.ok(((await readC(fresh, "memberIndex", [acct(fresh)])) as bigint) > 0n, "clearing works on the release-12 chain");
  } finally { await h.stop({ keep: true }); }
});
