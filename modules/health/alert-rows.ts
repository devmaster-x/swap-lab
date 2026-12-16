/** How the pages write each alert. */

import { formatDuration, formatTime } from "../../utils/format.ts";
import type { Alert } from "../storage/repository.ts";

export interface AlertRow {
  /**
   * Names the entry in the list. It changes when the alert ends, so the list shows a new entry then, and a screen
   * reader that follows the list reads the alert's own text with its new state, not the new state alone.
   */
  key: string;
  time: string;
  message: string;
  state: string;
  /** Still going on: shown apart from the alerts that ended. */
  open: boolean;
}

export function alertRows(alerts: readonly Alert[], nowMs: number): AlertRow[] {
  return alerts.map(({ openedMs, closedMs, message }) => ({
    key: `${openedMs}:${closedMs === null ? "open" : "ended"}`,
    time: formatTime(openedMs, nowMs),
    message,
    state: closedMs === null ? "Open" : `Recovered after ${formatDuration(closedMs - openedMs)}`,
    open: closedMs === null,
  }));
}
