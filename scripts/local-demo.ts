/**
 * Runs the whole app on this computer: a local test chain with a day of sample trades, the chain reader, the
 * watch, the data service, the pages and the demo trader (switched off by DEMO_TRADER=false). Ctrl+C stops
 * everything. Nothing leaves this computer.
 * Usage: node scripts/local-demo.ts [wallet address to give local test ETH]
 */

import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createPublicClient, createTestClient, createWalletClient, http, isAddress, parseEther, type Address } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { faucetAbi, poolAbi, tokenAbi } from "../consts/abi.ts";
import { PROJECT_ROOT } from "../consts/config.ts";
import { deploymentFile } from "../consts/deployment.ts";
import { DEFAULT_API_PORT, DEFAULT_WEB_PORT } from "../consts/ports.ts";
import { waitUntilOk } from "../utils/http.ts";
import { deploy, LOCAL_OWNER, startChain } from "./local-chain.ts";
import { startNext } from "./next.ts";
import { saveDeployment } from "./save-deployment.ts";

const CHAIN_PORT = 8545;
const ONE = 10n ** 18n;
const TRADERS = 5;
const SAMPLE_TRADES = 120;
/** The demo trader trades more often here than in public, so its work is seen. */
const TRADER_EVERY_SEC = 20;
const DAY = 86_400;
/** The longest a started part may take to be ready; first reads and pages are slow on a slow disk. */
const READY_LIMIT_MS = 120_000;
const WORK = path.join(PROJECT_ROOT, "data", "local-demo");

const say = (text: string): void => void process.stdout.write(`${text}\n`);

/** The same trades on every start. */
function numbers(seed: number): () => number {
  return () => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed / 2_147_483_647;
  };
}

/** Claims and trades spread over the last day, so the chart has something to show. */
async function sampleHistory(url: string, pool: Address, faucet: Address, startAt: number): Promise<void> {
  const client = createPublicClient({ chain: foundry, transport: http(url), pollingInterval: 20 });
  const wallet = createWalletClient({ chain: foundry, transport: http(url) });
  const clock = createTestClient({ chain: foundry, mode: "anvil", transport: http(url) });
  const traders = (await wallet.getAddresses()).slice(1, 1 + TRADERS);
  const quoteToken = await client.readContract({ address: pool, abi: poolAbi, functionName: "quoteToken" });
  const baseToken = await client.readContract({ address: pool, abi: poolAbi, functionName: "baseToken" });
  const done = async (hash: `0x${string}`): Promise<void> => {
    const receipt = await client.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`a sample transaction failed: ${hash}`);
  };
  for (const account of traders) {
    await done(await wallet.writeContract({ account, address: faucet, abi: faucetAbi, functionName: "claim" }));
    for (const token of [baseToken, quoteToken]) {
      await done(
        await wallet.writeContract({ account, address: token, abi: tokenAbi, functionName: "approve", args: [pool, 2n ** 255n] }),
      );
    }
  }
  const random = numbers(11);
  const step = Math.floor(DAY / SAMPLE_TRADES);
  for (let i = 0; i < SAMPLE_TRADES; i++) {
    const account = traders[i % traders.length]!;
    const wanted = random() > 0.46 ? quoteToken : baseToken;
    const size = (token: Address): bigint =>
      BigInt(Math.floor((token === quoteToken ? 1 : 0.49) * (60 + random() ** 2 * 1_400))) * ONE;
    let tokenIn = wanted;
    let amount = size(tokenIn);
    const held = await client.readContract({ address: tokenIn, abi: tokenAbi, functionName: "balanceOf", args: [account] });
    if (held < amount) {
      tokenIn = tokenIn === quoteToken ? baseToken : quoteToken;
      amount = size(tokenIn);
    }
    const timestamp = BigInt(startAt + i * step);
    await clock.setNextBlockTimestamp({ timestamp });
    await done(
      await wallet.writeContract({ account, address: pool, abi: poolAbi, functionName: "swap", args: [tokenIn, amount, 1n, timestamp + 600n] }),
    );
  }
  // From here on the chain's clock is the computer's again.
  await clock.setNextBlockTimestamp({ timestamp: BigInt(Math.floor(Date.now() / 1000)) });
  await clock.mine({ blocks: 1 });
}

