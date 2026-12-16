"use client";

import { TxLink } from "../tx-link.tsx";
import type { TransactionState } from "./use-transaction.ts";

interface Props {
  transaction: TransactionState;
  /** What stands in the way now, or what comes next. */
  hint?: { kind: "bad" | "info"; text: string } | null;
}

/**
 * What stands in the way now, and what the last transaction did. Both show together, so an old confirmation
 * never hides a new problem. Screen readers hear each change.
 */
export function StatusMessage({ transaction, hint }: Props) {
  const running = transaction.phase === "signing" || transaction.phase === "waiting";
  const finished = transaction.phase === "done" || transaction.phase === "failed" ? transaction : null;
  const hash = "hash" in transaction ? transaction.hash : undefined;
  return (
    <div className="status" role="status">
      {finished === null ? null : (
        <p className={`message ${finished.phase === "done" ? "good" : "bad"}`}>{finished.text}</p>
      )}
      {hash === undefined ? null : (
        <p className="message">
          Transaction <TxLink hash={hash} />
        </p>
      )}
      {hint === undefined || hint === null || running ? null : <p className={`message ${hint.kind}`}>{hint.text}</p>}
    </div>
  );
}
