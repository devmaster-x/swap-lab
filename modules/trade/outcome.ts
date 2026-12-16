/** What became of a transaction the network has answered. */

import type { ReplacementReason } from "viem";

export type Outcome = "done" | "cancelled" | "refused";

/**
 * The wallet may send another transaction in place of the one the page asked for. Only a faster copy of it
 * (`repriced`) counts as the same.
 */
export function transactionOutcome(status: "success" | "reverted", replaced?: ReplacementReason): Outcome {
  if (replaced === "cancelled" || replaced === "replaced") return "cancelled";
  return status === "success" ? "done" : "refused";
}

export const FAILURE_TEXT: Record<Exclude<Outcome, "done">, string> = {
  cancelled: "Cancelled or replaced in your wallet.",
  refused: "The network refused the transaction. Nothing changed except the network fee.",
};

export const UNCONFIRMED_TEXT = "No confirmation yet. Check the transaction before trying again.";
