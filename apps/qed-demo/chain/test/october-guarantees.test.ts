/**
 * October's security properties on R14's production path (a multi-tenant host, passkey workspaces), where they were
 * shown before only in baseline-parity mode and by October's Forge suite
 * (docs/research/qed-solidity-security/20261128-october-parity-contracts.md, sections G and H):
 *
 *   I27  contract-enforced treasury policy: the owner chooses the contract, the scheduled change is applied after the
 *        owner account's delay, QEDTreasuryPolicy becomes QEDExecution's operator, an honest tick executes through it,
 *        and with BOTH hot keys stolen an over-sized tranche is refused by the contract (OverConversion).
 *   I1, I3, I9  a ring-fenced liability (the wallet's "set aside" action, kind ring-fence): a withdrawal one unit
 *        above the free balance is refused by the vault (SolvencyViolation) while exactly the free balance passes; the
 *        agent cannot release it; it settles only to its creditor, while paused.
 *   I23  an order co-signed before a change of the venue set is refused after it (VenueSetChanged).
 *   I21  the best-execution bound for one trade, derived independently in Python (envs/quant) from the pools' reserves
 *        and fees read here, against what QEDExecution accepts and refuses just outside the tolerance.
 *
 * "Stolen keys" are built as an attacker would hold them: the agent key the service holds for the workspace and the
 * workspace's co-signer key, which the in-process co-signer derives from this test host's own master secret.
 * Ports: QED_TEST_ANVIL_PORT (default 11902) and the next one.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { getAddress, keccak256, toHex, type Address, type Hex } from "viem";
import { key, startHost, type TestHost } from "./helpers.ts";
import { SoftwarePasskey } from "./passkey.ts";
import { derivedAccount, loadOrCreateMasterSecret } from "../rail/keys.ts";
import type { Rail } from "../rail/host.ts";

process.env.PATH = `${join(homedir(), ".foundry", "bin")}:${process.env.PATH}`;
const PORT = Number(process.env.QED_TEST_ANVIL_PORT ?? 11902);
const REPO = resolve(import.meta.dirname, "..", "..", "..", "..");
const OUT = process.env.QED_PARITY_OUT ?? join(tmpdir(), "qed-october-guarantees");
let offset = 0;
let h: TestHost;

before(async () => { h = await startHost("october-guarantees", PORT, { economyAnvilPort: PORT + 1, wallClock: () => Date.now() + offset, heartbeatMs: 3_600_000 }); });
after(async () => { await h?.stop(); });

const fnOf = (W: Rail) => (abi: unknown, name: string, args: unknown[]) => W.v.chain.fn(abi as never, name, args);
const bal = (W: Rail, token: Address, who: Address) => W.read(token, W.v.abi.TestTokenAbi as never, "balanceOf", [who]) as Promise<bigint>;

/** A trade order and a genuinely signed certificate, as an attacker holding the agent and the co-signer keys builds them. */
async function stolenTrade(W: Rail, id: string, amount: bigint, tolerancePpm = 100, n = { i: 0 }) {
  const V = W.v, A = W.a;
  const master = loadOrCreateMasterSecret(join(h.dir, "rail", "master.key"), { mustExist: true });
  const cosigner = derivedAccount(master, `cosigner:${id}:v1`);
  assert.equal(getAddress(cosigner.address), getAddress((await W.read(A.vault, V.abi.QEDVaultAbi as never, "cosigner")) as Address), "the derived key is the vault's co-signer");
  const am = W.activeMandate()!;
  const plan = await V.trader.planTrade(W.pub as never, A.exec, A.asset!, A.reserveAsset!, amount);
  const venueSetHash = await W.read(A.exec, V.abi.QEDExecutionAbi as never, "venueSetHash");
  const order = { tokenOut: A.reserveAsset!, recipient: A.reserve, minOut: 1n, tolerancePpm, venueSetHash };
  const ts = await W.chainNow();
  const cert = { mandateHash: am.hash, recipient: A.exec, amount, dueAt: 0n, intentId: keccak256(toHex(`stolen:${id}:${++n.i}:${amount}:${tolerancePpm}:${Date.now()}`)), evidenceHash: keccak256(toHex("no decision record: the co-signer key was stolen")), ref: V.trader.hashOrder(order as never), notBefore: ts - 60n, expiresAt: ts + 3600n, epoch: am.mandate.epoch };
  const sig = await V.eip712.signCertificate(cosigner as never, 31337, A.vault, cert as never);
  return { plan, args: [am.mandate, am.ownerSig, cert, sig, order, V.trader.hopsForChain(plan.plan.route), V.trader.pricesForChain(plan.plan.prices)] as unknown[] };
}

