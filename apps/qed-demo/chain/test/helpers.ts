/** Shared helpers for the rail's own tests. Every rail runs on its own port with its own throwaway data folder. */
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRail, type Rail } from "../rail/index.ts";
import type { RailConfig } from "../rail/config.ts";
import type { Approval, Job, Proposal, ProposalKind } from "../types.ts";

export const CHAIN = resolve(fileURLToPath(new URL("..", import.meta.url)));
/**
 * A throwaway data folder for one test, inside THIS checkout's chain folder (chain/.test-data, git-ignored).
 * It used to sit under chain/.build, which in a worktree is a symbolic link to the main checkout's folder
 * (tooling/scripts/new_worktree.sh links it to share the compiled contracts), so every worktree's tests wrote their wallet
 * data into the main checkout (found by the clearing review, 28 Nov 2026). The lead first moved it to apps/qed-demo/data,
 * which broke integrity.test.ts unseen for some hours: that test copies the vendored tree here and loads it, and a copy
 * outside chain/ cannot find chain/node_modules (the checkpoints ran a subset of the chain files; the combined gate runs
 * all of them and found it). It must stay under chain/. QED_CHAIN_TEST_DATA names another place.
 */
export const freshDir = (name: string) => {
  const dir = join(process.env.QED_CHAIN_TEST_DATA ?? join(CHAIN, ".test-data"), `${name}-${randomUUID().slice(0, 8)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};
export const key = () => randomUUID();

/**
 * Opt-in port remapping for runs kept to a range on a shared machine: with QED_TEST_PORT_BASE (and QED_TEST_PORT_SPAN,
 * default 37, a prime so that a port and its economy port 500 above never coincide) every port a test asks the helpers
 * for is mapped to BASE + (port mod SPAN). Unset, ports are used as written. A clash shows as a port already in use.
 */
export const testPort = (p: number): number => {
  const base = Number(process.env.QED_TEST_PORT_BASE ?? "");
  if (!Number.isInteger(base) || base <= 0) return p;
  return base + (p % Number(process.env.QED_TEST_PORT_SPAN ?? 37));
};

/** What the backend would send after the authenticated owner confirmed exactly these terms. */
export const approve = (p: Proposal, over: Partial<Approval> = {}): Approval => ({ approvalId: `ap-${randomUUID()}`, docHash: `sha256:${"d".repeat(64)}`, termsHash: p.termsHash, confirmedAt: new Date().toISOString(), method: "test-owner", ...over });

export interface TestRail {
  rail: Rail;
  dir: string;
  /** propose → approve → execute → wait. Returns the finished job. */
  act(kind: ProposalKind, params?: Record<string, unknown>): Promise<Job>;
  /** Provision and sign mandate v1 (≤ 25 tUSD per conversion), as the release's sandbox starts. */
  ready(): Promise<void>;
  stop(opts?: { keep?: boolean }): Promise<void>;
}

export async function startRail(name: string, anvilPort: number, over: Partial<RailConfig> = {}): Promise<TestRail> {
  const dir = over.dataDir ?? freshDir(name);
  // Library tests host the co-signer in-process unless they ask otherwise (some of them sign as the co-signer to
  // play an attacker who stole its key). The service's default, exercised by the service-level tests, is a separate process.
  const rail = createRail({ dataDir: dir, anvilPort: testPort(anvilPort), economyAnvilPort: testPort(anvilPort + 500), cosigner: "in-process", ...over, ...(over.economyAnvilPort ? { economyAnvilPort: testPort(over.economyAnvilPort) } : {}) });
  await rail.start();
  const act = async (kind: ProposalKind, params: Record<string, unknown> = {}) => {
    const p = await rail.propose({ kind, params });
    const a = rail.execute(p.id, approve(p, { confirmedAt: new Date(rail.now()).toISOString() }), key());
    return rail.waitForJob(a.jobId);
  };
  return {
    rail, dir, act,
    ready: async () => {
      const prov = await act("provision");
      if (prov.status !== "done") throw new Error(`provision failed: ${prov.error}`);
      const m = await act("mandate", { maxPerPayment: "25" });
      if (m.status !== "done") throw new Error(`mandate failed: ${m.error}`);
    },
    stop: async (o = {}) => { await rail.stop(); if (!o.keep) rmSync(dir, { recursive: true, force: true }); },
  };
}

// ───────────── multi-tenant hosts (R7): workspaces owned by software passkeys ─────────────
import { createHost } from "../rail/index.ts";
import type { RailHost, Rail as WorkspaceRail } from "../rail/host.ts";
import { RP_ID_HASH, SoftwarePasskey, passkeyApproval } from "./passkey.ts";

export interface TestHost {
  host: RailHost;
  dir: string;
  /** Creates a workspace owned by `owners` (one passkey, or several with a threshold). */
  workspace(id: string, owners: SoftwarePasskey[], threshold?: number): Promise<WorkspaceRail>;
  /** propose → the passkeys sign every item of toSign → executeChecked → wait. */
  act(ws: WorkspaceRail, kind: ProposalKind, params: Record<string, unknown>, signers: SoftwarePasskey[]): Promise<Job>;
  stop(opts?: { keep?: boolean }): Promise<void>;
}

/** A multi-tenant host on its own ports and data folder, with the owner-account build chain/accounts/READY.json declares. */
export async function startHost(name: string, anvilPort: number, over: Partial<RailConfig> = {}): Promise<TestHost> {
  const dir = over.dataDir ?? freshDir(name);
  const host = createHost({ dataDir: dir, anvilPort: testPort(anvilPort), economyAnvilPort: testPort(anvilPort + 500), cosigner: "in-process", ownerAccountBuild: "declared", accountDelaySeconds: 60, accountRecoveryDelaySeconds: 60, ...over, ...(over.economyAnvilPort ? { economyAnvilPort: testPort(over.economyAnvilPort) } : {}) });
  await host.start();
  return {
    host, dir,
    workspace: async (id, owners, threshold) => {
      const owner = owners.length === 1 && !threshold ? owners[0].publicKey : { signers: owners.map((o) => o.publicKey), threshold: threshold ?? 1 };
      await host.createWorkspace({ workspaceId: id, owner, rpIdHash: RP_ID_HASH });
      return host.workspace(id)!;
    },
    act: async (ws, kind, params, signers) => {
      const p = await ws.propose({ kind, params });
      const a = await ws.executeChecked(p.id, passkeyApproval(p, signers, ws.now()), key());
      return ws.waitForJob(a.jobId);
    },
    stop: async (o = {}) => { await host.stop(); if (!o.keep) rmSync(dir, { recursive: true, force: true }); },
  };
}
