/** Starts a local test chain and deploys onto it. Needs `forge` and `anvil` on the PATH. */

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import net from "node:net";
import { createPublicClient, http, type Address } from "viem";
import { PROJECT_ROOT } from "../consts/config.ts";
import { sleep } from "../utils/time.ts";

/** The first account a local test chain unlocks; it deploys and owns the contracts. */
export const LOCAL_OWNER: Address = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

export interface LocalChain {
  url: string;
  process: ChildProcess;
}

export async function startChain(chainId: number, port?: number, more: string[] = []): Promise<LocalChain> {
  const listenOn = port ?? (await freePort());
  const url = `http://127.0.0.1:${listenOn}`;
  const child = spawn("anvil", ["--port", String(listenOn), "--chain-id", String(chainId), "--silent", ...more], {
    stdio: "ignore",
  });
  const failed = new Promise<never>((_, reject) => {
    child.on("error", reject);
    // A port in use ends the program; another chain on it must not be taken for this one.
    child.on("exit", (code) => reject(new Error(`the local test chain ended with code ${code}; is port ${listenOn} in use?`)));
  });
  const answered = (async () => {
    const client = createPublicClient({ transport: http(url, { retryCount: 0 }) });
    // A first answer from an older chain on the same port would come before the new one gives up.
    await sleep(500);
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        await client.getChainId();
        return { url, process: child };
      } catch {
        await sleep(200);
      }
    }
    throw new Error("the local test chain did not start");
  })();
  return Promise.race([answered, failed]);
}

export function forge(...args: string[]): { status: number | null; output: string } {
  const run = spawnSync("forge", args, { cwd: PROJECT_ROOT, encoding: "utf-8", maxBuffer: 1 << 26 });
  if (run.error) throw new Error(`forge could not be started: ${run.error.message}`);
  return { status: run.status, output: run.stdout + run.stderr };
}

export const deploy = (url: string, ...more: string[]) =>
  forge("script", "scripts/Deploy.s.sol", "--rpc-url", url, "--broadcast", "--slow", "--unlocked", "--sender", LOCAL_OWNER, ...more);
