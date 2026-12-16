"use client";

/** What a page tells its visitor while the service has asked it to wait and a question is held back. */

import { useSyncExternalStore } from "react";
import { askService } from "./ask-service.ts";

/**
 * How long the page's questions are being held back for, in milliseconds, or null when none is. The wait is the one
 * left when a question was last held or the wait was lengthened, not a running count: a banner that changed every
 * second would be read out every second.
 */
export function useHeldWait(): number | null {
  const { state, subscribe } = askService.pause;
  // Nothing is held while a page is made on the server, so the same state serves there.
  const { held, waitMs } = useSyncExternalStore(subscribe, state, state);
  return held > 0 ? waitMs : null;
}
