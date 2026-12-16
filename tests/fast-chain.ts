/**
 * The chain reader on a chain as fast as the public test network, through a node as slow and as limited as
 * that network's public address: a block every 0.2 seconds, a quarter of a second for each answer, and no more
 * blocks in one request than the address allows. The reader runs with that network's own settings.
 * Needs `forge` and `anvil` on the PATH.
 */

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createPublicClient, createTestClient, createWalletClient, http, type Address, type Hash } from "viem";
import { foundry } from "viem/chains";
import { faucetAbi, poolAbi, tokenAbi } from "../consts/abi.ts";
import { PROJECT_ROOT } from "../consts/config.ts";
import { findNetwork } from "../consts/networks.ts";
import { readerHealth, type ReaderState } from "../modules/health/reader-health.ts";
import { recentTrades } from "../modules/market/market.ts";
import { isReady, newestEvents, readStatus } from "../modules/storage/repository.ts";
import { deploy, startChain } from "../scripts/local-chain.ts";
import { saveDeployment } from "../scripts/save-deployment.ts";
import { openDbReadOnly, type Db } from "../utils/db.ts";
import { sleep } from "../utils/time.ts";
import { startSlowNode, type SlowNode } from "./slow-node.ts";

const WORK = path.join(PROJECT_ROOT, "cache", "fast-chain");
const ONE = 10n ** 18n;
const BLOCK_SEC = 0.2;
const ANSWER_MS = 250;
/** The longest a confirmed trade may take to reach the stored data (requirement 1). */
const SEEN_WITHIN_MS = 15_000;
const BACKLOG_BLOCKS = 3_000;
const BACKLOG_WITHIN_MS = 60_000;
const STEADY_MS = 60_000;
const DISTURBED_MS = 40_000;
const TRADE_EVERY_MS = 4_000;
const STALE_AFTER_MS = 30_000;

function publicNetwork() {
  const found = findNetwork(84_532);
  if (found === null) throw new Error("the public test network is not listed");
  return found;
}
const network = publicNetwork();
const settings = network.reader;
/** Within this many blocks of the chain a history counts as read: about what one round of reading takes. */
const READ_UP_BLOCKS = settings.settleBlocks + 5 / BLOCK_SEC;

const children: ChildProcess[] = [];
let node = null as SlowNode | null;
let passed = 0;

async function check(name: string, work: () => Promise<void> | void): Promise<void> {
  try {
    await work();
  } catch (err) {
    process.stdout.write(`FAIL  ${name}\n`);
    throw err;
  }
  passed += 1;
  process.stdout.write(`ok    ${name}\n`);
}

const note = (text: string): void => void process.stdout.write(`      ${text}\n`);

