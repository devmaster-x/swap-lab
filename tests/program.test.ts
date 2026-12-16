/** The reader program as it is started. */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");
const KEY = "PRIVATE-KEY-0123456789";
/** The longest a program that has just been started may take to print its first line: the first start on a cold disk is slow. */
const FIRST_LINE_WITHIN_MS = 60_000;
/** After its first line, the reader looks again within seconds; this is far more than it needs. */
const TWO_LOOKS_WITHIN_MS = 30_000;

/** Waits for `done`, looking every 50 ms, and says whether it came within `capMs`. */
async function arrives(done: () => boolean, capMs: number): Promise<boolean> {
  const until = Date.now() + capMs;
  while (!done() && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
  return done();
}

test("the reader keeps trying a node that refuses it, and never logs the key in its address", async (t) => {
  // A node that quotes the address it was asked at, as some do when they refuse a key.
  const node = http.createServer((request, response) => {
    response.writeHead(403, { "Content-Type": "text/plain" });
    response.end(`unknown key at ${request.url}: ${KEY}`);
  });
  await new Promise<void>((resolve) => node.listen(0, "127.0.0.1", resolve));
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "swap-lab-program-"));
  const deployment = path.join(folder, "deployment.json");
  const address = "0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0";
  fs.writeFileSync(deployment, JSON.stringify({ chainId: 31_337, pool: address, faucet: address, startBlock: 1 }));

  let output = "";
  let errors = "";
  let exited: string | null = null;
  const program = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "app/reader.ts"], {
    cwd: ROOT,
    env: {
      ...process.env,
      CHAIN_ID: "31337",
      RPC_URL: `http://127.0.0.1:${(node.address() as AddressInfo).port}/v2/${KEY}`,
      DEPLOYMENT_FILE: deployment,
      DB_PATH: path.join(folder, "reader.db"),
      LOG_DIR: path.join(folder, "logs"),
      LOG_LEVEL: "debug",
      POLL_SEC: "1",
    },
  });
  const ended = new Promise((resolve) => program.on("exit", resolve));
  program.on("exit", (code, signal) => (exited = `exit code ${code}, signal ${signal}`));
  t.after(async () => {
    program.kill();
    await ended;
    node.closeAllConnections();
    node.close();
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  program.stdout.on("data", (chunk) => (output += chunk));
  program.stderr.on("data", (chunk) => {
    output += chunk;
    errors += chunk;
  });
  /** What a failing check shows: what the program printed, and whether it had stopped. */
  const seen = (what: string): string =>
    `${what}
program ${exited ?? "still running"}
stdout and stderr:
${output || "(nothing)"}
stderr:
${errors || "(nothing)"}`;
  const tries = (): number => output.split('"msg":"node not ready"').length - 1;

  assert.ok(await arrives(() => output !== "" || exited !== null, FIRST_LINE_WITHIN_MS), seen("the program printed nothing"));
  assert.ok(await arrives(() => tries() >= 2 || exited !== null, TWO_LOOKS_WITHIN_MS), seen("the program did not look twice"));
  assert.ok(tries() >= 2, seen("the program stopped before it looked twice"));
  assert.ok(output.includes("<hidden>"), seen("the address was not hidden"));
  assert.ok(!output.includes(KEY), seen("the key was logged"));
});
