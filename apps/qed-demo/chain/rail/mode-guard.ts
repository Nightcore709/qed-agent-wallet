/**
 * The wallet service reads the money mode through the SAME function as every other process (server/mode.ts processMode) and refuses its own test switches (QED_RAIL_ACCOUNT_DELAY_S,
 * the bounty timings, the faucet amounts, the confirmation count, the fault switch and the rest of `scope: 'wallet'` in TEST_ONLY_SETTINGS) exactly as loadConfig does the API's:
 * refused in live by name, refused under a public context unless the reserved-name exception holds. Its own store (rail.db) records the mode once and refuses another
 * (server/store-mode-file.ts). R17 stage 2 item 4, ADR-1 decisions 1, 3 and 6.
 */
import { setEgressMode } from "../../shared/egress-mode.ts";
import { processMode, type MoneyMode } from "../../server/mode.ts";

/** The mode this wallet service runs in, or throws the Configuration error that stops it. */
export function assertWalletMode(env: Record<string, string | undefined> = process.env): MoneyMode {
  const mode = processMode("wallet", env);
  // The wallet service has no live gate of its own and no mainnet adapter: it runs the local chain with a faucet. It REFUSES live outright, by name, until an adapter exists (R17 stage 2 review, B3).
  if (mode === "live") throw new Error("Configuration: the wallet service does not run in the live money mode (QED_MONEY_MODE=live): it holds only the local chain and its faucet, and no mainnet adapter exists. It is not started.");
  setEgressMode(mode);
  return mode;
}
