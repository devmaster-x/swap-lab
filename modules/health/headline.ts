/** What the activity page says at the top, never more than it knows. */

import type { ActivityView } from "../api/types.ts";
import type { ReaderState } from "./reader-health.ts";

export interface Headline {
  reader: { text: string; look: "up" | "down" | "" };
  trading: { text: string; note: string };
}

const STATES: Record<ReaderState, Headline["reader"]> = {
  ok: { text: "✓ Healthy", look: "up" },
  behind: { text: "Catching up", look: "" },
  stale: { text: "✕ Data is old", look: "down" },
  none: { text: "Not started", look: "" },
};

/** `failed`: the newest question got no answer, so anything held is from before. */
export function headline(data: Pick<ActivityView, "health" | "trading"> | undefined, failed: boolean): Headline {
  if (data === undefined || failed) {
    const note = failed ? "the data service gives no answer" : "";
    return { reader: { text: failed ? "Unknown" : "–", look: "" }, trading: { text: failed ? "Unknown" : "–", note } };
  }
  const reader = STATES[data.health.state];
  if (data.health.state === "none") return { reader, trading: { text: "Unknown", note: "nothing read yet" } };
  const paused = data.trading.paused;
  // Old data tells what the switch was, not what it is.
  const note =
    data.health.state === "ok" ? `pause switch ${paused ? "on" : "off"}` : `as of block ${data.health.readBlock}`;
  return { reader, trading: { text: paused ? "Paused" : "Open", note } };
}
