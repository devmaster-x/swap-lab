/** Questions to the data service, which hold back while the service has asked a visitor to wait. */

import type { QueryClient } from "@tanstack/react-query";
import { API_TOO_MANY_REQUESTS, tooManyWaitMs } from "../consts/api.ts";
import { ApiProblem, askApi } from "../modules/api/ask.ts";
import { pauseOnRefusal, type Pause, type PauseOptions } from "../utils/request-pause.ts";

export function isTooMany(err: unknown): boolean {
  return err instanceof ApiProblem && err.code === API_TOO_MANY_REQUESTS;
}

/**
 * A way of asking that shares one wait between all its questions: after a 429 for asking too often, a question
 * waits out the wait and is then sent once, whatever asks (the timed refresh or a change announced live). The
 * function carries its `pause`, so a page can tell its visitor what is being held back.
 */
export function createAskService(options: Pick<PauseOptions, "now" | "sleep"> = {}) {
  const pause = pauseOnRefusal({ waitMs: tooManyWaitMs, isRefusal: isTooMany, ...options });
  const ask = <T>(url: string, signal: AbortSignal): Promise<T> => pause.run(() => askApi<T>(url, signal), signal);
  return Object.assign(ask, { pause });
}

/** The page's own way of asking: all its questions share the wait. */
export const askService = createAskService();

/** For a query's `retry`: one more try after a failure, but none after a 429, whose wait is the answer. */
export function retryOnce(failures: number, err: Error): boolean {
  return failures < 1 && !isTooMany(err);
}

/**
 * When the wait after a 429 is over, asks again at once each question that was refused and is not being asked, so
 * the page does not sit silent until its next timed refresh. A question being held asks for itself when the wait
 * ends, and one that failed otherwise keeps its own timing. Returns a function that stops this.
 */
export function askAgainAfterWait(pause: Pause, queryClient: Pick<QueryClient, "invalidateQueries">): () => void {
  return pause.onWaitEnd(() => {
    void queryClient.invalidateQueries({
      predicate: (query) => isTooMany(query.state.error) && query.state.fetchStatus === "idle",
    });
  });
}
