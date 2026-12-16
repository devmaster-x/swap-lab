import assert from "node:assert/strict";
import { test } from "node:test";
import { periodSummary, priceSeries, ratio, tradingState } from "../modules/market/market.ts";
import { added, marketDb, swapped, unit } from "./market-data.ts";
import { memoryDb, storedEvent, storeEvents } from "./helpers.ts";

/** Six stretches of ten seconds; at 105 s they start at 50, 60, 70, 80, 90 and 100 s. */
const SHAPE = { points: 6, stepMs: 10_000 };
const NOW = 105_000;

test("each stretch takes the price at its end and the quote tokens traded in it", () => {
  const db = marketDb([
    added(1, 100, 200),
    swapped(2, "buy", { base: 20, quote: 50, reserves: [80, 250] }, { atMs: 72_000 }),
    swapped(3, "sell", { base: 20, quote: 40, reserves: [100, 210] }, { atMs: 79_999 }),
    swapped(4, "buy", { base: 10, quote: 22, reserves: [90, 232] }, { atMs: 90_000 }),
  ]);
  const points = priceSeries(db, SHAPE, NOW);
  assert.deepEqual(periodSummary(db, 60_000, NOW), { startPrice: 2, volume: 112, botVolume: 0 });
  assert.deepEqual(
    points.map((p) => [p.timeMs / 1000, p.price, p.volume]),
    [
      [50, 2, 0],
      [60, 2, 0],
      [70, 2.1, 90],
      [80, 2.1, 0],
      [90, ratio(unit(232), unit(90)), 22],
      [100, ratio(unit(232), unit(90)), 0],
    ],
  );
});

test("a price from before the range is carried into it", () => {
  const db = marketDb([
    added(1, 100, 200),
    swapped(2, "buy", { base: 20, quote: 50, reserves: [80, 250] }, { atMs: 49_999 }),
  ]);
  const points = priceSeries(db, SHAPE, NOW);
  assert.deepEqual([points.length, points[0]?.price, points[0]?.volume], [6, 3.125, 0]);
});

test("the change and the volume cover the whole period, not only its full stretches", () => {
  // The period of 60 s starts at 45 s; the first stretch of the chart starts at 50 s.
  const db = marketDb([
    added(1, 100, 200),
    swapped(2, "buy", { base: 20, quote: 50, reserves: [80, 250] }, { atMs: 45_000 }),
  ]);
  assert.deepEqual(periodSummary(db, 60_000, NOW), { startPrice: 2, volume: 50, botVolume: 0 });
  assert.deepEqual(periodSummary(db, 59_999, NOW), { startPrice: 3.125, volume: 0, botVolume: 0 });
});

test("stretches before the pool existed are left out, and the change counts from its first price", () => {
  const db = marketDb([
    added(1, 100, 200, 83_000),
    swapped(2, "buy", { base: 20, quote: 50, reserves: [80, 250] }, { atMs: 101_000 }),
  ]);
  const points = priceSeries(db, SHAPE, NOW);
  assert.equal(periodSummary(db, 60_000, NOW).startPrice, 2);
  assert.deepEqual(points.map((p) => p.timeMs / 1000), [80, 90, 100]);
});

test("a trade dated after now still counts, in the last stretch", () => {
  const db = marketDb([
    added(1, 100, 200),
    swapped(2, "buy", { base: 20, quote: 50, reserves: [80, 250] }, { atMs: 130_000 }),
  ]);
  const last = priceSeries(db, SHAPE, NOW).at(-1);
  assert.deepEqual([last?.price, last?.volume], [3.125, 50]);
});

test("without data there is no series", () => {
  for (const db of [memoryDb(), marketDb([])]) {
    assert.deepEqual(priceSeries(db, SHAPE, NOW), []);
    assert.deepEqual(periodSummary(db, 60_000, NOW), { startPrice: null, volume: 0, botVolume: 0 });
  }
});

test("the pause switch and the limit show what was last reported", () => {
  const db = marketDb([]);
  assert.deepEqual(tradingState(db), { paused: false, maxTradeBps: null });
  const change = (blockNumber: number, name: string, args: Record<string, string> = {}) =>
    storedEvent({ name, blockNumber, args });
  storeEvents(db, [change(1, "MaxTradeChanged", { newBps: "200" }), change(2, "Paused")], 2);
  assert.deepEqual(tradingState(db), { paused: true, maxTradeBps: 200 });
  storeEvents(db, [change(3, "Unpaused"), change(4, "MaxTradeChanged", { newBps: "50" })], 4);
  assert.deepEqual(tradingState(db), { paused: false, maxTradeBps: 50 });
});
