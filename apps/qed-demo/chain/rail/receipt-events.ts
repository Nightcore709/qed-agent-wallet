/**
 * D-245 (R15): the events a receipt records, now including QED's own contracts' (the owner account, the dispute escrow,
 * the bounty board and its test-only positive controls), so that an owner-account step can be verified against the chain
 * in full (server/evidence-verify.ts verifyOnChain). Every log is decoded with the release's ABIs first, in the vendored
 * order (ALL_ABIS; the vendored list and every vendored file are unchanged), then with QED's own contracts' ABIs from their
 * build artefacts, and each event is stored with the contract that decoded it, in log order. The evidence assembler marks
 * a transaction whose stored events carry their contract as recording QED's own events; receipts stored before this change
 * are never rewritten, and stay "partly compared".
 *
 * The order and the labels are the verifier's (server/event-abis.ts RECORDED and ownAbis): chain/test/clearing-evidence.test.ts
 * holds the two equal.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { decodeEventLog, type Abi, type Address, type Hex } from "viem";
import { CHAIN_DIR } from "./config.ts";

/** The release's contracts, named in ALL_ABIS order (chain/vendor/agent/src/chain.ts). */
export const RELEASE_NAMES = ["QEDVault", "ProofEscrow", "MinVarianceVerifier", "QEDClearing", "TestUSD", "PrivateMinVarianceVerifier", "OptimalityBounty", "MaximalityBounty", "QEDExecution", "CPMMPool", "ExecutionBounty", "QEDTreasuryPolicy"] as const;

const read = (p: string): any => JSON.parse(readFileSync(join(CHAIN_DIR, p), "utf8"));
let own: { contract: string; abi: Abi }[] | null = null;
/** QED's own contracts' ABIs, from their artefacts, in the verifier's order. */
export function ownContractAbis(): { contract: string; abi: Abi }[] {
  if (own) return own;
  const out: { contract: string; abi: Abi }[] = [];
  const add = (contract: string, f: () => unknown) => { try { const abi = f() as Abi; if (Array.isArray(abi)) out.push({ contract, abi }); } catch { /* not built here */ } };
  add("QEDOwnerAccount", () => read(join("accounts", read(join("accounts", "READY.json")).artifact)).abi);
  add("QEDDisputeEscrow", () => read(join("disputes", "artifacts", "QEDDisputeEscrow.json")).abi);
  add("QEDBountyBoard", () => read(join("bounties", "artifacts", "QEDBountyBoard.json")).abi);
  if (existsSync(join(CHAIN_DIR, "bounties", "artifacts", "PositiveControls.json"))) {
    try { for (const [name, c] of Object.entries(read(join("bounties", "artifacts", "PositiveControls.json")).contracts as Record<string, { abi: Abi }>)) out.push({ contract: `${name} (test-only positive control)`, abi: c.abi }); } catch { /* unreadable */ }
  }
  own = out;
  return out;
}

export interface RecordedEvent { name: string; args: Record<string, unknown>; address: Address; contract: string }
/** Every log a set of ABIs decodes, in log order, each with its contract; a log none decodes is left out, as before. */
export function decodeAllLogs(releaseAbis: Abi[], logs: { address: Address; data: Hex; topics: [Hex, ...Hex[]] }[]): RecordedEvent[] {
  if (releaseAbis.length !== RELEASE_NAMES.length) throw new Error("the release's ABI list changed: name it here and in server/event-abis.ts");
  const set = [...releaseAbis.map((abi, i) => ({ contract: RELEASE_NAMES[i] as string, abi })), ...ownContractAbis()];
  const out: RecordedEvent[] = [];
  for (const log of logs) {
    for (const { contract, abi } of set) {
      try {
        const d = decodeEventLog({ abi, data: log.data, topics: log.topics });
        out.push({ name: String(d.eventName), args: (d.args ?? {}) as Record<string, unknown>, address: log.address, contract });
        break;
      } catch { /* the next ABI */ }
    }
  }
  return out;
}

/** The host's chain client, with every receipt's events decoded as above (the vendored client is unchanged). */
export function withOwnEvents<T extends { toResult: (r: any, from: Address) => any }>(c: T, releaseAbis: Abi[]): T {
  const orig = c.toResult.bind(c);
  c.toResult = (r: any, from: Address) => ({ ...orig(r, from), events: decodeAllLogs(releaseAbis, r.logs ?? []) });
  return c;
}
