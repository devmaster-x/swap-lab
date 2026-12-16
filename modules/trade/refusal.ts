/** Why a call would fail, in plain words. */

import {
  BaseError,
  ChainMismatchError,
  ContractFunctionRevertedError,
  InsufficientFundsError,
  UserRejectedRequestError,
} from "viem";
import { TOKEN_DECIMALS } from "../../consts/tokens.ts";
import { formatTime, formatUnitsFixed } from "../../utils/format.ts";

export type Refusal =
  /** The contract's own reason, by the name of its error. */
  | { kind: "contract"; name: string; args: readonly unknown[] }
  | { kind: "rejected" }
  | { kind: "no-gas" }
  | { kind: "wrong-network" }
  | { kind: "other" };

/** Finds the reason inside an error of the chain library. */
export function readRefusal(error: unknown): Refusal {
  if (!(error instanceof BaseError)) return { kind: "other" };
  const found = error.walk(
    (cause) =>
      cause instanceof ContractFunctionRevertedError ||
      cause instanceof UserRejectedRequestError ||
      cause instanceof InsufficientFundsError ||
      cause instanceof ChainMismatchError,
  );
  if (found instanceof UserRejectedRequestError) return { kind: "rejected" };
  if (found instanceof InsufficientFundsError) return { kind: "no-gas" };
  if (found instanceof ChainMismatchError) return { kind: "wrong-network" };
  if (found instanceof ContractFunctionRevertedError && found.data !== undefined) {
    return { kind: "contract", name: found.data.errorName, args: found.data.args ?? [] };
  }
  return { kind: "other" };
}

export interface RefusalContext {
  /** The token being paid. */
  paySymbol: string;
  nowMs: number;
}

const amount = (value: unknown): string =>
  typeof value === "bigint" ? formatUnitsFixed(value, TOKEN_DECIMALS, 2) : "?";

const CONTRACT_MESSAGES: Record<string, (args: readonly unknown[], context: RefusalContext) => string> = {
  EnforcedPause: () => "Trading is paused by the owner.",
  TradeTooLarge: (args, { paySymbol }) => `Too large: one trade may use at most ${amount(args[1])} ${paySymbol}.`,
  // The contract reports a trade that would pay out nothing as "0, at least 1".
  OutputTooLow: (args) =>
    args[0] === 0n
      ? "Amount too small: it would pay out nothing."
      : "The price moved: you would receive less than your minimum. Check the new amount and try again.",
  Expired: () => "The time limit of this trade has passed. Try again.",
  MinimumRequired: () => "Amount too small to set a minimum.",
  ZeroAmount: () => "Enter an amount.",
  EmptyPool: () => "The pool has no tokens yet.",
  UnknownToken: () => "The pool does not trade this token.",
  ERC20InsufficientBalance: (_, { paySymbol }) => `Not enough ${paySymbol} in your wallet.`,
  ERC20InsufficientAllowance: (_, { paySymbol }) => `The pool is not yet allowed to take your ${paySymbol}.`,
  ClaimTooSoon: (args, { nowMs }) => {
    const at = typeof args[0] === "bigint" ? formatTime(Number(args[0]) * 1000, nowMs) : "later";
    return `You already claimed. The next claim is possible from ${at}.`;
  },
};

export function refusalMessage(refusal: Refusal, context: RefusalContext): string {
  switch (refusal.kind) {
    case "rejected":
      return "You refused the request in your wallet. Nothing was sent.";
    case "no-gas":
      return "Your wallet has too little test ETH to pay the network fee.";
    case "wrong-network":
      return "Your wallet is on another network. Nothing was sent.";
    case "contract": {
      const known = Object.hasOwn(CONTRACT_MESSAGES, refusal.name) ? CONTRACT_MESSAGES[refusal.name] : undefined;
      return known === undefined ? `The contract would refuse this: ${refusal.name}.` : known(refusal.args, context);
    }
    default:
      return "This could not be checked. Look at your connection and try again.";
  }
}