test("I27 on a passkey workspace: contract enforcement is applied after the account's delay; QEDTreasuryPolicy becomes the only operator; an honest tick executes through it and, with both hot keys stolen, an over-sized tranche is refused with OverConversion", async (t) => {
  const pk = new SoftwarePasskey();
  const W = await h.workspace("i27-policy", [pk]);
  for (const [k, p] of [["provision", {}], ["mandate", { maxPerPayment: "2500" }], ["grant", { amount: "100" }]] as const) assert.equal((await h.act(W, k, p, [pk])).result?.outcome, "executed", k);
  const V = W.v, A = W.a, fn = fnOf(W), pol = A.treasuryPolicy!;
  const op0 = getAddress((await W.read(A.exec, V.abi.QEDExecutionAbi as never, "operator")) as Address);
  assert.equal(op0, getAddress(W.K.OPERATOR.address), "before: the agent key is QEDExecution's operator, so I27 does not hold yet");

  const chosen = await h.act(W, "policy", { targetFree: "20", enforcement: "contract" }, [pk]);
  assert.equal(chosen.result?.outcome, "scheduled", chosen.error ?? chosen.result?.summary);
  const pending = (await W.scheduled()).filter((c) => c.status === "pending");
  t.diagnostic(`scheduled: ${JSON.stringify(pending.map((c) => [c.kind, c.status, c.ready]))}`);
  assert.ok(pending.length >= 1);
  const early = await W.waitForJob(W.submit("apply-change", W.applyParams(pending[0].changeId), key()).jobId);
  assert.equal(early.result?.outcome, "refused", "not before the account's delay");
  offset += 61_000;
  for (const c of pending) {
    const applied = await W.waitForJob(W.submit("apply-change", W.applyParams(c.changeId), key()).jobId);
    t.diagnostic(`apply ${c.changeId}: ${applied.status} ${applied.result?.outcome}: ${applied.result?.summary ?? applied.error}`);
    assert.equal(applied.result?.outcome, "executed", applied.error ?? applied.result?.summary);
  }
  const op1 = getAddress((await W.read(A.exec, V.abi.QEDExecutionAbi as never, "operator")) as Address);
  assert.equal(op1, getAddress(pol), "after: QEDTreasuryPolicy is QEDExecution's only operator");
  const s0 = await W.state();
  t.diagnostic(`policy after apply: ${JSON.stringify({ enforcement: s0.policy?.enforcement, targetFree: s0.policy?.targetFree, policyContract: s0.policy?.policyContract })}`);
  assert.equal(s0.policy?.enforcement, "contract", "the rail records the contract-enforced policy as in force");

  // both hot keys stolen: straight to QEDExecution is refused; through the policy, a quarter more than the shortfall needs is refused
  const view = await V.treasury.observeTreasury(W.pub as never, W.policy.active()!.policy, A.exec, V.economics.POLICY.reserveBuffer);
  const d = V.treasury.decideTranche(view.venues, W.policy.active()!.policy, view.reserveFree, view.available, W.activeMandate()!.mandate.maxPerPayment);
  t.diagnostic(`honest tranche ${d.amountIn} (limited by ${d.limitedBy}); reserve free ${view.reserveFree}`);
  const direct = await stolenTrade(W, "i27-policy", d.amountIn);
  assert.equal((await W.c.simulateError(W.K.OPERATOR.address, A.exec, fn(V.abi.QEDExecutionAbi, "trade", direct.args)))?.name, "NotOperator");
  const onchain = (await W.read(pol, V.abi.QEDTreasuryPolicyAbi as never, "policy")) as readonly bigint[];
  const [minTranche, maxTranche] = [onchain[1], onchain[2]];
  t.diagnostic(`policy on chain: targetFree ${onchain[0]}, tranche ${minTranche} to ${maxTranche}, maxImpactBps ${onchain[3]}, needSlackBps ${onchain[4]}`);
  // above the owner's tranche bounds: refused by the bounds clause
  const outside = await stolenTrade(W, "i27-policy", maxTranche + 1n);
  assert.equal((await W.c.simulateError(W.K.OPERATOR.address, pol, fn(V.abi.QEDTreasuryPolicyAbi, "convert", outside.args)))?.name, "TrancheOutOfBounds");
  // inside the bounds but a tenth more than the shortfall needs: refused by the over-conversion clause
  const big = d.amountIn + d.amountIn / 10n <= maxTranche ? d.amountIn + d.amountIn / 10n : maxTranche;
  assert.ok(big > d.amountIn && big <= maxTranche);
  const over = await stolenTrade(W, "i27-policy", big);
  const refused = await W.c.simulateError(W.K.OPERATOR.address, pol, fn(V.abi.QEDTreasuryPolicyAbi, "convert", over.args));
  t.diagnostic(`stolen keys, ${big} through the policy: ${refused?.name}(${refused?.args?.map(String).join(", ")})`);
  assert.equal(refused?.name, "OverConversion");
  const sent = await W.c.sendExpectingRevert(W.K.OPERATOR, pol, fn(V.abi.QEDTreasuryPolicyAbi, "convert", over.args), 3_000_000n);
  assert.equal(sent.error.name, "OverConversion", "mined as a revert with the contract's own error");

  // the honest tick, through the contract; balances and the reserve reconcile with the chain's events
  const tv0 = await bal(W, A.asset!, A.vault), rv0 = await bal(W, A.reserveAsset!, A.reserve);
  const tick = await W.waitForJob(W.submit("policy-tick", {}, key()).jobId);
  assert.equal(tick.result?.outcome, "executed", tick.error ?? tick.result?.summary);
  const rc = await W.receipt(tick.result!.tx!.hash);
  assert.equal(String(rc.stored!.to).toLowerCase(), pol.toLowerCase(), "the tick's transaction went to QEDTreasuryPolicy");
  const ev = rc.stored!.events as { name: string; args: Record<string, string> }[];
  const best = ev.find((e) => e.name === "BestExecution")!;
  const tv1 = await bal(W, A.asset!, A.vault), rv1 = await bal(W, A.reserveAsset!, A.reserve);
  t.diagnostic(`tick: treasury ${tv0} → ${tv1}, reserve ${rv0} → ${rv1}; BestExecution ${JSON.stringify(best.args)}`);
  assert.equal(tv0 - tv1, BigInt(best.args.spent), "the treasury fell by exactly what the trade spent");
  assert.equal(rv1 - rv0, BigInt(best.args.amountOut), "the reserve rose by exactly what arrived");
  assert.equal(over.args.length, 7);
});

