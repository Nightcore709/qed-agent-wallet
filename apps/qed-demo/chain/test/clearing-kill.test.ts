/**
 * R15 clearing review: a REAL kill of the wallet service in the middle of a netting (the process is SIGKILLed right after
 * the netting's transaction is broadcast: QED_RAIL_FAULT=after-broadcast:clearing-net), then a clean restart on the same
 * data folder. One consistent outcome is required: either the restored chain holds the netting and the job is recovered
 * by lookup, or it does not and the job is interrupted with nothing applied; never a netting applied twice, and the
 * household's view always agrees with its job. Data in the OS temporary folder (not test/helpers.ts freshDir).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getAddress } from "viem";
import { key } from "./helpers.ts";
import { RP_ID_HASH, SoftwarePasskey, passkeyApproval } from "./passkey.ts";
import { startService, type Service } from "./service-helper.ts";
import type { Job, Proposal } from "../types.ts";

const env = { QED_RAIL_MODE: "multi-tenant", QED_RAIL_ACCOUNT_DELAY_S: "60", QED_RAIL_ACCOUNT_RECOVERY_DELAY_S: "60" };
async function act(s: Service, ws: string, kind: string, params: Record<string, unknown>, signer: SoftwarePasskey): Promise<Job> {
  const p = await s.call<Proposal>("POST", `/workspaces/${ws}/proposals`, { kind, params });
  assert.equal(p.status, 201, JSON.stringify(p.data));
  const a = await s.call("POST", `/workspaces/${ws}/proposals/${p.data.id}/execute`, { approval: passkeyApproval(p.data, [signer]) }, { "Idempotency-Key": key() });
  assert.equal(a.status, 202, JSON.stringify(a.data));
  let j: Job | null = null;
  await s.until(async () => { j = (await s.call<Job>("GET", `/workspaces/${ws}/jobs/${a.data.jobId}`)).data; return ["done", "failed", "interrupted"].includes(j.status); }, 120_000, `${kind} to finish`);
  assert.equal(j!.result?.outcome, "executed", `${kind}: ${j!.error ?? j!.result?.summary}`);
  return j!;
}

test("a real kill of the wallet service right after a netting is broadcast, and a clean restart: one consistent outcome, never applied twice", { timeout: 600_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "qed-clearing-kill-"));
  const started: Service[] = [];
  const start = async (extra: Record<string, string> = {}) => { const s = await startService("clearing-kill", 9480, 9481, { dir, env: { ...env, ...extra }, workspace: null }); started.push(s); return s; };
  try {
    const s1 = await start();
    const keys = { a: new SoftwarePasskey(), b: new SoftwarePasskey(), c: new SoftwarePasskey() };
    const acct: Record<string, string> = {};
    for (const [id, k] of Object.entries(keys)) {
      assert.equal((await s1.call("POST", "/workspaces", { workspaceId: `kill-${id}`, owner: k.publicKey, rpIdHash: RP_ID_HASH })).status, 201);
      await act(s1, `kill-${id}`, "provision", {}, k);
      acct[id] = getAddress((await s1.call("GET", `/workspaces/kill-${id}`)).data.ownerAccount);
    }
    const owe = async (debtor: "a" | "b" | "c", creditor: "a" | "b" | "c", amount: string) => {
      const c = await act(s1, `kill-${creditor}`, "clearing-claim", { debtor: acct[debtor], amount, dueInDays: 7, memo: `${debtor} owes ${creditor}` }, keys[creditor]);
      const e = c.result!.evidence as { claim: unknown; signature: string };
      await act(s1, `kill-${debtor}`, "clearing-issue", { claim: e.claim, signature: e.signature }, keys[debtor]);
    };
    await owe("a", "b", "10.12");
    await owe("b", "c", "8.50");
    await owe("c", "a", "7.25");
    assert.equal(await s1.stop(), 0);

    // the kill: the service dies the moment the netting's transaction is broadcast
    const s2 = await start({ QED_RAIL_ALLOW_FAULTS: "1", QED_RAIL_FAULT: "after-broadcast:clearing-net" });
    const k = key();
    await s2.call("POST", "/workspaces/kill-c/clearing/net", {}, { "Idempotency-Key": k }).catch(() => undefined);
    await new Promise<void>((resolve, reject) => {
      if (s2.child.exitCode !== null || s2.child.signalCode) return resolve();
      const t = setTimeout(() => reject(new Error("the service was expected to die at its fault point")), 60_000);
      s2.child.once("exit", () => { clearTimeout(t); resolve(); });
    });
    assert.equal(s2.child.signalCode, "SIGKILL", "killed, not stopped");
    s2.reapAnvil();

    // a clean restart on the same folder
    const s3 = await start();
    const sub = (await s3.call("GET", `/workspaces/kill-c/submissions/${k}`)).data as { jobId: string };
    let job: Job | null = null;
    await s3.until(async () => { job = (await s3.call<Job>("GET", `/workspaces/kill-c/jobs/${sub.jobId}`)).data; return ["done", "failed", "interrupted"].includes(job.status); }, 120_000, "the netting job to settle after the restart");
    const view = (await s3.call("GET", "/workspaces/kill-a/clearing")).data as { nettings: { round: string }[]; obligations: { outstanding: string; open: boolean }[] };
    const recovered = job!.status === "done";
    if (recovered) {
      assert.ok(job!.steps.some((x) => x.label === "Recovered by lookup after a restart"), "it says it was recovered by lookup");
      assert.deepEqual(view.nettings.map((n) => n.round), ["1"], "the restored chain holds exactly one netting");
      assert.deepEqual(view.obligations.map((o) => [o.outstanding, o.open]), [["287", true], ["0", false]]);
    } else {
      assert.equal(job!.status, "interrupted", `neither recovered nor interrupted: ${job!.status} ${job!.error}`);
      assert.equal(view.nettings.length, 0, "interrupted: the restored chain holds no netting");
      assert.deepEqual(view.obligations.map((o) => [o.outstanding, o.open]), [["1012", true], ["725", true]]);
    }
    // the same key finds the same job; a new request nets at most once in all
    const again = await s3.call("POST", "/workspaces/kill-c/clearing/net", {}, { "Idempotency-Key": k });
    assert.deepEqual([again.data.jobId, again.data.duplicate], [sub.jobId, true]);
    const k2 = key();
    const second = await s3.call("POST", "/workspaces/kill-c/clearing/net", {}, { "Idempotency-Key": k2 });
    let j2: Job | null = null;
    await s3.until(async () => { j2 = (await s3.call<Job>("GET", `/workspaces/kill-c/jobs/${second.data.jobId}`)).data; return ["done", "failed", "interrupted"].includes(j2.status); }, 120_000, "the second netting");
    assert.equal(j2!.result?.outcome, recovered ? "no-action" : "executed", "after recovery there is nothing left to net; after an interruption it nets now");
    const after = (await s3.call("GET", "/workspaces/kill-a/clearing")).data as { nettings: { round: string }[] };
    assert.deepEqual(after.nettings.map((n) => n.round), ["1"], "one netting in all, whichever way the kill fell");
    console.log(`kill outcome: ${recovered ? "recovered by lookup" : "interrupted, then netted once"}`);
  } finally { for (const s of started) { try { await s.stop("SIGKILL"); } catch { /* gone */ } s.reapAnvil(); } }
});
