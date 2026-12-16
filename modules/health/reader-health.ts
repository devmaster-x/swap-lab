/** Whether the stored data can be trusted as current. */

import type { ReaderStatus } from "../storage/repository.ts";

/** `behind`: still catching up. `stale`: no completed read for too long. `none`: nothing read yet. */
export type ReaderState = "ok" | "behind" | "stale" | "none";

export interface HealthLimits {
  staleAfterMs: number;
  behindBlocks: number;
  /** The longest the chain goes without a new block; null where blocks come only when something happens. */
  longestQuietMs: number | null;
}

export interface ReaderHealth {
  state: ReaderState;
  headBlock: number | null;
  readBlock: number | null;
  /** The time since the last completed read. */
  ageMs: number | null;
  /** Set when the data is old because the node shows no new block: the age of the newest one. */
  quietMs: number | null;
}

export function readerHealth(status: ReaderStatus | null, nowMs: number, limits: HealthLimits): ReaderHealth {
  if (status === null) return { state: "none", headBlock: null, readBlock: null, ageMs: null, quietMs: null };
  const ageMs = Math.max(0, nowMs - status.readAtMs);
  let state: ReaderState = "ok";
  if (ageMs > limits.staleAfterMs) state = "stale";
  else if (status.headBlock - status.readBlock > limits.behindBlocks) state = "behind";
  let quietMs: number | null = null;
  // The node answers, but its newest block is old: it has stopped following the chain.
  if (state === "ok" && limits.longestQuietMs !== null && status.blockTimeMs !== null) {
    const blockAge = nowMs - status.blockTimeMs;
    if (blockAge > limits.longestQuietMs) {
      state = "stale";
      quietMs = blockAge;
    }
  }
  return { state, headBlock: status.headBlock, readBlock: status.readBlock, ageMs, quietMs };
}
