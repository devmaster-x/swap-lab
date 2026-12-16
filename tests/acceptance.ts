/**
 * The whole flow on a local test chain: deploy, trade, try every refusal, read the chain, and compare what
 * the pages would show with what the chain says. Needs `forge` and `anvil` on the PATH.
 */

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createTestClient,
  createWalletClient,
  http,
  parseEther,
  type Address,
  type Hash,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { faucetAbi, poolAbi, tokenAbi } from "../consts/abi.ts";
import { PROJECT_ROOT } from "../consts/config.ts";
import { traderStep, type TraderDeps } from "../modules/demo-trader/trader.ts";
import { deploymentProblems } from "../modules/deployment/check.ts";
import { currentPool, priceHistory, ratio, recentTrades } from "../modules/market/market.ts";
import { readStep, type ReaderDeps } from "../modules/reader/reader.ts";
import { verifyDeployment } from "../modules/reader/service.ts";
import { createViemChain } from "../modules/reader/viem-chain.ts";
import { TRADE_ABI } from "../modules/trade/abi.ts";
import {
  bindDeployment,
  isReady,
  MIGRATIONS_DIR,
  newestEvents,
  readStatus,
  registerDemoTrader,
} from "../modules/storage/repository.ts";
import { ABI_FILE, renderAbiFile } from "../scripts/export-abi.ts";
import { deploy, forge, LOCAL_OWNER as OWNER, startChain } from "../scripts/local-chain.ts";
import { saveDeployment } from "../scripts/save-deployment.ts";
import { openDb, openDbReadOnly, runMigrations } from "../utils/db.ts";
import { createLogger } from "../utils/logger.ts";
import { sleep } from "../utils/time.ts";

const WORK = path.join(PROJECT_ROOT, "cache", "acceptance");
const ONE = 10n ** 18n;
/** The longest a confirmed trade may take to reach the stored data (requirement 1). */
const SEEN_WITHIN_MS = 15_000;

const children: ChildProcess[] = [];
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

/** A local chain that ends with this script. */
async function ownChain(chainId: number): Promise<string> {
  const started = await startChain(chainId);
  children.push(started.process);
  return started.url;
}

/** The name of the error a call would be refused with, as a page learns it before asking for a signature. */
async function refusal(call: () => Promise<unknown>): Promise<string> {
  try {
    await call();
  } catch (err) {
    if (err instanceof BaseError) {
      const reverted = err.walk((e) => e instanceof ContractFunctionRevertedError);
      if (reverted instanceof ContractFunctionRevertedError && reverted.data) return reverted.data.errorName;
    }
    throw err;
  }
  return "accepted";
}

