/**
 * October parity (28 Nov 2026, docs/research/qed-solidity-security/20261128-october-parity-contracts.md).
 *
 * What runs on this application's own local chain, compared with what the October release deployed on Ethereum
 * Sepolia. The fixture (test/fixtures/october-sepolia-runtime.json) holds, per October contract, the SHA-256 of its
 * Sepolia runtime code with every immutable slot zeroed, read once with eth_getCode on 28 Nov 2026; this test reads no
 * network. It boots the wallet service's host as production does (multi-tenant), creates one passkey workspace and:
 *
 *   1. walks every block's receipts and classifies every contract created on the local chain: an October contract
 *      when its masked runtime code equals the Sepolia one, else something R14 added (named by its own artifact);
 *   2. reads the immutables and the configuration of the workspace's QEDVault pair, QEDExecution and
 *      QEDTreasuryPolicy, the shared market's contracts and the bounty judges;
 *   3. a permitted payment and a refused one that differ only in the amount against the owner's signed per-payment
 *      limit, reconciled to the unit; the loss bound QEDLens reports, derived here from the vault's own state.
 *
 * Ports: QED_TEST_ANVIL_PORT (default 11900) and the next one for the economy chain.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { getAddress, type Address, type Hex } from "viem";
import { startHost, type TestHost } from "./helpers.ts";
import { SoftwarePasskey } from "./passkey.ts";
import type { Rail } from "../rail/host.ts";
import type { PaymentLimits } from "../types.ts";

process.env.PATH = `${join(homedir(), ".foundry", "bin")}:${process.env.PATH}`;
const FIX = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "october-sepolia-runtime.json"), "utf8")) as {
  contracts: Record<string, { maskedRuntimeSha256: string; immutableReferences: Record<string, { start: number; length: number }[]>; sepolia: { address: string }[] }>;
};
const PORT = Number(process.env.QED_TEST_ANVIL_PORT ?? 11900);
const ana = new SoftwarePasskey();
let h: TestHost, W: Rail;

const bytes = (hex: string) => Buffer.from(hex.replace(/^0x/, ""), "hex");
const masked = (hex: string, refs: Record<string, { start: number; length: number }[]>) => {
  const b = bytes(hex);
  if (Object.values(refs).flat().some(({ start, length }) => start + length > b.length)) return null;
  for (const list of Object.values(refs)) for (const { start, length } of list) b.fill(0, start, start + length);
  return createHash("sha256").update(b).digest("hex");
};
/** The October contract whose Sepolia runtime code this code equals once immutables are zeroed, or null. */
const octoberName = (code: string): string | null => {
  for (const [name, c] of Object.entries(FIX.contracts)) if (masked(code, c.immutableReferences) === c.maskedRuntimeSha256) return name;
  return null;
};
const word = (code: string, refs: { start: number; length: number }[]) => "0x" + bytes(code).subarray(refs[0].start, refs[0].start + 32).toString("hex");
const addr = (w: string) => getAddress("0x" + w.slice(-40));

before(async () => {
  h = await startHost("october-parity", PORT, { economyAnvilPort: PORT + 1, heartbeatMs: 3_600_000 });
  W = await h.workspace("parity-oct", [ana]);
  for (const [k, p] of [["provision", {}], ["mandate", { maxPerPayment: "2" }]] as const) assert.equal((await h.act(W, k, p, [ana])).result?.outcome, "executed", k);
});
after(async () => { await h?.stop(); });

