/**
 * Every change of the pool reports the reserves it leaves behind, and they follow from the reserves before it.
 * A change that does not follow shows that an earlier one was never received.
 */

import type { ChainEvent, PoolReserves } from "../reader/chain.ts";

/** The events that change the pool, and with it the price. */
export const POOL_CHANGES = ["Swap", "LiquidityAdded"] as const;

/** A new pool holds nothing. */
const EMPTY: PoolReserves = { base: 0n, quote: 0n };

const isChange = (event: ChainEvent): boolean => (POOL_CHANGES as readonly string[]).includes(event.name);

function reservesAfter(event: ChainEvent): PoolReserves | null {
  const { baseReserve, quoteReserve } = event.args;
  if (baseReserve === undefined || quoteReserve === undefined) return null;
  return { base: BigInt(baseReserve), quote: BigInt(quoteReserve) };
}

/** The reserves the pool must have held for this change to leave what it reports. */
function reservesBefore(event: ChainEvent, left: PoolReserves, quoteToken: string): PoolReserves {
  const value = (key: string): bigint => BigInt(event.args[key] ?? "0");
  if (event.name === "LiquidityAdded") {
    return { base: left.base - value("baseAmount"), quote: left.quote - value("quoteAmount") };
  }
  return event.args.tokenIn?.toLowerCase() === quoteToken.toLowerCase()
    ? { base: left.base + value("amountOut"), quote: left.quote - value("amountIn") }
    : { base: left.base - value("amountIn"), quote: left.quote + value("amountOut") };
}

/**
 * The first of these changes, oldest first, that does not start where the one before it ended; null when all
 * follow. `previous` is the newest change already stored, or null when none is: the pool was then empty.
 */
export function firstGap(
  previous: ChainEvent | null,
  events: readonly ChainEvent[],
  quoteToken: string,
): ChainEvent | null {
  let known = previous === null ? EMPTY : reservesAfter(previous);
  for (const event of events) {
    if (!isChange(event)) continue;
    const left = reservesAfter(event);
    if (left !== null && known !== null) {
      const start = reservesBefore(event, left, quoteToken);
      if (start.base !== known.base || start.quote !== known.quote) return event;
    }
    known = left;
  }
  return null;
}

/**
 * What the pool holds after these events, oldest first, when `previous` was the newest change before them;
 * null when the last change does not say.
 */
export function reservesLeft(previous: ChainEvent | null, events: readonly ChainEvent[]): PoolReserves | null {
  const last = events.findLast(isChange) ?? previous;
  return last === null ? EMPTY : reservesAfter(last);
}

export const sameReserves = (a: PoolReserves, b: PoolReserves): boolean => a.base === b.base && a.quote === b.quote;
