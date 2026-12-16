/** Builds the answers from the stored data, each from one unchanging view of it. */

import { API_NO_DATA } from "../../consts/api.ts";
import { RANGES, type RangeKey } from "../../consts/ranges.ts";
import type { Db } from "../../utils/db.ts";
import { readerHealth, type HealthLimits } from "../health/reader-health.ts";
import { currentPool, periodSummary, priceSeries, recentTrades, toTokens, tradingState } from "../market/market.ts";
import {
  countDemoSwapsSince,
  countEventsNamedSince,
  demoTraders,
  eventsBefore,
  inSnapshot,
  lastLook,
  readStatus,
  recentAlerts,
  storedDeployment,
  type EventPosition,
  type StoredDeployment,
} from "../storage/repository.ts";
import { ApiRefusal } from "./errors.ts";
import type { ActivityView, MarketView, TradesView } from "./types.ts";

const DAY_MS = 86_400_000;
const ALERTS_SHOWN = 10;

export interface ViewContext {
  db: Db;
  chainId: number;
  nowMs: number;
  limits: HealthLimits;
}

function withDeployment<T>(context: ViewContext, build: (deployment: StoredDeployment) => T): T {
  return inSnapshot(context.db, () => {
    const deployment = storedDeployment(context.db);
    if (deployment === null) throw new ApiRefusal(503, API_NO_DATA, "no data has been read yet");
    if (deployment.chainId !== context.chainId) {
      throw new ApiRefusal(503, "API_OTHER_CHAIN", "the stored data belongs to another network");
    }
    return build(deployment);
  });
}

export function marketView(context: ViewContext, range: RangeKey): MarketView {
  const { db, nowMs, limits } = context;
  return withDeployment(context, (deployment) => {
    const pool = currentPool(db);
    const shape = RANGES[range];
    const { startPrice, volume, botVolume } = periodSummary(db, shape.points * shape.stepMs, nowMs);
    return {
      pool: deployment.pool,
      health: readerHealth(readStatus(db), nowMs, limits),
      range,
      price: pool?.price ?? null,
      change: pool === null || startPrice === null || startPrice === 0 ? null : pool.price / startPrice - 1,
      volume,
      botVolume,
      poolValue: pool === null ? null : 2 * toTokens(BigInt(pool.quoteReserve)),
      trading: tradingState(db),
      series: priceSeries(db, shape, nowMs),
    };
  });
}

export function tradesView(context: ViewContext, limit: number, trader: string | null): TradesView {
  return withDeployment(context, (deployment) => ({
    pool: deployment.pool,
    quoteToken: deployment.quoteToken,
    trades: recentTrades(context.db, limit, trader),
  }));
}

/** The watch counts as present while its last look is no older than a read may be. */
export function isWatched(db: Db, nowMs: number, limits: HealthLimits): boolean {
  const looked = lastLook(db);
  return looked !== null && nowMs - looked <= limits.staleAfterMs;
}

export function activityView(context: ViewContext, limit: number, before: EventPosition | null): ActivityView {
  const { db, nowMs, limits } = context;
  return withDeployment(context, (deployment) => {
    // One more than asked for shows whether older events exist.
    const found = eventsBefore(db, before, limit + 1);
    const events = found.slice(0, limit);
    const last = events.at(-1);
    const bots = demoTraders(db);
    // The wallet an event is about: the trader of a trade, the receiver of a claim.
    const byBot = (args: Record<string, string>): boolean => bots.has((args.trader ?? args.account ?? "").toLowerCase());
    return {
      pool: deployment.pool,
      quoteToken: deployment.quoteToken,
      health: readerHealth(readStatus(db), nowMs, limits),
      trading: tradingState(db),
      tradesLastDay: countEventsNamedSince(db, "Swap", nowMs - DAY_MS),
      botTradesLastDay: countDemoSwapsSince(db, nowMs - DAY_MS),
      alerts: recentAlerts(db, ALERTS_SHOWN),
      watched: isWatched(db, nowMs, limits),
      events: events.map(({ blockHash: _, ...event }) => ({ ...event, bot: byBot(event.args) })),
      next: found.length > limit && last !== undefined ? `${last.blockNumber}:${last.logIndex}` : null,
    };
  });
}