async function main(): Promise<void> {
  fs.rmSync(WORK, { recursive: true, force: true });
  fs.mkdirSync(WORK, { recursive: true });

  const chain = await startChain(foundry.id, undefined, ["--block-time", String(BLOCK_SEC)]);
  children.push(chain.process);
  const client = createPublicClient({ chain: foundry, transport: http(chain.url), pollingInterval: 100 });
  const wallet = createWalletClient({ chain: foundry, transport: http(chain.url) });
  const testChain = createTestClient({ chain: foundry, mode: "anvil", transport: http(chain.url) });
  const [, trader] = await wallet.getAddresses();
  assert.ok(trader, "the local chain must unlock two accounts");

  const run = deploy(chain.url);
  assert.equal(run.status, 0, run.output);
  const deploymentPath = path.join(WORK, "deployment.json");
  const deployment = saveDeployment(foundry.id, deploymentPath);
  const pool = { address: deployment.pool, abi: poolAbi } as const;
  const baseToken = await client.readContract({ ...pool, functionName: "baseToken" });
  const quoteToken = await client.readContract({ ...pool, functionName: "quoteToken" });
  const confirm = async (hash: Hash): Promise<void> => {
    const receipt = await client.waitForTransactionReceipt({ hash });
    assert.equal(receipt.status, "success", `transaction ${hash} failed`);
  };
  await confirm(
    await wallet.writeContract({ address: deployment.faucet, abi: faucetAbi, account: trader, functionName: "claim" }),
  );
  for (const token of [baseToken, quoteToken]) {
    const args = [deployment.pool, 2n ** 255n] as const;
    await confirm(
      await wallet.writeContract({ address: token, abi: tokenAbi, account: trader, functionName: "approve", args }),
    );
  }
  let trades = 0;
  /** A small trade, a purchase and a sale in turn. Returns once it is confirmed. */
  const trade = async (): Promise<Hash> => {
    const [tokenIn, amount]: [Address, bigint] = trades++ % 2 === 0 ? [quoteToken, 40n * ONE] : [baseToken, 15n * ONE];
    const deadline = (await client.getBlock()).timestamp + 600n;
    const args = [tokenIn, amount, 1n, deadline] as const;
    const hash = await wallet.writeContract({ ...pool, account: trader, functionName: "swap", args });
    await confirm(hash);
    return hash;
  };

  // The history a reader finds when it starts late.
  await testChain.mine({ blocks: BACKLOG_BLOCKS });

  node = await startSlowNode({ target: chain.url, delayMs: ANSWER_MS, maxRange: settings.maxBlockRange });
  const dbPath = path.join(WORK, "reader.db");
  let output = "";
  const program = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "app/reader.ts"], {
    cwd: PROJECT_ROOT,
    env: {
      ...process.env,
      CHAIN_ID: String(foundry.id),
      RPC_URL: node.url,
      DEPLOYMENT_FILE: deploymentPath,
      DB_PATH: dbPath,
      LOG_DIR: path.join(WORK, "logs"),
      LOG_LEVEL: "info",
      MAX_BLOCK_RANGE: String(settings.maxBlockRange),
      SETTLE_BLOCKS: String(settings.settleBlocks),
      BEHIND_BLOCKS: String(settings.behindBlocks),
    },
  });
  children.push(program);
  program.stdout.on("data", (chunk) => (output += chunk));
  program.stderr.on("data", (chunk) => (output += chunk));

  /** Reads the stored data as the data service does: without changing anything. */
  const stored = <T>(read: (db: Db) => T): T | null => {
    if (!fs.existsSync(dbPath)) return null;
    const view = openDbReadOnly(dbPath);
    try {
      return isReady(view) ? read(view) : null;
    } finally {
      view.close();
    }
  };
  /** How many blocks the stored data is behind the chain itself, and what the pages would call the reader. */
  const look = async (): Promise<{ behind: number; state: ReaderState }> => {
    const status = stored(readStatus) ?? null;
    const head = Number(await client.getBlockNumber({ cacheTime: 0 }));
    const limits = { staleAfterMs: STALE_AFTER_MS, behindBlocks: settings.behindBlocks, longestQuietMs: network.longestQuietMs };
    return {
      behind: status === null ? head : head - status.readBlock,
      state: readerHealth(status, Date.now(), limits).state,
    };
  };
  const seconds = (blocks: number): string => `${(blocks * BLOCK_SEC).toFixed(1)} s`;
  /** The time until a confirmed trade is in the stored data; null when it does not arrive. */
  const seenAfter = async (hash: Hash): Promise<number | null> => {
    const start = Date.now();
    while (Date.now() - start < SEEN_WITHIN_MS * 2) {
      if (stored((db) => recentTrades(db, 20).some((t) => t.txHash === hash))) return Date.now() - start;
      await sleep(100);
    }
    return null;
  };

  /** Trades for a while, and notes how far behind the stored data was at its worst. */
  const watch = async (forMs: number) => {
    const states = new Set<ReaderState>();
    let worst = 0;
    let watching = true;
    const sampler = (async () => {
      while (watching) {
        const { behind, state } = await look();
        worst = Math.max(worst, behind);
        states.add(state);
        await sleep(250);
      }
    })();
    const delays: Array<number | null> = [];
    const requestsBefore = node!.counts.requests;
    const start = Date.now();
    while (Date.now() - start < forMs) {
      const sent = Date.now();
      delays.push(await seenAfter(await trade()));
      await sleep(Math.max(0, TRADE_EVERY_MS - (Date.now() - sent)));
    }
    watching = false;
    await sampler;
    const perSecond = (node!.counts.requests - requestsBefore) / ((Date.now() - start) / 1000);
    return { worst, states: [...states], delays, perSecond };
  };
  const report = (result: Awaited<ReturnType<typeof watch>>): void => {
    const seen = result.delays.filter((d) => d !== null);
    note(`${result.delays.length} trades, stored after ${Math.min(...seen)} to ${Math.max(...seen)} ms`);
    note(`at most ${result.worst} blocks (${seconds(result.worst)}) behind; ${result.perSecond.toFixed(1)} requests a second`);
  };
  const allSeenInTime = (delays: Array<number | null>): boolean => delays.every((d) => d !== null && d <= SEEN_WITHIN_MS);

  await check(`a history of ${BACKLOG_BLOCKS} blocks is read within ${BACKLOG_WITHIN_MS / 1000} seconds`, async () => {
    const start = Date.now();
    while ((await look()).behind > READ_UP_BLOCKS) {
      assert.ok(Date.now() - start < BACKLOG_WITHIN_MS, `still ${(await look()).behind} blocks behind:\n${output}`);
      await sleep(250);
    }
    note(`read in ${((Date.now() - start) / 1000).toFixed(1)} s`);
    assert.equal(node!.counts.refused, 0, "a request asked for more blocks than the node allows");
  });

  await check(`for ${STEADY_MS / 1000} seconds it keeps up, and every trade is stored within ${SEEN_WITHIN_MS / 1000} seconds`, async () => {
    const result = await watch(STEADY_MS);
    report(result);
    assert.ok(allSeenInTime(result.delays), `trades were stored after ${result.delays.join(", ")} ms:\n${output}`);
    assert.ok(result.worst <= settings.behindBlocks, `${result.worst} blocks behind`);
    assert.deepEqual(result.states, ["ok"]);
    assert.ok(!output.includes('"level":"error"'), output);
  });

  await check("with a node that leaves the events out of every second answer, no trade is lost or late", async () => {
    node!.leavesEventsOut = true;
    const result = await watch(DISTURBED_MS);
    node!.leavesEventsOut = false;
    report(result);
    note(`${node!.counts.leftOut} answers came without their events`);
    assert.ok(node!.counts.leftOut > 0, "no answer was short: nothing was tried");
    assert.ok(output.includes("READER_EVENTS_MISSING"), "the reader did not notice");
    assert.ok(allSeenInTime(result.delays), `trades were stored after ${result.delays.join(", ")} ms:\n${output}`);
  });

  await check("the stored events are exactly the chain's", async () => {
    const last = await trade();
    assert.ok((await seenAfter(last)) !== null, output);
    const events = stored((db) => newestEvents(db, 10_000).reverse()) ?? [];
    const newest = events.at(-1)!.blockNumber;
    const logs = await client.getLogs({
      address: [deployment.pool, deployment.faucet],
      fromBlock: 0n,
      toBlock: BigInt(newest),
    });
    const place = (block: number | bigint, index: number, tx: string) => `${block}:${index}:${tx}`;
    assert.deepEqual(
      events.map((e) => place(e.blockNumber, e.logIndex, e.txHash)),
      logs.map((l) => place(l.blockNumber, l.logIndex, l.transactionHash)),
    );
    assert.equal(events.filter((e) => e.name === "Swap").length, trades);
  });
}

try {
  await main();
  process.stdout.write(`\nfast chain check passed: ${passed} checks\n`);
} catch (err) {
  process.stderr.write(`\n${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
  process.stdout.write(`fast chain check FAILED after ${passed} checks\n`);
  process.exitCode = 1;
} finally {
  for (const child of children) child.kill();
  await node?.close();
}