test("every contract on the local chain is classified: October's by its Sepolia runtime code (immutables zeroed), the rest named; ExecutionBounty, Groth16Verifier and PrivateMinVarianceVerifier are not deployed", async (t) => {
  const latest = Number(await W.pub.getBlockNumber());
  const created: Address[] = [];
  for (let n = 0; n <= latest; n++) {
    const rs = (await W.pub.request({ method: "eth_getBlockReceipts" as any, params: [`0x${n.toString(16)}`] as any })) as { contractAddress: string | null }[] | null;
    for (const r of rs ?? []) if (r.contractAddress) created.push(getAddress(r.contractAddress));
  }
  const census: Record<string, number> = {};
  const other: Address[] = [];
  for (const a of created) {
    const code = await W.pub.getCode({ address: a });
    const name = code && code !== "0x" ? octoberName(code) : null;
    if (name) census[name] = (census[name] ?? 0) + 1; else other.push(a);
  }
  t.diagnostic(`${created.length} contracts created in blocks 0 to ${latest}; October by Sepolia runtime: ${JSON.stringify(census)}; not October: ${other.length}`);
  const m = h.host.market!, board = h.host.bountyBoard!;
  // the ones R14 adds: the passkey owner account, the bounty board, the dispute escrow (each has its own artifact)
  const known = new Map<string, string>([[getAddress(W.a.ownerAccount!), "QEDOwnerAccount (R14, chain/accounts)"], [getAddress(board.board), "QEDBountyBoard (R14, chain/bounties)"]]);
  const disputes = (h.host as any).disputes as { escrow?: Address; address?: Address } | null;
  for (const x of [disputes?.escrow, disputes?.address]) if (x) known.set(getAddress(x), "dispute escrow (R14, chain/disputes)");
  t.diagnostic(`not October: ${other.map((a) => known.get(a) ?? a).join("; ")}`);
  for (const name of ["QEDVault", "QEDExecution", "QEDTreasuryPolicy", "QEDLens", "ProofEscrow", "QEDClearing", "MinVarianceVerifier", "OptimalityBounty", "MaximalityBounty", "CPMMPool", "TestToken", "TestUSD"]) assert.ok((census[name] ?? 0) > 0, `${name} runs on the local chain`);
  for (const name of ["ExecutionBounty", "Groth16Verifier", "PrivateMinVarianceVerifier"]) assert.equal(census[name] ?? 0, 0, `${name} is not deployed on the local chain`);
  assert.equal(census.QEDVault, 2, "one workspace: its treasury and its reserve");
  // each address the host records is the October contract it is said to be
  const expect: [Address, string][] = [[W.a.vault, "QEDVault"], [W.a.reserve, "QEDVault"], [W.a.exec, "QEDExecution"], [W.a.treasuryPolicy!, "QEDTreasuryPolicy"], [m.lens, "QEDLens"], [m.escrow, "ProofEscrow"], [m.clearing, "QEDClearing"], [m.verifier, "MinVarianceVerifier"], [m.optimalityBounty, "OptimalityBounty"], [m.maximalityBounty, "MaximalityBounty"], [m.usd, "TestUSD"], [m.inr, "TestToken"], ...m.pools.map((p) => [p, "CPMMPool"] as [Address, string]), ...board.bounties.filter((b) => b.role === "original").map((b) => [b.judge, b.kind === "optimality" ? "OptimalityBounty" : "MaximalityBounty"] as [Address, string])];
  for (const [a, name] of expect) assert.equal(octoberName((await W.pub.getCode({ address: a }))!), name, `${a} is ${name}`);
  for (const a of other) assert.ok(known.has(a), `${a} is a contract R14 added and names`);
});

test("immutables and configuration of the workspace's October contracts: the vault pair, the execution module and the treasury policy as R14 deploys them", async (t) => {
  const A = W.v.abi, R = FIX.contracts;
  const code = async (a: Address) => (await W.pub.getCode({ address: a }))!;
  const vRefs = Object.values(R.QEDVault.immutableReferences);
  const vc = await code(W.a.vault), rc = await code(W.a.reserve);
  // QEDVault immutables in AST order: asset, _cachedChainId, _cachedDomainSeparator
  assert.equal(addr(word(vc, vRefs[0])), getAddress(W.a.asset!), "treasury vault's asset immutable is the workspace's tINR");
  assert.equal(BigInt(word(vc, vRefs[1])), 31337n, "chain id immutable: the local chain, not Sepolia's 11155111");
  assert.equal(addr(word(rc, vRefs[0])), getAddress(W.a.reserveAsset!), "reserve vault's asset immutable");
  const read = (a: Address, abi: unknown, fn: string, args: unknown[] = []) => W.read(a, abi as any, fn, args);
  const cfg: Record<string, unknown> = {};
  for (const [label, v] of [["treasury", W.a.vault], ["reserve", W.a.reserve]] as const) for (const fn of ["owner", "pendingOwner", "agent", "cosigner", "guardian", "dailyCap", "paused"]) cfg[`${label}.${fn}`] = await read(v, A.QEDVaultAbi, fn);
  for (const fn of ["vault", "asset", "operator", "venueSetHash"]) cfg[`exec.${fn}`] = await read(W.a.exec, A.QEDExecutionAbi, fn);
  for (const fn of ["execution", "treasury", "reserve", "tokenIn", "tokenOut"]) cfg[`policy.${fn}`] = await read(W.a.treasuryPolicy!, A.QEDTreasuryPolicyAbi, fn);
  t.diagnostic(JSON.stringify(cfg, (_, x) => (typeof x === "bigint" ? x.toString() : x)));
  const s = await W.state();
  assert.equal(getAddress(cfg["treasury.owner"] as string), getAddress(W.a.ownerAccount!), "the passkey owner account owns the treasury vault");
  assert.equal(getAddress(cfg["reserve.owner"] as string), getAddress(W.a.ownerAccount!), "and the reserve");
  assert.equal(getAddress(cfg["treasury.pendingOwner"] as string), "0x0000000000000000000000000000000000000000");
  assert.equal(getAddress(cfg["treasury.agent"] as string), getAddress(W.a.exec), "the vault's agent is the execution module, as on Sepolia (execution run D8 to D10)");
  assert.equal(getAddress(cfg["reserve.agent"] as string), getAddress(W.K.OPERATOR.address), "the reserve's agent stays the operator key, as on Sepolia");
  assert.equal(getAddress(cfg["exec.vault"] as string), getAddress(W.a.vault));
  assert.equal(getAddress(cfg["exec.asset"] as string), getAddress(W.a.asset!));
  assert.equal(getAddress(cfg["policy.execution"] as string), getAddress(W.a.exec));
  assert.equal(getAddress(cfg["policy.treasury"] as string), getAddress(W.a.vault));
  assert.equal(getAddress(cfg["policy.reserve"] as string), getAddress(W.a.reserve));
  assert.equal(cfg["reserve.dailyCap"], 0n, "the reserve's agent cap is zero (F-023), as the Sepolia reserve's");
  assert.notEqual(getAddress(cfg["treasury.cosigner"] as string), getAddress(cfg["treasury.agent"] as string));
  assert.notEqual(getAddress(cfg["treasury.cosigner"] as string), getAddress(W.a.ownerAccount!));
  assert.equal(getAddress(s.treasury.cosigner as string), getAddress(cfg["treasury.cosigner"] as string));
  assert.notEqual(cfg["exec.venueSetHash"], "0x" + "0".repeat(64), "a venue set is committed");
});