test("I1, I3, I9 on a passkey workspace: the wallet's set-aside ring-fences money for CloudCo; one unit above the free balance is refused by the vault, exactly the free balance is withdrawn; the agent cannot release it; it settles only to CloudCo, while paused", async (t) => {
  const pk = new SoftwarePasskey();
  const W = await h.workspace("i1-ringfence", [pk]);
  for (const [k, p] of [["provision", {}], ["mandate", { maxPerPayment: "2500" }]] as const) assert.equal((await h.act(W, k, p, [pk])).result?.outcome, "executed", k);
  const V = W.v, A = W.a, fn = fnOf(W), owner = A.ownerAccount!, cloudco = getAddress(W.K.CLOUDCO.address);
  const free0 = BigInt((await W.state()).treasury.free as string);
  const keep = 5_000n; // 50.00 tINR stays free
  const fence = free0 - keep;
  const human = (x: bigint) => `${x / 100n}.${(x % 100n).toString().padStart(2, "0")}`;
  t.diagnostic(`free ${free0} paise; ring-fence ${fence} (${human(fence)} tINR) for CloudCo, due in 1 day; ${keep} stays free`);
  const rf = await h.act(W, "ring-fence", { creditor: "CloudCo", amount: human(fence), dueInDays: 1 }, [pk]);
  assert.equal(rf.result?.outcome, "executed", rf.error ?? rf.result?.summary);
  const id = String((rf.result!.evidence as { liabilityId: string }).liabilityId);
  let s = await W.state();
  assert.deepEqual([s.treasury.ringFenced, s.treasury.free], [fence.toString(), keep.toString()]);

  // I1: the owner account itself, one unit above the free balance: the vault refuses with both figures
  const solv = await W.c.simulateError(owner, A.vault, fn(V.abi.QEDVaultAbi, "withdraw", [owner, keep + 1n]));
  assert.deepEqual([solv?.name, solv?.args.map(String)], ["SolvencyViolation", [(keep + 1n).toString(), keep.toString()]]);
  const w1 = await h.act(W, "withdraw", { amount: human(keep + 1n) }, [pk]);
  assert.deepEqual([w1.result?.outcome, w1.result?.tx], ["refused", undefined], "the wallet refuses it before signing");
  const ownerBefore = await bal(W, A.asset!, owner);
  const w0 = await h.act(W, "withdraw", { amount: human(keep) }, [pk]);
  assert.equal(w0.result?.outcome, "executed", w0.error ?? w0.result?.summary);
  assert.equal((await bal(W, A.asset!, owner)) - ownerBefore, keep, "exactly the free balance reached the owner account");
  s = await W.state();
  assert.deepEqual([s.treasury.ringFenced, s.treasury.free, s.treasury.balance], [fence.toString(), "0", fence.toString()]);

  // I3: the agent key cannot release or take it; before it is due nothing is paid
  assert.equal((await W.c.simulateError(W.K.OPERATOR.address, A.vault, fn(V.abi.QEDVaultAbi, "release", [BigInt(id)])))?.name, "NotCreditor");
  assert.equal((await W.c.simulateError(owner, A.vault, fn(V.abi.QEDVaultAbi, "release", [BigInt(id)])))?.name, "NotCreditor");
  const early = await W.waitForJob(W.submit("settle", W.treasury.settleParams(id), key()).jobId);
  assert.deepEqual([early.result?.outcome, early.result?.tx], ["refused", undefined]);

  // I9: paused, a day later, it settles to CloudCo and to nobody else, with no approval
  assert.equal((await h.act(W, "pause", {}, [pk])).result?.outcome, "executed");
  offset += 86_405_000;
  const c0 = await bal(W, A.asset!, cloudco), o0 = await bal(W, A.asset!, owner);
  const paid = await W.waitForJob(W.submit("settle", W.treasury.settleParams(id), key()).jobId);
  assert.equal(paid.result?.outcome, "executed", paid.error ?? paid.result?.summary);
  assert.equal(paid.proposalId, null, "no approval");
  s = await W.state();
  t.diagnostic(`settled #${id} while paused: CloudCo +${(await bal(W, A.asset!, cloudco)) - c0}`);
  assert.deepEqual([s.treasury.paused, s.treasury.ringFenced, s.treasury.balance], [true, "0", "0"]);
  assert.equal((await bal(W, A.asset!, cloudco)) - c0, fence, "CloudCo received exactly the ring-fenced amount");
  assert.equal(await bal(W, A.asset!, owner), o0, "the owner received nothing");
  const again = await W.waitForJob(W.submit("settle", W.treasury.settleParams(id), key()).jobId);
  assert.deepEqual([again.result?.outcome, again.result?.tx], ["no-action", undefined], "not paid twice");
});

