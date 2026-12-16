/**
 * Decides the one thing the trade button does next, and what to say about it. The order matters: the reason
 * that cannot be fixed by the visitor comes first.
 */

import type { ParsedAmount } from "./quote.ts";

export type TradeAction = "connect" | "switch" | "approve" | "swap" | "none";

export interface TradeSituation {
  side: "buy" | "sell";
  paySymbol: string;
  networkName: string;
  amount: ParsedAmount;
  connected: boolean;
  rightNetwork: boolean;
  /** The wallet did not change network when asked. */
  switchFailed?: boolean;
  /** Undefined while not yet known. The same holds for every optional value below. */
  paused?: boolean;
  /** Why the pool would refuse this amount whoever sends it; null when it would not. */
  sizeProblem?: string | null;
  balance?: bigint;
  otherBalance?: bigint;
  gas?: bigint;
  allowance?: bigint;
  /** Why the trade itself would fail for this wallet; null when it would run. */
  tradeProblem?: string | null;
  /** True when something needed could not be read. */
  unreachable?: boolean;
}

export interface TradeStep {
  action: TradeAction;
  label: string;
  enabled: boolean;
  message: { kind: "bad" | "info"; text: string } | null;
}

const AMOUNT_PROBLEMS = {
  empty: "Enter an amount.",
  invalid: "Enter a number, such as 25.5.",
  "too-precise": "Too many digits after the point.",
} as const;

const PAUSED = "Trading is paused by the owner.";
const UNREADABLE = "The network could not be read. Trying again.";

export function nextStep(situation: TradeSituation): TradeStep {
  const { amount, paySymbol } = situation;
  const verb = `${situation.side === "buy" ? "Buy" : "Sell"} DEMO`;
  const bad = (text: string): TradeStep["message"] => ({ kind: "bad", text });
  const blocked = (text: string): TradeStep => ({ action: "none", label: verb, enabled: false, message: bad(text) });
  const waiting: TradeStep = { action: "none", label: "Checking…", enabled: false, message: null };

  // What holds for everyone, so a visitor without a wallet sees it too.
  const forAll = situation.paused
    ? PAUSED
    : "problem" in amount
      ? AMOUNT_PROBLEMS[amount.problem]
      : (situation.sizeProblem ?? null);

  if (!situation.connected) {
    const told = forAll ?? (situation.unreachable ? UNREADABLE : null);
    return { action: "connect", label: "Connect wallet", enabled: true, message: told === null ? null : bad(told) };
  }
  if (!situation.rightNetwork) {
    return {
      action: "switch",
      label: `Switch to ${situation.networkName}`,
      enabled: true,
      message: bad(
        situation.switchFailed
          ? `The wallet did not switch. Choose ${situation.networkName} in your wallet.`
          : "Your wallet is on another network.",
      ),
    };
  }
  if (forAll !== null) return blocked(forAll);
  if (situation.unreachable) return blocked(UNREADABLE);
  const { paused, sizeProblem, balance, otherBalance, gas, allowance, tradeProblem } = situation;
  if ("problem" in amount || paused === undefined || sizeProblem === undefined) return waiting;
  if (balance === undefined || otherBalance === undefined || gas === undefined || allowance === undefined) {
    return waiting;
  }
  if (gas === 0n) return blocked("Your wallet has no test ETH to pay the network fee.");
  if (amount.value > balance) {
    return blocked(
      balance === 0n && otherBalance === 0n ? "Get test tokens first." : `Not enough ${paySymbol} in your wallet.`,
    );
  }
  if (allowance < amount.value) {
    return {
      action: "approve",
      label: `Allow ${paySymbol}`,
      enabled: true,
      message: { kind: "info", text: `First allow the pool to take exactly this amount of ${paySymbol}.` },
    };
  }
  if (tradeProblem === undefined) return waiting;
  if (tradeProblem !== null) return blocked(tradeProblem);
  return { action: "swap", label: verb, enabled: true, message: null };
}