test("a permitted payment and a refused one differ only in the amount against the owner's signed per-payment limit (2 tINR); balances reconcile to the unit and nothing is sent for the refused one", async (t) => {
  const A = W.v.abi;
  const bal = async (who: Address) => (await W.read(W.a.asset!, A.TestTokenAbi as any, "balanceOf", [who])) as bigint;
  const payee = W.K.CLOUDCO.address;
  const v0 = await bal(W.a.vault), p0 = await bal(payee);
  const ok = (await W.treasury.paymentLimits("2")) as PaymentLimits, no = (await W.treasury.paymentLimits("2.01")) as PaymentLimits;
  t.diagnostic(`limits at 2.00: allowed ${ok.allowed}; at 2.01: allowed ${no.allowed}, failing ${JSON.stringify(no.checks.filter((c) => !c.pass).map((c) => [c.id, c.rule]))}`);
  assert.equal(ok.allowed, true);
  assert.equal(no.allowed, false);
  assert.deepEqual(no.checks.filter((c) => !c.pass).map((c) => c.id).length, 1, "exactly one rule decides");
  const paid = await h.act(W, "pay", { payee: "CloudCo", amount: "2" }, [ana]);
  assert.equal(paid.result?.outcome, "executed", paid.error ?? paid.result?.summary);
  const v1 = await bal(W.a.vault), p1 = await bal(payee);
  assert.deepEqual([v0 - v1, p1 - p0], [200n, 200n], "2.00 tINR left the treasury and reached CloudCo, nothing else");
  const refused = await h.act(W, "pay", { payee: "CloudCo", amount: "2.01" }, [ana]);
  t.diagnostic(`2.01 tINR: ${refused.result?.outcome}: ${refused.result?.summary}`);
  assert.equal(refused.result?.outcome, "refused");
  assert.equal(refused.result?.tx, undefined, "no transaction was sent");
  assert.deepEqual([await bal(W.a.vault), await bal(payee)], [v1, p1], "nothing moved");
});

test("the 24-hour loss bound QEDLens reports equals the one derived here from the vault's cap, window and free balance", async (t) => {
  const A = W.v.abi, v = W.a.vault;
  const r = (fn: string) => W.read(v, A.QEDVaultAbi as any, fn) as Promise<bigint>;
  const [cap, win, start, spent, free]: bigint[] = await Promise.all([r("dailyCap"), r("WINDOW"), r("windowStart"), r("spentInWindow"), r("freeBalance")]);
  const now = (await W.pub.getBlock()).timestamp;
  // Derivation: with the agent and the co-signer keys both stolen, every outflow still passes the vault's window cap and
  // its free balance. Over the next 24 h the thief can use what is left of the open window, then a whole cap in every
  // further window that opens before the horizon ends; never more than the free balance.
  const open = now < start + win;
  let capacity = open ? (cap > spent ? cap - spent : 0n) : cap;
  const end: bigint = open ? start + win : now + win;
  const horizonEnd: bigint = now + 86_400n;
  if (horizonEnd >= end) capacity += ((horizonEnd - end) / win + 1n) * cap;
  const derived = capacity < free ? capacity : free;
  const s = await W.state();
  t.diagnostic(`cap ${cap}, window ${win}s, spent ${spent}, free ${free}: derived ${derived}, QEDLens ${s.treasury.worstCaseLoss24h}`);
  assert.equal(BigInt(s.treasury.worstCaseLoss24h as string), derived);
});
