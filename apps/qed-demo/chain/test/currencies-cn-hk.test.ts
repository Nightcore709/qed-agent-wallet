/**
 * R15, CURRENCY lane: the on-chain wallet in CNY, CNH and HKD, on a real local chain, against a chain that is ALREADY RUNNING.
 *
 * Test tokens come to exist lazily (rail/deploy.ts ensureCurrencyMarket): the first workspace that chooses a currency gets its
 * token and pools deployed on the shared chain, recorded in the host's store. So a chain made before R15 gains tCNY, tCNH and
 * tHKD without being remade, and a workspace that exists keeps its own set, its addresses and its balances. Checked here:
 *   - a default workspace made first is untouched (addresses, balances, the market's contracts) by a CNY/CNH/HKD workspace made after;
 *   - tCNY and tCNH are two different tokens (two addresses, two symbols), tHKD a third;
 *   - a wallet whose treasury is CNY provisions, converts CNY to CNH, pays, sets aside (ring-fence), at the token's own two places;
 *   - an Earn job is paid in tCNY through the proof escrow;
 *   - a business-style wallet (two members, both must sign) in HKD pays only with both.
 * Every token is a valueless, labelled test fixture. Run with QED_TEST_PORT_BASE=11500.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { getAddress, type Hex } from "viem";
import { key, startHost, type TestHost } from "./helpers.ts";
import { ORIGIN, RP_ID_HASH, SoftwarePasskey, passkeyApproval } from "./passkey.ts";
import { assetSetDigest, assetSetDocument, CHAIN_TOKENS, fromInr, type AssetSet, isDefaultSet } from "../../shared/chain-assets.ts";
import type { Rail } from "../rail/host.ts";
import type { Job } from "../types.ts";

process.env.QED_OFFLINE = "1";
const SET: AssetSet = { treasury: "CNY", reserve: "CNH", route: "HKD" };
const HKD_SET: AssetSet = { treasury: "HKD", reserve: "CNY", route: "CNH" };
const pk = new SoftwarePasskey(), ck = new SoftwarePasskey(), a1 = new SoftwarePasskey(), a2 = new SoftwarePasskey(), hk = new SoftwarePasskey();
let t: TestHost;
const ok = (j: Job) => assert.equal(j.result?.outcome, "executed", `${j.kind}: ${j.error ?? j.result?.summary}`);
const PROBLEM = { kind: "custom", assets: [{ name: "Alpha", volatilityBps: 1500 }, { name: "Beta", volatilityBps: 3000 }, { name: "Gamma", volatilityBps: 800 }] };

/** A workspace with a chosen currency set, signed by its owners as the product signs it. */
async function made(id: string, owners: SoftwarePasskey[], set: AssetSet, threshold = 1): Promise<Rail> {
  const doc = assetSetDocument({ workspaceId: id, rpIdHash: RP_ID_HASH, origin: ORIGIN, members: owners.map((o) => o.publicKey), threshold, adminThreshold: threshold, currencies: set });
  const digest = assetSetDigest(doc);
  const owner = owners.length === 1 ? owners[0]!.publicKey : { signers: owners.map((o) => o.publicKey), threshold, adminThreshold: threshold };
  await t.host.createWorkspace({ workspaceId: id, owner, rpIdHash: RP_ID_HASH, currencies: set, authorization: { assertions: owners.map((o) => o.assert(digest)) } } as never);
  return t.host.workspace(id)!;
}

before(async () => { t = await startHost("cn-hk", 9400, { heartbeatMs: 3_600_000 }); });
after(async () => { await t?.stop(); });

