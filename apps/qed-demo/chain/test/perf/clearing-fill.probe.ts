/**
 * Probe (not part of the suite): where the time goes as the clearing house fills. 40 households each sign one claim on
 * a fixed debtor, as the reviewer's F-2 fill does. Timed per household: set-up, the claim's proposal, its job, and inside
 * the job the host's checkpoint (the chain state written to disk) and the rail's room check (noRoom's reads).
 */
import { test } from "node:test";
import { appendFileSync } from "node:fs";
import { getAddress } from "viem";
import { startHost, type TestHost } from "../helpers.ts";
import { SoftwarePasskey, passkeyApproval } from "../passkey.ts";
import type { Rail } from "../../rail/host.ts";

const OUT = process.env.QED_PROBE_OUT ?? "/dev/stdout";
const N = Number(process.env.QED_PROBE_N ?? 40);
test("fill probe", { timeout: 1_800_000 }, async () => {
  const t: TestHost = await startHost("clearing-fill-probe", 9500, { heartbeatMs: 3_600_000, globalQuota: { proposals: 100_000, operations: 100_000, economies: 10, workspaces: 1000 } } as never);
  try {
    let cpMs = 0, cpN = 0;
    const host = t.host as any, orig = host.checkpoint.bind(host);
    host.checkpoint = async () => { const s = performance.now(); try { return await orig(); } finally { cpMs += performance.now() - s; cpN++; } };
    const dk = new SoftwarePasskey();
    const D = await t.workspace("probe-debtor", [dk]);
    await t.act(D, "provision", {}, [dk]);
    const debtor = getAddress(D.a.ownerAccount!);
    for (let i = 0; i < N; i++) {
      const k = new SoftwarePasskey();
      let s = performance.now();
      const w: Rail = await t.workspace(`probe-${i}`, [k]);
      await t.act(w, "provision", {}, [k]);
      const house = performance.now() - s;
      cpMs = 0; cpN = 0;
      s = performance.now();
      const p = await w.propose({ kind: "clearing-claim", params: { debtor, amount: "1.00", dueInDays: 1, memo: `filler ${i}` } });
      const propose = performance.now() - s;
      s = performance.now();
      const jid = (await w.executeChecked(p.id, passkeyApproval(p, [k], w.now()), `probe-${i}-${Date.now()}`)).jobId;
      // the reviewer saw a transaction unmined for minutes near the 45th household: while a job runs past 15 s, ask the chain
      const t0 = performance.now();
      const watch = setInterval(async () => {
        if (performance.now() - t0 < 15_000) return;
        try {
          const att = w.store.attempts(jid).at(-1);
          const [block, pool, tx] = await Promise.all([w.rpc("eth_blockNumber"), w.rpc("txpool_status").catch(() => null), att?.tx_hash ? w.rpc("eth_getTransactionByHash", [att.tx_hash]) : Promise.resolve(null)]);
          appendFileSync(OUT, `  slow job ${i + 1} at ${((performance.now() - t0) / 1000).toFixed(0)} s: attempt ${att?.status ?? "none"} ${att?.tx_hash ?? ""}; chain block ${BigInt(block as string)}; txpool ${JSON.stringify(pool)}; tx ${tx ? `blockNumber ${(tx as any).blockNumber}` : "not known"}\n`);
        } catch (e) { appendFileSync(OUT, `  slow job ${i + 1}: ${(e as Error).message}\n`); }
      }, 5_000);
      const j = await w.waitForJob(jid, 600_000).finally(() => clearInterval(watch));
      const job = performance.now() - s;
      s = performance.now();
      await (w.clearing as any).snapshot();
      const snap = performance.now() - s;
      appendFileSync(OUT, `${i + 1}\thouse ${house.toFixed(0)}\tpropose ${propose.toFixed(0)}\tjob ${job.toFixed(0)} (${j.result?.outcome})\tcheckpoints ${cpN} ${cpMs.toFixed(0)} ms\tsnapshot ${snap.toFixed(0)}\tblock ${await w.pub.getBlockNumber()}\n`);
    }
  } finally { await t.stop(); }
});
