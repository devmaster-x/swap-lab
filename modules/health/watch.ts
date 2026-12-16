/**
 * Decides when the reader's trouble becomes an alert and when it is over. One outage gives one alert: a state
 * must hold for a while before it counts, in both directions, so a brief hiccup raises nothing.
 */

import { formatDuration } from "../../utils/format.ts";
import type { ReaderHealth } from "./reader-health.ts";

export interface WatchMemory {
  /** The last look; null before the first. */
  lookedMs: number | null;
  /** Since when the data has been bad, or good, without a break. */
  badSinceMs: number | null;
  goodSinceMs: number | null;
}

export const FRESH_WATCH: WatchMemory = { lookedMs: null, badSinceMs: null, goodSinceMs: null };

export interface WatchSettings {
  /** The wait between two looks. */
  everyMs: number;
  /** How long a state must hold before it counts. */
  holdMs: number;
}

export type WatchAction = { kind: "open"; sinceMs: number; message: string } | { kind: "close" } | null;

/** Looks this much further apart than planned mean the computer slept or its clock moved. */
const LATE_FACTOR = 3;

export function outage(health: ReaderHealth): string {
  switch (health.state) {
    case "none":
      return "Nothing has been read from the blockchain.";
    case "behind":
      return `The reader fell ${(health.headBlock ?? 0) - (health.readBlock ?? 0)} blocks behind.`;
    default:
      return health.quietMs === null
        ? `The reader stopped: no completed read for ${formatDuration(health.ageMs ?? 0)}.`
        : `The node showed no new block for ${formatDuration(health.quietMs)}.`;
  }
}

/** `open`: whether an alert is open now. */
export function watchStep(
  memory: WatchMemory,
  health: ReaderHealth,
  nowMs: number,
  open: boolean,
  settings: WatchSettings,
): { memory: WatchMemory; action: WatchAction } {
  const { everyMs, holdMs } = settings;
  const gap = memory.lookedMs === null ? 0 : nowMs - memory.lookedMs;
  // After a break nothing is known about the time between, so every state starts to hold again.
  const disturbed = gap < 0 || gap > Math.max(LATE_FACTOR * everyMs, holdMs);
  const known = disturbed ? FRESH_WATCH : memory;
  if (health.state === "ok") {
    const goodSinceMs = known.goodSinceMs ?? nowMs;
    const over = open && nowMs - goodSinceMs >= holdMs;
    return { memory: { lookedMs: nowMs, badSinceMs: null, goodSinceMs }, action: over ? { kind: "close" } : null };
  }
  const badSinceMs = known.badSinceMs ?? nowMs;
  const raise = !open && nowMs - badSinceMs >= holdMs;
  return {
    memory: { lookedMs: nowMs, badSinceMs, goodSinceMs: null },
    action: raise ? { kind: "open", sinceMs: badSinceMs, message: outage(health) } : null,
  };
}
