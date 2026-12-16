/** What the banner at the top of a page says when the data cannot be trusted as current. */

import { API_NO_DATA, API_TOO_MANY_REQUESTS, tooManyWaitMs } from "../../consts/api.ts";
import { formatAge } from "../../utils/format.ts";
import { ApiProblem } from "../api/ask.ts";
import type { ReaderHealth } from "./reader-health.ts";

export interface DataState {
  health?: ReaderHealth;
  /** The pool the data belongs to. */
  pool?: string;
  /** The newest question's failure, when it failed. */
  error: Error | null;
  /** How long the page is holding its questions back because the service asked it to wait; null or 0 when it holds none. */
  heldMs?: number | null;
}

function tooManyText(seconds: number): string {
  return `The data service has had too many requests from your connection, so this page waits ${seconds} ${seconds === 1 ? "second" : "seconds"} before it asks again. Anything shown here may be old.`;
}

/** What a failed question means for the visitor, by the code the data service gave. */
function failureText(error: Error): string {
  const code = error instanceof ApiProblem ? error.code : null;
  if (code === API_NO_DATA) return "No data has been read from the blockchain yet.";
  if (code === API_TOO_MANY_REQUESTS) return tooManyText(Math.round(tooManyWaitMs(error) / 1000));
  return "The data service cannot be reached. Anything shown here may be old.";
}

/** The warning to show, or null when nothing is wrong. `ownPool`: the pool these pages are made for. */
export function dataProblem({ health, pool, error, heldMs }: DataState, ownPool: string): string | null {
  // A question held back is told before anything else: the service has asked for the wait, whatever else was seen.
  if ((heldMs ?? 0) > 0) return tooManyText(Math.ceil((heldMs ?? 0) / 1000));
  if (error !== null) return failureText(error);
  if (pool !== undefined && pool.toLowerCase() !== ownPool.toLowerCase()) {
    return "The data service describes another pool. Do not rely on the data shown.";
  }
  if (health?.state === "none") return "No data has been read from the blockchain yet.";
  if (health?.state === "stale") {
    return health.quietMs === null
      ? `The data is old: the blockchain was last read ${formatAge(health.ageMs ?? 0)}.`
      : `The data is old: the newest block the node shows was made ${formatAge(health.quietMs)}.`;
  }
  if (health?.state === "behind") return "The data is still catching up with the blockchain.";
  return null;
}
