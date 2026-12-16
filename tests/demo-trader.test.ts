/** The demo trader trades within bounds, signs nowhere else, keeps its key to itself and is always labelled. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { createPublicClient, custom, type Chain, type Transport, type WalletClient, type Account } from "viem";
import { loadTraderSettings } from "../consts/demo-trader.ts";
import { activityView, marketView, tradesView } from "../modules/api/views.ts";
import { planTrade, type TraderSituation } from "../modules/demo-trader/plan.ts";
import { registerWhenReady } from "../modules/demo-trader/register.ts";
import { runTrader, type TraderRun } from "../modules/demo-trader/run.ts";
import { TraderError, traderStep, type StepOutcome } from "../modules/demo-trader/trader.ts";
import { botShare } from "../modules/market/describe.ts";
import { countDemoSwapsSince, demoTraders, registerDemoTrader } from "../modules/storage/repository.ts";
import { ConfigError } from "../utils/env.ts";
import { added, ALICE, BOB, marketDb, POOL_ADDRESS, swapped } from "./market-data.ts";
import { memoryDb, recordingLog, storedEvent, storeEvents } from "./helpers.ts";

const ONE = 10n ** 18n;
const KEY = `0x${"ab".repeat(32)}` as const;
const code = (expected: string) => (err: unknown) => err instanceof ConfigError && err.code === expected;

test("switched on it needs a key; switched off it needs none", () => {
  assert.deepEqual(loadTraderSettings({ DEMO_TRADER: "false" }), { enabled: false });
  assert.throws(() => loadTraderSettings({}), code("CONFIG_NO_TRADER_KEY"));
  assert.throws(() => loadTraderSettings({ DEMO_TRADER: "off", DEMO_TRADER_KEY: KEY }), code("CONFIG_NOT_FLAG"));
  const settings = loadTraderSettings({ DEMO_TRADER_KEY: KEY });
  assert.deepEqual(settings, {
    enabled: true,
    key: KEY,
    everyMs: 180_000,
    sizes: { minQuote: 20n * ONE, maxQuote: 200n * ONE },
  });
});

test("a wrong key or size is refused, and the key is never repeated", () => {
  for (const bad of ["abc", KEY.slice(0, -1), `${KEY}0`, KEY.slice(2), "0xSECRETSECRET"]) {
    assert.throws(
      () => loadTraderSettings({ DEMO_TRADER_KEY: bad }),
      (err: unknown) => code("CONFIG_BAD_TRADER_KEY")(err) && !(err as Error).message.includes(bad),
      bad,
    );
  }
  const sizes = { DEMO_TRADER_KEY: KEY, DEMO_TRADER_MIN_DUSD: "50", DEMO_TRADER_MAX_DUSD: "40" };
  assert.throws(() => loadTraderSettings(sizes), code("CONFIG_OUT_OF_RANGE"));
});

const SIZES = { minQuote: 20n * ONE, maxQuote: 200n * ONE };
/** A pool at two quote tokens for one base token; the wallet holds a claim's worth. */
const situation: TraderSituation = {
  paused: false,
  baseReserve: 100_000n * ONE,
  quoteReserve: 200_000n * ONE,
  maxTradeBps: 200n,
  baseBalance: 500n * ONE,
  quoteBalance: 1_000n * ONE,
  canClaim: false,
};
const always = (...values: number[]) => {
  let next = 0;
  return () => values[next++ % values.length]!;
};
const plan = (changes: Partial<TraderSituation>, random = always(0)) =>
  planTrade({ ...situation, ...changes }, SIZES, random);

test("a trade is between the smallest and largest size, in the token it pays", () => {
  assert.deepEqual(plan({}, always(0, 0)), { kind: "trade", side: "buy", amountIn: 20n * ONE });
  assert.deepEqual(plan({}, always(0.99, 0)), { kind: "trade", side: "sell", amountIn: 10n * ONE });
  const large = plan({}, always(0, 0.999));
  assert.ok(large.kind === "trade" && large.amountIn > 190n * ONE && large.amountIn <= 200n * ONE);
});

test("it never pays more than it holds or than the pool allows", () => {
  // With only one side possible the one number asked for sets the size.
  const poor = plan({ quoteBalance: 25n * ONE, baseBalance: 0n }, always(0.999));
  assert.deepEqual(poor, { kind: "trade", side: "buy", amountIn: 25n * ONE });
  const limited = plan({ maxTradeBps: 1n }, always(0, 0.999));
  assert.deepEqual(limited, { kind: "trade", side: "buy", amountIn: 20n * ONE });
  assert.equal(plan({ maxTradeBps: 0n }).kind, "wait");
});

