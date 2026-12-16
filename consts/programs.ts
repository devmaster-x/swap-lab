/** What the server programs that run for as long as the site does have in common. */

/**
 * How they ask the chain's node: one request is given up after ten seconds, and one that fails is asked once more.
 * The same for the reader and the demo trader, so that a node's slowness is met the same way by both.
 */
export const NODE_REQUESTS = { timeout: 10_000, retryCount: 1 } as const;

/** After this many failures in a row, something that is normal once is reported as an error, not a warning. */
export const REPEATS_BEFORE_ERROR = 5;
