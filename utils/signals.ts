/** How a program that runs for as long as the site does is told to stop. */

import type { Logger } from "./logger.ts";

const SIGNALS = ["SIGINT", "SIGTERM"] as const;

/** The part of the process that is used here; a test gives a stand-in. */
export interface SignalSource {
  on(signal: (typeof SIGNALS)[number], listener: () => void): unknown;
  off(signal: (typeof SIGNALS)[number], listener: () => void): unknown;
  exit(code: number): void;
}

/**
 * Runs `run` until the program is told to stop. The first Ctrl+C or SIGTERM is said in the log and aborts the
 * signal given to `run`, which then ends what it does and returns; a second ends the program at once. The signals
 * are listened for until `run` has ended, however it ends.
 */
export async function runUntilSignal(
  log: Logger,
  run: (stop: AbortSignal) => Promise<void>,
  source: SignalSource = process,
): Promise<void> {
  const stop = new AbortController();
  const onSignal = (): void => {
    if (stop.signal.aborted) {
      source.exit(0);
      return;
    }
    log.info("shutting down");
    stop.abort();
  };
  for (const signal of SIGNALS) source.on(signal, onSignal);
  try {
    await run(stop.signal);
  } finally {
    for (const signal of SIGNALS) source.off(signal, onSignal);
  }
}