test("it spends the token it can, leaning to the one it holds more of", () => {
  const side = (changes: Partial<TraderSituation>, chance: number) => {
    const found = plan(changes, always(chance, 0));
    return found.kind === "trade" ? found.side : found.kind;
  };
  assert.equal(side({ quoteBalance: 5n * ONE }, 0), "sell");
  assert.equal(side({ baseBalance: 1n * ONE }, 0.999), "buy");
  // Half its worth in each: buying below one half, selling above.
  assert.deepEqual([side({}, 0.49), side({}, 0.51)], ["buy", "sell"]);
  // Even with almost everything in one token the other direction stays possible.
  const mostly = { quoteBalance: 100_000n * ONE, baseBalance: 50n * ONE };
  assert.deepEqual([side(mostly, 0.79), side(mostly, 0.81)], ["buy", "sell"]);
});

test("a short wallet claims when it may, and otherwise waits", () => {
  assert.equal(plan({ quoteBalance: 0n, canClaim: true }).kind, "claim");
  assert.equal(plan({ baseBalance: 0n, quoteBalance: 0n, canClaim: true }).kind, "claim");
  assert.equal(plan({ baseBalance: 0n, quoteBalance: 0n }).kind, "wait");
  assert.equal(plan({ canClaim: true }).kind, "trade");
});

test("a paused or empty pool is not traded", () => {
  assert.deepEqual(plan({ paused: true, canClaim: true }), { kind: "wait", reason: "trading is paused" });
  assert.equal(plan({ baseReserve: 0n }).kind, "wait");
});

test("on another network than the deployment's nothing is read further or signed", async () => {
  const asked: string[] = [];
  const client = createPublicClient({
    transport: custom({
      request: async ({ method }) => {
        asked.push(method);
        return "0x2105";
      },
    }),
  });
  const wallet = { account: { address: ALICE } } as unknown as WalletClient<Transport, Chain, Account>;
  const step = traderStep({
    client,
    wallet,
    deployment: { chainId: 84_532, pool: "0x01", faucet: "0x02", startBlock: 1 },
    blocksOnDemand: false,
    sizes: SIZES,
    log: recordingLog().log,
    random: () => 0,
    now: () => 0,
  });
  await assert.rejects(step, (err: unknown) => err instanceof TraderError && err.code === "TRADER_WRONG_CHAIN");
  assert.deepEqual(asked, ["eth_chainId"]);
});

test("a wallet without test ETH is a failure of its own, found before anything else is read or signed", async () => {
  const asked: string[] = [];
  const client = createPublicClient({
    transport: custom({
      request: async ({ method }) => {
        asked.push(method);
        return method === "eth_chainId" ? "0x7a69" : "0x0";
      },
    }),
  });
  const wallet = { account: { address: ALICE } } as unknown as WalletClient<Transport, Chain, Account>;
  const { log, lines } = recordingLog();
  const step = traderStep({
    client,
    wallet,
    deployment: { chainId: 31_337, pool: "0x01", faucet: "0x02", startBlock: 1 },
    blocksOnDemand: false,
    sizes: SIZES,
    log,
    random: () => 0,
    now: () => 0,
  });
  await assert.rejects(step, (err: unknown) => err instanceof TraderError && err.code === "TRADER_NO_GAS" && err.message.includes(ALICE));
  assert.deepEqual(asked, ["eth_chainId", "eth_getBalance"]);
  // The run reports it; the step does not say it a second time.
  assert.deepEqual(lines, []);
});

/** Runs the steps without real waiting until they run out; returns the waits asked for. */
async function runSteps(steps: Array<StepOutcome | Error>, more: Partial<TraderRun> = {}) {
  const { log, lines } = recordingLog();
  const waits: number[] = [];
  const stop = new AbortController();
  const run: TraderRun = {
    step: async () => {
      const next = steps.shift()!;
      if (next instanceof Error) throw next;
      return next;
    },
    log,
    everyMs: 100_000,
    secrets: [KEY, KEY.slice(2)],
    random: () => 0,
    pause: async (ms) => {
      waits.push(ms);
      if (steps.length === 0) stop.abort();
    },
    ...more,
  };
  await runTrader(run, stop.signal);
  return { waits, lines };
}

test("trades are spread around the usual wait, and a first trade follows a claim at once", async () => {
  const { waits } = await runSteps(["claimed", "traded", "waited"], { random: always(0, 0.999) });
  assert.deepEqual(waits, [0, 50_000, 149_900]);
});

test("failures wait longer each time, become errors, and never show the key", async () => {
  const failure = () => new Error(`signing with ${KEY} failed`);
  const { waits, lines } = await runSteps(Array.from({ length: 6 }, failure));
  assert.deepEqual(waits, [200_000, 400_000, 600_000, 600_000, 600_000, 600_000]);
  assert.deepEqual(lines.map((line) => line.level), ["warn", "warn", "warn", "warn", "error", "error"]);
  assert.ok(!JSON.stringify(lines).includes(KEY.slice(2)));
});

