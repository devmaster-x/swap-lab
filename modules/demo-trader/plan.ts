/** Decides what the demo trader does next. No I/O here. */

import type { TraderSizes } from "../../consts/demo-trader.ts";

export interface TraderSituation {
  paused: boolean;
  baseReserve: bigint;
  quoteReserve: bigint;
  maxTradeBps: bigint;
  baseBalance: bigint;
  quoteBalance: bigint;
  /** Whether the faucet would give this wallet tokens now. */
  canClaim: boolean;
}

export type TraderPlan =
  | { kind: "trade"; side: "buy" | "sell"; amountIn: bigint }
  | { kind: "claim" }
  | { kind: "wait"; reason: string };

const STEPS = 1_000n;

const smallest = (...values: bigint[]): bigint => values.reduce((low, value) => (value < low ? value : low));

/** `random` gives numbers from 0 up to, not including, 1. */
export function planTrade(situation: TraderSituation, sizes: TraderSizes, random: () => number): TraderPlan {
  const { baseReserve, quoteReserve, baseBalance, quoteBalance } = situation;
  const wait = (reason: string): TraderPlan => ({ kind: "wait", reason });
  if (situation.paused) return wait("trading is paused");
  if (baseReserve === 0n || quoteReserve === 0n) return wait("the pool is empty");

  const baseWorth = (baseBalance * quoteReserve) / baseReserve;
  const canBuy = quoteBalance >= sizes.minQuote;
  const canSell = baseWorth >= sizes.minQuote;
  if ((!canBuy || !canSell) && situation.canClaim) return { kind: "claim" };
  if (!canBuy && !canSell) return wait("too few tokens until the next claim");

  // It leans towards spending what it holds more of, so that neither side runs out.
  const quoteShare = Number((quoteBalance * STEPS) / (quoteBalance + baseWorth)) / Number(STEPS);
  const buyChance = Math.min(0.8, Math.max(0.2, quoteShare));
  const side = !canSell || (canBuy && random() < buyChance) ? "buy" : "sell";
  // Mostly small trades, now and then a larger one.
  const part = BigInt(Math.floor(random() ** 2 * Number(STEPS)));
  const worth = sizes.minQuote + ((sizes.maxQuote - sizes.minQuote) * part) / STEPS;
  const wanted = side === "buy" ? worth : (worth * baseReserve) / quoteReserve;
  const [reserve, balance] = side === "buy" ? [quoteReserve, quoteBalance] : [baseReserve, baseBalance];
  const largest = (reserve * situation.maxTradeBps) / 10_000n;
  const amountIn = smallest(wanted, largest, balance);
  return amountIn === 0n ? wait("the pool allows no trade of this size") : { kind: "trade", side, amountIn };
}