test("a chain that is already running gains tCNY, tCNH and tHKD without being remade; a workspace that exists is untouched", { timeout: 600_000 }, async () => {
  let home = await t.workspace("cnhk-home", [pk]);
  ok(await t.act(home, "provision", {}, [pk]));
  // the service is stopped and started again on the same data folder, as a deployed release-12 chain is: it must pick up where it was
  const dir = t.dir;
  await t.stop({ keep: true });
  t = await startHost("cn-hk", 9400, { dataDir: dir, heartbeatMs: 3_600_000 });
  const home2 = t.host.workspace("cnhk-home")!;
  assert.equal(JSON.stringify(home2.a), JSON.stringify(home.a), "the same workspace, the same addresses, after a restart");
  home = home2;
  const before = { addresses: JSON.stringify(home.a), vault: await home.bal(home.a.asset!, home.a.vault), market: JSON.stringify(t.host.market), tokens: JSON.stringify(t.host.currencyMarket.tokens) };
  assert.deepEqual(Object.keys(t.host.currencyMarket.tokens), [], "no added token exists on this chain yet: it is as a release-12 chain is");

  const cn = await made("cnhk-cn", [pk], SET);
  const tokens = t.host.currencyMarket.tokens;
  assert.deepEqual(Object.keys(tokens).sort(), ["CNH", "CNY", "HKD"], "the three added tokens were deployed on the running chain, for the workspace that chose them");
  const all = t.host.currencyMarket.tokens;
  const addrs = [cn.a.asset!, cn.a.reserveAsset!, all.HKD!.address].map((a) => getAddress(a));
  assert.equal(new Set(addrs).size, 3, "tCNY, tCNH and tHKD are three different tokens");
  assert.deepEqual([CHAIN_TOKENS.CNY.symbol, CHAIN_TOKENS.CNH.symbol, CHAIN_TOKENS.HKD.symbol], ["tCNY", "tCNH", "tHKD"]);
  assert.notEqual(CHAIN_TOKENS.CNY.name, CHAIN_TOKENS.CNH.name);
  // nothing about the workspace that existed has changed
  assert.equal(JSON.stringify(home.a), before.addresses);
  assert.equal(await home.bal(home.a.asset!, home.a.vault), before.vault);
  assert.equal(JSON.stringify(t.host.market), before.market, "the shared market's contracts are the same");
  assert.deepEqual([home.a.asset, home.a.reserveAsset].map((a) => getAddress(a!)), [getAddress(t.host.market!.inr), getAddress(t.host.market!.usd)], "the default workspace still holds tINR and tUSD");
  // an existing workspace's own set is what it was made with
  // (lead, 28 Nov: the first version read a field the set does not have, which type-checking refused and which was always true at run time)
  assert.equal(isDefaultSet(home.currencies), true, "the default workspace's set is still the default one");
});

test("a wallet whose treasury is CNY: provisioned, converted into CNH, paid, and funds set aside, each at two places", { timeout: 600_000 }, async () => {
  const w = await made("cnhk-wallet", [pk], SET);
  ok(await t.act(w, "provision", {}, [pk]));
  const grant = fromInr(10_000_000n, "CNY");
  assert.equal(await w.bal(w.a.asset!, w.a.vault), grant, "100,000.00 tINR of grant, carried into tCNY at the genesis ratio and rounded down");
  ok(await t.act(w, "mandate", { maxPerPayment: "25" }, [pk]));
  ok(await t.act(w, "grant", { amount: "5" }, [pk]));
  const treasury0 = await w.bal(w.a.asset!, w.a.vault);
  const conv = await t.act(w, "convert", { amount: "10" }, [pk]);
  ok(conv);
  const reserve = await w.bal(w.a.reserveAsset!, w.a.reserve);
  assert.ok(reserve > 0n, "tCNH reached the reserve");
  // 10 tCNY and ~10 tCNH at the same synthetic ratio: the pool's fee and depth take a little, never more than the 10
  assert.ok(reserve <= 1_000n && reserve >= 950n, `the reserve received ${reserve} hundredths of tCNH`);
  ok(await t.act(w, "pay", { payee: "CloudCo", amount: "1.5" }, [pk]));
  const afterPay = await w.bal(w.a.asset!, w.a.vault);
  assert.equal(afterPay, treasury0 - 1_000n - 150n, "the treasury moved by the 10 converted and the 1.50 paid (two places)");
  const freeBefore = afterPay;
  ok(await t.act(w, "ring-fence", { creditor: "CloudCo", amount: "3", dueInDays: 7 }, [pk]));
  const st = await w.state();
  assert.deepEqual([st.treasury.token, st.treasury.decimals, st.reserve.token, st.reserve.decimals], ["tCNY", 2, "tCNH", 2]);
  assert.ok(freeBefore > 0n);
  assert.equal(await w.bal(w.a.asset!, w.a.vault), afterPay, "setting aside leaves the funds in the vault, held for the creditor");
  // a wrong-currency instruction is refused in words, not converted: more places than the token has
  await assert.rejects(() => w.propose({ kind: "pay", params: { payee: "CloudCo", amount: "1.505" } }), (e: { code?: string }) => !!e.code);
});

