/**
 * R17 security lane (ASVS 5.0 V16.5.1): when the chain behind the guard does not answer, the caller is told so in fixed words.
 * The guard used to send the socket error itself, which names the socket's path (a folder of the owner's machine).
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { startChainGuard } from "../rail/chain-socket.ts";

const PORT = 15019;
test("a chain that is not there is answered 502 in fixed words, with no path in the body", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qed-guard-err-"));
  const socketPath = join(dir, "no-such-chain.sock");
  const lines: string[] = []; const orig = console.error; console.error = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  const server = await startChainGuard(PORT, socketPath);
  try {
    const answer = await new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port: PORT, method: "POST", path: "/", headers: { host: `127.0.0.1:${PORT}`, "content-type": "application/json" } }, (res) => {
        const parts: Buffer[] = [];
        res.on("data", (c: Buffer) => parts.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(parts).toString("utf8") }));
      });
      req.on("error", reject);
      req.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] }));
    });
    assert.equal(answer.status, 502);
    assert.equal(answer.body, "the chain did not answer");
    assert.ok(!answer.body.includes(dir) && !/ENOENT|\.sock/.test(answer.body));
    assert.equal(answer.headers["x-content-type-options"], "nosniff");
    console.error = orig;
    // V16.3.4: the failure is logged, redacted: the event, no socket path
    const mine = lines.filter((l) => l.includes('"svc":"chain-guard"'));
    assert.equal(mine.length, 1);
    const logged = JSON.parse(mine[0]);
    assert.equal(logged.event, "the chain did not answer");
    assert.ok(!mine[0].includes(dir) && !/\.sock/.test(mine[0]) && /ENOENT/.test(logged.error));
  } finally {
    console.error = orig;
    await new Promise((r) => server.close(r));
    rmSync(dir, { recursive: true, force: true });
  }
});
