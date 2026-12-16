"use client";

/** One signed action from the wallet's question to the network's answer. */

import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import type { Hash, ReplacementReason, TransactionReceipt } from "viem";
import { usePublicClient } from "wagmi";
import { FAILURE_TEXT, transactionOutcome, UNCONFIRMED_TEXT } from "../../modules/trade/outcome.ts";
import { readRefusal, refusalMessage } from "../../modules/trade/refusal.ts";
import { useSettings } from "../settings.tsx";

export type TransactionState =
  | { phase: "idle" }
  | { phase: "signing" }
  | { phase: "waiting"; hash: Hash }
  | { phase: "done"; hash: Hash; text: string }
  | { phase: "failed"; hash?: Hash; text: string };

const IDLE: TransactionState = { phase: "idle" };

export function useTransaction(paySymbol: string) {
  const { network } = useSettings();
  const publicClient = usePublicClient({ chainId: network.chainId });
  const queryClient = useQueryClient();
  const [state, setState] = useState<TransactionState>(IDLE);

  /** `send` asks the wallet; `describe` says what the confirmed transaction did. */
  async function run(send: () => Promise<Hash>, describe: (receipt: TransactionReceipt) => string): Promise<void> {
    let hash: Hash | undefined;
    setState({ phase: "signing" });
    try {
      if (publicClient === undefined) throw new Error("no connection to the network");
      hash = await send();
      setState({ phase: "waiting", hash });
      let replaced: ReplacementReason | undefined;
      const receipt = await publicClient.waitForTransactionReceipt({
        hash,
        onReplaced: (replacement) => (replaced = replacement.reason),
      });
      const outcome = transactionOutcome(receipt.status, replaced);
      if (outcome === "done") setState({ phase: "done", hash: receipt.transactionHash, text: describe(receipt) });
      else setState({ phase: "failed", hash: receipt.transactionHash, text: FAILURE_TEXT[outcome] });
    } catch (err) {
      const text =
        hash === undefined ? refusalMessage(readRefusal(err), { paySymbol, nowMs: Date.now() }) : UNCONFIRMED_TEXT;
      setState({ phase: "failed", hash, text });
    } finally {
      await queryClient.invalidateQueries();
    }
  }

  const reset = useCallback(() => setState(IDLE), []);
  return { state, busy: state.phase === "signing" || state.phase === "waiting", run, reset };
}

export function busyLabel(state: TransactionState): string | null {
  if (state.phase === "signing") return "Confirm in your wallet…";
  if (state.phase === "waiting") return "Waiting for the network…";
  return null;
}