async function main(): Promise<void> {
  const visitor = process.argv[2];
  if (visitor !== undefined && !isAddress(visitor)) throw new Error("the wallet address is not valid");
  const children: ChildProcess[] = [];
  const stopAll = (): void => children.forEach((child) => child.kill());
  process.on("exit", stopAll);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => process.exit(0));

  fs.rmSync(WORK, { recursive: true, force: true });
  fs.mkdirSync(WORK, { recursive: true });
  say("1 of 4: starting a local test chain and deploying the contracts");
  const startAt = Math.floor(Date.now() / 1000) - DAY;
  const chain = await startChain(foundry.id, CHAIN_PORT, ["--timestamp", String(startAt - 600)]);
  children.push(chain.process);
  const run = deploy(chain.url);
  if (run.status !== 0) throw new Error(`the deployment failed:\n${run.output}`);
  const deployment = saveDeployment(foundry.id, deploymentFile(PROJECT_ROOT, foundry.id));

  say(`2 of 4: making ${SAMPLE_TRADES} sample trades over the last day`);
  await sampleHistory(chain.url, deployment.pool, deployment.faucet, startAt);
  if (visitor !== undefined) {
    const wallet = createWalletClient({ chain: foundry, transport: http(chain.url) });
    await wallet.sendTransaction({ account: LOCAL_OWNER, to: visitor, value: parseEther("10") });
    say(`       10 local test ETH sent to ${visitor}`);
  }

  say("3 of 4: building the pages (about a minute)");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CHAIN_ID: String(foundry.id),
    RPC_URL: chain.url,
    DEPLOYMENT_FILE: deploymentFile(PROJECT_ROOT, foundry.id),
    DB_PATH: path.join(WORK, "reader.db"),
    LOG_DIR: path.join(WORK, "logs"),
    LOG_LEVEL: "warn",
    API_PORT: String(DEFAULT_API_PORT),
    WEB_ORIGINS: `http://localhost:${DEFAULT_WEB_PORT},http://127.0.0.1:${DEFAULT_WEB_PORT}`,
    WEB_RPC_URL: chain.url,
    WEB_API_URL: `http://127.0.0.1:${DEFAULT_API_PORT}`,
    SAMPLE_DATA: "true",
  };
  const built = await new Promise((resolve) => startNext(["build"], { env }).on("exit", resolve));
  if (built !== 0) throw new Error("the pages could not be built");

  say("4 of 4: starting the reader, the watch, the data service and the pages");
  /** A part that stops takes the others with it. */
  const keep = (child: ChildProcess): void => {
    children.push(child);
    child.on("exit", (code) => {
      say(`a part stopped (code ${code}); stopping the rest`);
      process.exit(1);
    });
  };
  const start = (program: string, own: NodeJS.ProcessEnv = env): void => {
    const args = ["--disable-warning=ExperimentalWarning", program];
    keep(spawn(process.execPath, args, { cwd: PROJECT_ROOT, env: own, stdio: "inherit" }));
  };
  for (const program of ["app/reader.ts", "app/watchdog.ts", "app/api-server.ts"]) start(program);
  keep(startNext(["start", "--port", String(DEFAULT_WEB_PORT), "--hostname", "127.0.0.1"], { env }));
  // The app is announced only when the chain has been read up to date and a page is served.
  await waitUntilOk(`${env.WEB_API_URL}/api/health`, READY_LIMIT_MS);
  await waitUntilOk(`http://127.0.0.1:${DEFAULT_WEB_PORT}`, READY_LIMIT_MS);
  const address = `http://localhost:${DEFAULT_WEB_PORT}`;
  if (process.env.DEMO_TRADER !== "false") {
    // A new key for each start, held in memory only, for a wallet that exists on this local chain alone.
    const key = generatePrivateKey();
    const wallet = createWalletClient({ chain: foundry, transport: http(chain.url) });
    await wallet.sendTransaction({ account: LOCAL_OWNER, to: privateKeyToAccount(key).address, value: parseEther("1") });
    const own = { ...env, DEMO_TRADER: "true", DEMO_TRADER_KEY: key, DEMO_TRADER_EVERY_SEC: String(TRADER_EVERY_SEC) };
    start("app/demo-trader.ts", own);
    say(`The demo bot trades about every ${TRADER_EVERY_SEC} s; its trades are labelled.`);
  }
  say(`\nSwap Lab runs at ${address}\nTo trade, add this network to a browser wallet: RPC ${chain.url}, chain id ${foundry.id}.`);
  say("Press Ctrl+C to stop.");
}

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
