/** What the interface answers with. The server and the pages share these shapes. */

import type { RangeKey } from "../../consts/ranges.ts";
import type { ReaderHealth } from "../health/reader-health.ts";
import type { SeriesPoint, Trade, TradingState } from "../market/market.ts";
import type { Alert } from "../storage/repository.ts";

export interface MarketView {
  /** The pool the data belongs to, so a page can tell when it is shown another one's. */
  pool: string;
  health: ReaderHealth;
  range: RangeKey;
  price: number | null;
  /** The price change over the range, as a share: 0.01 is one percent. */
  change: number | null;
  /** Quote tokens traded in the range. */
  volume: number;
  /** The part of that volume the demo trader made. */
  botVolume: number;
  /** Both sides of the pool, in quote tokens at the pool's price. */
  poolValue: number | null;
  trading: TradingState;
  series: SeriesPoint[];
}

export interface TradesView {
  pool: string;
  quoteToken: string;
  trades: Trade[];
}

export interface EventView {
  blockNumber: number;
  logIndex: number;
  txHash: string;
  timestampMs: number;
  contract: "pool" | "faucet";
  name: string;
  args: Record<string, string>;
  /** Done by the demo trader's wallet, and to be labelled so. */
  bot: boolean;
}

export interface ActivityView {
  pool: string;
  quoteToken: string;
  health: ReaderHealth;
  trading: TradingState;
  /** Trades in the last 24 hours. */
  tradesLastDay: number;
  /** How many of them the demo trader made. */
  botTradesLastDay: number;
  /** The newest alerts about the data, newest first. */
  alerts: Alert[];
  /** False when the watch has not looked lately, so no new alert would be recorded. */
  watched: boolean;
  events: EventView[];
  /** Ask with `before` set to this for older events; null when there are none. */
  next: string | null;
}

export interface HealthView {
  health: ReaderHealth;
}

export interface ApiError {
  error: { code: string; message: string };
}
