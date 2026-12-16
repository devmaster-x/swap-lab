import assert from "node:assert/strict";
import { test } from "node:test";
import { currentPool, priceHistory, ratio, recentTrades, toTrade } from "../modules/market/market.ts";
import { bindDeployment, type StoredEvent } from "../modules/storage/repository.ts";
import { memoryDb, storedEvent, storeEvents } from "./helpers.ts";

const BASE = "0xAAaa000000000000000000000000000000000001";
const QUOTE = "0xBBbb000000000000000000000000000000000002";
const unit = (n: number): string => (BigInt(Math.round(n * 1000)) * 10n ** 15n).toString();

function swap(block: number, tokenIn: string, amountIn: number, amountOut: number, base: number, quote: number): StoredEvent {
  return storedEvent({
    name: "Swap",
    blockNumber: block,
    txHash: `0xt${block}`,
    timestampMs: block * 1_000,
    args: {
      trader: "0xTrader",
      tokenIn,
      amountIn: unit(amountIn),
      amountOut: unit(amountOut),
      baseReserve: unit(base),
      quoteReserve: unit(quote),
    },
  });
}

function filled() {
  const db = memoryDb();
  bindDeployment(db, { chainId: 31_337, pool: "p", faucet: "f", startBlock: 0, baseToken: BASE, quoteToken: QUOTE });
  const added = storedEvent({
    name: "LiquidityAdded",
    blockNumber: 1,
    timestampMs: 1_000,
    args: { baseAmount: unit(100), quoteAmount: unit(200), baseReserve: unit(100), quoteReserve: unit(200) },
  });
  const events = [
    added,
    swap(2, QUOTE.toLowerCase(), 50, 20, 80, 250),
    swap(3, BASE, 20, 40, 100, 210),
    storedEvent({ name: "Paused", blockNumber: 4, timestampMs: 4_000, args: { account: "0xOwner" } }),
  ];
  storeEvents(db, events, 4);
  return db;
}

test("paying the quote token is a purchase; the price is what was paid for each base token", () => {
  const trade = toTrade(swap(2, QUOTE, 50, 20, 80, 250), QUOTE);
  assert.deepEqual([trade.side, trade.baseAmount, trade.quoteAmount, trade.price], ["buy", unit(20), unit(50), 2.5]);
});

test("paying the base token is a sale", () => {
  const trade = toTrade(swap(3, BASE, 20, 40, 100, 210), QUOTE);
  assert.deepEqual([trade.side, trade.baseAmount, trade.quoteAmount, trade.price], ["sell", unit(20), unit(40), 2]);
});

test("lists trades newest first, without other events", () => {
  assert.deepEqual(
    recentTrades(filled(), 10).map((t) => [t.blockNumber, t.side]),
    [
      [3, "sell"],
      [2, "buy"],
    ],
  );
  assert.equal(recentTrades(filled(), 1).length, 1);
});

test("the price follows liquidity as well as trades, and ignores other events", () => {
  const db = filled();
  assert.deepEqual(priceHistory(db, 0).map((p) => p.price), [2, 3.125, 2.1]);
  assert.deepEqual(priceHistory(db, 2_000).map((p) => p.blockNumber), [2, 3]);
  assert.deepEqual([currentPool(db)?.price, currentPool(db)?.baseReserve], [2.1, unit(100)]);
});

test("an empty database shows nothing", () => {
  const db = memoryDb();
  assert.deepEqual([recentTrades(db, 5), priceHistory(db, 0), currentPool(db)], [[], [], null]);
});

test("a price keeps its precision for amounts too large for a plain number", () => {
  assert.equal(ratio("204310000000000000000000", "100000000000000000000000"), 2.0431);
  assert.throws(() => ratio("1", "0"), /above zero/);
});

test("an event that lacks a value is an error, not a zero", () => {
  const broken = storedEvent({ name: "Swap", args: { trader: "x" } });
  assert.throws(() => toTrade(broken, QUOTE), /has no value "tokenIn"/);
});

test("changes in one block count in the order the chain made them", () => {
  const db = memoryDb();
  bindDeployment(db, { chainId: 31_337, pool: "p", faucet: "f", startBlock: 0, baseToken: BASE, quoteToken: QUOTE });
  const first = swap(2, QUOTE, 50, 20, 80, 250);
  const second = { ...swap(2, BASE, 20, 40, 100, 210), logIndex: 1 };
  storeEvents(db, [first, second], 2);
  assert.equal(currentPool(db)?.price, 2.1);
  assert.deepEqual(priceHistory(db, 0).map((p) => p.logIndex), [0, 1]);
  assert.deepEqual(recentTrades(db, 5).map((t) => t.logIndex), [1, 0]);
});