test("Earn on the chain: a job priced and paid in tCNY through the proof escrow; an outside client's payment earns authority in tCNY, a self-funded one earns none", { timeout: 600_000 }, async () => {
  const P = await made("cnhk-provider", [pk], SET), C = await made("cnhk-client", [ck], SET);
  ok(await t.act(P, "provision", {}, [pk])); ok(await t.act(C, "provision", {}, [ck]));
  const b0 = (await P.cosigner.authority()) as { earned: string };
  const q = await t.act(P, "escrow-quote", { client: C.a.ownerAccount, price: "250.51", deliverWithinHours: 2, validForMinutes: 60, problem: PROBLEM, title: "Minimum-variance sleeve" }, [pk]);
  ok(q);
  const ev = q.result!.evidence as { quote: { token: string; price: string }; signature: Hex; spec: Hex };
  assert.deepEqual([getAddress(ev.quote.token), ev.quote.price], [getAddress(P.a.asset!), "25051"], "priced in tCNY, 250.51 at two places");
  const funded = await t.act(C, "escrow-fund", { quote: ev.quote, signature: ev.signature, spec: ev.spec }, [ck]);
  ok(funded);
  const id = String((funded.result!.evidence as { escrowJobId: string }).escrowJobId);
  const vault0 = await P.bal(P.a.asset!, P.a.vault);
  ok(await t.act(P, "escrow-deliver", { jobId: id }, [pk]));
  assert.equal((await P.bal(P.a.asset!, P.a.vault)) - vault0, 25051n, "the provider's vault was paid 250.51 tCNY");
  const v = await P.escrow.job(id);
  assert.equal(v.status, "settled");
  // half the price is 125.25 tCNY, but a credit is capped at the per-job cap set in tINR (250.00) and carried into tCNY rounded down:
  // choosing a currency never gives more authority than the default would
  const cap = fromInr(25_000n, "CNY");
  assert.deepEqual([v.authority?.status, v.authority?.credit], ["credited", cap.toString()], "an outside client's payment earns authority in tCNY, within the cap");
  assert.ok(cap < 12525n);
  assert.equal(BigInt(((await P.cosigner.authority()) as { earned: string }).earned) - BigInt(b0.earned), cap);
  // self-funded: the same passkey owns the client workspace, so the payment earns nothing (a person cannot pay itself into authority)
  const S = await made("cnhk-selfclient", [pk], SET);
  ok(await t.act(S, "provision", {}, [pk]));
  const b1 = BigInt(((await P.cosigner.authority()) as { earned: string }).earned);
  const q2 = await t.act(P, "escrow-quote", { client: S.a.ownerAccount, price: "40.00", deliverWithinHours: 2, validForMinutes: 60, problem: PROBLEM, title: "Self" }, [pk]);
  ok(q2);
  const e2 = q2.result!.evidence as { quote: unknown; signature: Hex; spec: Hex };
  const f2 = await t.act(S, "escrow-fund", { quote: e2.quote, signature: e2.signature, spec: e2.spec }, [pk]);
  ok(f2);
  const id2 = String((f2.result!.evidence as { escrowJobId: string }).escrowJobId);
  ok(await t.act(P, "escrow-deliver", { jobId: id2 }, [pk]));
  assert.notEqual((await P.escrow.job(id2)).authority?.status, "credited", "a client that shares the provider's passkey earns it nothing");
  assert.equal(BigInt(((await P.cosigner.authority()) as { earned: string }).earned), b1);
});

test("a business wallet in Hong Kong dollars: its treasury is tHKD and a payment needs both members' passkeys", { timeout: 600_000 }, async () => {
  const B = await made("cnhk-business", [a1, a2], HKD_SET, 2);
  ok(await t.act(B, "provision", {}, [a1, a2]));
  assert.deepEqual([(await B.state()).treasury.token, (await B.state()).treasury.decimals], ["tHKD", 2]);
  ok(await t.act(B, "mandate", { maxPerPayment: "25" }, [a1, a2]));
  const p = await B.propose({ kind: "grant", params: { amount: "5" } });
  await assert.rejects(() => B.executeChecked(p.id, passkeyApproval(p, [a1], B.now()), key()), "one member of two cannot approve");
  const done = await t.act(B, "grant", { amount: "5" }, [a1, a2]);
  ok(done);
  ok(await t.act(B, "pay", { payee: "CloudCo", amount: "2" }, [a1, a2]));
  void hk;
});