test("I23 on a passkey workspace: an order co-signed under the venue set in force is accepted; once the owner's change of venues is applied after the delay, the same order is refused with VenueSetChanged", async (t) => {
  const pk = new SoftwarePasskey();
  const W = await h.workspace("i23-venues", [pk]);
  for (const [k, p] of [["provision", {}], ["mandate", { maxPerPayment: "2500" }]] as const) assert.equal((await h.act(W, k, p, [pk])).result?.outcome, "executed", k);
  const V = W.v, A = W.a, fn = fnOf(W);
  const o = await stolenTrade(W, "i23-venues", 100_000n);
  const data = fn(V.abi.QEDExecutionAbi, "trade", o.args);
  assert.equal(await W.c.simulateError(W.K.OPERATOR.address, A.exec, data), undefined, "accepted under the set in force");
  const change = await h.act(W, "venues", { venues: [0, 1, 2, 3] }, [pk]);
  t.diagnostic(`venues: ${change.result?.outcome}: ${change.result?.summary}`);
  if (change.result?.outcome === "scheduled") {
    offset += 61_000;
    for (const c of (await W.scheduled()).filter((x) => x.status === "pending")) assert.equal((await W.waitForJob(W.submit("apply-change", W.applyParams(c.changeId), key()).jobId)).result?.outcome, "executed");
  } else assert.equal(change.result?.outcome, "executed");
  const after = await W.c.simulateError(W.K.OPERATOR.address, A.exec, data);
  t.diagnostic(`after the change: ${after?.name}`);
  assert.equal(after?.name, "VenueSetChanged");
});

