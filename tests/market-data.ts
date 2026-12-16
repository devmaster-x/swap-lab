/** Stored market data for tests. */

import { bindDeployment, type StoredEvent } from "../modules/storage/repository.ts";
import type { Db } from "../utils/db.ts";
import { memoryDb, storedEvent, storeEvents } from "./helpers.ts";

export const BASE_TOKEN = "0xAAaa000000000000000000000000000000000001";
export const QUOTE_TOKEN = "0xBBbb000000000000000000000000000000000002";
export const POOL_ADDRESS = "0xCCcc000000000000000000000000000000000003";
export const ALICE = "0xA11cE00000000000000000000000000000000004";
export const BOB = "0xB0b0000000000000000000000000000000000005";

/** Whole tokens, to three places, as smallest units. */
export const unit = (n: number): string => (BigInt(Math.round(n * 1000)) * 10n ** 15n).toString();

export function added(blockNumber: number, base: number, quote: number, atMs = blockNumber * 1_000): StoredEvent {
  const args = { baseAmount: unit(base), quoteAmount: unit(quote), baseReserve: unit(base), quoteReserve: unit(quote) };
  return storedEvent({
    name: "LiquidityAdded",
    blockNumber,
    blockHash: `0xb${blockNumber}`,
    txHash: `0xt${blockNumber}`,
    timestampMs: atMs,
    args,
  });
}

export function swapped(
  blockNumber: number,
  side: "buy" | "sell",
  amounts: { base: number; quote: number; reserves: [number, number] },
  changes: { atMs?: number; trader?: string; logIndex?: number } = {},
): StoredEvent {
  const buy = side === "buy";
  return storedEvent({
    name: "Swap",
    blockNumber,
    blockHash: `0xb${blockNumber}`,
    txHash: `0xt${blockNumber}`,
    logIndex: changes.logIndex ?? 0,
    timestampMs: changes.atMs ?? blockNumber * 1_000,
    args: {
      trader: changes.trader ?? ALICE,
      tokenIn: buy ? QUOTE_TOKEN : BASE_TOKEN,
      amountIn: unit(buy ? amounts.quote : amounts.base),
      amountOut: unit(buy ? amounts.base : amounts.quote),
      baseReserve: unit(amounts.reserves[0]),
      quoteReserve: unit(amounts.reserves[1]),
    },
  });
}

/** A database of one deployment holding these events, read up to the newest of them at `readAtMs`. */
export function marketDb(events: StoredEvent[], readAtMs = 100_000): Db {
  const db = memoryDb();
  bindDeployment(db, {
    chainId: 31_337,
    pool: POOL_ADDRESS,
    faucet: "0xfaucet",
    startBlock: 0,
    baseToken: BASE_TOKEN,
    quoteToken: QUOTE_TOKEN,
  });
  const newest = events.at(-1)?.blockNumber ?? 0;
  storeEvents(db, events, newest, readAtMs);
  return db;
}
