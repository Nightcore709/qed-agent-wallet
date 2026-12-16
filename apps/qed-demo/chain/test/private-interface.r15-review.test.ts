/**
 * R15 FIN-B independent review (28 Nov 2026), item 6: the wallet service's private interface, called as a compromised
 * API process would call it (it holds the bearer token), with forged, replayed, cross-workspace and re-keyed requests.
 * A same-model-family reviewer's test, not the author's; a failing assertion is a finding and is left failing.
 *
 * On the real service process (node serve.ts, the co-signer in its own process) and a local Anvil, on loopback ports the system
 * chooses (service, chain, economy chain), with a throwaway data folder named for this run: two runs never share a port or a folder.
 *
 *   cd apps/qed-demo/chain && node --import tsx --test --test-concurrency=1 test/private-interface.r15-review.test.ts
 *
 * QED_R15_SEED=1 sends the owner's own signature where the forged one goes (a seeded fault), to show the check can fail.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { key } from "./helpers.ts";
import { startService, type Service } from "./service-helper.ts";
import { RP_ID_HASH, SoftwarePasskey, passkeyApproval } from "./passkey.ts";
import type { Accepted, Job, Proposal, RailState } from "../types.ts";

const SEED = process.env.QED_R15_SEED === "1";
/** A loopback port free right now, chosen by the system (so another run or lane never collides with this one). */
const freePort = (): Promise<number> => new Promise((resolve, reject) => { const s = createServer(); s.once("error", reject); s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); }); });
// Harness note added at integration by the lead (28 Nov 2026; no assertion changed): these ports are already this run's own, so the
// opt-in remap of helpers.ts testPort() must not move them. With QED_TEST_PORT_BASE set (the combined gate sets it for every chain
// file) the service was started on a remapped port while this file called the one it had chosen: "connect ECONNREFUSED" in
// checkpoints 9 and 10, and whenever the variable was set; it passed without it.
delete process.env.QED_TEST_PORT_BASE;
const [SERVICE, CHAIN, ECONOMY] = [await freePort(), await freePort(), await freePort()];
const RUN = randomBytes(3).toString("hex");
const env = { QED_RAIL_MODE: "multi-tenant", QED_RAIL_GLOBAL_QUOTA_WORKSPACES: "2", QED_RAIL_ACCOUNT_DELAY_S: "60", QED_RAIL_ACCOUNT_RECOVERY_DELAY_S: "60", QED_RAIL_ECONOMY_ANVIL_PORT: String(ECONOMY) };

