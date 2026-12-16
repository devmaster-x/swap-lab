/** What the pages show, worked out from the stored events. */

import type { Db } from "../../utils/db.ts";
import { POOL_CHANGES } from "../pool/continuity.ts";
import {
  demoTraders,
  eventsNamedSince,
  newestEventNamedBefore,
  newestEventsNamed,
  newestSwapsOf,
  storedDeployment,
  type StoredEvent,
} from "../storage/repository.ts";

const SCALE = 10n ** 18n;

export interface Trade {
  blockNumber: number;
  logIndex: number;
  txHash: string;
  timestampMs: number;
  trader: string;
  side: "buy" | "sell";
  /** Smallest units of each token, every digit kept. */
  baseAmount: string;
  quoteAmount: string;
  /** What one base token cost in this trade, the pool fee included. */
  price: number;
  /** Made by the demo trader, and to be labelled so. */
  bot: boolean;
}

const NO_BOTS: ReadonlySet<string> = new Set();

export interface PoolState {
  blockNumber: number;
  logIndex: number;
  timestampMs: number;
  baseReserve: string;
  quoteReserve: string;
  /** The pool's price of one base token after this change. */
  price: number;
}

/** `quote` per `base`, for amounts of two tokens with the same number of decimals. */
export function ratio(quote: string, base: string): number {
  if (BigInt(base) === 0n) throw new Error("a price needs a base amount above zero");
  return Number((BigInt(quote) * SCALE) / BigInt(base)) / Number(SCALE);
}

function value(event: StoredEvent, key: string): string {
  const found = event.args[key];
  if (found === undefined) throw new Error(`event ${event.name} in ${event.txHash} has no value "${key}"`);
  return found;
}

/** `bots`: the demo trader's wallets, in lower case. */
export function toTrade(event: StoredEvent, quoteToken: string, bots: ReadonlySet<string> = NO_BOTS): Trade {
  const buy = value(event, "tokenIn").toLowerCase() === quoteToken.toLowerCase();
  const baseAmount = value(event, buy ? "amountOut" : "amountIn");
  const quoteAmount = value(event, buy ? "amountIn" : "amountOut");
  return {
    blockNumber: event.blockNumber,
    logIndex: event.logIndex,
    txHash: event.txHash,
    timestampMs: event.timestampMs,
    trader: value(event, "trader"),
    side: buy ? "buy" : "sell",
    baseAmount,
    quoteAmount,
    price: ratio(quoteAmount, baseAmount),
    bot: bots.has(value(event, "trader").toLowerCase()),
  };
}

export function toPoolState(event: StoredEvent): PoolState {
  const baseReserve = value(event, "baseReserve");
  const quoteReserve = value(event, "quoteReserve");
  return {
    blockNumber: event.blockNumber,
    logIndex: event.logIndex,
    timestampMs: event.timestampMs,
    baseReserve,
    quoteReserve,
    price: ratio(quoteReserve, baseReserve),
  };
}

/** Newest first; of one wallet when `trader` is given. */
export function recentTrades(db: Db, limit: number, trader: string | null = null): Trade[] {
  const deployment = storedDeployment(db);
  if (deployment === null) return [];
  const events = trader === null ? newestEventsNamed(db, ["Swap"], limit) : newestSwapsOf(db, trader, limit);
  const bots = demoTraders(db);
  return events.map((event) => toTrade(event, deployment.quoteToken, bots));
}

export function currentPool(db: Db): PoolState | null {
  const newest = newestEventsNamed(db, POOL_CHANGES, 1)[0];
  return newest === undefined ? null : toPoolState(newest);
}

/** Every change of the price from a time on, oldest first. */
export function priceHistory(db: Db, sinceMs: number): PoolState[] {
  return eventsNamedSince(db, POOL_CHANGES, sinceMs).map(toPoolState);
}

/** Smallest units as a number of whole tokens, for sums and charts. */
export function toTokens(units: bigint): number {
  return Number(units / (SCALE / 1_000_000n)) / 1_000_000;
}

export interface SeriesPoint {
  /** The start of the stretch of time. */
  timeMs: number;
  /** The price at its end. */
  price: number;
  /** Quote tokens traded in it. */
  volume: number;
}

/**
 * The price and the volume in equal stretches of time up to now. Stretches before the pool existed are left
 * out. Anything dated after now, as a chain clock ahead of this one gives, counts into the last stretch.
 */
export function priceSeries(db: Db, shape: { points: number; stepMs: number }, nowMs: number): SeriesPoint[] {
  const deployment = storedDeployment(db);
  if (deployment === null) return [];
  const { points, stepMs } = shape;
  const firstMs = (Math.floor(nowMs / stepMs) - points + 1) * stepMs;
  const earlier = newestEventNamedBefore(db, POOL_CHANGES, firstMs);
  const changes = eventsNamedSince(db, POOL_CHANGES, firstMs);
  let price = earlier === null ? null : toPoolState(earlier).price;

  const series: SeriesPoint[] = [];
  let next = 0;
  for (let i = 0; i < points; i++) {
    const timeMs = firstMs + i * stepMs;
    let volume = 0n;
    for (let event = changes[next]; event !== undefined; event = changes[++next]) {
      if (i < points - 1 && event.timestampMs >= timeMs + stepMs) break;
      price = toPoolState(event).price;
      if (event.name === "Swap") volume += BigInt(toTrade(event, deployment.quoteToken).quoteAmount);
    }
    if (price !== null) series.push({ timeMs, price, volume: toTokens(volume) });
  }
  return series;
}

export interface PeriodSummary {
  /** The price when the period began, or the first one if the pool is younger than the period. */
  startPrice: number | null;
  /** Quote tokens traded in it. */
  volume: number;
  /** The part of that volume the demo trader made. */
  botVolume: number;
}

/** What happened in exactly the last `spanMs`; the stretches of a series cover a little less. */
export function periodSummary(db: Db, spanMs: number, nowMs: number): PeriodSummary {
  const deployment = storedDeployment(db);
  if (deployment === null) return { startPrice: null, volume: 0, botVolume: 0 };
  const sinceMs = nowMs - spanMs;
  const changes = eventsNamedSince(db, POOL_CHANGES, sinceMs);
  const start = newestEventNamedBefore(db, POOL_CHANGES, sinceMs) ?? changes[0];
  const bots = demoTraders(db);
  const trades = changes
    .filter((event) => event.name === "Swap")
    .map((event) => toTrade(event, deployment.quoteToken, bots));
  const sum = (list: Trade[]): number => toTokens(list.reduce((total, trade) => total + BigInt(trade.quoteAmount), 0n));
  return {
    startPrice: start === undefined ? null : toPoolState(start).price,
    volume: sum(trades),
    botVolume: sum(trades.filter((trade) => trade.bot)),
  };
}

export interface TradingState {
  paused: boolean;
  /** The largest single trade as a share of the pool, in hundredths of a percent. */
  maxTradeBps: number | null;
}

/** The pause switch and the size limit, as the contract last reported them. */
export function tradingState(db: Db): TradingState {
  const switched = newestEventsNamed(db, ["Paused", "Unpaused"], 1)[0];
  const limit = newestEventsNamed(db, ["MaxTradeChanged"], 1)[0];
  return {
    paused: switched?.name === "Paused",
    maxTradeBps: limit === undefined ? null : Number(value(limit, "newBps")),
  };
}
