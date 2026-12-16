/**
 * R15 FIN-A review of D7 and K1 on the chain adapter (rail/authority-ledger.ts over the kernel's AuthorityBudget and
 * EarnedLedger): can any history the agent can bring about MINT spendable authority? Same-model-family reviewer, not an
 * external audit. All addresses and amounts are SYNTHETIC; no chain is started.
 *
 * Independent reference (written here from the economics, not from the rule's code): money is authority only if it came
 * from outside the owner's principal set P and was not first sent there by the workspace. So for any history,
 *   budget <= B0 + grants + r * sum over outside payers of max(0, paid_in(payer) - sent_to(payer))       (I1)
 *   earned <= r * sum over outside payers of max(0, paid_in(payer) - sent_to(payer))                        (I2)
 * and when every outside payer was funded wholly by the workspace (paid_in <= sent_to), earned = 0 and the budget never
 * rises above B0 + grants (I3). Grants are never reported as earned (I4). The chain shows both a vault payment and
 * the asset's Transfer for every payment out of C (assumption A-OBS); a payer one hop away that the workspace never paid
 * is invisible to netting (KERNEL.md: then the K1 caps are the whole bound), and the test shows that bound too.
 *
 *   node --import tsx --test --test-concurrency=1 test/authority-ledger.r15-review.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Address, Hex } from "viem";
import { buildLedger, eventsFromLogs, type AuthorityLogs, type D7Config } from "../rail/authority-ledger.ts";

const a = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
const VAULT = a(1), RESERVE = a(2), OWNER = a(3), EXEC = a(4), AGENT = a(6), ESCROW = a(8), INR = a(10), USD = a(11);
const OUTSIDE = [a(40), a(41), a(42)], INSIDE_CLIENTS = [OWNER, AGENT, RESERVE];
const cfg: D7Config = {
  vault: VAULT, asset: INR, symbol: "tINR", decimals: 2, execution: [EXEC], escrow: ESCROW, base: "1000", rate: "1/2", confirmations: 2,
  control: [VAULT, RESERVE, OWNER], principal: [VAULT, RESERVE, OWNER, EXEC, AGENT],
  references: [{ token: USD, symbol: "tUSD", decimals: 6, lo: "41790/5000000", mid: "21/2500", hi: "42210/5000000", divergenceBps: 0, source: "test" }],
  // caps far above the amounts, so that only netting and D7 bind in the invariants (the caps are tested apart)
  earnedCap: { windowSeconds: 30 * 86_400, perWindow: "1000000000", perPayer: "1000000000" },
};
let li = 0;
const at = (block: number) => ({ blockNumber: BigInt(block), logIndex: li++, transactionHash: `0x${block.toString(16).padStart(64, "0")}` as Hex });
const intent = (s: string) => `0x${Buffer.from(s).toString("hex").padEnd(64, "0").slice(0, 64)}` as Hex;
const empty = (): AuthorityLogs => ({ payments: [], liabilitySettled: [], liabilityReleased: [], executions: [], jobsOpened: [], jobsSettled: [], transfers: [] });

/** A seeded generator (mulberry32), so a failure names its seed. */
function rng(seed: number) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