async function main(): Promise<void> {
  fs.rmSync(WORK, { recursive: true, force: true });
  fs.mkdirSync(WORK, { recursive: true });

  await check("the contracts compile and the stored interface matches them", () => {
    const build = forge("build");
    assert.equal(build.status, 0, build.output);
    const stored = fs.readFileSync(ABI_FILE, "utf-8").replace(/\r\n/g, "\n");
    assert.ok(stored === renderAbiFile(), "consts/abi.ts is out of date: run pnpm abi");
  });

  await check("a chain with a main network id receives nothing, even when the tool is told otherwise", async () => {
    const url = await ownChain(8453);
    const run = deploy(url, "--chain", "84532");
    assert.notEqual(run.status, 0);
    assert.match(run.output, /ChainNotAllowed\(8453\)/);
    const client = createPublicClient({ transport: http(url) });
    assert.equal(await client.getTransactionCount({ address: OWNER }), 0);
  });

  const url = await ownChain(foundry.id);
  const client = createPublicClient({ chain: foundry, transport: http(url), pollingInterval: 100 });
  const wallet = createWalletClient({ chain: foundry, transport: http(url) });
  const testChain = createTestClient({ chain: foundry, mode: "anvil", transport: http(url) });
  const [, alice, bob, noApproval, noFunds] = await wallet.getAddresses();
  assert.ok(alice && bob && noApproval && noFunds, "the local chain must unlock five accounts");

  const deploymentPath = path.join(WORK, "deployment.json");
  await check("the contracts deploy", () => {
    const run = deploy(url);
    assert.equal(run.status, 0, run.output);
  });
  const deployment = saveDeployment(foundry.id, deploymentPath);
  await check("the rights and funds on the chain are as intended", async () => {
    assert.deepEqual(await deploymentProblems(url, deployment), []);
  });

  const pool = { address: deployment.pool, abi: poolAbi } as const;
  const faucet = { address: deployment.faucet, abi: faucetAbi } as const;
  const baseToken = await client.readContract({ ...pool, functionName: "baseToken" });
  const quoteToken = await client.readContract({ ...pool, functionName: "quoteToken" });
  const balance = (token: Address, account: Address) =>
    client.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [account] });
  const confirm = async (hash: Hash) => {
    const receipt = await client.waitForTransactionReceipt({ hash });
    assert.equal(receipt.status, "success", `transaction ${hash} failed`);
    return receipt;
  };
  const approve = async (account: Address, token: Address) =>
    confirm(
      await wallet.writeContract({
        account,
        address: token,
        abi: tokenAbi,
        functionName: "approve",
        args: [deployment.pool, 2n ** 255n],
      }),
    );
  const ownerDoes = async (functionName: "pause" | "unpause") =>
    confirm(await wallet.writeContract({ ...pool, account: OWNER, functionName }));
  const deadline = async () => (await client.getBlock()).timestamp + 600n;

  const sent: Array<{ hash: Hash; trader: Address; side: "buy" | "sell"; base: bigint; quote: bigint }> = [];
  const trade = async (trader: Address, side: "buy" | "sell", amount: bigint) => {
    const [tokenIn, tokenOut] = side === "buy" ? [quoteToken, baseToken] : [baseToken, quoteToken];
    const preview = await client.readContract({ ...pool, functionName: "getAmountOut", args: [tokenIn, amount] });
    const before = await balance(tokenOut, trader);
    const hash = await wallet.writeContract({
      ...pool,
      account: trader,
      functionName: "swap",
      args: [tokenIn, amount, (preview * 995n) / 1000n, await deadline()],
    });
    await confirm(hash);
    // Measured from the wallet, apart from anything the contract reports.
    const received = (await balance(tokenOut, trader)) - before;
    assert.equal(received, preview);
    const [base, quote] = side === "buy" ? [received, amount] : [amount, received];
    sent.push({ hash, trader, side, base, quote });
  };

  await check("visitors claim test tokens and trade in both directions, receiving what was shown", async () => {
    for (const trader of [alice, bob]) {
      await confirm(await wallet.writeContract({ ...faucet, account: trader, functionName: "claim" }));
      await approve(trader, baseToken);
      await approve(trader, quoteToken);
    }
    await trade(alice, "buy", 250n * ONE);
    await trade(bob, "buy", 1_000n * ONE);
    await trade(alice, "sell", 100n * ONE);
    await trade(bob, "sell", 50n * ONE);
    await trade(alice, "buy", 4_000n * ONE);
  });

  await check("the owner adds liquidity, changes the limit, pauses and resumes", async () => {
    await approve(OWNER, baseToken);
    await approve(OWNER, quoteToken);
    await confirm(
      await wallet.writeContract({ ...pool, account: OWNER, functionName: "addLiquidity", args: [10n * ONE, 20n * ONE] }),
    );
    for (const bps of [100n, 200n]) {
      await confirm(await wallet.writeContract({ ...pool, account: OWNER, functionName: "setMaxTradeBps", args: [bps] }));
    }
    await ownerDoes("pause");
    const paused = await refusal(async () =>
      client.simulateContract({
        account: alice,
        address: deployment.pool,
        abi: TRADE_ABI,
        functionName: "swap",
        args: [quoteToken, ONE, 1n, await deadline()],
      }),
    );
    assert.equal(paused, "EnforcedPause");
    assert.deepEqual(await deploymentProblems(url, deployment), ["the pool is paused"]);
    await ownerDoes("unpause");
  });

  await check("every refused trade gives its reason before anything is signed", async () => {
    const soon = await deadline();
    const largest = await client.readContract({ ...pool, functionName: "maxAmountIn", args: [quoteToken] });
    const shown = await client.readContract({ ...pool, functionName: "getAmountOut", args: [quoteToken, ONE] });
    await approve(noFunds, quoteToken);
    const cases: Array<[string, Address, readonly [Address, bigint, bigint, bigint]]> = [
      ["TradeTooLarge", alice, [quoteToken, largest + 1n, 1n, soon]],
      ["OutputTooLow", alice, [quoteToken, ONE, shown + 1n, soon]],
      ["OutputTooLow", alice, [quoteToken, 1n, 1n, soon]],
      ["Expired", alice, [quoteToken, ONE, 1n, 1n]],
      ["MinimumRequired", alice, [quoteToken, ONE, 0n, soon]],
      ["UnknownToken", alice, [deployment.faucet, ONE, 1n, soon]],
      ["ZeroAmount", alice, [quoteToken, 0n, 1n, soon]],
      ["ERC20InsufficientAllowance", noApproval, [quoteToken, ONE, 1n, soon]],
      ["ERC20InsufficientBalance", noFunds, [quoteToken, ONE, 1n, soon]],
    ];
    for (const [expected, account, args] of cases) {
      const reason = await refusal(() =>
        client.simulateContract({ account, address: deployment.pool, abi: TRADE_ABI, functionName: "swap", args }),
      );
      assert.equal(reason, expected);
    }
    const claim = await refusal(() => client.simulateContract({ ...faucet, account: alice, functionName: "claim" }));
    assert.equal(claim, "ClaimTooSoon");
    const stranger = await refusal(() => client.simulateContract({ ...pool, account: alice, functionName: "pause" }));
    assert.equal(stranger, "OwnableUnauthorizedAccount");
  });

  await check("a refused trade sent anyway fails on the chain and changes nothing", async () => {
    const reserve = await client.readContract({ ...pool, functionName: "quoteReserve" });
    const hash = await wallet.writeContract({
      ...pool,
      account: alice,
      functionName: "swap",
      args: [quoteToken, reserve, 1n, await deadline()],
      gas: 300_000n,
    });
    const receipt = await client.waitForTransactionReceipt({ hash });
    assert.deepEqual([receipt.status, receipt.logs.length], ["reverted", 0]);
    assert.equal(await client.readContract({ ...pool, functionName: "quoteReserve" }), reserve);
  });

  const log = createLogger("acceptance", "warn");
  const dbPath = path.join(WORK, "reader.db");
  const chain = createViemChain(url, deployment);
  /** Opens the database as the reader program does at its start. */
  const start = async () => {
    const opened = openDb(dbPath);
    runMigrations(opened, MIGRATIONS_DIR, log);
    bindDeployment(opened, await verifyDeployment(chain, deployment));
    return opened;
  };
  let db = await start();
  const deps: ReaderDeps = {
    db,
    chain,
    log,
    startBlock: deployment.startBlock,
    quoteToken,
    // Small, so that several reads are needed, the first of them ending before the pool exists.
    maxBlockRange: 3,
    settleBlocks: 0,
    checkpointsKept: 64,
    now: Date.now,
  };
  const readAll = async () => {
    while (!(await readStep(deps)).caughtUp);
  };

  const matchesTheChain = async () => {
    const logs = await client.getLogs({
      address: [deployment.pool, deployment.faucet],
      fromBlock: 0n,
      toBlock: "latest",
    });
    const place = (block: number | bigint, index: number, tx: string) => `${block}:${index}:${tx}`;
    const stored = newestEvents(db, 10_000).reverse();
    assert.deepEqual(
      stored.map((e) => place(e.blockNumber, e.logIndex, e.txHash)),
      logs.map((l) => place(l.blockNumber, l.logIndex, l.transactionHash)),
    );
    for (const event of stored) {
      const block = await client.getBlock({ blockNumber: BigInt(event.blockNumber) });
      assert.equal(event.timestampMs, Number(block.timestamp) * 1000);
    }
    assert.deepEqual(
      recentTrades(db, 1_000)
        .reverse()
        .map((t) => [t.txHash, t.trader, t.side, t.baseAmount, t.quoteAmount]),
      sent.map((t) => [t.hash, t.trader, t.side, String(t.base), String(t.quote)]),
    );
    const shown = currentPool(db);
    assert.equal(shown?.baseReserve, String(await client.readContract({ ...pool, functionName: "baseReserve" })));
    assert.equal(shown?.quoteReserve, String(await client.readContract({ ...pool, functionName: "quoteReserve" })));
    assert.equal(shown?.baseReserve, String(await balance(baseToken, deployment.pool)));
    assert.equal(shown?.price, ratio(shown!.quoteReserve, shown!.baseReserve));
    for (const t of recentTrades(db, 1_000)) assert.equal(t.price, ratio(t.quoteAmount, t.baseAmount));
    const liquidityAdds = stored.filter((e) => e.name === "LiquidityAdded").length;
    assert.equal(priceHistory(db, 0).length, sent.length + liquidityAdds);
    assert.equal(readStatus(db)?.readBlock, Number(await client.getBlockNumber({ cacheTime: 0 })));
  };

  await check("the stored events, trades, pool and price history equal the chain", async () => {
    await readAll();
    await matchesTheChain();
    const names = new Set(newestEvents(db, 10_000).map((e) => e.name));
    for (const name of ["Claimed", "LiquidityAdded", "Swap", "MaxTradeChanged", "Paused", "Unpaused"]) {
      assert.ok(names.has(name), `no ${name} event was stored`);
    }
  });

  await check("when the chain replaces blocks, the stored data follows", async () => {
    const snapshot = await testChain.snapshot();
    await trade(alice, "buy", 111n * ONE);
    await readAll();
    await matchesTheChain();
    const dropped = sent.pop()!;
    await testChain.revert({ id: snapshot });
    await trade(bob, "buy", 222n * ONE);
    await trade(bob, "sell", 1n * ONE);
    await readAll();
    assert.ok(!recentTrades(db, 1_000).some((t) => t.txHash === dropped.hash), "the dropped trade is still shown");
    await matchesTheChain();
  });

  await check("a second start on the same database adds nothing twice", async () => {
    const count = newestEvents(db, 10_000).length;
    db.close();
    db = await start();
    deps.db = db;
    await readAll();
    assert.equal(newestEvents(db, 10_000).length, count);
    await matchesTheChain();
  });

  await check(`the reader program shows a confirmed trade within ${SEEN_WITHIN_MS / 1000} seconds`, async () => {
    const ownDb = path.join(WORK, "program.db");
    let output = "";
    const program = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "app/reader.ts"], {
      cwd: PROJECT_ROOT,
      env: {
        ...process.env,
        CHAIN_ID: String(foundry.id),
        RPC_URL: url,
        DEPLOYMENT_FILE: deploymentPath,
        DB_PATH: ownDb,
        LOG_DIR: path.join(WORK, "logs"),
        LOG_LEVEL: "info",
        POLL_SEC: "1",
      },
    });
    children.push(program);
    program.stdout.on("data", (chunk) => (output += chunk));
    program.stderr.on("data", (chunk) => (output += chunk));
    const shows = async (hash: Hash, limitMs: number) => {
      const start = Date.now();
      while (Date.now() - start < limitMs) {
        if (fs.existsSync(ownDb)) {
          // Read as the data service does: without changing anything.
          const view = openDbReadOnly(ownDb);
          try {
            if (isReady(view) && recentTrades(view, 5).some((t) => t.txHash === hash)) return true;
          } finally {
            view.close();
          }
        }
        await sleep(250);
      }
      return false;
    };
    assert.ok(await shows(sent.at(-1)!.hash, 20_000), `the program did not read the history:\n${output}`);
    await trade(alice, "sell", 2n * ONE);
    assert.ok(await shows(sent.at(-1)!.hash, SEEN_WITHIN_MS), `the new trade did not appear:\n${output}`);
  });

  const bot = privateKeyToAccount(generatePrivateKey());
  /** One step of the demo trader against the node at `node`. */
  const botStep = (node: string, random: () => number) =>
    traderStep({
      client: createPublicClient({ chain: foundry, transport: http(node), pollingInterval: 100 }),
      wallet: createWalletClient({ account: bot, chain: foundry, transport: http(node) }),
      deployment,
      blocksOnDemand: true,
      sizes: { minQuote: 20n * ONE, maxQuote: 200n * ONE },
      log,
      random,
      now: Date.now,
    } as TraderDeps);

  await check("the demo trader claims, trades both ways within its sizes, and is labelled", async () => {
    await confirm(await wallet.sendTransaction({ account: OWNER, to: bot.address, value: parseEther("1") }));
    registerDemoTrader(db, bot.address, Date.now());
    // A low and a high number in turn choose a purchase and then a sale, each of a middling size.
    const numbers = [0.01, 0.5, 0.99, 0.5];
    let next = 0;
    const random = () => numbers[next++ % numbers.length]!;
    const outcomes = [];
    for (let i = 0; i < 5; i++) outcomes.push(await botStep(url, random));
    assert.deepEqual(outcomes, ["claimed", "traded", "traded", "traded", "traded"]);
    await readAll();
    const trades = recentTrades(db, 1_000);
    const own = trades.filter((t) => t.bot);
    assert.deepEqual(own.map((t) => t.side).reverse(), ["buy", "sell", "buy", "sell"]);
    assert.ok(own.every((t) => t.trader === bot.address));
    assert.ok(trades.filter((t) => !t.bot).every((t) => t.trader !== bot.address));
    for (const trade of own) {
      const paidInQuote = Number(BigInt(trade.quoteAmount) / ONE);
      assert.ok(paidInQuote >= 19 && paidInQuote <= 200, `a trade of ${paidInQuote} DUSD`);
    }
  });

  await check("the demo trader pointed at another network signs nothing", async () => {
    const other = await ownChain(8453);
    await assert.rejects(botStep(other, () => 0), (err: unknown) => (err as { code?: string }).code === "TRADER_WRONG_CHAIN");
    const elsewhere = createPublicClient({ transport: http(other) });
    assert.equal(await elsewhere.getTransactionCount({ address: bot.address }), 0);
  });

  db.close();
}

try {
  await main();
  process.stdout.write(`\nacceptance passed: ${passed} checks\n`);
} catch (err) {
  process.stderr.write(`\n${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
  process.stdout.write(`acceptance FAILED after ${passed} checks\n`);
  process.exitCode = 1;
} finally {
  for (const child of children) child.kill();
}