async function finished(s: Service, ws: string, jobId: string): Promise<Job> {
  for (let i = 0; i < 600; i++) {
    const j = (await s.call<Job>("GET", `/workspaces/${ws}/jobs/${jobId}`)).data;
    if (["done", "failed", "interrupted"].includes(j.status)) return j;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("job did not finish");
}
async function propose(s: Service, ws: string, kind: string, params: Record<string, unknown>): Promise<Proposal> {
  const p = await s.call<Proposal>("POST", `/workspaces/${ws}/proposals`, { kind, params });
  assert.equal(p.status, 201, JSON.stringify(p.data));
  return p.data;
}
/** Sends an execution; returns "executed" only if a job ran to an executed outcome, else what stopped it. */
async function send(s: Service, ws: string, p: Proposal, approval: unknown, idem = key()): Promise<{ outcome: string; jobId?: string; status: number; duplicate?: boolean }> {
  const a = await s.call<Accepted & { error?: { code: string } }>("POST", `/workspaces/${ws}/proposals/${p.id}/execute`, { approval }, { "Idempotency-Key": idem });
  if (a.status !== 202 && a.status !== 200) return { outcome: `refused ${a.status} ${a.data?.error?.code ?? ""}`.trim(), status: a.status };
  const j = await finished(s, ws, a.data.jobId);
  return { outcome: String(j.result?.outcome ?? j.status), jobId: a.data.jobId, status: a.status, duplicate: (a.data as { duplicate?: boolean }).duplicate === true };
}
const mandateOf = async (s: Service, ws: string) => JSON.stringify((await s.call<RailState>("GET", `/workspaces/${ws}/state`)).data.mandate)

test("R15 item 6: the wallet service refuses what the owner's passkey did not sign, however the API asks", { timeout: 300_000 }, async () => {
  const s = await startService(`r15-private-${RUN}`, SERVICE, CHAIN, { env, workspace: null });
  const alice = new SoftwarePasskey(), bob = new SoftwarePasskey(), mallory = new SoftwarePasskey();
  const dir = s.dir;
  try {
    assert.equal((await s.call("POST", "/workspaces", { workspaceId: "alice-home", owner: alice.publicKey, rpIdHash: RP_ID_HASH })).status, 201);
    assert.equal((await s.call("POST", "/workspaces", { workspaceId: "bob-shop", owner: bob.publicKey, rpIdHash: RP_ID_HASH })).status, 201);
    for (const [ws, k] of [["alice-home", alice], ["bob-shop", bob]] as const) {
      const p = await propose(s, ws, "provision", {});
      assert.equal((await send(s, ws, p, passkeyApproval(p, [k]))).outcome, "executed");
    }

    // P1: no token, and a wrong one, reach nothing
    for (const [m, path] of [["GET", "/workspaces/alice-home/state"], ["POST", "/workspaces/alice-home/proposals"], ["GET", "/workspaces/alice-home"], ["POST", "/workspaces"]] as const) {
      assert.equal((await fetch(`http://127.0.0.1:${SERVICE}${path}`, { method: m })).status, 401, `${m} ${path} without a token`);
      assert.equal((await fetch(`http://127.0.0.1:${SERVICE}${path}`, { method: m, headers: { Authorization: "Bearer not-the-token" } })).status, 401, `${m} ${path} with a wrong token`);
    }

    // P2: a mandate on Alice's wallet, "approved" by someone else's passkey (the API can make any assertion but hers)
    const before = await mandateOf(s, "alice-home");
    const p2 = await propose(s, "alice-home", "mandate", { maxPerPayment: "100" });
    const forged = await send(s, "alice-home", p2, passkeyApproval(p2, [SEED ? alice : mallory]));
    assert.notEqual(forged.outcome, "executed", "a stranger's signature put a mandate in force");
    // ... and by Bob, the owner of another workspace on the same service
    const bobs = await send(s, "alice-home", p2, passkeyApproval(p2, [bob]))
    assert.notEqual(bobs.outcome, "executed", "another workspace's owner put a mandate in force");
    // ... and with no signature at all, only the API's say-so (method passkey, no assertions)
    const bare = await send(s, "alice-home", p2, { approvalId: `ap-${key()}`, docHash: `sha256:${"e".repeat(64)}`, termsHash: p2.termsHash, confirmedAt: new Date().toISOString(), method: "passkey" })
    assert.notEqual(bare.outcome, "executed", "an approval with no assertion put a mandate in force");
    assert.equal(await mandateOf(s, "alice-home"), before, "nothing changed on Alice's wallet");

    // P3: Alice's real signature over P2's terms, used on another proposal with other terms
    const p3 = await propose(s, "alice-home", "mandate", { maxPerPayment: "5000" });
    const signedForP2 = passkeyApproval(p2, [alice]);
    const moved = await send(s, "alice-home", p3, { ...signedForP2, termsHash: p3.termsHash });
    assert.notEqual(moved.outcome, "executed", "a signature over one proposal's terms executed another's");
    const crossed = await send(s, "bob-shop", p3, signedForP2);
    assert.notEqual(crossed.outcome, "executed", "Alice's signature executed in Bob's workspace");
    assert.equal(await mandateOf(s, "alice-home"), before);

    // (making P3 withdrew P2: a newer proposal of the same kind replaces an earlier one, so P2 can no longer run at all)
    assert.notEqual((await send(s, "alice-home", p2, signedForP2)).outcome, "executed", "a withdrawn proposal ran")
    // P4: the real one runs once; the same signed approval again, under a new idempotency key, does not run again
    const p4 = await propose(s, "alice-home", "mandate", { maxPerPayment: "150" });
    const signedForP4 = passkeyApproval(p4, [alice]);
    const first = await send(s, "alice-home", p4, signedForP4);
    assert.equal(first.outcome, "executed", "the owner's own signature should work");
    const after = await mandateOf(s, "alice-home");
    const replay = await send(s, "alice-home", p4, signedForP4);
    assert.ok(replay.outcome !== "executed" || replay.jobId === first.jobId, `a replay executed again: ${JSON.stringify(replay)}`);
    // P5: one idempotency key reused for a different proposal returns the first answer or a conflict, never a new execution
    const idem = key();
    const p5a = await propose(s, "alice-home", "mandate", { maxPerPayment: "200" });
    const a5 = await send(s, "alice-home", p5a, passkeyApproval(p5a, [alice]), idem);
    const p5b = await propose(s, "alice-home", "mandate", { maxPerPayment: "300" });
    const b5 = await send(s, "alice-home", p5b, passkeyApproval(p5b, [alice]), idem);
    assert.equal(a5.outcome, "executed");
    assert.ok(b5.outcome !== "executed" || b5.jobId === a5.jobId, `an idempotency key reused for other terms executed them: ${JSON.stringify(b5)}`);
    void after
  } finally {
    await s.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
