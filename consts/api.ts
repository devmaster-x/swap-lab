/** The error codes of the data service that the pages act on, and how long a page waits after being refused. */

export const API_NO_DATA = "API_NO_DATA";
/** What the service answers, with status 429, a visitor who asks too often. */
export const API_TOO_MANY_REQUESTS = "API_TOO_MANY_REQUESTS";

/** How long a page asks nothing after a 429 that names no wait of its own. */
export const TOO_MANY_WAIT_MS = 15_000;
/** The wait the service asks for is kept between these two, so a page neither hammers it nor stays away for good. */
export const TOO_MANY_LEAST_WAIT_MS = 5_000;
export const TOO_MANY_MOST_WAIT_MS = 60_000;

/**
 * How long to ask nothing after this refusal: the wait it carries (`retryAfterMs`, from the service's
 * `Retry-After`), within the limits, or the usual wait when it carries none.
 */
export function tooManyWaitMs(refusal: unknown): number {
  const asked = (refusal as { retryAfterMs?: number | null } | null | undefined)?.retryAfterMs;
  const wanted = typeof asked === "number" && Number.isFinite(asked) ? asked : TOO_MANY_WAIT_MS;
  return Math.min(TOO_MANY_MOST_WAIT_MS, Math.max(TOO_MANY_LEAST_WAIT_MS, wanted));
}