test("I21 for one trade: the best output over the five pools, derived in Python from the reserves and fees read here, is at most the contract's bound; the executed output is within the order's tolerance of it; one ppm tighter is refused with NotBestExecution", async (t) => {
  const pk = new SoftwarePasskey();
  const W = await h.workspace("i21-bound", [pk]);
  for (const [k, p] of [["provision", {}], ["mandate", { maxPerPayment: "2500" }]] as const) assert.equal((await h.act(W, k, p, [pk])).result?.outcome, "executed", k);
  const V = W.v, A = W.a, fn = fnOf(W);
  const amount = 200_000n; // 2,000.00 tINR
  const venues = (await W.read(A.exec, V.abi.QEDExecutionAbi as never, "venues")) as readonly { pool: Address; feeBps: number }[];
  const pools = [];
  for (const v of venues) {
    const [r0, r1] = (await W.read(v.pool, V.abi.CPMMPoolAbi as never, "getReserves")) as readonly [bigint, bigint, number];
    const t0 = getAddress((await W.read(v.pool, V.abi.CPMMPoolAbi as never, "token0")) as Address), t1 = getAddress((await W.read(v.pool, V.abi.CPMMPoolAbi as never, "token1")) as Address);
    const fee = Number(await W.read(v.pool, V.abi.CPMMPoolAbi as never, "feeBps"));
    pools.push({ pool: v.pool, token0: t0, token1: t1, reserve0: r0.toString(), reserve1: r1.toString(), feeBps: fee });
  }
  mkdirSync(OUT, { recursive: true });
  const input = join(OUT, "i21-pools.json");
  writeFileSync(input, JSON.stringify({ tokenIn: getAddress(A.asset!), tokenOut: getAddress(A.reserveAsset!), amountIn: amount.toString(), pools }, null, 1));
  const py = execFileSync("uv", ["run", "--directory", join(REPO, "envs", "quant"), "python", "-I", join(REPO, "docs", "research", "qed-solidity-security", "20261128-parity", "best_execution_bound.py"), input], { encoding: "utf8" });
  const solved = JSON.parse(py) as { opt: number; split: Record<string, number> };
  t.diagnostic(`Python: OPT ${solved.opt.toFixed(3)} for ${amount}; split ${JSON.stringify(solved.split)}`);

  // the contract's bound for the prices the planner certifies, and the planner's route
  const tol = 100;
  const o = await stolenTrade(W, "i21-bound", amount, tol);
  const bound = (await W.read(A.exec, V.abi.QEDExecutionAbi as never, "quoteBound", [amount, A.reserveAsset!, V.trader.pricesForChain(o.plan.plan.prices)])) as bigint;
  const out = o.plan.plan.sim.amountOut as bigint;
  t.diagnostic(`contract bound ${bound}; planner output ${out}; gap to bound ${Number(bound - out)} (${((Number(bound - out) / Number(bound)) * 1e6).toFixed(3)} ppm); OPT − output ${(solved.opt - Number(out)).toFixed(3)}`);
  assert.ok(Number(bound) >= solved.opt - 1e-6, "weak duality: the contract's bound is at least the best any split can give");
  assert.ok(Number(out) <= solved.opt + 1e-6, "no route beats the optimum");
  assert.ok(Number(out) >= solved.opt * (1 - tol / 1e6), "the executed output is within the order's tolerance of the true optimum");
  // the smallest tolerance the contract accepts for this route, and one ppm less
  const need = Number(((bound - out) * 1_000_000n + bound - 1n) / bound);
  const at = await stolenTrade(W, "i21-bound", amount, need), tighter = need > 0 ? await stolenTrade(W, "i21-bound", amount, need - 1) : null;
  assert.equal(await W.c.simulateError(W.K.OPERATOR.address, A.exec, fn(V.abi.QEDExecutionAbi, "trade", at.args)), undefined, `accepted at τ = ${need} ppm`);
  if (tighter) {
    const e = await W.c.simulateError(W.K.OPERATOR.address, A.exec, fn(V.abi.QEDExecutionAbi, "trade", tighter.args));
    t.diagnostic(`τ = ${need - 1} ppm: ${e?.name}(${e?.args?.map(String).join(", ")})`);
    assert.equal(e?.name, "NotBestExecution");
  } else t.diagnostic("the route meets the bound exactly: τ = 0 is accepted, so nothing tighter exists");
  // the accepted one, mined: the reserve rises by exactly the output, the treasury falls by exactly the input
  const tv0 = await bal(W, A.asset!, A.vault), rv0 = await bal(W, A.reserveAsset!, A.reserve);
  const r = await W.c.send(W.K.OPERATOR, A.exec, fn(V.abi.QEDExecutionAbi, "trade", at.args));
  assert.equal(r.status, "success");
  const tv1 = await bal(W, A.asset!, A.vault), rv1 = await bal(W, A.reserveAsset!, A.reserve);
  t.diagnostic(`mined at τ = ${need}: treasury ${tv0} → ${tv1}, reserve ${rv0} → ${rv1}`);
  assert.equal(tv0 - tv1, amount);
  assert.equal(rv1 - rv0, out, "the planner's simulated output is what arrived");
});
