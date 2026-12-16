/**
 * R15 AUTHFIX, review F-6: the wallet service checks the caller's token before it says anything about its routes. Without
 * the token, a path that does not exist and a method a path does not take both answer 401, as an existing route does; only
 * the one open route (GET /health) answers. With the token, 404 and 405 are as before. A fake host stands in for the
 * service's own (no chain, no co-signer): what is tested is the HTTP layer's order of checks.
 *
 *   QED_TEST_PORT_BASE=12700 node --import tsx --test --test-concurrency=1 test/token-first.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createRailServer } from "../rail/http.ts";
import type { RailHost } from "../rail/host.ts";

const PORT = Number(process.env.QED_TEST_PORT_BASE ?? 12700) + 11;
const TOKEN = "t".repeat(48);

test("without the token nothing is learned of the routes; with it, 404 and 405 as before", async () => {
  const host = { health: async () => ({ ready: true }), requireReady: () => {}, workspace: () => null } as unknown as RailHost;
  const server = createRailServer(host, { token: TOKEN, port: PORT });
  await new Promise<void>((r) => server.listen(PORT, "127.0.0.1", r));
  try {
    const port = (server.address() as AddressInfo).port;
    const ask = async (method: string, path: string, token?: string) => {
      const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: token ? { authorization: `Bearer ${token}` } : {} });
      return { status: r.status, allow: r.headers.get("allow"), code: ((await r.json()) as { error?: { code?: string }; code?: string }) };
    };
    // no token, or a wrong one: 401 everywhere but the open route, whatever the path or method
    for (const token of [undefined, "w".repeat(48)]) {
      for (const [m, p] of [["GET", "/no-such-route"], ["DELETE", "/health"], ["POST", "/health"], ["GET", "/workspaces/x/proposals"], ["PUT", "/workspaces/x/proposals/y/execute"]] as const) {
        const r = await ask(m, p, token);
        assert.equal(r.status, 401, `${m} ${p} ${token ? "wrong token" : "no token"}`);
        assert.equal(r.allow, null, "no Allow header to a caller without the token");
      }
      assert.equal((await ask("GET", "/health", token)).status, 200);
    }
    // the token: the route shape is told as before
    assert.equal((await ask("GET", "/no-such-route", TOKEN)).status, 404);
    const m = await ask("DELETE", "/health", TOKEN);
    assert.equal(m.status, 405);
    assert.equal(m.allow, "GET");
  } finally { await new Promise((r) => server.close(r)); }
});