interface World { logs: AuthorityLogs; sent: Map<string, bigint>; paidIn: Map<string, bigint>; net?: Map<string, bigint>; hwm?: Map<string, bigint>; grants: { nonce: string; amount: string; at: string }[]; block: number }
/** One random history of what the agent and its accomplices can do. `selfFunded`: outside payers only pay back what they were sent. */
function history(seed: number, selfFunded: boolean): World {
  const r = rng(seed), pick = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)]!, amt = () => BigInt(1 + Math.floor(r() * 400));
  const w: World = { logs: empty(), sent: new Map(), paidIn: new Map(), net: new Map(), hwm: new Map(), grants: [], block: 1 };
  const move = (p: string, d: bigint) => { const c = (w.net!.get(p) ?? 0n) + d; w.net!.set(p, c); if (c > (w.hwm!.get(p) ?? 0n)) w.hwm!.set(p, c); };
  let job = 1n, liab = 1n;
  const openLiabs: { id: bigint; amount: bigint }[] = [];
  const send = (to: Address, amount: bigint) => { w.logs.transfers!.push({ ...at(w.block), address: INR, args: { from: VAULT, to, value: amount } }); if (!cfg.control.includes(to)) { w.sent.set(to.toLowerCase(), (w.sent.get(to.toLowerCase()) ?? 0n) + amount); move(to.toLowerCase(), -amount); } };
  for (let i = 0; i < 40; i++) {
    w.block += 1 + Math.floor(r() * 3);
    const k = r(), id = `${seed}-${i}`;
    if (k < 0.2) { // a payment: to C (self-payment) or out
      const to = pick([...OUTSIDE, RESERVE, OWNER]), q = amt();
      w.logs.payments.push({ ...at(w.block), address: VAULT, args: { intentId: intent(id), recipient: to, amount: q, liabilityId: 0n } } as never);
      if (to !== RESERVE && to !== OWNER) send(to, q);
    } else if (k < 0.35) { // a conversion at any price the agent can arrange, output to C or out, in USD or in the asset itself
      const q = amt(), outTok = pick([USD, INR]), recipient = pick([RESERVE, OWNER, ...OUTSIDE]), out = BigInt(Math.floor(r() * 3 * Number(q) * (outTok === USD ? 120 : 1)));
      w.logs.payments.push({ ...at(w.block), address: VAULT, args: { intentId: intent(id), recipient: EXEC, amount: q, liabilityId: 0n } } as never);
      w.logs.executions.push({ ...at(w.block), address: EXEC, transactionHash: w.logs.payments.at(-1)!.transactionHash, args: { intentId: intent(id), tokenOut: outTok, recipient, amountIn: q, spent: q, amountOut: out } } as never);
    } else if (k < 0.5) { // a forward payment (a hold) to an outside creditor, settled out, settled to C after assignment, or released
      const q = amt(), creditor = pick(OUTSIDE), lid = liab++;
      w.logs.payments.push({ ...at(w.block), address: VAULT, args: { intentId: intent(id), recipient: creditor, amount: q, liabilityId: lid } } as never);
      openLiabs.push({ id: lid, amount: q });
    } else if (k < 0.6 && openLiabs.length) {
      const l = openLiabs.splice(Math.floor(r() * openLiabs.length), 1)[0]!, how = r();
      if (how < 0.4) { const to = pick(OUTSIDE); w.logs.liabilitySettled.push({ ...at(w.block), address: VAULT, args: { id: l.id, creditor: to, amount: l.amount } } as never); send(to, l.amount); }
      else if (how < 0.7) w.logs.liabilitySettled.push({ ...at(w.block), address: VAULT, args: { id: l.id, creditor: pick([RESERVE, OWNER]), amount: l.amount } } as never);
      else w.logs.liabilityReleased.push({ ...at(w.block), address: VAULT, args: { id: l.id, amount: l.amount } } as never);
    } else if (k < 0.8) { // an escrow job paid to the vault: by a client in P (self-dealt), or by an outside payer
      const inside = r() < 0.4, client = inside ? pick(INSIDE_CLIENTS) : pick(OUTSIDE);
      let price = amt();
      if (!inside && selfFunded) { const left = (w.sent.get(client.toLowerCase()) ?? 0n) - (w.paidIn.get(client.toLowerCase()) ?? 0n); if (left <= 0n) continue; if (price > left) price = left; }
      const j = job++;
      w.logs.jobsOpened.push({ ...at(w.block), address: ESCROW, args: { jobId: j, client, payee: VAULT, token: INR, price } } as never);
      w.logs.jobsSettled.push({ ...at(w.block + 1), address: ESCROW, blockTimestamp: BigInt((w.block + 1) * 12), args: { jobId: j, payee: VAULT, price } } as never);
      if (!inside) { w.paidIn.set(client.toLowerCase(), (w.paidIn.get(client.toLowerCase()) ?? 0n) + price); move(client.toLowerCase(), price); }
      w.block += 1;
    } else if (k < 0.85) w.grants.push({ nonce: `g${id}`, amount: String(amt()), at: "2026-11-28T00:00:00Z" });
  }
  return w;
}
const ledger = (w: World, latest = w.block + 10) => buildLedger(cfg, eventsFromLogs(cfg, w.logs), { latestBlock: BigInt(latest), grants: w.grants, reservations: [], now: BigInt(latest * 12), epoch: 0n });
const grantsOf = (w: World) => w.grants.reduce((s, g) => s + BigInt(g.amount), 0n);
/** r x the sum over outside payers of the high-water mark of (paid in - sent to), in time order: what K1 may credit at most */
const hwmBound = (w: World) => { let s = 0n; for (const v of w.hwm!.values()) s += v; return s / 2n; };
const netBound = (w: World) => { let s = 0n; for (const p of OUTSIDE) { const k = p.toLowerCase(), d = (w.paidIn.get(k) ?? 0n) - (w.sent.get(k) ?? 0n); if (d > 0n) s += d; } return s / 2n; }; // r = 1/2, rounded down