test("a wallet that stays empty is reported as an error after a few looks, by its name, and a trade ends it", async () => {
  const empty = () => new TraderError("TRADER_NO_GAS", `the wallet ${ALICE} has no test ETH to pay the network fee`);
  const { waits, lines } = await runSteps([...Array.from({ length: 6 }, empty), "traded", empty()]);
  assert.deepEqual(lines.map((line) => [line.level, line.fields.code, line.fields.failures]), [
    ["warn", "TRADER_NO_GAS", 1],
    ["warn", "TRADER_NO_GAS", 2],
    ["warn", "TRADER_NO_GAS", 3],
    ["warn", "TRADER_NO_GAS", 4],
    ["error", "TRADER_NO_GAS", 5],
    ["error", "TRADER_NO_GAS", 6],
    ["warn", "TRADER_NO_GAS", 1],
  ]);
  assert.deepEqual(waits, [200_000, 400_000, 600_000, 600_000, 600_000, 600_000, 50_000, 200_000]);
  assert.ok(lines.every((line) => String(line.fields.error).includes(ALICE)));
});

test("another network ends the trader instead of trying again", async () => {
  await assert.rejects(runSteps([new TraderError("TRADER_WRONG_CHAIN", "elsewhere"), "traded"]), /elsewhere/);
});

function withBot() {
  const db = marketDb([
    added(1, 100, 200),
    swapped(2, "buy", { base: 20, quote: 50, reserves: [80, 250] }, { trader: ALICE }),
    swapped(3, "sell", { base: 20, quote: 40, reserves: [100, 210] }, { trader: BOB }),
  ]);
  storeEvents(db, [storedEvent({ name: "Claimed", blockNumber: 4, blockHash: "0xb4", args: { account: BOB } })], 4);
  registerDemoTrader(db, BOB, 1);
  return db;
}

const context = (db: ReturnType<typeof withBot>) => ({
  db,
  chainId: 31_337,
  nowMs: 100_000,
  limits: { staleAfterMs: 30_000, behindBlocks: 10, longestQuietMs: null },
});

const stored = { chainId: 31_337, pool: POOL_ADDRESS.toLowerCase() as `0x${string}`, faucet: "0x02" as const, startBlock: 0 };

/** Tries to note the wallet, giving up after this many looks. */
async function note(db: ReturnType<typeof memoryDb>, deployment = stored, looks = 25) {
  const { log, lines } = recordingLog();
  const stop = new AbortController();
  let paused = 0;
  const pause = async (): Promise<void> => {
    if (++paused >= looks) stop.abort();
  };
  const done = await registerWhenReady({ db, deployment, address: BOB, log, now: () => 1, pause }, stop.signal);
  return { done, noted: [...demoTraders(db)], levels: lines.map((line) => line.level) };
}

test("the wallet is noted only where the reader stores this deployment, and waiting is reported", async () => {
  const unfilled = await note(memoryDb());
  assert.deepEqual([unfilled.done, unfilled.noted, unfilled.levels], [false, [], ["warn", "error", "error"]]);
  for (const other of [{ ...stored, chainId: 84_532 }, { ...stored, pool: "0x09" as const }]) {
    assert.deepEqual((await note(marketDb([]), other, 1)).noted, []);
  }
  const found = await note(marketDb([]));
  assert.deepEqual([found.done, found.noted, found.levels], [true, [BOB.toLowerCase()], []]);
});

test("the demo trader's wallet is kept once, in whatever capitals it was given", () => {
  const db = withBot();
  registerDemoTrader(db, BOB.toLowerCase(), 2);
  assert.deepEqual([...demoTraders(db)], [BOB.toLowerCase()]);
  assert.equal(countDemoSwapsSince(db, 0), 1);
  assert.equal(countDemoSwapsSince(db, 3_001), 0);
});

test("its trades and claims are labelled in every answer, and nobody else's", () => {
  const db = withBot();
  const trades = tradesView(context(db), 10, null).trades;
  assert.deepEqual(trades.map((trade) => [trade.blockNumber, trade.bot]), [[3, true], [2, false]]);
  const activity = activityView(context(db), 10, null);
  assert.deepEqual(activity.events.map((event) => [event.blockNumber, event.bot]), [
    [4, true],
    [3, true],
    [2, false],
    [1, false],
  ]);
  assert.deepEqual([activity.tradesLastDay, activity.botTradesLastDay], [2, 1]);
  const market = marketView(context(db), "1H");
  assert.deepEqual([market.volume, market.botVolume], [90, 40]);
});

test("the bot's part of the volume is never shown as more than it is", () => {
  assert.equal(botShare(100, 0), null);
  assert.equal(botShare(0, 0), null);
  assert.equal(botShare(100, 100), "100% by the demo bot");
  assert.equal(botShare(1_000, 999), "99% by the demo bot");
  assert.equal(botShare(1_000, 1), "under 1% by the demo bot");
});