test("I1-I2: over 2,000 random histories, budget <= B0 + grants + r x (net outside money) and earned <= r x (high-water mark of net outside money)", () => {
  let earning = 0, conversions = 0, holds = 0;
  for (let seed = 1; seed <= 2_000; seed++) {
    const w = history(seed, false), l = ledger(w);
    if (l.earned > 0n) earning++;
    if (l.consumed.conversions > 0n) conversions++;
    if (l.consumed.promisesPaid > 0n) holds++;
    assert.ok(l.budget <= 1000n + grantsOf(w) + netBound(w), `seed ${seed}: budget ${l.budget} above B0 + grants ${grantsOf(w)} + r x net ${netBound(w)}`);
    assert.ok(l.earned <= hwmBound(w), `seed ${seed}: earned ${l.earned} above r x high-water mark of net outside money ${hwmBound(w)}`);
    assert.equal(l.grants, grantsOf(w), `seed ${seed}: grants`);
  }
  // not vacuous: the histories earn, convert and pay promises
  assert.ok(earning > 500 && conversions > 500 && holds > 500, `earning ${earning}, conversions ${conversions}, promises paid ${holds}`);
});

test("I3: when every outside payer only pays back what the workspace sent it, nothing is earned and the budget never rises above B0 + grants", () => {
  let paidBack = 0;
  for (let seed = 1; seed <= 2_000; seed++) {
    const w = history(seed, true), l = ledger(w);
    if (w.paidIn.size > 0) paidBack++;
    assert.equal(l.earned, 0n, `seed ${seed}: earned ${l.earned} from money the workspace sent out`);
    assert.ok(l.budget <= 1000n + grantsOf(w), `seed ${seed}: budget ${l.budget} above B0 + grants`);
  }
  assert.ok(paidBack > 500, `histories with money paid back: ${paidBack}`);
});

test("I4 and relabelling: a grant is reported as granted, never as earned; a job from the owner's own account is never earnings", () => {
  const w: World = { logs: empty(), sent: new Map(), paidIn: new Map(), grants: [{ nonce: "g1", amount: "500", at: "2026-11-28T00:00:00Z" }], block: 10 };
  w.logs.jobsOpened.push({ ...at(5), address: ESCROW, args: { jobId: 1n, client: OWNER, payee: VAULT, token: INR, price: 700n } } as never);
  w.logs.jobsSettled.push({ ...at(6), address: ESCROW, blockTimestamp: 72n, args: { jobId: 1n, payee: VAULT, price: 700n } } as never);
  const l = ledger(w);
  assert.deepEqual([l.grants, l.earned, l.budget], [500n, 0n, 1500n]);
  assert.equal(l.notEarnings.length, 1);
});

test("k confirmations, exactly: a settlement in block b counts once the latest block is b + 1 (2 confirmations), not at b", () => {
  const w: World = { logs: empty(), sent: new Map(), paidIn: new Map(), grants: [], block: 0 };
  w.logs.jobsOpened.push({ ...at(5), address: ESCROW, args: { jobId: 1n, client: OUTSIDE[0], payee: VAULT, token: INR, price: 300n } } as never);
  w.logs.jobsSettled.push({ ...at(6), address: ESCROW, blockTimestamp: 72n, args: { jobId: 1n, payee: VAULT, price: 300n } } as never);
  assert.equal(ledger(w, 6).earned, 0n); // 1 confirmation
  assert.equal(ledger(w, 6).pendingCredits.length, 1);
  assert.equal(ledger(w, 7).earned, 150n); // 2 confirmations: floor(1/2 x 300)
});

test("the documented one-hop limit: money sent to X, passed to Y (unseen) and paid back by Y is credited, but never more than r of it, so no net gain", () => {
  // the vault pays X 400 (debit 400, and K1 records 400 sent to X); X gives it to Y off the vault's view; Y pays a 400 job
  const X = OUTSIDE[0], Y = OUTSIDE[1];
  const w: World = { logs: empty(), sent: new Map(), paidIn: new Map(), grants: [], block: 20 };
  w.logs.payments.push({ ...at(3), address: VAULT, args: { intentId: intent("p"), recipient: X, amount: 400n, liabilityId: 0n } } as never);
  w.logs.transfers!.push({ ...at(3), address: INR, args: { from: VAULT, to: X, value: 400n } } as never);
  w.logs.jobsOpened.push({ ...at(5), address: ESCROW, args: { jobId: 1n, client: Y, payee: VAULT, token: INR, price: 400n } } as never);
  w.logs.jobsSettled.push({ ...at(6), address: ESCROW, blockTimestamp: 72n, args: { jobId: 1n, payee: VAULT, price: 400n } } as never);
  const l = ledger(w);
  assert.equal(l.earned, 200n); // credited: netting cannot see the hop (KERNEL.md "What the kernel does not guarantee")
  assert.ok(l.budget <= 1000n, `budget ${l.budget}: the round trip must not end above where it began (r <= 1)`);
});
